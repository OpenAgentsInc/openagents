import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import { describe, expect, it } from "vitest"
import { FORBIDDEN_BUNDLE_STRINGS } from "../scripts/verify-local-bundle.ts"
import type { ChatEndpoint } from "../src/chat/provider.ts"
import { ChatSession } from "../src/chat/session.ts"
import {
  DEFAULT_SKILL_PAGE_MAX_BYTES,
  MAX_MANIFEST_ENTRIES,
  SKILL_LIST_TOOL_NAME,
  STATIC_SKILL_LIST_TOOL_DESCRIPTION,
  STATIC_SKILL_TOOL_DESCRIPTION,
  createSkillListTool,
  createSkillTool,
  discoverSkills,
  extractSkillEnvelopePageContent,
  listSkillSupportingResources,
  paginateSkillText,
  readPaginatedSkillMarkdown,
  readSkillResource,
  type DiscoveredSkillEntry,
  type SkillListResponse
} from "../src/skills/discovery.ts"
import {
  CALL_DYNAMIC_TOOL_NAME,
  DEFERRED_BUILTIN_TOOL_NAMES,
  GET_DYNAMIC_TOOLS_NAME
} from "../src/systemone/toolSurface.ts"
import { createDefaultWorkspaceTools } from "../src/tools/workspaceTools.ts"

const mockLocalEndpoint: ChatEndpoint = {
  provider: "psionic-pq4a",
  protocol: "openai",
  baseUrl: "http://127.0.0.1:8093/v1",
  model: "local/pq4a"
}

function makeSseResponse(chunks: ReadonlyArray<string>): Response {
  const payload = [...chunks.map((c) => `data: ${c}\n\n`), "data: [DONE]\n\n"].join("")
  return new Response(payload, {
    status: 200,
    headers: { "content-type": "text/event-stream" }
  })
}

function writeFile(filePath: string, content: string | Buffer): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  if (typeof content === "string") {
    fs.writeFileSync(filePath, content, "utf8")
  } else {
    fs.writeFileSync(filePath, content)
  }
}

function withTempDirs(
  fn: (dirs: {
    readonly base: string
    readonly repo: string
    readonly home: string
    readonly admin: string
    readonly outside: string
  }) => Promise<void> | void
): () => Promise<void> {
  return async () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-cs05-"))
    const repo = path.join(base, "repo")
    const home = path.join(base, "home")
    const admin = path.join(base, "admin-skills")
    const outside = path.join(base, "outside")
    fs.mkdirSync(repo, { recursive: true })
    fs.mkdirSync(home, { recursive: true })
    fs.mkdirSync(admin, { recursive: true })
    fs.mkdirSync(outside, { recursive: true })
    try {
      await fn({ base, repo, home, admin, outside })
    } finally {
      fs.rmSync(base, { recursive: true, force: true })
    }
  }
}

describe("CS-05 (#14874) & #14870 — Static Skill Tool Description, Resource Reader & Deferred `skill_list`", () => {
  it(
    "keeps `createSkillTool` and `createSkillListTool` descriptions 100% static and byte-identical across 0, 1, and 50 skills and toggle states",
    withTempDirs(async ({ repo, home }) => {
      const emptyTool = createSkillTool([])

      writeFile(
        path.join(repo, ".agents", "skills", "single-skill", "SKILL.md"),
        "---\nname: single-skill\ndescription: Single helper\n---\nSingle body.\n"
      )
      const oneSkill = discoverSkills(repo, {
        homeDir: home,
        adminSkillsDir: null,
        includeBundled: false
      })
      expect(oneSkill).toHaveLength(1)
      const oneTool = createSkillTool(oneSkill)

      for (let i = 1; i <= 50; i += 1) {
        const slug = `bulk-skill-${String(i).padStart(2, "0")}`
        writeFile(
          path.join(repo, ".agents", "skills", slug, "SKILL.md"),
          `---\nname: ${slug}\ndescription: Bulk skill #${i}\n---\nInstructions ${i}.\n`
        )
      }
      const fiftyPlusSkills = discoverSkills(repo, {
        homeDir: home,
        adminSkillsDir: null,
        includeBundled: false
      })
      expect(fiftyPlusSkills.length).toBeGreaterThanOrEqual(50)
      const fiftyTool = createSkillTool(fiftyPlusSkills)

      expect(emptyTool.description).toBe(STATIC_SKILL_TOOL_DESCRIPTION)
      expect(oneTool.description).toBe(STATIC_SKILL_TOOL_DESCRIPTION)
      expect(fiftyTool.description).toBe(STATIC_SKILL_TOOL_DESCRIPTION)
      expect(emptyTool.skillListTool.description).toBe(STATIC_SKILL_LIST_TOOL_DESCRIPTION)
      expect(fiftyTool.skillListTool.description).toBe(STATIC_SKILL_LIST_TOOL_DESCRIPTION)
      expect(JSON.stringify(emptyTool.parameters)).toBe(JSON.stringify(fiftyTool.parameters))

      // Verify disabled skill reporting (`enabled: false`) and `disable-model-invocation: true`
      const withDisabled = discoverSkills(repo, {
        homeDir: home,
        adminSkillsDir: null,
        includeBundled: false,
        includeDisabled: true,
        settings: {
          rules: [{ name: "single-skill", enabled: false }]
        }
      })
      const toolWithDisabled = createSkillTool(withDisabled)
      expect(toolWithDisabled.description).toBe(STATIC_SKILL_TOOL_DESCRIPTION)

      const ctx = { cwd: repo, sessionId: "cs05-static", agentId: "main" }
      const disabledRes = await Effect.runPromise(
        toolWithDisabled.executeRaw(JSON.stringify({ name: "single-skill" }), ctx)
      )
      expect(disabledRes.ok).toBe(false)
      expect(disabledRes.preview).toBe("skill disabled")
      expect(disabledRes.content).toContain("Skill 'single-skill' is disabled in settings")

      const missingRes = await Effect.runPromise(
        toolWithDisabled.executeRaw(JSON.stringify({ name: "does-not-exist" }), ctx)
      )
      expect(missingRes.ok).toBe(false)
      expect(missingRes.preview).toBe("skill not found")
      expect(missingRes.content).toContain("bulk-skill-01")
      expect(missingRes.content).not.toContain("single-skill (")
    })
  )

  it(
    "returns primary SKILL.md with `<skill_resources>` manifest, preserves `skill({ name, args })` + `context: fork`, and reads resources across workspace, global, and bundled skills",
    withTempDirs(async ({ repo, home }) => {
      // 1. Workspace skill with references/, scripts/, assets/, plus >64 files truncation check on separate skill
      const wsSkillDir = path.join(repo, ".agents", "skills", "db-playbook")
      writeFile(
        path.join(wsSkillDir, "SKILL.md"),
        [
          "---",
          "name: db-playbook",
          "description: PostgreSQL indexing and lock playbook",
          "---",
          "# DB Playbook",
          "Consult `references/locks.md` and `scripts/check-idx.sh`."
        ].join("\n")
      )
      writeFile(
        path.join(wsSkillDir, "references", "locks.md"),
        "# Lock Table Guide\nUse `CREATE INDEX CONCURRENTLY`.\n"
      )
      writeFile(
        path.join(wsSkillDir, "scripts", "check-idx.sh"),
        "#!/usr/bin/env bash\npsql -c 'SELECT 1'\n"
      )
      writeFile(path.join(wsSkillDir, "assets", "badge.svg"), "<svg><circle r=\"4\"/></svg>\n")

      // 2. Global skill (`~/.agents/skills`) outside workspace `repo` (must work without workspace external read approval!)
      const globalSkillDir = path.join(home, ".agents", "skills", "org-release")
      writeFile(
        path.join(globalSkillDir, "SKILL.md"),
        "---\nname: org-release\ndescription: Global release runbook\n---\nSee `references/tag-policy.md`.\n"
      )
      writeFile(
        path.join(globalSkillDir, "references", "tag-policy.md"),
        "# Tag Policy\nAlways sign release tags with annotated commits.\n"
      )

      // 3. Forked skill (`context: fork`) WITH a supporting reference file
      const forkSkillDir = path.join(repo, ".agents", "skills", "fork-auditor")
      writeFile(
        path.join(forkSkillDir, "SKILL.md"),
        [
          "---",
          "name: fork-auditor",
          "description: Isolated audit runner",
          "context: fork",
          "---",
          "Audit target: $ARGUMENTS"
        ].join("\n")
      )
      writeFile(
        path.join(forkSkillDir, "references", "cwe-top10.md"),
        "# CWE Checklist\nCheck path traversal and SSRF.\n"
      )

      const skills = discoverSkills(repo, {
        homeDir: home,
        adminSkillsDir: null,
        includeBundled: true
      })

      let forkCalls = 0
      let capturedForkArgs = ""
      let capturedExpanded = ""
      const invokedLog: Array<string> = []

      const skillTool = createSkillTool(skills, {
        onSkillInvoked: (s) => invokedLog.push(s.name),
        executeForkedSkill: (input) =>
          Effect.sync(() => {
            forkCalls += 1
            capturedForkArgs = input.args
            capturedExpanded = input.expandedPrompt
            return {
              ok: true,
              preview: "forked ok",
              content: `FORKED_RESULT:${input.skill.name}:${input.args}`
            }
          })
      })

      const ctx = {
        cwd: repo,
        sessionId: "cs05-read",
        agentId: "main",
        confineWorkspace: true
      }

      // Primary SKILL.md read on workspace skill includes `<skill_resources>` manifest
      const primaryWs = await Effect.runPromise(
        skillTool.executeRaw(JSON.stringify({ name: "db-playbook" }), ctx)
      )
      expect(primaryWs.ok).toBe(true)
      expect(primaryWs.content).toContain('<skill name="db-playbook"')
      expect(primaryWs.content).toContain(`skill_root="${fs.realpathSync(wsSkillDir)}"`)
      expect(primaryWs.content).toContain("# DB Playbook")
      expect(primaryWs.content).toContain('<skill_resources count="3"')
      expect(primaryWs.content).toContain("- assets/badge.svg")
      expect(primaryWs.content).toContain("- references/locks.md")
      expect(primaryWs.content).toContain("- scripts/check-idx.sh")
      expect(invokedLog).toEqual(["db-playbook"])

      // Supporting resource read on workspace skill
      const wsRef = await Effect.runPromise(
        skillTool.executeRaw(
          JSON.stringify({ name: "db-playbook", resource: "references/locks.md" }),
          ctx
        )
      )
      expect(wsRef.ok).toBe(true)
      expect(wsRef.content).toContain('<skill_resource skill="db-playbook" resource="references/locks.md"')
      expect(wsRef.content).toContain("CREATE INDEX CONCURRENTLY")

      // Supporting resource read on global `~/.agents/skills` skill even with `confineWorkspace: true`
      const globalRef = await Effect.runPromise(
        skillTool.executeRaw(
          JSON.stringify({ name: "org-release", resource: "references/tag-policy.md" }),
          ctx
        )
      )
      expect(globalRef.ok).toBe(true)
      expect(globalRef.content).toContain(
        `skill_root="${fs.realpathSync(globalSkillDir)}"`
      )
      expect(globalRef.content).toContain("Always sign release tags with annotated commits.")

      // Supporting resource read on bundled `skill-creator` meta-skill
      const bundledPrimary = await Effect.runPromise(
        skillTool.executeRaw(JSON.stringify({ name: "skill-creator" }), ctx)
      )
      expect(bundledPrimary.ok).toBe(true)
      expect(bundledPrimary.content).toContain('skill_root="<bundled>:skill-creator"')
      expect(bundledPrimary.content).toContain("references/openai-yaml-schema.md")

      const bundledRef = await Effect.runPromise(
        skillTool.executeRaw(
          JSON.stringify({
            name: "skill-creator",
            resource: "references/openai-yaml-schema.md"
          }),
          ctx
        )
      )
      expect(bundledRef.ok).toBe(true)
      expect(bundledRef.content).toContain(
        '<skill_resource skill="skill-creator" resource="references/openai-yaml-schema.md" skill_root="<bundled>:skill-creator"'
      )
      expect(bundledRef.content).toContain("allow_implicit_invocation")

      // Reading a static `resource` on a `context: fork` skill does NOT launch a forked subagent!
      expect(skillTool.isReadOnly({ name: "fork-auditor" })).toBe(false)
      expect(
        skillTool.isReadOnly({ name: "fork-auditor", resource: "references/cwe-top10.md" })
      ).toBe(true)

      const forkStaticResource = await Effect.runPromise(
        skillTool.executeRaw(
          JSON.stringify({ name: "fork-auditor", resource: "references/cwe-top10.md" }),
          ctx
        )
      )
      expect(forkStaticResource.ok).toBe(true)
      expect(forkStaticResource.content).toContain("Check path traversal and SSRF.")
      expect(forkCalls).toBe(0)

      // Primary `skill({ name: "fork-auditor", args: "src/auth" })` DOES launch forked subagent!
      const forkPrimary = await Effect.runPromise(
        skillTool.executeRaw(
          JSON.stringify({ name: "fork-auditor", args: "src/auth" }),
          ctx
        )
      )
      expect(forkPrimary.ok).toBe(true)
      expect(forkCalls).toBe(1)
      expect(capturedForkArgs).toBe("src/auth")
      expect(capturedExpanded).toContain("Audit target: src/auth")
      expect(forkPrimary.content).toBe("FORKED_RESULT:fork-auditor:src/auth")

      // Verify manifest truncation cap when > MAX_MANIFEST_ENTRIES files exist
      const manyFilesDir = path.join(repo, ".agents", "skills", "many-refs")
      writeFile(
        path.join(manyFilesDir, "SKILL.md"),
        "---\nname: many-refs\ndescription: Many refs\n---\nBody\n"
      )
      for (let idx = 1; idx <= MAX_MANIFEST_ENTRIES + 6; idx += 1) {
        writeFile(
          path.join(manyFilesDir, "references", `doc-${String(idx).padStart(3, "0")}.md`),
          `# Doc ${idx}\n`
        )
      }
      const manySkill = discoverSkills(repo, {
        homeDir: home,
        adminSkillsDir: null,
        includeBundled: false
      }).find((s) => s.name === "many-refs")!
      const manifest = listSkillSupportingResources(manySkill)
      expect(manifest.entries).toHaveLength(MAX_MANIFEST_ENTRIES)
      expect(manifest.totalCount).toBe(MAX_MANIFEST_ENTRIES + 6)
      expect(manifest.truncatedCount).toBe(6)
    })
  )

  it(
    "enforces strict containment security rejecting traversal, absolute paths, URL schemes, NUL bytes, and escaping symlinks",
    withTempDirs(async ({ repo, home, outside }) => {
      const outsideSecret = path.join(outside, "outside.txt")
      writeFile(outsideSecret, "TOP_SECRET_TOKEN=never-read-me\n")
      const outsideSubdir = path.join(outside, "ext-dir")
      writeFile(path.join(outsideSubdir, "nested.md"), "EXTERNAL_DIR_SECRET\n")

      const skillDir = path.join(repo, ".agents", "skills", "guarded-skill")
      writeFile(
        path.join(skillDir, "SKILL.md"),
        "---\nname: guarded-skill\ndescription: Guarded skill\n---\nSafe body.\n"
      )
      writeFile(path.join(skillDir, "references", "legit.md"), "Legit reference.\n")

      // Create escaping file symlink, broken escaping symlink, and escaping directory symlink
      fs.symlinkSync(outsideSecret, path.join(skillDir, "references", "escape.md"))
      fs.symlinkSync(
        path.join(outside, "missing-outside.txt"),
        path.join(skillDir, "references", "broken-escape.md")
      )
      fs.symlinkSync(outsideSubdir, path.join(skillDir, "references", "escaped-dir"))

      const skill = discoverSkills(repo, {
        homeDir: home,
        adminSkillsDir: null,
        includeBundled: false
      }).find((s) => s.name === "guarded-skill")!
      expect(skill).toBeDefined()

      // Manifest scan skips escaping symlinks completely!
      const manifest = listSkillSupportingResources(skill)
      expect(manifest.entries).toEqual(["references/legit.md"])

      // Direct `readSkillResource` security checks
      const traversalCases: ReadonlyArray<readonly [string, string]> = [
        ["", "invalid_resource_path"],
        ["   ", "invalid_resource_path"],
        ["../secret", "path_traversal"],
        ["/etc/hosts", "path_traversal"],
        ["C:\\Windows\\win.ini", "path_traversal"],
        ["references\\legit.md", "path_traversal"],
        ["https://evil.example/leak.md", "path_traversal"],
        ["file:///etc/hosts", "path_traversal"],
        ["references/../../outside.txt", "path_traversal"],
        ["references/%2e%2e/outside.txt", "path_traversal"],
        ["references/legit.md\0.txt", "path_traversal"],
        ["SKILL.md", "unsupported_resource_dir"],
        ["agents/openai.yaml", "unsupported_resource_dir"],
        ["references/escape.md", "symlink_escape"],
        ["references/broken-escape.md", "symlink_escape"],
        ["references/escaped-dir/nested.md", "symlink_escape"]
      ]

      const tool = createSkillTool([skill])
      const ctx = { cwd: repo, sessionId: "cs05-sec", agentId: "main" }

      for (const [badPath, expectedCode] of traversalCases) {
        const direct = readSkillResource(skill, badPath)
        expect(direct.ok, `expected '${badPath}' to fail`).toBe(false)
        if (!direct.ok) {
          expect(direct.code, `unexpected error code for '${badPath}'`).toBe(expectedCode)
        }

        const viaTool = await Effect.runPromise(
          tool.executeRaw(
            JSON.stringify({ name: "guarded-skill", resource: badPath }),
            ctx
          )
        )
        expect(viaTool.ok, `expected tool call for '${badPath}' to fail`).toBe(false)
        expect(viaTool.content).toContain(`[${expectedCode}]`)
        expect(viaTool.content).not.toContain("TOP_SECRET_TOKEN")
        expect(viaTool.content).not.toContain("EXTERNAL_DIR_SECRET")
      }
    })
  )

  it(
    "supports lossless multi-page cursor pagination on oversized SKILL.md and references/big.md plus binary asset metadata guard",
    withTempDirs(async ({ repo, home }) => {
      const skillDir = path.join(repo, ".agents", "skills", "mega-manual")

      // Build > 300 KiB SKILL.md and > 320 KiB references/big.md containing multi-byte UTF-8
      // characters (`—`, `…`, `🚀`, `日本語`) to exercise default 128 KiB pages AND UTF-8 boundaries!
      const header = [
        "---",
        "name: mega-manual",
        "description: Oversized multi-page specification manual",
        "---",
        "# Mega Specification Manual",
        ""
      ].join("\n")
      const skillMdLines: Array<string> = [header]
      for (let i = 1; i <= 3_400; i += 1) {
        skillMdLines.push(
          `Section ${String(i).padStart(4, "0")} — UTF-8 check (🚀 · 日本語 · Δ): deterministic invariant line #${i} with padding text to exceed two 128 KiB pages.`
        )
      }
      const expectedFullSkillMd = `${skillMdLines.join("\n")}\n`
      expect(Buffer.byteLength(expectedFullSkillMd, "utf8")).toBeGreaterThan(
        DEFAULT_SKILL_PAGE_MAX_BYTES * 2 + 10_000
      )
      writeFile(path.join(skillDir, "SKILL.md"), expectedFullSkillMd)

      const bigRefLines: Array<string> = ["# Oversized Reference Manual"]
      for (let i = 1; i <= 3_600; i += 1) {
        bigRefLines.push(
          `RefRow ${String(i).padStart(4, "0")} | opcode=0x${i.toString(16)} | note=αβγδεζηθ — multi-byte boundary safety verification row.`
        )
      }
      const expectedFullBigRef = `${bigRefLines.join("\n")}\n`
      expect(Buffer.byteLength(expectedFullBigRef, "utf8")).toBeGreaterThan(
        DEFAULT_SKILL_PAGE_MAX_BYTES * 2 + 10_000
      )
      writeFile(path.join(skillDir, "references", "big.md"), expectedFullBigRef)

      // Binary PNG asset with PNG magic header + NUL bytes + arbitrary binary payload
      const pngBytes = Buffer.concat([
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        Buffer.from([0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52, 0x00, 0xff, 0xfe, 0xfd])
      ])
      writeFile(path.join(skillDir, "assets", "logo.png"), pngBytes)

      // Unknown-extension binary file detected via NUL byte
      const rawBinBytes = Buffer.from([0x4f, 0x41, 0x00, 0x01, 0x02, 0xff])
      writeFile(path.join(skillDir, "assets", "weights.custom"), rawBinBytes)

      const skill = discoverSkills(repo, {
        homeDir: home,
        adminSkillsDir: null,
        includeBundled: false
      }).find((s) => s.name === "mega-manual")!
      expect(skill).toBeDefined()

      const tool = createSkillTool([skill])
      const ctx = { cwd: repo, sessionId: "cs05-page", agentId: "main" }

      // 1. Multi-page cursor pagination over oversized `SKILL.md` via `skill` tool -> exact reconstruction!
      const reconstructedSkillPages: Array<string> = []
      let skillCursor: string | undefined
      let skillPageCount = 0
      while (true) {
        skillPageCount += 1
        expect(skillPageCount).toBeLessThanOrEqual(10)
        const out = await Effect.runPromise(
          tool.executeRaw(
            JSON.stringify({
              name: "mega-manual",
              ...(skillCursor !== undefined ? { cursor: skillCursor } : {})
            }),
            ctx
          )
        )
        expect(out.ok).toBe(true)
        const extracted = extractSkillEnvelopePageContent(out.content)
        expect(extracted).toBeDefined()
        expect(extracted!.pageByteLength).toBeLessThanOrEqual(DEFAULT_SKILL_PAGE_MAX_BYTES)
        reconstructedSkillPages.push(extracted!.content)
        if (!extracted!.hasMore) {
          expect(extracted!.nextCursor).toBeUndefined()
          break
        }
        expect(extracted!.nextCursor).toMatch(/^offset:\d+$/)
        skillCursor = extracted!.nextCursor
      }
      expect(skillPageCount).toBeGreaterThanOrEqual(3)
      expect(reconstructedSkillPages.join("")).toBe(expectedFullSkillMd)

      // 2. Multi-page cursor pagination over oversized `references/big.md` via `skill` tool -> exact reconstruction!
      const reconstructedRefPages: Array<string> = []
      let refCursor: string | undefined
      let refPageCount = 0
      while (true) {
        refPageCount += 1
        expect(refPageCount).toBeLessThanOrEqual(10)
        const out = await Effect.runPromise(
          tool.executeRaw(
            JSON.stringify({
              name: "mega-manual",
              resource: "references/big.md",
              ...(refCursor !== undefined ? { cursor: refCursor } : {})
            }),
            ctx
          )
        )
        expect(out.ok).toBe(true)
        const extracted = extractSkillEnvelopePageContent(out.content)
        expect(extracted).toBeDefined()
        expect(extracted!.pageByteLength).toBeLessThanOrEqual(DEFAULT_SKILL_PAGE_MAX_BYTES)
        reconstructedRefPages.push(extracted!.content)
        if (!extracted!.hasMore) {
          expect(extracted!.nextCursor).toBeUndefined()
          break
        }
        refCursor = extracted!.nextCursor
      }
      expect(refPageCount).toBeGreaterThanOrEqual(3)
      expect(reconstructedRefPages.join("")).toBe(expectedFullBigRef)

      // 3. Tight single-line multi-byte emoji string (no newlines) never tears 4-byte UTF-8 sequences
      const denseEmoji = "🚀🔥✨日本語".repeat(60)
      const emojiChunks: Array<string> = []
      let emojiCursor: string | undefined
      while (true) {
        const page = paginateSkillText(denseEmoji, { cursor: emojiCursor, maxBytes: 47 })
        expect(page.ok).toBe(true)
        if (!page.ok) break
        expect(page.content).not.toContain("\ufffd")
        emojiChunks.push(page.content)
        if (!page.hasMore) break
        emojiCursor = page.nextCursor
      }
      expect(emojiChunks.length).toBeGreaterThan(5)
      expect(emojiChunks.join("")).toBe(denseEmoji)

      // Reject malformed or mid-codepoint cursors cleanly
      const badCursor = readPaginatedSkillMarkdown(skill, { cursor: "offset:not-a-number" })
      expect(badCursor.ok).toBe(false)
      if (!badCursor.ok) expect(badCursor.code).toBe("invalid_cursor")

      const midUtf8Page = paginateSkillText("🚀hello", { cursor: "offset:2" })
      expect(midUtf8Page.ok).toBe(false)
      if (!midUtf8Page.ok) expect(midUtf8Page.code).toBe("invalid_cursor")

      // 4. Binary asset detection on `assets/logo.png` & `assets/weights.custom`
      const directPng = readSkillResource(skill, "assets/logo.png")
      expect(directPng).toEqual({
        ok: true,
        isBinary: true,
        resourcePath: "assets/logo.png",
        skillRoot: fs.realpathSync(skillDir),
        byteLength: pngBytes.byteLength,
        mimeHint: "image/png",
        hasMore: false
      })

      const toolPng = await Effect.runPromise(
        tool.executeRaw(
          JSON.stringify({ name: "mega-manual", resource: "assets/logo.png" }),
          ctx
        )
      )
      expect(toolPng.ok).toBe(true)
      expect(toolPng.content).toContain('is_binary="true"')
      expect(toolPng.content).toContain('mime_hint="image/png"')
      expect(toolPng.content).toContain(`byte_length="${pngBytes.byteLength}"`)
      expect(toolPng.content).not.toContain("\u0000")
      expect(toolPng.content).not.toContain("\ufffd")

      const directRawBin = readSkillResource(skill, "assets/weights.custom")
      expect(directRawBin.ok && directRawBin.isBinary).toBe(true)
      if (directRawBin.ok && directRawBin.isBinary) {
        expect(directRawBin.mimeHint).toBe("application/octet-stream")
        expect(directRawBin.byteLength).toBe(rawBinBytes.byteLength)
      }
    })
  )

  it(
    "paginates & filters `skill_list` across >25 skills (`scope`, `query`, `cursor`) and exposes `skill_list` via deferred `get_dynamic_tools` / `call_dynamic_tool` with zero wire-tool bloat",
    withTempDirs(async ({ repo, home, admin }) => {
      // Populate 28 workspace skills + 2 global skills + 1 admin skill + 1 plugin skill + 1 disabled + 1 manual-only
      for (let i = 1; i <= 28; i += 1) {
        const slug = `ws-skill-${String(i).padStart(2, "0")}`
        const dir = path.join(repo, ".agents", "skills", slug)
        writeFile(
          path.join(dir, "SKILL.md"),
          `---\nname: ${slug}\ndescription: Workspace helper #${i}\n${i === 5 ? "context: fork\n" : ""}---\nBody ${i}.\n`
        )
        if (i === 3) {
          writeFile(path.join(dir, "references", "guide.md"), "# Guide\n")
        }
      }

      const globalSidecarDir = path.join(home, ".agents", "skills", "k8s-rollout")
      writeFile(
        path.join(globalSidecarDir, "SKILL.md"),
        "---\nname: k8s-rollout\ndescription: Canary deployment workflow\n---\nRollout steps.\n"
      )
      writeFile(
        path.join(globalSidecarDir, "agents", "openai.yaml"),
        [
          "interface:",
          '  display_name: "Kubernetes Rollout"',
          '  short_description: "Zero-downtime pod rollout checks"'
        ].join("\n")
      )

      writeFile(
        path.join(admin, "compliance-gate", "SKILL.md"),
        "---\nname: compliance-gate\ndescription: Enterprise SOC2 audit checks\n---\nCompliance.\n"
      )
      writeFile(
        path.join(repo, ".agents", "skills", "manual-secret", "SKILL.md"),
        "---\nname: manual-secret\ndescription: Manual only\ndisable-model-invocation: true\n---\nManual.\n"
      )

      const discovered = discoverSkills(repo, {
        homeDir: home,
        adminSkillsDir: admin,
        includeBundled: true,
        includeDisabled: true,
        settings: {
          rules: [{ name: "ws-skill-28", enabled: false }]
        }
      })

      const pluginEntry: DiscoveredSkillEntry = {
        name: "plugin-sentry",
        description: "Sentry crash triage plugin skill",
        skillPath: path.join(home, "plugins", "sentry", "SKILL.md"),
        scope: "global",
        source: "plugin",
        sourceDir: path.join(home, "plugins"),
        pluginId: "sentry"
      }
      writeFile(pluginEntry.skillPath, "---\nname: plugin-sentry\ndescription: Sentry\n---\nBody\n")

      const fullPool: ReadonlyArray<DiscoveredSkillEntry> = [...discovered, pluginEntry]
      const listTool = createSkillListTool(fullPool)
      const ctx = { cwd: repo, sessionId: "cs05-list", agentId: "main" }

      // 1. Cursor pagination across all eligible skills (> 30 total) with default limit 20
      const collected: Array<string> = []
      let cursor: string | undefined
      let pages = 0
      while (true) {
        pages += 1
        const res = await Effect.runPromise(
          listTool.executeRaw(JSON.stringify(cursor ? { cursor } : {}), ctx)
        )
        expect(res.ok).toBe(true)
        const parsed = JSON.parse(res.content) as SkillListResponse
        if (pages === 1) {
          expect(parsed.count).toBe(20)
          expect(parsed.hasMore).toBe(true)
        }
        for (const item of parsed.skills) {
          collected.push(item.name)
        }
        if (!parsed.hasMore) {
          expect(parsed.nextCursor).toBeUndefined()
          break
        }
        cursor = parsed.nextCursor
      }
      expect(pages).toBe(2)
      // Disabled `ws-skill-28` and `manual-secret` (`disable-model-invocation: true`) are excluded!
      expect(collected).not.toContain("ws-skill-28")
      expect(collected).not.toContain("manual-secret")
      expect(new Set(collected).size).toBe(collected.length)
      expect(collected.length).toBe(27 + 1 + 1 + 1 + 7) // 27 active ws + 1 global + 1 admin + 1 plugin + 7 bundled = 37

      // 2. Scope filters (`workspace`, `global`, `admin`, `plugin`, `bundled`)
      for (const [scope, expectedName, expectedMinCount] of [
        ["workspace", "ws-skill-01", 20],
        ["global", "k8s-rollout", 1],
        ["admin", "compliance-gate", 1],
        ["plugin", "plugin-sentry", 1],
        ["bundled", "skill-creator", 7]
      ] as const) {
        const res = await Effect.runPromise(
          listTool.executeRaw(JSON.stringify({ scope, limit: 50 }), ctx)
        )
        expect(res.ok).toBe(true)
        const parsed = JSON.parse(res.content) as SkillListResponse
        expect(parsed.skills.length).toBeGreaterThanOrEqual(expectedMinCount)
        expect(parsed.skills.every((s) => s.source === scope)).toBe(true)
        expect(parsed.skills.some((s) => s.name === expectedName)).toBe(true)
      }

      // 3. Case-insensitive `query` matching across displayName, shortDescription, description, and name + `hasResources`/`context`
      const byDisplayName = JSON.parse(
        (
          await Effect.runPromise(
            listTool.executeRaw(JSON.stringify({ query: "KUBERNETES ROLLOUT" }), ctx)
          )
        ).content
      ) as SkillListResponse
      expect(byDisplayName.skills.map((s) => s.name)).toEqual(["k8s-rollout"])

      const byShortDesc = JSON.parse(
        (
          await Effect.runPromise(
            listTool.executeRaw(JSON.stringify({ query: "zero-downtime pod" }), ctx)
          )
        ).content
      ) as SkillListResponse
      expect(byShortDesc.skills.map((s) => s.name)).toEqual(["k8s-rollout"])

      const ws3 = JSON.parse(
        (
          await Effect.runPromise(
            listTool.executeRaw(JSON.stringify({ query: "ws-skill-03" }), ctx)
          )
        ).content
      ) as SkillListResponse
      expect(ws3.skills[0]?.hasResources).toBe(true)

      const ws5 = JSON.parse(
        (
          await Effect.runPromise(
            listTool.executeRaw(JSON.stringify({ query: "ws-skill-05" }), ctx)
          )
        ).content
      ) as SkillListResponse
      expect(ws5.skills[0]?.context).toBe("fork")
      expect(ws5.skills[0]?.hasResources).toBe(false)

      // 4. End-to-end deferred exposure in `ChatSession` (`toolSurfaceMode: "lean"`)
      expect(DEFERRED_BUILTIN_TOOL_NAMES).toContain(SKILL_LIST_TOOL_NAME)

      const session = new ChatSession(
        mockLocalEndpoint,
        undefined,
        [],
        "local",
        undefined,
        createDefaultWorkspaceTools(),
        repo,
        undefined,
        {
          homeDir: home,
          toolSurfaceMode: "lean",
          decisionSettings: { enabled: false },
          loadSettingsPermissions: false,
          loadSettingsHooks: false,
          watchSkills: false
        }
      )

      try {
        let capturedWireToolNames: ReadonlyArray<string> = []
        let step = 0
        const fetchImpl: typeof fetch = async (_url, init) => {
          const body = JSON.parse(String(init?.body ?? "{}")) as {
            readonly tools?: ReadonlyArray<{ readonly function?: { readonly name?: string } }>
          }
          step += 1
          if (step === 1) {
            capturedWireToolNames = (body.tools ?? [])
              .map((t) => t.function?.name)
              .filter((n): n is string => typeof n === "string")
            return makeSseResponse([
              JSON.stringify({
                choices: [
                  {
                    delta: {
                      tool_calls: [
                        {
                          index: 0,
                          id: "c_discover_skill_list",
                          function: {
                            name: GET_DYNAMIC_TOOLS_NAME,
                            arguments: JSON.stringify({ query: "select:skill,skill_list" })
                          }
                        }
                      ]
                    }
                  }
                ]
              })
            ])
          }
          if (step === 2) {
            return makeSseResponse([
              JSON.stringify({
                choices: [
                  {
                    delta: {
                      tool_calls: [
                        {
                          index: 0,
                          id: "c_call_skill_list",
                          function: {
                            name: CALL_DYNAMIC_TOOL_NAME,
                            arguments: JSON.stringify({
                              name: SKILL_LIST_TOOL_NAME,
                              arguments: { scope: "bundled" }
                            })
                          }
                        }
                      ]
                    }
                  }
                ]
              })
            ])
          }
          return makeSseResponse([
            JSON.stringify({ choices: [{ delta: { content: "Listed bundled skills." } }] })
          ])
        }

        await Effect.runPromise(
          Stream.runDrain(session.streamTurn("Show bundled skills", { fetchImpl }))
        )

        // Zero static tool-schema overhead: `skill` and `skill_list` are deferred, NOT in `wireTools`!
        expect(capturedWireToolNames).not.toContain("skill")
        expect(capturedWireToolNames).not.toContain(SKILL_LIST_TOOL_NAME)
        expect(capturedWireToolNames).toContain(GET_DYNAMIC_TOOLS_NAME)
        expect(capturedWireToolNames).toContain(CALL_DYNAMIC_TOOL_NAME)
        expect(session.getResolvedSystemPrompt()).toContain("- skill_list:")

        const toolMessages = session.getHistory().filter((m) => m.role === "tool")
        expect(toolMessages).toHaveLength(2)
        expect(toolMessages[0]?.content).toContain('"name": "skill_list"')
        const listResult = JSON.parse(toolMessages[1]!.content) as SkillListResponse
        expect(listResult.scope).toBe("bundled")
        expect(listResult.skills.some((s) => s.name === "skill-creator")).toBe(true)
        expect(
          listResult.skills.find((s) => s.name === "skill-creator")?.hasResources
        ).toBe(true)
      } finally {
        session.close()
      }
    })
  )

  it("contains zero forbidden `local-psionic` bundle strings in new skill modules", () => {
    const resourceReaderSrc = fs
      .readFileSync(path.resolve(__dirname, "../src/skills/resourceReader.ts"), "utf8")
      .toLowerCase()
    const toolSurfaceSrc = fs
      .readFileSync(path.resolve(__dirname, "../src/skills/toolSurface.ts"), "utf8")
      .toLowerCase()

    for (const forbidden of FORBIDDEN_BUNDLE_STRINGS) {
      const needle = forbidden.toLowerCase()
      expect(resourceReaderSrc).not.toContain(needle)
      expect(toolSurfaceSrc).not.toContain(needle)
    }
  })
})
