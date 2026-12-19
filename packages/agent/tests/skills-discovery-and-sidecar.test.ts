import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { describe, expect, it } from "vitest"
import {
  MAX_SCAN_DEPTH,
  SKILL_SUBDIRS,
  collectAncestorDirsToProjectRoot,
  discoverAllSkills,
  discoverSkills,
  discoverSkillsWithReport,
  discoverUnifiedWorkspaceSkills,
  findProjectRoot,
  parseSkillSidecar,
  resolveSkillEnabled,
  type DiscoveredSkillEntry,
  type SkillsSettings
} from "../src/index.ts"

function writeFile(filePath: string, content: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  fs.writeFileSync(filePath, content, "utf8")
}

function withSandbox(
  run: (ctx: {
    readonly root: string
    readonly home: string
    readonly repo: string
  }) => Promise<void> | void
): () => Promise<void> {
  return async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "oa-skills-core-"))
    const home = path.join(root, "home")
    const repo = path.join(home, "work", "monorepo")
    fs.mkdirSync(home, { recursive: true })
    fs.mkdirSync(repo, { recursive: true })
    try {
      await run({ root, home, repo })
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  }
}

describe("Shared Skills Core — Ancestor Walk, Precedence, Sidecars & Enablement (#14873 CS-04 / #14875 CS-06)", () => {
  it(
    "walks repo ancestors up to projectRootMarkers while stopping strictly before `/` and `homeDir` (`~`)",
    withSandbox(({ root, home, repo }) => {
      // Plant a `.git` in `home` to prove `~` is NEVER treated as a workspace project root
      fs.mkdirSync(path.join(home, ".git"), { recursive: true })
      const scratchDir = path.join(home, "scratch", "notes")
      fs.mkdirSync(scratchDir, { recursive: true })

      expect(findProjectRoot(scratchDir, { homeDir: home })).toBeUndefined()
      expect(collectAncestorDirsToProjectRoot(scratchDir, { homeDir: home })).toEqual([
        path.resolve(scratchDir)
      ])
      // `~` and `/` themselves never scan as workspace roots
      expect(collectAncestorDirsToProjectRoot(home, { homeDir: home })).toEqual([])
      expect(collectAncestorDirsToProjectRoot("/", { homeDir: home })).toEqual([])

      // Inside `repo` (which is under `home`), `.git` file (worktree style) marks project root
      writeFile(path.join(repo, ".git"), "gitdir: /tmp/fake-worktree-gitdir\n")
      const deepCwd = path.join(repo, "apps", "web", "src")
      fs.mkdirSync(deepCwd, { recursive: true })

      expect(findProjectRoot(deepCwd, { homeDir: home })).toBe(path.resolve(repo))
      expect(collectAncestorDirsToProjectRoot(deepCwd, { homeDir: home })).toEqual([
        path.resolve(deepCwd),
        path.resolve(path.join(repo, "apps", "web")),
        path.resolve(path.join(repo, "apps")),
        path.resolve(repo)
      ])

      // Custom projectRootMarkers also work cleanly
      const hgRepo = path.join(root, "custom-marker-repo")
      const hgSub = path.join(hgRepo, "packages", "core")
      fs.mkdirSync(path.join(hgRepo, ".jj"), { recursive: true })
      fs.mkdirSync(hgSub, { recursive: true })
      expect(
        findProjectRoot(hgSub, { homeDir: home, projectRootMarkers: [".jj"] })
      ).toBe(path.resolve(hgRepo))
    })
  )

  it(
    "discovers across all cross-harness skill subdirs and enforces full precedence: cwd > parent > projectRoot > admin > global > plugin > bundled",
    withSandbox(({ root, home, repo }) => {
      expect(SKILL_SUBDIRS).toEqual([
        ".psionic/skills",
        ".openagents/skills",
        ".claude/skills",
        ".codex/skills",
        ".agents/skills",
        ".opencode/skills"
      ])

      fs.mkdirSync(path.join(repo, ".git"), { recursive: true })
      const parentDir = path.join(repo, "apps")
      const cwdDir = path.join(repo, "apps", "desktop")
      const adminDir = path.join(root, "etc-openagents-skills")
      const managedExtraDir = path.join(root, "managed-extra-skills")
      const userExtraDir = path.join(root, "user-extra-skills")
      const pluginDir = path.join(root, "plugin-skills")
      fs.mkdirSync(cwdDir, { recursive: true })

      const bundledEntry: DiscoveredSkillEntry = {
        name: "cascade",
        description: "from-bundled",
        skillPath: "<bundled>:cascade/SKILL.md",
        realPath: "<bundled>:cascade/SKILL.md",
        scope: "global",
        source: "bundled",
        sourceDir: "<bundled>"
      }
      const bundledOnly: DiscoveredSkillEntry = {
        name: "bundled-only",
        description: "bundled-only-desc",
        skillPath: "<bundled>:bundled-only/SKILL.md",
        realPath: "<bundled>:bundled-only/SKILL.md",
        scope: "global",
        source: "bundled",
        sourceDir: "<bundled>"
      }

      // Populate lowest-to-highest tiers and verify each tier overrides lower ones
      writeFile(
        path.join(pluginDir, "plugin-only", "SKILL.md"),
        "---\nname: plugin-only\ndescription: from-plugin\n---\nPlugin skill."
      )
      writeFile(
        path.join(pluginDir, "cascade", "SKILL.md"),
        "---\nname: cascade\ndescription: from-plugin\n---\nPlugin cascade."
      )

      let discovered = discoverSkills(cwdDir, {
        homeDir: home,
        adminSkillsDir: path.join(root, "nonexistent-admin-dir"),
        pluginRoots: [{ dir: pluginDir, pluginId: "oa-figma" }],
        bundledSkills: [bundledEntry, bundledOnly]
      })
      expect(discovered.find((s) => s.name === "cascade")?.description).toBe("from-plugin")
      expect(discovered.find((s) => s.name === "cascade")?.source).toBe("plugin")
      expect(discovered.find((s) => s.name === "cascade")?.pluginId).toBe("oa-figma")
      expect(discovered.find((s) => s.name === "bundled-only")?.source).toBe("bundled")

      // User extraDir + global subdirs (.codex/skills, .psionic/skills, .openagents/psionic-code/skills)
      writeFile(
        path.join(userExtraDir, "cascade", "SKILL.md"),
        "---\nname: cascade\ndescription: from-user-extra\n---\nUser extra."
      )
      writeFile(
        path.join(home, ".openagents", "psionic-code", "skills", "psionic-global", "SKILL.md"),
        "---\nname: psionic-global\ndescription: from-psionic-code-global\n---\nBody."
      )
      writeFile(
        path.join(home, ".codex", "skills", "codex-global", "SKILL.md"),
        "---\nname: codex-global\ndescription: from-codex-global\n---\nBody."
      )
      discovered = discoverSkills(cwdDir, {
        homeDir: home,
        adminSkillsDir: null,
        extraDirs: [userExtraDir],
        pluginRoots: [{ dir: pluginDir, pluginId: "oa-figma" }],
        bundledSkills: [bundledEntry]
      })
      expect(discovered.find((s) => s.name === "cascade")?.description).toBe("from-user-extra")
      expect(discovered.find((s) => s.name === "cascade")?.source).toBe("global")
      expect(discovered.some((s) => s.name === "psionic-global")).toBe(true)
      expect(discovered.some((s) => s.name === "codex-global")).toBe(true)

      writeFile(
        path.join(home, ".psionic", "skills", "cascade", "SKILL.md"),
        "---\nname: cascade\ndescription: from-home-psionic\n---\nHome psionic."
      )
      discovered = discoverSkills(cwdDir, {
        homeDir: home,
        adminSkillsDir: null,
        extraDirs: [userExtraDir],
        pluginRoots: [pluginDir],
        bundledSkills: [bundledEntry]
      })
      expect(discovered.find((s) => s.name === "cascade")?.description).toBe("from-home-psionic")

      // Admin tier overrides user global
      writeFile(
        path.join(managedExtraDir, "cascade", "SKILL.md"),
        "---\nname: cascade\ndescription: from-managed-extra\n---\nManaged extra."
      )
      discovered = discoverSkills(cwdDir, {
        homeDir: home,
        adminSkillsDir: adminDir, // absent adminDir is skipped cleanly while managedExtraDir loads
        managedExtraDirs: [managedExtraDir],
        extraDirs: [userExtraDir],
        pluginRoots: [pluginDir],
        bundledSkills: [bundledEntry]
      })
      expect(discovered.find((s) => s.name === "cascade")?.description).toBe("from-managed-extra")
      expect(discovered.find((s) => s.name === "cascade")?.source).toBe("admin")

      writeFile(
        path.join(adminDir, "cascade", "SKILL.md"),
        "---\nname: cascade\ndescription: from-admin-etc\n---\nAdmin etc."
      )
      discovered = discoverSkills(cwdDir, {
        homeDir: home,
        adminSkillsDir: adminDir,
        managedExtraDirs: [managedExtraDir],
        extraDirs: [userExtraDir],
        pluginRoots: [pluginDir],
        bundledSkills: [bundledEntry]
      })
      expect(discovered.find((s) => s.name === "cascade")?.description).toBe("from-admin-etc")
      expect(discovered.find((s) => s.name === "cascade")?.source).toBe("admin")

      // projectRoot > admin
      writeFile(
        path.join(repo, ".agents", "skills", "cascade", "SKILL.md"),
        "---\nname: cascade\ndescription: from-project-root\n---\nProject root."
      )
      discovered = discoverSkills(cwdDir, {
        homeDir: home,
        adminSkillsDir: adminDir,
        managedExtraDirs: [managedExtraDir],
        extraDirs: [userExtraDir],
        pluginRoots: [pluginDir],
        bundledSkills: [bundledEntry]
      })
      expect(discovered.find((s) => s.name === "cascade")?.description).toBe("from-project-root")
      expect(discovered.find((s) => s.name === "cascade")?.source).toBe("workspace")

      // parent repo dir > projectRoot
      writeFile(
        path.join(parentDir, ".codex", "skills", "cascade", "SKILL.md"),
        "---\nname: cascade\ndescription: from-parent-dir\n---\nParent dir."
      )
      discovered = discoverSkills(cwdDir, {
        homeDir: home,
        adminSkillsDir: adminDir
      })
      expect(discovered.find((s) => s.name === "cascade")?.description).toBe("from-parent-dir")

      // cwd > parent repo dir (and within cwd: .psionic/skills > .agents/skills)
      writeFile(
        path.join(cwdDir, ".agents", "skills", "cascade", "SKILL.md"),
        "---\nname: cascade\ndescription: from-cwd-agents\n---\nCwd agents."
      )
      writeFile(
        path.join(cwdDir, ".psionic", "skills", "cascade", "SKILL.md"),
        "---\nname: cascade\ndescription: from-cwd-psionic\n---\nCwd psionic."
      )
      discovered = discoverSkills(cwdDir, {
        homeDir: home,
        adminSkillsDir: adminDir
      })
      expect(discovered.find((s) => s.name === "cascade")?.description).toBe("from-cwd-psionic")

      // Also verify discoverUnifiedWorkspaceSkills delegates to the unified core
      const unified = discoverUnifiedWorkspaceSkills(cwdDir, {
        homeDir: home,
        adminSkillsDir: adminDir
      })
      expect(unified.find((s) => s.name === "cascade")?.description).toBe("from-cwd-psionic")
      expect(unified.some((s) => s.name === "codex-global")).toBe(true)
    })
  )

  it(
    "enforces MAX_SCAN_DEPTH = 4, symlink cycle protection, non-descent into skill subdirs, and maxSkillsDirsPerRoot cap",
    withSandbox(({ home, repo }) => {
      expect(MAX_SCAN_DEPTH).toBe(4)
      fs.mkdirSync(path.join(repo, ".git"), { recursive: true })
      const skillsRoot = path.join(repo, ".agents", "skills")

      // Depth 1 (direct)
      writeFile(
        path.join(skillsRoot, "direct-skill", "SKILL.md"),
        "---\nname: direct-skill\ndescription: Direct\n---\nBody."
      )
      // Fixture SKILL.md inside direct-skill/references/ MUST NOT be discovered as a separate skill
      writeFile(
        path.join(skillsRoot, "direct-skill", "references", "template", "SKILL.md"),
        "---\nname: nested-template-fixture\ndescription: Should be ignored\n---\nTemplate."
      )

      // Depth 4 (d1/d2/d3/depth4-skill/SKILL.md) -> discovered
      writeFile(
        path.join(skillsRoot, "d1", "d2", "d3", "depth4-skill", "SKILL.md"),
        "---\nname: depth4-skill\ndescription: At max depth 4\n---\nBody."
      )
      // Depth 5 (d1/d2/d3/d4/depth5-skill/SKILL.md) -> beyond MAX_SCAN_DEPTH, skipped
      writeFile(
        path.join(skillsRoot, "d1", "d2", "d3", "d4", "depth5-skill", "SKILL.md"),
        "---\nname: depth5-skill\ndescription: Too deep\n---\nBody."
      )

      // Symlink cycle (`skillsRoot/cycle-a/back -> skillsRoot`) terminates cleanly
      const cycleDir = path.join(skillsRoot, "cycle-a")
      fs.mkdirSync(cycleDir, { recursive: true })
      fs.symlinkSync(skillsRoot, path.join(cycleDir, "back-to-root"))

      const report = discoverSkillsWithReport(repo, {
        homeDir: home,
        adminSkillsDir: null
      })
      const names = report.skills.map((s) => s.name)
      expect(names).toContain("direct-skill")
      expect(names).toContain("depth4-skill")
      expect(names).not.toContain("depth5-skill")
      expect(names).not.toContain("nested-template-fixture")
      expect(report.roots.length).toBe(1)

      // Verify directory cap stops early and emits SKILL_SCAN_CAP_REACHED diagnostic
      for (let i = 0; i < 12; i += 1) {
        fs.mkdirSync(path.join(skillsRoot, `empty-folder-${String(i).padStart(2, "0")}`), {
          recursive: true
        })
      }
      const capped = discoverSkillsWithReport(repo, {
        homeDir: home,
        adminSkillsDir: null,
        maxSkillsDirsPerRoot: 5
      })
      expect(capped.warnings.some((w) => w.code === "SKILL_SCAN_CAP_REACHED")).toBe(true)
    })
  )

  it(
    "parses agents/openai.yaml (and openagents.yaml fallback) normalizing snake_case + camelCase and unifies allow_implicit_invocation with SKILL.md frontmatter",
    withSandbox(({ home, repo }) => {
      const figmaDir = path.join(repo, ".agents", "skills", "figma-sync")
      writeFile(path.join(figmaDir, "assets", "small.svg"), "<svg/>")
      writeFile(path.join(figmaDir, "assets", "large.png"), "png")
      writeFile(
        path.join(figmaDir, "SKILL.md"),
        "---\nname: figma-sync\ndescription: Sync Figma design tokens\n---\n# Figma Sync\n"
      )
      writeFile(
        path.join(figmaDir, "agents", "openai.yaml"),
        [
          "interface:",
          '  display_name: "Figma Design Sync"',
          '  short_description: "Inspect frames and tokens"',
          '  icon_small: "./assets/small.svg"',
          '  icon_large: "assets/large.png"',
          '  brand_color: "#0ACF83"',
          '  default_prompt: "Sync tokens from the selected frame"',
          "policy:",
          "  allow_implicit_invocation: false",
          "  products:",
          "    - psionic-code",
          "    - desktop",
          "dependencies:",
          "  tools:",
          "    - type: mcp",
          "      value: figma",
          '      description: "Figma remote MCP"',
          "      transport: http",
          '      url: "https://mcp.figma.com/mcp"',
          "      oauth:",
          "        callback_port: 45891"
        ].join("\n")
      )

      // Fallback `agents/openagents.yaml` with camelCase keys + explicit frontmatter override `disable-model-invocation: false`
      const camelDir = path.join(repo, ".agents", "skills", "camel-skill")
      writeFile(
        path.join(camelDir, "SKILL.md"),
        [
          "---",
          "name: camel-skill",
          "description: Explicit frontmatter wins",
          "disable-model-invocation: false",
          "---",
          "Body."
        ].join("\n")
      )
      writeFile(
        path.join(camelDir, "agents", "openagents.yaml"),
        [
          "interface:",
          "  displayName: Camel Skill",
          "  shortDescription: Camel subtitle",
          '  brandColor: "#abcdef"',
          "  defaultPrompt: Run camel",
          "policy:",
          "  allowImplicitInvocation: false",
          "dependencies:",
          "  tools:",
          "    - type: mcp",
          "      value: local-stdio",
          "      transport: stdio",
          "      command: npx",
          "      oauth:",
          "        callbackPort: 9090"
        ].join("\n")
      )

      // Explicit `disable-model-invocation: true` in SKILL.md stays true even when sidecar says `allow_implicit_invocation: true`
      const explicitTrueDir = path.join(repo, ".agents", "skills", "manual-deploy")
      writeFile(
        path.join(explicitTrueDir, "SKILL.md"),
        [
          "---",
          "name: manual-deploy",
          "description: Manual deploy",
          "disable-model-invocation: true",
          "---",
          "Body."
        ].join("\n")
      )
      writeFile(
        path.join(explicitTrueDir, "agents", "openai.yaml"),
        "policy:\n  allow_implicit_invocation: true\n"
      )

      const report = discoverSkillsWithReport(repo, { homeDir: home, adminSkillsDir: null })
      expect(report.warnings).toEqual([])

      const figma = report.skills.find((s) => s.name === "figma-sync")!
      expect(figma.disableModelInvocation).toBe(true)
      expect(figma.sidecar).toEqual({
        interface: {
          displayName: "Figma Design Sync",
          shortDescription: "Inspect frames and tokens",
          iconSmall: "./assets/small.svg",
          iconLarge: "assets/large.png",
          brandColor: "#0ACF83",
          defaultPrompt: "Sync tokens from the selected frame"
        },
        policy: {
          allowImplicitInvocation: false,
          products: ["psionic-code", "desktop"]
        },
        dependencies: {
          tools: [
            {
              type: "mcp",
              value: "figma",
              description: "Figma remote MCP",
              transport: "http",
              url: "https://mcp.figma.com/mcp",
              oauth: { callbackPort: 45891 }
            }
          ]
        }
      })

      const camel = report.skills.find((s) => s.name === "camel-skill")!
      // SKILL.md explicitly set `disable-model-invocation: false`, overriding sidecar `allowImplicitInvocation: false`
      expect(camel.disableModelInvocation).toBe(false)
      expect(camel.sidecar?.interface?.displayName).toBe("Camel Skill")
      expect(camel.sidecar?.interface?.brandColor).toBe("#abcdef")
      expect(camel.sidecar?.dependencies?.tools?.[0]?.oauth?.callbackPort).toBe(9090)

      const manual = report.skills.find((s) => s.name === "manual-deploy")!
      expect(manual.disableModelInvocation).toBe(true)
    })
  )

  it(
    "is strictly fail-open on malformed YAML, non-object root, unknown fields, invalid hex color, and escaping/traversal icon paths",
    withSandbox(({ root, home, repo }) => {
      const outsideSecret = path.join(root, "outside-secret.svg")
      writeFile(outsideSecret, "<svg>secret</svg>")

      // 1. Malformed YAML -> SKILL.md still loads + warning recorded
      const badYamlDir = path.join(repo, ".agents", "skills", "bad-yaml")
      writeFile(
        path.join(badYamlDir, "SKILL.md"),
        "---\nname: bad-yaml\ndescription: Survives malformed sidecar\n---\nBody."
      )
      writeFile(
        path.join(badYamlDir, "agents", "openai.yaml"),
        'interface:\n  display_name: "unterminated quote\n  [\n'
      )

      // 2. Non-object root (YAML array) -> SKILL.md still loads + warning recorded
      const arrayRootDir = path.join(repo, ".agents", "skills", "array-root")
      writeFile(
        path.join(arrayRootDir, "SKILL.md"),
        "---\nname: array-root\ndescription: Survives non-object sidecar\n---\nBody."
      )
      writeFile(path.join(arrayRootDir, "agents", "openai.yaml"), "- one\n- two\n")

      // 3. Partial invalid fields: bad brandColor, `..` traversal iconSmall, symlink-escaping iconLarge, unknown keys -> valid displayName survives!
      const partialDir = path.join(repo, ".agents", "skills", "partial-valid")
      writeFile(
        path.join(partialDir, "SKILL.md"),
        "---\nname: partial-valid\ndescription: Partial sidecar\n---\nBody."
      )
      fs.mkdirSync(path.join(partialDir, "assets"), { recursive: true })
      fs.symlinkSync(outsideSecret, path.join(partialDir, "assets", "escape.svg"))
      writeFile(
        path.join(partialDir, "agents", "openai.yaml"),
        [
          "unknown_section: 42",
          "interface:",
          '  display_name: "Kept Title"',
          '  brand_color: "not-a-hex"',
          '  icon_small: "../outside-secret.svg"',
          '  icon_large: "assets/escape.svg"',
          "  extra_key: true"
        ].join("\n")
      )

      // 4. Absolute icon path rejected via parseSkillSidecar directly
      const absIconDir = path.join(repo, ".agents", "skills", "abs-icon")
      writeFile(
        path.join(absIconDir, "SKILL.md"),
        "---\nname: abs-icon\ndescription: Absolute icon\n---\nBody."
      )
      writeFile(
        path.join(absIconDir, "agents", "openai.yaml"),
        `interface:\n  icon_small: "${outsideSecret}"\n  short_description: "Still kept"\n`
      )

      // 5. Directory in place of openai.yaml (unreadable as file) -> fail-open
      const dirSidecar = path.join(repo, ".agents", "skills", "dir-sidecar")
      writeFile(
        path.join(dirSidecar, "SKILL.md"),
        "---\nname: dir-sidecar\ndescription: Unreadable sidecar\n---\nBody."
      )
      fs.mkdirSync(path.join(dirSidecar, "agents", "openai.yaml"), { recursive: true })

      const report = discoverSkillsWithReport(repo, { homeDir: home, adminSkillsDir: null })
      const loadedNames = report.skills.map((s) => s.name).sort()
      expect(loadedNames).toEqual([
        "abs-icon",
        "array-root",
        "bad-yaml",
        "dir-sidecar",
        "partial-valid"
      ])

      const partial = report.skills.find((s) => s.name === "partial-valid")!
      expect(partial.sidecar).toEqual({
        interface: {
          displayName: "Kept Title"
        }
      })

      const absIcon = report.skills.find((s) => s.name === "abs-icon")!
      expect(absIcon.sidecar).toEqual({
        interface: {
          shortDescription: "Still kept"
        }
      })

      const codes = new Set(report.warnings.map((w) => w.code))
      expect(codes.has("SIDECAR_MALFORMED_YAML")).toBe(true)
      expect(codes.has("SIDECAR_INVALID_ROOT")).toBe(true)
      expect(codes.has("SIDECAR_UNKNOWN_FIELD")).toBe(true)
      expect(codes.has("SIDECAR_INVALID_BRAND_COLOR")).toBe(true)
      expect(codes.has("SIDECAR_INVALID_ICON_PATH")).toBe(true)
      expect(codes.has("SIDECAR_UNREADABLE")).toBe(true)

      // Direct parseSkillSidecar on scalar root also fails open cleanly
      const scalarDir = path.join(root, "scalar-sidecar")
      writeFile(path.join(scalarDir, "agents", "openai.yaml"), '"just a scalar"\n')
      const scalarRes = parseSkillSidecar(scalarDir)
      expect(scalarRes.sidecar).toBeUndefined()
      expect(scalarRes.warnings[0]?.code).toBe("SIDECAR_INVALID_ROOT")
    })
  )

  it(
    "evaluates layered SkillsSettings (`user < project < local < cliFlags < managed`), bundled toggle, path/name rules, and `includeDisabled`",
    withSandbox(({ root, home, repo }) => {
      const alphaDir = path.join(repo, ".agents", "skills", "alpha")
      const betaRealDir = path.join(root, "shared-beta")
      const betaSymlinkDir = path.join(repo, ".agents", "skills", "beta")
      writeFile(
        path.join(alphaDir, "SKILL.md"),
        "---\nname: alpha\ndescription: Alpha\n---\nBody."
      )
      writeFile(
        path.join(betaRealDir, "SKILL.md"),
        "---\nname: beta\ndescription: Beta via symlink\n---\nBody."
      )
      fs.mkdirSync(path.dirname(betaSymlinkDir), { recursive: true })
      fs.symlinkSync(betaRealDir, betaSymlinkDir)

      const bundledVerify: DiscoveredSkillEntry = {
        name: "verify",
        description: "Bundled verify",
        skillPath: "<bundled>:verify/SKILL.md",
        realPath: "<bundled>:verify/SKILL.md",
        scope: "global",
        source: "bundled",
        sourceDir: "<bundled>"
      }
      const bundledLoop: DiscoveredSkillEntry = {
        name: "loop",
        description: "Bundled loop",
        skillPath: "<bundled>:loop/SKILL.md",
        realPath: "<bundled>:loop/SKILL.md",
        scope: "global",
        source: "bundled",
        sourceDir: "<bundled>"
      }

      // Layer order: user < project < local < cliFlags < managed
      const userLayer: SkillsSettings = {
        bundled: { enabled: false },
        rules: [
          { enabled: false }, // empty rule ignored!
          { name: "alpha", enabled: false },
          { path: betaSymlinkDir, enabled: false }
        ]
      }
      const projectLayer: SkillsSettings = {
        rules: [
          // Name + mismatched path must NOT match alpha
          { name: "alpha", path: betaRealDir, enabled: true },
          // Re-enable beta via realpath SKILL.md (proves symlink <-> realpath canonical match)
          { path: path.join(betaRealDir, "SKILL.md"), enabled: true },
          // Re-enable specific bundled skill `verify` even though bundled.enabled is false
          { path: "<bundled>:verify", enabled: true }
        ]
      }
      const localLayer: SkillsSettings = {
        rules: [{ name: "ALPHA", enabled: true }]
      }
      const managedLayer: SkillsSettings = {
        rules: [{ name: "beta", enabled: false }]
      }

      const active = discoverSkills(repo, {
        homeDir: home,
        adminSkillsDir: null,
        bundledSkills: [bundledVerify, bundledLoop],
        settings: [userLayer, projectLayer, localLayer, managedLayer]
      })
      expect(active.map((s) => s.name).sort()).toEqual(["alpha", "verify"])
      expect(active.every((s) => s.enabled === true)).toBe(true)

      const allWithDisabled = discoverSkills(repo, {
        homeDir: home,
        adminSkillsDir: null,
        bundledSkills: [bundledVerify, bundledLoop],
        settings: [userLayer, projectLayer, localLayer, managedLayer],
        includeDisabled: true
      })
      const byName = new Map(allWithDisabled.map((s) => [s.name, s.enabled]))
      expect(byName.get("alpha")).toBe(true)
      expect(byName.get("beta")).toBe(false)
      expect(byName.get("verify")).toBe(true)
      expect(byName.get("loop")).toBe(false)

      // Direct resolveSkillEnabled check: later layer overriding `bundled.enabled` back to true
      expect(
        resolveSkillEnabled(bundledLoop, [
          { bundled: { enabled: false } },
          { bundled: { enabled: true } }
        ])
      ).toBe(true)

      // `discoverAllSkills` excludes bundled skills by default unless `includeBundled: true`
      const withoutBundled = discoverAllSkills(repo, {
        homeDir: home,
        adminSkillsDir: null,
        bundledSkills: [bundledVerify]
      })
      expect(withoutBundled.some((s) => s.source === "bundled")).toBe(false)
    })
  )
})
