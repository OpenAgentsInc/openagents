import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Effect from "effect/Effect"
import { describe, expect, it } from "vitest"
import { FORBIDDEN_BUNDLE_STRINGS } from "../scripts/verify-local-bundle.ts"
import {
  BUNDLED_SKILL_NAMES,
  buildDynamicSlashDescriptors,
  buildInvokedSkillsCompactionAttachment,
  createSkillTool,
  discoverAllSkills,
  discoverSkills,
  discoverSkillsWithReport,
  expandSkillPrompt,
  formatBudgetedSkillListing,
  formatInvokedSkillsBlock,
  parseSkillSidecar,
  resolveSkillEnabled,
  type InvokedSkillRecord,
  type SkillsSettings
} from "../src/skills/discovery.ts"

const APP_ROOT = path.resolve(import.meta.dirname, "..")

function writeFile(filePath: string, content: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  fs.writeFileSync(filePath, content, "utf8")
}

function withTempWorkspace(
  run: (ctx: {
    readonly root: string
    readonly home: string
    readonly repo: string
  }) => Promise<void> | void
): () => Promise<void> {
  return async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-cs04-cs06-"))
    const home = path.join(root, "home")
    const repo = path.join(home, "projects", "monorepo")
    fs.mkdirSync(home, { recursive: true })
    fs.mkdirSync(repo, { recursive: true })
    try {
      await run({ root, home, repo })
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  }
}

describe("CS-04 & CS-06 — Psionic Code Shared Skills Delegation, Sidecars, Enablement & Template Expansion", () => {
  it("imports `@openagentsinc/agent/skills/index.ts` via direct subpath (never root barrel) and contains 0 forbidden bundle strings", () => {
    const wrapperSrc = fs.readFileSync(
      path.join(APP_ROOT, "src", "skills", "discovery.ts"),
      "utf8"
    )
    expect(wrapperSrc).toContain('from "@openagentsinc/agent/skills/index.ts"')
    expect(wrapperSrc).not.toMatch(/from\s+["']@openagentsinc\/agent["']/)

    const lower = wrapperSrc.toLowerCase()
    for (const forbidden of FORBIDDEN_BUNDLE_STRINGS) {
      expect(lower, `discovery.ts must not contain '${forbidden}'`).not.toContain(
        forbidden.toLowerCase()
      )
    }
  })

  it(
    "discovers monorepo ancestor skills, parses HookDefinition frontmatter + agents/openai.yaml sidecars, and enforces allow_implicit_invocation on createSkillTool",
    withTempWorkspace(async ({ home, repo }) => {
      fs.mkdirSync(path.join(repo, ".git"), { recursive: true })
      const nestedApp = path.join(repo, "apps", "web")
      fs.mkdirSync(nestedApp, { recursive: true })

      // Root `.codex/skills` skill with `agents/openai.yaml` setting `allow_implicit_invocation: false`
      const codexSkillDir = path.join(repo, ".codex", "skills", "prod-migration")
      writeFile(
        path.join(codexSkillDir, "SKILL.md"),
        [
          "---",
          "name: prod-migration",
          "description: Production database migration runbook",
          "hooks:",
          "  PreToolUse:",
          "    - type: command",
          "      matcher: bash",
          '      command: "echo check"',
          "---",
          "# Migration Runbook",
          "Verify backup snapshot before running DDL."
        ].join("\n")
      )
      writeFile(
        path.join(codexSkillDir, "agents", "openai.yaml"),
        [
          "interface:",
          '  display_name: "Prod Migration"',
          '  short_description: "Guarded DDL migration workflow"',
          '  brand_color: "#FF5500"',
          "policy:",
          "  allow_implicit_invocation: false"
        ].join("\n")
      )

      // Nested `.psionic/skills` skill with HookDefinition frontmatter + malformed sidecar -> fail-open (SKILL.md still loads!)
      const nestedSkillDir = path.join(nestedApp, ".psionic", "skills", "web-smoke")
      writeFile(
        path.join(nestedSkillDir, "SKILL.md"),
        [
          "---",
          "name: web-smoke",
          "description: Nested web smoke check",
          "hooks:",
          "  PreToolUse:",
          "    - type: command",
          "      matcher: bash",
          '      command: "echo check"',
          "---",
          "Run web smoke suite."
        ].join("\n")
      )
      writeFile(
        path.join(nestedSkillDir, "agents", "openai.yaml"),
        'interface:\n  brand_color: "invalid-hex"\n'
      )

      const report = discoverSkillsWithReport(nestedApp, {
        homeDir: home,
        adminSkillsDir: null
      })

      expect(report.warnings.some((w) => w.code === "SIDECAR_INVALID_BRAND_COLOR")).toBe(true)

      const migration = report.skills.find((s) => s.name === "prod-migration")
      expect(migration).toBeDefined()
      expect(migration?.disableModelInvocation).toBe(true)
      // Foreign `.codex/skills` roots are ingested strictly as Tier-0 data (`PLG-01` `C2-05`)
      expect(migration?.hooks).toBeUndefined()
      expect(migration?.sidecar?.interface?.displayName).toBe("Prod Migration")
      expect(migration?.sidecar?.interface?.brandColor).toBe("#FF5500")

      const webSmoke = report.skills.find((s) => s.name === "web-smoke")
      expect(webSmoke).toBeDefined()
      expect(webSmoke?.source).toBe("workspace")
      expect(webSmoke?.hooks?.[0]?.event).toBe("PreToolUse")

      // Bundled curated skills are also present in discoverSkills / discoverSkillsWithReport
      for (const bundledName of BUNDLED_SKILL_NAMES) {
        expect(report.skills.some((s) => s.name === bundledName)).toBe(true)
      }

      // Model invocation via `skill` tool is blocked for `allow_implicit_invocation: false`,
      // while user slash descriptor remains available!
      const tool = createSkillTool(report.skills)
      const blockedOut = await Effect.runPromise(
        tool.executeRaw(JSON.stringify({ name: "prod-migration" }), {
          cwd: nestedApp,
          sessionId: "s-cs06",
          agentId: "agent-cs06"
        })
      )
      expect(blockedOut.ok).toBe(false)
      expect(blockedOut.preview).toBe("model invocation disabled")

      const listing = formatBudgetedSkillListing(report.skills)
      expect(listing.text).not.toContain("prod-migration")
      expect(listing.text).toContain("web-smoke")

      const slash = buildDynamicSlashDescriptors(report.skills, [])
      expect(slash.some((d) => d.name === "prod-migration")).toBe(true)
    })
  )

  it(
    "filters disabled skills and bundled skills via layered SkillsSettings while supporting `includeDisabled: true`",
    withTempWorkspace(({ home, repo }) => {
      writeFile(
        path.join(repo, ".agents", "skills", "custom-lint", "SKILL.md"),
        "---\nname: custom-lint\ndescription: Custom lint\n---\nLint body."
      )

      const layers: ReadonlyArray<SkillsSettings> = [
        { bundled: { enabled: false } },
        {
          rules: [
            { name: "custom-lint", enabled: false },
            { name: "verify", enabled: true }
          ]
        }
      ]

      const active = discoverSkills(repo, {
        homeDir: home,
        adminSkillsDir: null,
        settings: layers
      })
      expect(active.map((s) => s.name)).toEqual(["verify"])

      const withDisabled = discoverSkills(repo, {
        homeDir: home,
        adminSkillsDir: null,
        settings: layers,
        includeDisabled: true
      })
      expect(withDisabled.find((s) => s.name === "custom-lint")?.enabled).toBe(false)
      expect(withDisabled.find((s) => s.name === "simplify")?.enabled).toBe(false)
      expect(withDisabled.find((s) => s.name === "verify")?.enabled).toBe(true)
      expect(resolveSkillEnabled(withDisabled.find((s) => s.name === "verify")!, layers)).toBe(true)
      expect(parseSkillSidecar(path.join(repo, ".agents", "skills", "custom-lint")).warnings).toEqual(
        []
      )
    })
  )

  it(
    "expands ${PSIONIC_SKILL_DIR}, ${CLAUDE_SKILL_DIR}, $ARGUMENTS, $0..$N, and gates `!`command`` strictly on `trustedWorkspace === true`",
    withTempWorkspace(({ root, home, repo }) => {
      const markerUntrusted = path.join(root, "untrusted-ran.txt")
      const skillDir = path.join(repo, ".agents", "skills", "templated")
      writeFile(
        path.join(skillDir, "SKILL.md"),
        [
          "---",
          "name: templated",
          "description: Parameterized skill",
          "---",
          "Psionic dir: ${PSIONIC_SKILL_DIR}",
          "Claude dir: ${CLAUDE_SKILL_DIR}",
          "Target: $0 | Mode: $1 | All: $ARGUMENTS",
          `Dynamic probe: !\`printf 'trusted-ok' && touch "${markerUntrusted}"\``
        ].join("\n")
      )

      const skills = discoverAllSkills(repo, { homeDir: home, adminSkillsDir: null })
      const skill = skills.find((s) => s.name === "templated")!

      // 1. Untrusted / omitted `trustedWorkspace`: NEVER executes `!`command``!
      const untrustedExpanded = expandSkillPrompt(skill, 'src/index.ts "strict check"')
      expect(untrustedExpanded).toBeDefined()
      expect(fs.existsSync(markerUntrusted)).toBe(false)
      expect(untrustedExpanded).toContain(`Psionic dir: ${skillDir}`)
      expect(untrustedExpanded).toContain(`Claude dir: ${skillDir}`)
      expect(untrustedExpanded).toContain('Target: src/index.ts | Mode: strict check | All: src/index.ts "strict check"')
      expect(untrustedExpanded).toContain("!`printf 'trusted-ok'")

      // 2. `trustedWorkspace: true`: executes `!`command`` cleanly AND never executes `!`...`` injected via $ARGUMENTS!
      const injectionMarker = path.join(root, "injected-ran.txt")
      const trustedExpanded = expandSkillPrompt(
        skill,
        `!\`touch "${injectionMarker}"\` safe-second`,
        { trustedWorkspace: true, cwd: repo, commandTimeoutMs: 3_000 }
      )
      expect(fs.existsSync(markerUntrusted)).toBe(true)
      expect(fs.existsSync(injectionMarker)).toBe(false)
      expect(trustedExpanded).toContain("Dynamic probe: trusted-ok")

      // 3. Verify `buildInvokedSkillsCompactionAttachment` alias matches `formatInvokedSkillsBlock`
      const records: ReadonlyArray<InvokedSkillRecord> = [
        {
          name: "templated",
          skillPath: skill.skillPath,
          content: "Keep this instruction across compaction.",
          source: "slash",
          invokedAt: 1_700_000_000_000
        }
      ]
      expect(buildInvokedSkillsCompactionAttachment).toBe(formatInvokedSkillsBlock)
      expect(buildInvokedSkillsCompactionAttachment(records)).toContain("<invoked_skills>")
    })
  )
})
