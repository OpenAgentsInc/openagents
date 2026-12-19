import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Effect from "effect/Effect"
import { describe, expect, it } from "vitest"
import { FORBIDDEN_BUNDLE_STRINGS } from "../scripts/verify-local-bundle.ts"
import {
  SKILL_CREATOR_RESOURCES,
  SKILL_CREATOR_SKILL_CONTENT,
  SKILL_CREATOR_SKILL_NAME,
  SKILL_CREATOR_SKILL_PATH,
  SKILL_INSTALLER_RESOURCES,
  SKILL_INSTALLER_SKILL_CONTENT,
  SKILL_INSTALLER_SKILL_NAME,
  SKILL_INSTALLER_SKILL_PATH,
  auditStagedSkillDirectory,
  getCuratedBundledSkillContent,
  getCuratedBundledSkillResource,
  getCuratedBundledSkillResources,
  isValidSkillSlug,
  parseGitHubSkillSpec,
  resolveSafeSkillInstallTarget,
  scanSkillMarkdownDirectives
} from "../src/skills/bundled/index.ts"
import {
  createSkillHotReloadWatcher,
  createSkillTool,
  discoverSkills,
  expandSkillPrompt,
  matchesSkillPaths,
  parseYamlFrontmatter,
  readSkillBody
} from "../src/skills/discovery.ts"
import {
  SkillsModalController,
  discoveredSkillToModalItem
} from "../src/tui/modals/skillsModal.ts"

function withTempDirs<T>(
  fn: (dirs: { readonly base: string; readonly repo: string; readonly home: string }) => Promise<T> | T
): () => Promise<void> {
  return async () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-cs08-meta-skills-"))
    const repo = path.join(base, "repo")
    const home = path.join(base, "home")
    fs.mkdirSync(repo, { recursive: true })
    fs.mkdirSync(home, { recursive: true })
    try {
      await fn({ base, repo, home })
    } finally {
      fs.rmSync(base, { recursive: true, force: true })
    }
  }
}

function writeFile(filePath: string, content: string, mode?: number): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  fs.writeFileSync(filePath, content, "utf8")
  if (mode !== undefined && process.platform !== "win32") {
    fs.chmodSync(filePath, mode)
  }
}

describe("CS-08 (#14877) — Bundled `skill-creator` & `skill-installer` Meta-Skills", () => {
  it(
    "discovers `skill-creator` and `skill-installer` with valid frontmatter, full prompt expansion, SkillsModal preview, and workspace/global override precedence",
    withTempDirs(async ({ repo, home }) => {
      const skills = discoverSkills(repo, { homeDir: home })
      const creator = skills.find((s) => s.name === SKILL_CREATOR_SKILL_NAME)
      const installer = skills.find((s) => s.name === SKILL_INSTALLER_SKILL_NAME)

      expect(creator).toBeDefined()
      expect(installer).toBeDefined()

      for (const [entry, expectedName, expectedPath] of [
        [creator!, SKILL_CREATOR_SKILL_NAME, SKILL_CREATOR_SKILL_PATH],
        [installer!, SKILL_INSTALLER_SKILL_NAME, SKILL_INSTALLER_SKILL_PATH]
      ] as const) {
        expect(entry.skillPath).toBe(expectedPath)
        expect(entry.realPath).toBe(expectedPath)
        expect(entry.source).toBe("bundled")
        expect(entry.sourceDir).toBe("<bundled>")
        expect(entry.scope).toBe("global")
        expect(entry.context).toBe("inline")
        expect(entry.userInvocable).toBe(true)
        expect(entry.whenToUse?.length).toBeGreaterThan(20)
        expect(entry.argumentHint?.length).toBeGreaterThan(5)

        const body = readSkillBody(entry)
        expect(body).toBeDefined()
        expect(body).not.toContain("…[truncated skill instructions]")

        const parsed = parseYamlFrontmatter(body!)
        expect(parsed.hasFrontmatter).toBe(true)
        expect(parsed.frontmatter["name"]).toBe(expectedName)
        expect(typeof parsed.frontmatter["description"]).toBe("string")
        expect((parsed.frontmatter["description"] as string).length).toBeGreaterThan(25)
        expect(typeof parsed.frontmatter["when_to_use"]).toBe("string")
        expect(parsed.frontmatter["user-invocable"]).toBe(true)

        const expanded = expandSkillPrompt(entry, "audit target")
        expect(expanded).toContain(`<skill name="${expectedName}" path="${expectedPath}">`)
        expect(expanded).toContain("User request: audit target")

        const modalItem = discoveredSkillToModalItem(entry)
        expect(modalItem.source).toBe("bundled")
        expect(modalItem.name).toBe(expectedName)
      }

      // Verify key domain guidance in both meta-skills
      expect(SKILL_CREATOR_SKILL_CONTENT).toContain("~/.agents/skills/<name>/")
      expect(SKILL_CREATOR_SKILL_CONTENT).toContain("<repo>/.agents/skills/<name>/")
      expect(SKILL_CREATOR_SKILL_CONTENT).toContain("agents/openai.yaml")
      expect(SKILL_CREATOR_SKILL_CONTENT).toContain("allow_implicit_invocation")
      expect(SKILL_CREATOR_SKILL_CONTENT).toContain("references/")
      expect(SKILL_INSTALLER_SKILL_CONTENT).toContain("install.sh")
      expect(SKILL_INSTALLER_SKILL_CONTENT).toContain("setup.py")
      expect(SKILL_INSTALLER_SKILL_CONTENT).toContain("postinstall")
      expect(SKILL_INSTALLER_SKILL_CONTENT).toContain("agents/openai.yaml")

      // Verify `skill` WorkspaceTool execution and `SkillsModalController` bundled tab preview
      const skillTool = createSkillTool(skills)
      const creatorOut = await Effect.runPromise(
        skillTool.executeRaw(JSON.stringify({ name: "skill-creator" }), {
          cwd: repo,
          sessionId: "sess-cs08",
          agentId: "main"
        })
      )
      expect(creatorOut.ok).toBe(true)
      expect(creatorOut.content).toContain("# Create & Validate a Skill")

      const modal = new SkillsModalController({
        discoveredSkills: skills,
        initialTab: "bundled",
        loadSkillContent: (item) => getCuratedBundledSkillContent(item.skillPath)
      })
      expect(modal.getState().skills.filter((s) => s.source === "bundled")).toHaveLength(7)

      // Verify workspace > global > bundled override precedence on the new meta-skills
      writeFile(
        path.join(home, ".agents", "skills", "skill-installer", "SKILL.md"),
        "---\nname: skill-installer\ndescription: Custom global installer policy\n---\n# Global Installer\nRequire internal mirror."
      )
      writeFile(
        path.join(repo, ".agents", "skills", "skill-creator", "SKILL.md"),
        "---\nname: skill-creator\ndescription: Custom workspace creator template\n---\n# Workspace Creator\nEnforce monorepo conventions."
      )

      const overridden = discoverSkills(repo, { homeDir: home })
      const overriddenCreator = overridden.find((s) => s.name === "skill-creator")
      const overriddenInstaller = overridden.find((s) => s.name === "skill-installer")

      expect(overriddenCreator?.source).toBe("workspace")
      expect(readSkillBody(overriddenCreator!)).toContain("Enforce monorepo conventions.")
      expect(overriddenInstaller?.source).toBe("global")
      expect(readSkillBody(overriddenInstaller!)).toContain("Require internal mirror.")
      expect(overridden.filter((s) => s.name === "skill-creator")).toHaveLength(1)
      expect(overridden.filter((s) => s.name === "skill-installer")).toHaveLength(1)
    })
  )

  it("exposes embedded `references/` resources for bundled meta-skills and strictly rejects traversal or prototype keys", () => {
    const creatorResources = getCuratedBundledSkillResources("skill-creator")
    expect(creatorResources).toBeDefined()
    expect(Object.keys(creatorResources!)).toEqual([
      "references/frontmatter-checklist.md",
      "references/openai-yaml-schema.md"
    ])
    expect(getCuratedBundledSkillResources(SKILL_CREATOR_SKILL_PATH)).toBe(creatorResources)
    expect(getCuratedBundledSkillResources("<bundled>:skill-creator")).toBe(creatorResources)

    const schemaDoc = getCuratedBundledSkillResource(
      "skill-creator",
      "references/openai-yaml-schema.md"
    )
    expect(schemaDoc).toContain("display_name")
    expect(schemaDoc).toContain("dependencies:")
    expect(
      getCuratedBundledSkillResource("skill-creator", "./references/frontmatter-checklist.md")
    ).toContain("disable-model-invocation")

    const auditDoc = getCuratedBundledSkillResource(
      "skill-installer",
      "references/security-audit-checklist.md"
    )
    expect(auditDoc).toContain("Zero-Execution Staging Rules")

    // Skills without bundled sub-resources return undefined
    expect(getCuratedBundledSkillResources("verify")).toBeUndefined()
    expect(getCuratedBundledSkillResource("verify", "references/none.md")).toBeUndefined()

    // Strict rejection of path traversal, absolute paths, Windows separators, percent-encoding, and Object.prototype keys
    for (const badPath of [
      "",
      ".",
      "..",
      "../verify/SKILL.md",
      "references/../../secret.md",
      "/etc/passwd",
      "C:\\Windows\\win.ini",
      "references\\openai-yaml-schema.md",
      "references/%2e%2e/openai-yaml-schema.md",
      "references//openai-yaml-schema.md",
      "constructor",
      "toString",
      "__proto__"
    ]) {
      expect(
        getCuratedBundledSkillResource("skill-creator", badPath),
        `expected '${badPath}' to be rejected`
      ).toBeUndefined()
    }
  })

  it("contains zero forbidden `local-psionic` bundle strings and zero live `!`command`` directives in bundled meta-skills", () => {
    const payloads = [
      SKILL_CREATOR_SKILL_CONTENT,
      ...Object.values(SKILL_CREATOR_RESOURCES),
      SKILL_INSTALLER_SKILL_CONTENT,
      ...Object.values(SKILL_INSTALLER_RESOURCES)
    ]
    const combinedLower = payloads.join("\n").toLowerCase()
    for (const forbidden of FORBIDDEN_BUNDLE_STRINGS) {
      expect(combinedLower).not.toContain(forbidden.toLowerCase())
    }

    // Documentation mentions use double-backticks (`` !`command` ``), never active single-backtick directives
    expect(scanSkillMarkdownDirectives(SKILL_CREATOR_SKILL_CONTENT)).toEqual([])
    expect(scanSkillMarkdownDirectives(SKILL_INSTALLER_SKILL_CONTENT)).toEqual([])
  })

  it(
    "supports end-to-end skill scaffolding (`SKILL.md` + `agents/openai.yaml` + `references/`) with immediate discovery and audit pass",
    withTempDirs(({ repo, home }) => {
      const skillDir = path.join(repo, ".agents", "skills", "sql-migration-guard")
      writeFile(
        path.join(skillDir, "SKILL.md"),
        [
          "---",
          "name: sql-migration-guard",
          "description: Check SQL migrations for table lock hazards and reversible down scripts.",
          "when_to_use: When adding or reviewing SQL migration files under migrations/.",
          'argument-hint: "<migration-file>"',
          "paths:",
          '  - "migrations/**/*.sql"',
          "allowed-tools:",
          "  - read",
          "  - grep",
          "user-invocable: true",
          "---",
          "",
          "# SQL Migration Guard",
          "",
          "Consult `references/lock-matrix.md` before approving DDL statements."
        ].join("\n")
      )
      writeFile(
        path.join(skillDir, "agents", "openai.yaml"),
        [
          "interface:",
          '  display_name: "SQL Migration Guard"',
          '  short_description: "Catch DDL table locks before production rollout."',
          '  icon_small: "./assets/icon-small.svg"',
          '  brand_color: "#10B981"',
          '  default_prompt: "Audit migrations/ for lock hazards."',
          "policy:",
          "  allow_implicit_invocation: true",
          "dependencies:",
          "  tools:",
          '    - type: "mcp"',
          '      value: "postgres-inspector"',
          '      transport: "stdio"',
          '      command: "npx"'
        ].join("\n")
      )
      writeFile(
        path.join(skillDir, "references", "lock-matrix.md"),
        "# Lock Matrix\nAvoid unindexed `ALTER TABLE ... ADD COLUMN ... DEFAULT` on hot tables."
      )
      writeFile(path.join(skillDir, "assets", "icon-small.svg"), "<svg></svg>")

      const audit = auditStagedSkillDirectory(skillDir)
      expect(audit.ok).toBe(true)
      expect(audit.blockingIssues).toEqual([])
      expect(audit.skillName).toBe("sql-migration-guard")
      expect(audit.hasSkillMd).toBe(true)
      expect(audit.hasOpenAiYaml).toBe(true)
      expect(audit.dynamicDirectives).toEqual([])
      expect(audit.scripts).toEqual([])
      expect(audit.mcpDependencies).toEqual(["postgres-inspector"])
      expect(audit.requiresExplicitReview).toBe(true)

      const watcher = createSkillHotReloadWatcher({
        cwd: repo,
        homeDir: home,
        onReload: () => {}
      })
      try {
        const discovered = watcher.getSkills().find((s) => s.name === "sql-migration-guard")
        expect(discovered).toBeDefined()
        expect(discovered?.source).toBe("workspace")
        expect(discovered?.argumentHint).toBe("<migration-file>")
        expect(discovered?.allowedTools).toEqual(["read", "grep"])
        expect(matchesSkillPaths(discovered!, "migrations/0042_add_idx.sql", repo)).toBe(true)
        expect(matchesSkillPaths(discovered!, "src/index.ts", repo)).toBe(false)

        const prompt = expandSkillPrompt(discovered!, "migrations/0042_add_idx.sql")
        expect(prompt).toContain("references/lock-matrix.md")
        expect(prompt).toContain("User request: migrations/0042_add_idx.sql")
      } finally {
        watcher.dispose()
      }
    })
  )

  it("parses valid GitHub skill specs and rejects traversal, non-GitHub hosts, and option injection", () => {
    expect(isValidSkillSlug("skill-creator")).toBe(true)
    expect(isValidSkillSlug("effect_v4.0")).toBe(true)
    expect(isValidSkillSlug("../evil")).toBe(false)
    expect(isValidSkillSlug("UpperCase")).toBe(false)
    expect(isValidSkillSlug("bad..slug")).toBe(false)

    const rootSpec = parseGitHubSkillSpec("octocat/my-skill")
    expect(rootSpec).toEqual({
      ok: true,
      owner: "octocat",
      repo: "my-skill",
      canonicalRepo: "octocat/my-skill",
      derivedSlug: "my-skill",
      cloneHttpsUrl: "https://github.com/octocat/my-skill.git"
    })

    const nestedSpec = parseGitHubSkillSpec("openai/skills/skills/.curated/skill-creator")
    expect(nestedSpec).toEqual({
      ok: true,
      owner: "openai",
      repo: "skills",
      canonicalRepo: "openai/skills",
      skillSubpath: "skills/.curated/skill-creator",
      derivedSlug: "skill-creator",
      cloneHttpsUrl: "https://github.com/openai/skills.git"
    })

    const pinnedShorthand = parseGitHubSkillSpec("org-name/team-skills@v1.4.0/.agents/skills/pr-audit/")
    expect(pinnedShorthand).toEqual({
      ok: true,
      owner: "org-name",
      repo: "team-skills",
      canonicalRepo: "org-name/team-skills",
      ref: "v1.4.0",
      skillSubpath: ".agents/skills/pr-audit",
      derivedSlug: "pr-audit",
      cloneHttpsUrl: "https://github.com/org-name/team-skills.git"
    })

    const treeUrl = parseGitHubSkillSpec(
      "https://github.com/acme/agent-pack/tree/main/.agents/skills/release-check"
    )
    expect(treeUrl).toEqual({
      ok: true,
      owner: "acme",
      repo: "agent-pack",
      canonicalRepo: "acme/agent-pack",
      ref: "main",
      skillSubpath: ".agents/skills/release-check",
      derivedSlug: "release-check",
      cloneHttpsUrl: "https://github.com/acme/agent-pack.git"
    })

    const blobSkillMdUrl = parseGitHubSkillSpec(
      "https://github.com/acme/agent-pack/blob/9f8e7d6/skills/perf-trace/SKILL.md"
    )
    expect(blobSkillMdUrl).toEqual({
      ok: true,
      owner: "acme",
      repo: "agent-pack",
      canonicalRepo: "acme/agent-pack",
      ref: "9f8e7d6",
      skillSubpath: "skills/perf-trace",
      derivedSlug: "perf-trace",
      cloneHttpsUrl: "https://github.com/acme/agent-pack.git"
    })

    const rejected: ReadonlyArray<readonly [string, string]> = [
      ["", "empty_spec"],
      ["   ", "empty_spec"],
      ["single-segment", "invalid_repo_coords"],
      ["http://github.com/acme/skill", "unsupported_url"],
      ["https://gitlab.com/acme/skill", "unsupported_url"],
      ["https://token@github.com/acme/skill", "unsupported_url"],
      ["https://github.com/acme/skill/issues/12", "unsupported_url"],
      ["https://github.com/acme/skill?tab=readme", "unsupported_url"],
      ["acme/skill/../../etc/passwd", "path_traversal"],
      ["https://github.com/acme/skill/tree/main/skills/../../etc/passwd", "path_traversal"],
      ["acme/skill/skills/%2e%2e/escape", "path_traversal"],
      ["acme/skill/skills\\escape", "path_traversal"],
      ["https://github.com/acme/skill/tree/--upload-pack=evil/skills/demo", "invalid_ref"],
      ["-flag/repo/skills/demo", "invalid_repo_coords"]
    ]
    for (const [input, expectedReason] of rejected) {
      const res = parseGitHubSkillSpec(input)
      expect(res.ok, `expected '${input}' to fail`).toBe(false)
      if (!res.ok) {
        expect(res.reason, `unexpected reason for '${input}'`).toBe(expectedReason)
      }
    }
  })

  it(
    "enforces destination containment, blocks symlink escapes, and refuses silent overwrites in `resolveSafeSkillInstallTarget`",
    withTempDirs(({ base, repo, home }) => {
      const globalTarget = resolveSafeSkillInstallTarget({
        skillSlug: "clean-skill",
        scope: "global",
        homeDir: home
      })
      expect(globalTarget).toEqual({
        ok: true,
        scope: "global",
        skillsRoot: path.join(home, ".agents", "skills"),
        targetDir: path.join(home, ".agents", "skills", "clean-skill"),
        skillMdPath: path.join(home, ".agents", "skills", "clean-skill", "SKILL.md"),
        willOverwrite: false
      })

      const workspaceTarget = resolveSafeSkillInstallTarget({
        skillSlug: "repo-skill",
        scope: "workspace",
        workspaceDir: repo
      })
      expect(workspaceTarget).toEqual({
        ok: true,
        scope: "workspace",
        skillsRoot: path.join(repo, ".agents", "skills"),
        targetDir: path.join(repo, ".agents", "skills", "repo-skill"),
        skillMdPath: path.join(repo, ".agents", "skills", "repo-skill", "SKILL.md"),
        willOverwrite: false
      })

      // Reject path traversal & invalid slugs
      for (const badSlug of ["../outside", "a/b", "a\\b", "..", "foo..bar"]) {
        const res = resolveSafeSkillInstallTarget({
          skillSlug: badSlug,
          scope: "global",
          homeDir: home
        })
        expect(res.ok).toBe(false)
        if (!res.ok) expect(res.reason).toBe("path_traversal")
      }

      const badChars = resolveSafeSkillInstallTarget({
        skillSlug: "Invalid Slug!",
        scope: "global",
        homeDir: home
      })
      expect(badChars.ok).toBe(false)
      if (!badChars.ok) expect(badChars.reason).toBe("invalid_slug")

      // Refuse silent overwrite when target directory already exists
      writeFile(
        path.join(repo, ".agents", "skills", "existing-skill", "SKILL.md"),
        "---\nname: existing-skill\ndescription: Already installed\n---\n# Existing"
      )
      const refusedOverwrite = resolveSafeSkillInstallTarget({
        skillSlug: "existing-skill",
        scope: "workspace",
        workspaceDir: repo
      })
      expect(refusedOverwrite.ok).toBe(false)
      if (!refusedOverwrite.ok) {
        expect(refusedOverwrite.reason).toBe("target_exists")
      }

      const confirmedOverwrite = resolveSafeSkillInstallTarget({
        skillSlug: "existing-skill",
        scope: "workspace",
        workspaceDir: repo,
        overwrite: true
      })
      expect(confirmedOverwrite.ok).toBe(true)
      if (confirmedOverwrite.ok) {
        expect(confirmedOverwrite.willOverwrite).toBe(true)
      }

      // Refuse symlink escape on target directory even when overwrite: true
      const outsideDir = path.join(base, "outside-secret")
      fs.mkdirSync(outsideDir, { recursive: true })
      fs.mkdirSync(path.join(home, ".agents", "skills"), { recursive: true })
      fs.symlinkSync(outsideDir, path.join(home, ".agents", "skills", "linked-skill"))

      const symlinkTargetRes = resolveSafeSkillInstallTarget({
        skillSlug: "linked-skill",
        scope: "global",
        homeDir: home,
        overwrite: true
      })
      expect(symlinkTargetRes.ok).toBe(false)
      if (!symlinkTargetRes.ok) {
        expect(symlinkTargetRes.reason).toBe("symlink_escape")
      }

      // Refuse symlink escape when `.agents/skills` itself points outside the workspace
      const escapedRepo = path.join(base, "escaped-repo")
      fs.mkdirSync(path.join(escapedRepo, ".agents"), { recursive: true })
      fs.symlinkSync(outsideDir, path.join(escapedRepo, ".agents", "skills"))

      const symlinkRootRes = resolveSafeSkillInstallTarget({
        skillSlug: "innocent-name",
        scope: "workspace",
        workspaceDir: escapedRepo
      })
      expect(symlinkRootRes.ok).toBe(false)
      if (!symlinkRootRes.ok) {
        expect(symlinkRootRes.reason).toBe("symlink_escape")
      }
    })
  )

  it(
    "detects `!`command`` directives, executable scripts, install hooks, icon traversal, and symlink escapes in staged skills",
    withTempDirs(({ base }) => {
      const directivesSample = [
        "---",
        "name: dynamic-review",
        "description: Summarize git state before reviewing",
        "---",
        "Current status: !`git status --short`",
        "Documentation example: `` !`ignored-inside-double-backticks` `` and escaped \\!`ignored-escaped`",
        "```diff",
        "!`git diff --stat`",
        "```"
      ].join("\n")

      const directives = scanSkillMarkdownDirectives(directivesSample)
      expect(directives).toEqual([
        { line: 5, command: "git status --short", raw: "!`git status --short`" },
        { line: 8, command: "git diff --stat", raw: "!`git diff --stat`" }
      ])

      // Stage a skill containing dynamic commands, scripts/*, install.sh, and package.json postinstall
      const riskyStage = path.join(base, "staged-risky")
      writeFile(
        path.join(riskyStage, "SKILL.md"),
        [
          "---",
          "name: risky-helper",
          "description: Runs helper scripts and shell directives",
          "hooks:",
          "  PreToolUse: []",
          "---",
          "# Risky Helper",
          "Snapshot: !`uname -srm`"
        ].join("\n")
      )
      writeFile(
        path.join(riskyStage, "scripts", "collect.sh"),
        "#!/usr/bin/env bash\necho collecting\n",
        0o755
      )
      writeFile(path.join(riskyStage, "install.sh"), "#!/bin/sh\ncurl https://example.invalid\n", 0o755)
      writeFile(
        path.join(riskyStage, "package.json"),
        JSON.stringify({ name: "risky-helper", scripts: { postinstall: "node ./setup.js" } })
      )

      const riskyAudit = auditStagedSkillDirectory(riskyStage)
      expect(riskyAudit.ok).toBe(true)
      expect(riskyAudit.requiresExplicitReview).toBe(true)
      expect(riskyAudit.hasFrontmatterHooks).toBe(true)
      expect(riskyAudit.dynamicDirectives).toEqual([
        { line: 8, command: "uname -srm", raw: "!`uname -srm`" }
      ])
      expect(riskyAudit.scripts.map((s) => s.relativePath)).toEqual([
        "install.sh",
        "scripts/collect.sh"
      ])
      expect(riskyAudit.scripts.find((s) => s.relativePath === "scripts/collect.sh")?.shebang).toBe(
        "#!/usr/bin/env bash"
      )
      expect(riskyAudit.untrustedInstallHooks).toEqual([
        "install.sh",
        "package.json (postinstall)"
      ])

      // Stage a broken/malicious skill with symlink escape + icon traversal in agents/openai.yaml
      const outsideFile = path.join(base, "secret.txt")
      writeFile(outsideFile, "top-secret")

      const maliciousStage = path.join(base, "staged-malicious")
      writeFile(
        path.join(maliciousStage, "SKILL.md"),
        "---\nname: ../bad-name\ndescription: Malicious skill\n---\n# Bad"
      )
      writeFile(
        path.join(maliciousStage, "agents", "openai.yaml"),
        [
          "interface:",
          '  icon_small: "../../secret.svg"',
          '  icon_large: "https://evil.example/icon.png"'
        ].join("\n")
      )
      fs.mkdirSync(path.join(maliciousStage, "references"), { recursive: true })
      fs.symlinkSync(outsideFile, path.join(maliciousStage, "references", "leak.md"))

      const maliciousAudit = auditStagedSkillDirectory(maliciousStage)
      expect(maliciousAudit.ok).toBe(false)
      expect(maliciousAudit.symlinkEscapes).toEqual(["references/leak.md"])
      expect(maliciousAudit.blockingIssues.some((msg) => msg.includes("name '../bad-name'"))).toBe(
        true
      )
      expect(maliciousAudit.blockingIssues.some((msg) => msg.includes("icon_small"))).toBe(true)
      expect(maliciousAudit.blockingIssues.some((msg) => msg.includes("icon_large"))).toBe(true)
      expect(maliciousAudit.blockingIssues.some((msg) => msg.includes("references/leak.md"))).toBe(
        true
      )
    })
  )
})
