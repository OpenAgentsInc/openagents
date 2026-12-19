import { execFileSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { dbGates } from "@anomaly/tear/host/db"
import { gen, property } from "@anomaly/tear/pbt"
import { propTest } from "@anomaly/tear/pbt/vitest"
import { createGatedDocumentStore } from "@openagentsinc/shared/testing/tearStorageGate.ts"
import * as Effect from "effect/Effect"
import { describe, expect, it } from "vitest"
import { FORBIDDEN_BUNDLE_STRINGS } from "../scripts/verify-local-bundle.ts"
import {
  CommandRegistry,
  type CommandSessionAdapter
} from "../src/chat/commandRegistry.ts"
import type { ChatSession } from "../src/chat/session.ts"
import type { KeymapDispatcher } from "../src/tui/keymap.ts"
import type { McpManager } from "../src/mcp/client.ts"
import {
  canonicalizeSkillRulePath,
  loadSettingsCascade,
  mergeSkillsSettings,
  parseSkillsSettings,
  resolveSkillEnabled,
  resolveSkillSettingsFilePath,
  upsertSkillEnableRule,
  writeSkillEnableRule,
  writeSkillEnableRuleEffect,
  writeSkillEnableRuleSync,
  type SkillEnableRule,
  type SkillsSettings
} from "../src/runtime/settingsCascade.ts"
import {
  discoverSkills,
  type DiscoveredSkillEntry
} from "../src/skills/discovery.ts"
import {
  createChatAppModalCoordinator,
  createWave3ModalDispatcher,
  preloadAllModalModules
} from "../src/tui/modalDispatcher.ts"
import type { ModalKeyInput } from "../src/tui/modalPrimitives.ts"
import {
  SkillsModalController,
  createSkillsModalDescriptor,
  discoveredSkillToModalItem,
  filterSkillsForView,
  formatSkillSidecarMetadataLines,
  type SkillModalItem,
  type SkillPersistScope,
  type SkillsModalState
} from "../src/tui/modals/skillsModal.ts"

const APP_ROOT = path.resolve(import.meta.dirname, "..")

function writeFile(filePath: string, content: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  fs.writeFileSync(filePath, content, "utf8")
}

function k(name: string, extra: Partial<ModalKeyInput> = {}): ModalKeyInput {
  return {
    name,
    sequence: extra.sequence ?? (name.length === 1 ? name : ""),
    ctrl: extra.ctrl ?? false,
    meta: extra.meta ?? false,
    shift: extra.shift ?? false
  }
}

function typeText(handle: (key: ModalKeyInput) => unknown, text: string): void {
  for (const ch of text) {
    handle(k(ch, { sequence: ch }))
  }
}

function withTempWorkspace(
  run: (ctx: {
    readonly root: string
    readonly home: string
    readonly repo: string
    readonly managedPath: string
  }) => Promise<void> | void
): () => Promise<void> {
  return async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-cs02-cs06-"))
    const home = path.join(root, "home")
    const repo = path.join(root, "repo")
    const managedPath = path.join(root, "etc", "managed-settings.json")
    fs.mkdirSync(home, { recursive: true })
    fs.mkdirSync(path.join(repo, ".git"), { recursive: true })
    try {
      await run({ root, home, repo, managedPath })
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  }
}

function makeMinimalCommandAdapter(
  cwd: string,
  skillsGetter: () => ReadonlyArray<DiscoveredSkillEntry>,
  recorded?: Array<{ readonly name: string; readonly source: string }>
): CommandSessionAdapter {
  return {
    cwd,
    getSkills: skillsGetter,
    getCustomCommands: () => [],
    isWorkspaceTrusted: () => true,
    recordInvokedSkill: (
      skill: DiscoveredSkillEntry,
      _body: string,
      source: "tool" | "slash" | "paths"
    ) => {
      recorded?.push({ name: skill.name, source })
    }
  } as unknown as CommandSessionAdapter
}

describe("CS-02 (#14871), CS-06 UI (#14875) & #14878 `skills.required` — Settings Cascade, Atomic Persistence & Interactive `/skills` Modal", () => {
  it("keeps owned source files 100% free of forbidden bundle strings and preserves lazy modal boundaries", () => {
    const strictPureFiles = [
      "src/runtime/settingsCascade.ts",
      "src/tui/modals/skillsModal.ts"
    ]
    for (const rel of strictPureFiles) {
      const content = fs.readFileSync(path.join(APP_ROOT, rel), "utf8").toLowerCase()
      for (const forbidden of FORBIDDEN_BUNDLE_STRINGS) {
        if (forbidden.toLowerCase() === "workos") continue
        expect(content, `${rel} must not contain '${forbidden}'`).not.toContain(
          forbidden.toLowerCase()
        )
      }
    }

    const modalDispSrc = fs.readFileSync(
      path.join(APP_ROOT, "src", "tui", "modalDispatcher.ts"),
      "utf8"
    )
    const staticValueImports = modalDispSrc
      .split(/\r?\n/)
      .filter((line) => /^\s*import\s+(?!type\b)/.test(line))
    expect(staticValueImports.some((line) => line.includes("./modals/"))).toBe(false)
  })

  it(
    "merges `skills` across `user < project < local < cliFlags < managed` with bundled override, symlink canonicalization, untrusted project isolation, and `skills.required` deduplication",
    withTempWorkspace(({ root, home, repo, managedPath }) => {
      const externalSkillRealDir = path.join(root, "shared-skills", "deploy-guard")
      writeFile(
        path.join(externalSkillRealDir, "SKILL.md"),
        "---\nname: deploy-guard\ndescription: Guard production deploys\n---\nCheck deploy readiness."
      )
      const workspaceSkillsDir = path.join(repo, ".agents", "skills")
      fs.mkdirSync(workspaceSkillsDir, { recursive: true })
      const symlinkedSkillDir = path.join(workspaceSkillsDir, "deploy-guard")
      fs.symlinkSync(externalSkillRealDir, symlinkedSkillDir, "dir")

      const extraProjectSkillsDir = path.join(root, "team-extra-skills")
      writeFile(
        path.join(extraProjectSkillsDir, "team-audit", "SKILL.md"),
        "---\nname: team-audit\ndescription: Team audit checklist\n---\nRun team audit."
      )
      const extraLocalSkillsDir = path.join(root, "local-extra-skills")
      writeFile(
        path.join(extraLocalSkillsDir, "local-helper", "SKILL.md"),
        "---\nname: local-helper\ndescription: Local helper\n---\nRun local helper."
      )

      // 1. User layer: disable all bundled skills, set maxContextTokens=4000, require `verify`, include `extraLocalSkillsDir`
      writeFile(
        path.join(home, ".openagents", "psionic-code", "settings.json"),
        JSON.stringify(
          {
            schemaVersion: 2,
            skills: {
              bundled: { enabled: false },
              maxContextTokens: 4000,
              extraDirs: [extraLocalSkillsDir],
              rules: [
                { name: "deploy-guard", enabled: false },
                { name: "local-helper", enabled: false }
              ],
              required: ["verify"]
            }
          },
          null,
          2
        )
      )

      // 2. Project layer: attempts extraDirs + re-enabling `verify` & `deploy-guard` (via real path!) + requiring `team-audit`
      writeFile(
        path.join(repo, ".openagents", "settings.json"),
        JSON.stringify(
          {
            schemaVersion: 2,
            skills: {
              maxContextTokens: 6000,
              extraDirs: [extraProjectSkillsDir],
              rules: [
                { name: "verify", enabled: true },
                { path: externalSkillRealDir, enabled: true }
              ],
              required: ["VERIFY", "team-audit"]
            }
          },
          null,
          2
        )
      )

      // 3. Local layer: invalid maxContextTokens (-50 ignored!) + duplicate `extraLocalSkillsDir` + re-enable `local-helper` via SKILL.md path
      writeFile(
        path.join(repo, ".openagents", "settings.local.json"),
        JSON.stringify(
          {
            schemaVersion: 2,
            skills: {
              maxContextTokens: -50,
              extraDirs: [extraLocalSkillsDir],
              rules: [{ path: path.join(extraLocalSkillsDir, "local-helper", "SKILL.md"), enabled: true }],
              required: ["local-helper"]
            }
          },
          null,
          2
        )
      )

      // 4. Managed layer: overrides everything below — locks `debug` off and `deploy-guard` off via symlink path, sets maxContextTokens=9500
      writeFile(
        managedPath,
        JSON.stringify(
          {
            schemaVersion: 2,
            skills: {
              maxContextTokens: 9500,
              rules: [
                { name: "debug", enabled: false },
                { path: symlinkedSkillDir, enabled: false }
              ],
              required: ["security-gate"]
            }
          },
          null,
          2
        )
      )

      // A. Untrusted workspace: `project` layer MUST be skipped (`untrusted_project_skipped`),
      // so `extraProjectSkillsDir`, `team-audit`, and `verify: true` from `project` NEVER apply!
      const untrustedCascade = loadSettingsCascade({
        cwd: repo,
        homeDir: home,
        trustedWorkspace: false,
        managedSettingsPath: managedPath,
        cliFlags: {
          skills: {
            rules: [{ name: "simplify", enabled: true }]
          }
        }
      })

      expect(
        untrustedCascade.warnings.some((w) => w.code === "untrusted_project_skipped")
      ).toBe(true)
      expect(untrustedCascade.settings.skills?.extraDirs).toEqual([extraLocalSkillsDir])
      expect(untrustedCascade.settings.skills?.required).toEqual([
        "verify",
        "local-helper",
        "security-gate"
      ])
      expect(untrustedCascade.settings.skills?.maxContextTokens).toBe(9500)

      const untrustedDiscovered = discoverSkills(repo, {
        homeDir: home,
        adminSkillsDir: null,
        settings: untrustedCascade.settings.skills,
        includeDisabled: true
      })
      // `team-audit` from untrusted project `extraDirs` was NOT scanned
      expect(untrustedDiscovered.some((s) => s.name === "team-audit")).toBe(false)
      // `bundled.enabled: false` from user disabled `verify` (project's `{ name: "verify", enabled: true }` was skipped),
      // while cliFlags `{ name: "simplify", enabled: true }` enabled `simplify`!
      expect(untrustedDiscovered.find((s) => s.name === "verify")?.enabled).toBe(false)
      expect(untrustedDiscovered.find((s) => s.name === "simplify")?.enabled).toBe(true)
      expect(untrustedDiscovered.find((s) => s.name === "local-helper")?.enabled).toBe(true)
      expect(untrustedDiscovered.find((s) => s.name === "deploy-guard")?.enabled).toBe(false)

      // B. Trusted workspace: `project` layer applies in exact `user < project < local < cliFlags < managed` order!
      const trustedCascade = loadSettingsCascade({
        cwd: repo,
        homeDir: home,
        trustedWorkspace: true,
        managedSettingsPath: managedPath,
        cliFlags: {
          skills: {
            rules: [
              // CLI tries to enable `deploy-guard`, but `managed` layer above it forces `enabled: false`!
              { name: "deploy-guard", enabled: true },
              { name: "simplify", enabled: true }
            ]
          }
        }
      })

      expect(trustedCascade.settings.skills?.bundled?.enabled).toBe(false)
      expect(trustedCascade.settings.skills?.maxContextTokens).toBe(9500)
      expect(trustedCascade.settings.skills?.extraDirs).toEqual([
        extraLocalSkillsDir,
        extraProjectSkillsDir
      ])
      expect(trustedCascade.settings.skills?.required).toEqual([
        "verify",
        "team-audit",
        "local-helper",
        "security-gate"
      ])

      const trustedDiscovered = discoverSkills(repo, {
        homeDir: home,
        adminSkillsDir: null,
        settings: trustedCascade.settings.skills,
        includeDisabled: true
      })
      expect(trustedDiscovered.find((s) => s.name === "team-audit")?.enabled).toBe(true)
      expect(trustedDiscovered.find((s) => s.name === "verify")?.enabled).toBe(true)
      expect(trustedDiscovered.find((s) => s.name === "simplify")?.enabled).toBe(true)
      expect(trustedDiscovered.find((s) => s.name === "batch")?.enabled).toBe(false)
      // Managed rule `{ path: symlinkedSkillDir, enabled: false }` matched real/symlinked `deploy-guard` and beat cliFlags!
      expect(trustedDiscovered.find((s) => s.name === "deploy-guard")?.enabled).toBe(false)
      expect(trustedDiscovered.find((s) => s.name === "debug")?.enabled).toBe(false)
    })
  )

  propTest(
    "PBT: merged cascade `SkillsSettings` always matches per-layer evaluation and `managed` rules strictly dominate lower layers",
    property(
      gen.array(
        gen.record({
          bundledOpt: gen.constantFrom<boolean | undefined>(undefined, true, false),
          rules: gen.array(
            gen.record({
              name: gen.constantFrom("verify", "debug", "alpha", "beta"),
              enabled: gen.bool()
            }),
            { minLength: 0, maxLength: 4 }
          ),
          required: gen.array(gen.constantFrom("verify", "alpha", "ALPHA", "beta"), {
            minLength: 0,
            maxLength: 3
          })
        }),
        { minLength: 5, maxLength: 5 }
      ),
      gen.constantFrom("verify", "debug", "alpha", "beta"),
      gen.constantFrom<"bundled" | "workspace" | "global">("bundled", "workspace", "global"),
      (rawLayers, targetName, targetSource, cx) => {
        const layers: ReadonlyArray<SkillsSettings> = rawLayers.map((l) => ({
          ...(l.bundledOpt !== undefined ? { bundled: { enabled: l.bundledOpt } } : {}),
          rules: l.rules,
          required: l.required
        }))

        let merged: SkillsSettings | undefined
        for (const layer of layers) {
          merged = mergeSkillsSettings(merged, parseSkillsSettings(layer))
        }

        const skill = {
          name: targetName,
          skillPath:
            targetSource === "bundled"
              ? `<bundled>:${targetName}`
              : `/workspace/.agents/skills/${targetName}/SKILL.md`,
          source: targetSource
        }

        const byLayers = resolveSkillEnabled(skill, layers)
        const byMerged = resolveSkillEnabled(skill, merged)
        expect(byMerged).toBe(byLayers)

        const managedRules = layers[4]!.rules ?? []
        const matchingManaged = managedRules.filter((r) => r.name === targetName)
        if (matchingManaged.length > 0) {
          cx.collect("managed-override")
          const expectedManaged = matchingManaged[matchingManaged.length - 1]!.enabled
          expect(byMerged).toBe(expectedManaged)
        } else {
          cx.collect("lower-layer-or-default")
        }

        // `required` is case-insensitively deduplicated
        const reqList = merged?.required ?? []
        const lowerReqSet = new Set(reqList.map((r) => r.toLowerCase()))
        expect(reqList.length).toBe(lowerReqSet.size)
      }
    )
  )

  propTest(
    "PBT: `upsertSkillEnableRule` is bounded by distinct canonical selectors and preserves exact latest toggle state",
    property(
      gen.array(
        gen.record({
          name: gen.constantFrom("verify", "VERIFY", "simplify", "custom-lint"),
          enabled: gen.bool()
        }),
        { minLength: 1, maxLength: 20 }
      ),
      (ops, cx) => {
        let rules: ReadonlyArray<SkillEnableRule> = []
        const expectedByLower = new Map<string, boolean>()

        for (const op of ops) {
          rules = upsertSkillEnableRule(rules, { name: op.name, enabled: op.enabled }).rules
          expectedByLower.set(op.name.toLowerCase(), op.enabled)
        }

        cx.collect(`distinct:${expectedByLower.size}`)
        expect(rules.length).toBe(expectedByLower.size)

        for (const [lowerName, expectedEnabled] of expectedByLower) {
          const resolved = resolveSkillEnabled(
            {
              name: lowerName,
              skillPath: `/repo/.agents/skills/${lowerName}/SKILL.md`,
              source: "workspace"
            },
            { rules }
          )
          expect(resolved).toBe(expectedEnabled)
        }
      }
    )
  )

  it(
    "persists skill rules atomically across user/project/local scopes with `.bak` rotation, corrupt-JSON recovery, unrelated key preservation, concurrent lock safety, DbGates CAS interleaving & restart survival",
    withTempWorkspace(async ({ root, home, repo }) => {
      // 1. Seed existing `local` settings with unrelated keys + existing `skills` config
      const localPath = resolveSkillSettingsFilePath("local", { cwd: repo, homeDir: home })
      expect(localPath).toBe(path.join(repo, ".openagents", "settings.local.json"))
      expect(resolveSkillSettingsFilePath("project", { cwd: repo, homeDir: home })).toBe(
        path.join(repo, ".openagents", "settings.json")
      )
      expect(resolveSkillSettingsFilePath("user", { cwd: repo, homeDir: home })).toBe(
        path.join(home, ".openagents", "psionic-code", "settings.json")
      )

      writeFile(
        localPath,
        JSON.stringify(
          {
            schemaVersion: 2,
            model: "local/pq4a",
            theme: "dark",
            permissions: { allow: ["read"] },
            skills: {
              bundled: { enabled: true },
              maxContextTokens: 7000,
              required: ["verify"],
              rules: [
                { name: "alpha", enabled: true },
                { name: "verify", enabled: true },
                { name: "VERIFY", enabled: false }
              ]
            }
          },
          null,
          2
        )
      )

      // Repeated toggles collapse prior duplicate `verify`/`VERIFY` entries into 1 clean rule
      for (const nextState of [false, true, false, true, false]) {
        writeSkillEnableRuleSync(
          { name: "verify", enabled: nextState },
          { scope: "local", cwd: repo, homeDir: home }
        )
      }

      expect(fs.existsSync(`${localPath}.bak`)).toBe(true)
      expect(fs.existsSync(`${localPath}.bak.1`)).toBe(true)

      const persistedLocal = JSON.parse(fs.readFileSync(localPath, "utf8")) as Record<
        string,
        unknown
      >
      expect(persistedLocal["model"]).toBe("local/pq4a")
      expect(persistedLocal["theme"]).toBe("dark")
      expect(persistedLocal["permissions"]).toEqual({ allow: ["read"] })
      const persistedSkills = persistedLocal["skills"] as SkillsSettings
      expect(persistedSkills.maxContextTokens).toBe(7000)
      expect(persistedSkills.required).toEqual(["verify"])
      expect(persistedSkills.rules).toEqual([
        { name: "alpha", enabled: true },
        { name: "verify", enabled: false }
      ])

      // Symlink canonicalization in `writeSkillEnableRuleSync`
      const realTarget = path.join(root, "real-skill-dir")
      writeFile(path.join(realTarget, "SKILL.md"), "---\nname: linked\ndescription: Linked\n---\nBody")
      const symlinkDir = path.join(repo, ".agents", "skills", "linked")
      fs.mkdirSync(path.dirname(symlinkDir), { recursive: true })
      fs.symlinkSync(realTarget, symlinkDir, "dir")

      writeSkillEnableRuleSync(
        { path: path.join(symlinkDir, "SKILL.md"), enabled: false },
        { scope: "project", cwd: repo, homeDir: home }
      )
      const projectRes = writeSkillEnableRuleSync(
        { path: realTarget, enabled: true },
        { scope: "project", cwd: repo, homeDir: home }
      )
      expect(projectRes.rules).toHaveLength(1)
      expect(projectRes.rules[0]).toEqual({
        path: canonicalizeSkillRulePath(realTarget, home),
        enabled: true
      })

      // Corrupt JSON resilience in `user` settings -> preserves corrupt file in `.bak` and writes valid JSON
      const userPath = resolveSkillSettingsFilePath("user", { cwd: repo, homeDir: home })
      writeFile(userPath, "{corrupt json payload")
      const recoveredRes = await Effect.runPromise(
        writeSkillEnableRuleEffect(
          { name: "simplify", enabled: false },
          { scope: "user", cwd: repo, homeDir: home }
        )
      )
      expect(recoveredRes.warning?.code).toBe("malformed_json")
      expect(fs.readFileSync(`${userPath}.bak`, "utf8")).toBe("{corrupt json payload")
      expect(JSON.parse(fs.readFileSync(userPath, "utf8")).skills.rules).toEqual([
        { name: "simplify", enabled: false }
      ])

      // Concurrent `Promise.all` lockfile writers on `user` settings lose 0 rules
      const concurrentSkills = ["batch", "loop", "debug", "skill-creator", "skill-installer"]
      await Promise.all(
        concurrentSkills.map((skillName, idx) =>
          writeSkillEnableRule(
            { name: skillName, enabled: idx % 2 === 0 },
            { scope: "user", cwd: repo, homeDir: home }
          )
        )
      )
      const afterConcurrent = JSON.parse(fs.readFileSync(userPath, "utf8")) as {
        readonly skills: { readonly rules: ReadonlyArray<SkillEnableRule> }
      }
      expect(afterConcurrent.skills.rules.map((r) => r.name).sort()).toEqual(
        ["simplify", ...concurrentSkills].sort()
      )

      // Restart survival: fresh `loadSettingsCascade` + `discoverSkills` reflects persisted state
      const restartedCascade = loadSettingsCascade({
        cwd: repo,
        homeDir: home,
        trustedWorkspace: true
      })
      const restartedSkills = discoverSkills(repo, {
        homeDir: home,
        adminSkillsDir: null,
        settings: restartedCascade.settings.skills,
        includeDisabled: true
      })
      expect(restartedSkills.find((s) => s.name === "verify")?.enabled).toBe(false)
      expect(restartedSkills.find((s) => s.name === "simplify")?.enabled).toBe(false)
      expect(restartedSkills.find((s) => s.name === "linked")?.enabled).toBe(true)

      // DbGates (`tearStorageGate`) interleaved atomic document-store updates preserve every rule
      const gates = dbGates()
      try {
        const backing = new Map<
          string,
          Map<string, { readonly rules: ReadonlyArray<SkillEnableRule> }>
        >()
        const store1 = createGatedDocumentStore(gates, backing, "settings_writer_1")
        const store2 = createGatedDocumentStore(gates, backing, "settings_writer_2")

        gates.beginStep()
        gates.begin(undefined)
        const p1 = store1.transact("settings", "local", (cur) => ({
          rules: upsertSkillEnableRule(cur?.rules ?? [], { name: "verify", enabled: false }).rules
        }))
        const p2 = store2.transact("settings", "local", (cur) => ({
          rules: upsertSkillEnableRule(cur?.rules ?? [], { name: "debug", enabled: false }).rules
        }))
        const settleRes = await gates.settle()
        expect(settleRes.settled).toBe(true)
        await Promise.all([p1, p2])
        expect(gates.takeEvents().length).toBeGreaterThanOrEqual(2)
        expect(backing.get("settings")?.get("local")?.rules).toEqual([
          { name: "verify", enabled: false },
          { name: "debug", enabled: false }
        ])
      } finally {
        gates.teardown()
      }
    })
  )

  it(
    "renders CS-02 `[on]`/`[off]` toggles, scope/status switches, and CS-06 `agents/openai.yaml` metadata in SkillsModalController & real OpenTUI frames",
    withTempWorkspace(({ repo, home }) => {
      const skillDir = path.join(repo, ".agents", "skills", "db-migrate")
      writeFile(
        path.join(skillDir, "SKILL.md"),
        [
          "---",
          "name: db-migrate",
          "description: Full long-form database schema migration instructions",
          "argument-hint: <env>",
          "---",
          "# Database Migration",
          "Always snapshot before applying migrations."
        ].join("\n")
      )
      writeFile(
        path.join(skillDir, "agents", "openai.yaml"),
        [
          "interface:",
          '  display_name: "Schema Migrator"',
          '  short_description: "Safe zero-downtime DDL runner"',
          '  brand_color: "#22C55E"',
          '  default_prompt: "Run dry-run migration check against staging"',
          "policy:",
          "  allow_implicit_invocation: false",
          "  products:",
          "    - psionic-code",
          "    - desktop",
          "dependencies:",
          "  tools:",
          "    - type: mcp",
          "      value: postgres-Inspector",
          "      transport: stdio",
          '      command: "npx -y @example/mcp-postgres"',
          '      description: "Inspect live schema tables"',
          "    - type: mcp",
          "      value: migration-ledger",
          "      transport: streamable_http",
          '      url: "http://127.0.0.1:9411/mcp"',
          '      description: "Record migration receipts"'
        ].join("\n")
      )

      const discovered = discoverSkills(repo, {
        homeDir: home,
        adminSkillsDir: null,
        includeDisabled: true,
        settings: {
          rules: [{ name: "simplify", enabled: false }]
        }
      })

      // Also verify `"admin"` and `"plugin"` tiers map cleanly into `SkillModalItem`
      const adminModalItem = discoveredSkillToModalItem({
        name: "corp-audit",
        description: "Enterprise compliance check",
        skillPath: "/etc/openagents/skills/corp-audit/SKILL.md",
        scope: "global",
        source: "admin",
        sourceDir: "/etc/openagents/skills",
        enabled: true
      })
      expect(adminModalItem.source).toBe("global")
      expect(adminModalItem.sourceTier).toBe("admin")
      expect(adminModalItem.enabled).toBe(true)

      const pluginModalItem = discoveredSkillToModalItem({
        name: "sentry-triage",
        description: "Triage crash reports",
        skillPath: "/plugins/sentry/skills/sentry-triage/SKILL.md",
        scope: "global",
        source: "plugin",
        pluginId: "sentry",
        sourceDir: "/plugins/sentry/skills",
        enabled: false
      })
      expect(pluginModalItem.source).toBe("global")
      expect(pluginModalItem.sourceTier).toBe("plugin")
      expect(pluginModalItem.pluginId).toBe("sentry")
      expect(pluginModalItem.enabled).toBe(false)

      const toggleCalls: Array<{
        readonly name: string
        readonly enabled: boolean
        readonly scope: SkillPersistScope
      }> = []
      const invokeCalls: Array<{ readonly name: string; readonly args: string }> = []

      const controller = new SkillsModalController({
        discoveredSkills: discovered,
        skills: [adminModalItem, pluginModalItem],
        previewViewportLines: 14,
        onToggleSkill: (skill, enabled, scope) => {
          toggleCalls.push({ name: skill.name, enabled, scope })
        },
        onInvoke: (skill, args) => {
          invokeCalls.push({ name: skill.name, args })
        }
      })

      // Select `db-migrate` and verify CS-06 metadata lines
      const dbMigrateIdx = filterSkillsForView(controller.getState()).findIndex(
        (s) => s.name === "db-migrate"
      )
      expect(dbMigrateIdx).toBeGreaterThanOrEqual(0)
      for (let i = 0; i < dbMigrateIdx; i += 1) {
        controller.handleKey(k("down"))
      }

      const dbItem = filterSkillsForView(controller.getState())[
        controller.getState().selectedIndex
      ]!
      expect(dbItem.name).toBe("db-migrate")
      expect(dbItem.displayName).toBe("Schema Migrator")
      expect(dbItem.shortDescription).toBe("Safe zero-downtime DDL runner")
      expect(dbItem.defaultPrompt).toBe("Run dry-run migration check against staging")
      expect(dbItem.allowImplicitInvocation).toBe(false)
      expect(dbItem.mcpDependencies).toHaveLength(2)

      const metaLines = formatSkillSidecarMetadataLines(dbItem)
      expect(metaLines.some((l) => l.includes("Display Name: Schema Migrator (#22C55E)"))).toBe(true)
      expect(metaLines.some((l) => l.includes("Short Description: Safe zero-downtime DDL runner"))).toBe(true)
      expect(metaLines.some((l) => l.includes("Default Prompt: Run dry-run migration check against staging"))).toBe(true)
      expect(metaLines.some((l) => l.includes("Policy: manual-only") && l.includes("psionic-code, desktop"))).toBe(true)
      expect(metaLines.some((l) => l.includes("postgres-Inspector") && l.includes("stdio") && l.includes("npx -y @example/mcp-postgres"))).toBe(true)
      expect(metaLines.some((l) => l.includes("migration-ledger") && l.includes("streamable_http") && l.includes("http://127.0.0.1:9411/mcp"))).toBe(true)
      expect(controller.getState().previewContent).toContain("Display Name: Schema Migrator")
      expect(controller.getState().previewContent).toContain("# Database Migration")

      // Switch persistScope: default `local` -> `s` -> `user` -> `s` -> `project` -> `s` -> `local`, plus `u` and `p`
      expect(controller.getState().persistScope).toBe("local")
      controller.handleKey(k("s"))
      expect(controller.getState().persistScope).toBe("user")
      controller.handleKey(k("s"))
      expect(controller.getState().persistScope).toBe("project")
      controller.handleKey(k("s"))
      expect(controller.getState().persistScope).toBe("local")
      controller.handleKey(k("u"))
      expect(controller.getState().persistScope).toBe("user")
      controller.handleKey(k("p"))
      expect(controller.getState().persistScope).toBe("project")

      // Toggle `db-migrate` [off] with `Space` under `project` scope
      controller.handleKey(k("space", { sequence: " " }))
      expect(toggleCalls).toEqual([{ name: "db-migrate", enabled: false, scope: "project" }])
      expect(
        controller.getState().skills.find((s) => s.name === "db-migrate")?.enabled
      ).toBe(false)

      // Attempting `Enter` or `a` on a `[off]` skill must NOT invoke and must show helpful notice
      const enterBlocked = controller.handleKey(k("return"))
      expect("close" in enterBlocked ? enterBlocked.close : undefined).toBeUndefined()
      expect(invokeCalls).toHaveLength(0)
      expect(controller.getState().notice).toContain("is [off] — press Space to enable first")

      controller.handleKey(k("a"))
      expect(controller.getState().argsInputMode).toBe(false)
      expect(controller.getState().notice).toContain("is [off] — press Space to enable first")

      // Re-enable `db-migrate` with `t` under `user` scope
      controller.handleKey(k("u"))
      controller.handleKey(k("t"))
      expect(toggleCalls[1]).toEqual({ name: "db-migrate", enabled: true, scope: "user" })
      expect(
        controller.getState().skills.find((s) => s.name === "db-migrate")?.enabled
      ).toBe(true)

      // Verify `Space`, `t`, `f`, `s`, `u`, `p` inside `/` filterMode type literal characters instead of triggering shortcuts!
      controller.handleKey(k("/", { sequence: "/" }))
      typeText((ev) => controller.handleKey(ev), "safe ")
      expect(controller.getState().filterQuery).toBe("safe ")
      expect(toggleCalls).toHaveLength(2)
      controller.handleKey(k("escape"))
      expect(controller.getState().filterQuery).toBe("")

      // Cycle status filter `f`: `all -> enabled -> disabled -> all`
      expect(controller.getState().statusFilter).toBe("all")
      controller.handleKey(k("f"))
      expect(controller.getState().statusFilter).toBe("enabled")
      expect(filterSkillsForView(controller.getState()).every((s) => s.enabled !== false)).toBe(
        true
      )

      controller.handleKey(k("f"))
      expect(controller.getState().statusFilter).toBe("disabled")
      const disabledView = filterSkillsForView(controller.getState())
      expect(disabledView.map((s) => s.name).sort()).toEqual(["sentry-triage", "simplify"])

      // Disabled skills remain inspectable and re-enableable from the `disabled` filter!
      controller.handleKey(k("space", { sequence: " " }))
      expect(toggleCalls).toHaveLength(3)
      expect(toggleCalls[2]!.enabled).toBe(true)

      controller.handleKey(k("f"))
      expect(controller.getState().statusFilter).toBe("all")

      // Real OpenTUI `renderSkillsModal` frame verification via `bun` + `@opentui/core/testing`
      const renderScript = `
        import { createTestRenderer } from "@opentui/core/testing"
        import { BoxRenderable } from "@opentui/core"
        import { PSIONIC_DARK_THEME } from "./src/tui/theme.ts"
        import { createSkillsModalDescriptor, renderSkillsModal } from "./src/tui/modals/skillsModal.ts"

        const setup = await createTestRenderer({ width: 124, height: 38 })
        try {
          const { renderer } = setup
          const container = new BoxRenderable(renderer, { width: "100%", flexDirection: "column" })
          renderer.root.add(container)

          const { controller } = createSkillsModalDescriptor({
            previewViewportLines: 14,
            skills: [
              {
                name: "db-migrate",
                description: "Full long-form description",
                skillPath: "/repo/.agents/skills/db-migrate/SKILL.md",
                source: "workspace",
                enabled: true,
                sidecar: {
                  interface: {
                    displayName: "Schema Migrator",
                    shortDescription: "Safe zero-downtime DDL runner",
                    brandColor: "#22C55E",
                    defaultPrompt: "Run dry-run check"
                  },
                  policy: {
                    allowImplicitInvocation: false,
                    products: ["psionic-code"]
                  },
                  dependencies: {
                    tools: [
                      {
                        type: "mcp",
                        value: "postgres-mcp",
                        transport: "stdio",
                        command: "mcp-pg",
                        description: "Database schema reader"
                      }
                    ]
                  }
                },
                content: "# DB Migrate\\nRun migration safely."
              },
              {
                name: "simplify",
                description: "Simplify recent code",
                skillPath: "<bundled>:simplify",
                source: "bundled",
                enabled: false,
                content: "# Simplify"
              }
            ]
          })

          renderSkillsModal(renderer, container, PSIONIC_DARK_THEME, controller.getState())
          await setup.renderOnce()
          const frame1 = setup.captureCharFrame()
          for (const expected of [
            "[on]",
            "[off]",
            "/db-migrate (Schema Migrator)",
            "Safe zero-downtime DDL runner",
            "Local (.openagents/settings.local.json)",
            "Display Name: Schema Migrator (#22C55E)",
            "Default Prompt: Run dry-run check",
            "Policy: manual-only",
            "MCP Dependencies (1):",
            "postgres-mcp",
            "stdio",
            "mcp-pg",
            "Database schema reader"
          ]) {
            if (!frame1.includes(expected)) {
              throw new Error("Missing in initial SkillsModal frame: " + expected + "\\n" + frame1)
            }
          }

          // Switch scope to User ('u') and toggle 'db-migrate' [off] ('space')
          controller.handleKey({ name: "u", sequence: "u", ctrl: false, meta: false, shift: false })
          controller.handleKey({ name: "space", sequence: " ", ctrl: false, meta: false, shift: false })
          renderSkillsModal(renderer, container, PSIONIC_DARK_THEME, controller.getState())
          await setup.renderOnce()
          const frame2 = setup.captureCharFrame()
          for (const expected of [
            "0/2 enabled",
            "User (~/.openagents/psionic-code/settings.json)",
            "SKILL.md Preview [off]"
          ]) {
            if (!frame2.includes(expected)) {
              throw new Error("Missing in toggled SkillsModal frame: " + expected + "\\n" + frame2)
            }
          }

          process.stdout.write("CS02_CS06_SKILLS_MODAL_RENDER_OK")
        } finally {
          await setup.dispose()
        }
      `
      const renderOut = execFileSync("bun", ["-e", renderScript], {
        cwd: APP_ROOT,
        encoding: "utf8",
        timeout: 20_000
      })
      expect(renderOut).toContain("CS02_CS06_SKILLS_MODAL_RENDER_OK")
    })
  )

  it(
    "excludes disabled skills from CommandRegistry slash dispatch & autocomplete, and refreshes live session via Wave3ModalDispatcher without restart",
    withTempWorkspace(async ({ home, repo }) => {
      await preloadAllModalModules()

      const customSkillPath = path.join(repo, ".agents", "skills", "release-audit", "SKILL.md")
      writeFile(
        customSkillPath,
        [
          "---",
          "name: release-audit",
          "description: Audit release readiness",
          "---",
          "# Release Audit",
          "Check every gate before tagging."
        ].join("\n")
      )

      // Pre-seed `release-audit` as disabled in `.openagents/settings.local.json`
      writeSkillEnableRuleSync(
        { name: "release-audit", enabled: false },
        { scope: "local", cwd: repo, homeDir: home }
      )

      let cascade = loadSettingsCascade({
        cwd: repo,
        homeDir: home,
        trustedWorkspace: true
      })
      let allSkills = discoverSkills(repo, {
        homeDir: home,
        adminSkillsDir: null,
        settings: cascade.settings.skills,
        includeDisabled: true
      })

      const recordedInvocations: Array<{ readonly name: string; readonly source: string }> = []
      const commandRegistry = new CommandRegistry({
        skills: allSkills
      })
      const adapter = makeMinimalCommandAdapter(repo, () => allSkills, recordedInvocations)

      // 1. Disabled skill `release-audit` is omitted from slash descriptors & autocomplete,
      // and invoking `/release-audit` returns a clear settings message instead of expanding!
      expect(
        commandRegistry.toAutocompleteDescriptors().some((d) => d.name === "release-audit")
      ).toBe(false)
      expect(
        commandRegistry.toAutocompleteDescriptors().some((d) => d.name === "verify")
      ).toBe(true)

      const blockedDispatch = commandRegistry.dispatch("/release-audit", adapter)
      expect(blockedDispatch).toEqual({
        kind: "output",
        text: "Skill '/release-audit' is disabled in settings. Run /skills to enable it."
      })
      expect(recordedInvocations).toHaveLength(0)

      // 2. Open `/skills` via `Wave3ModalDispatcher`: disabled `release-audit` MUST appear as `[off]`
      // so the user can re-enable it live, and toggling updates disk + `commandRegistry` immediately!
      const notices: Array<string> = []
      const modalCoordinator = createChatAppModalCoordinator()
      const fakeSession = {
        getSettingsCascade: () => cascade,
        reloadSettingsCascade: () => {
          cascade = loadSettingsCascade({
            cwd: repo,
            homeDir: home,
            trustedWorkspace: true
          })
          allSkills = discoverSkills(repo, {
            homeDir: home,
            adminSkillsDir: null,
            settings: cascade.settings.skills,
            includeDisabled: true
          })
          return cascade
        },
        getSkills: () => allSkills.filter((s) => s.enabled !== false),
        getCommandRegistry: () => commandRegistry
      } as unknown as ChatSession

      const dispatcher = createWave3ModalDispatcher({
        modalCoordinator,
        getSession: () => fakeSession,
        getMcpManager: () => ({ listServers: () => [] }) as unknown as McpManager,
        getKeymapDispatcher: () => ({}) as unknown as KeymapDispatcher,
        getCwd: () => repo,
        getHomeDir: () => home,
        getThemeName: () => "dark",
        getScreenMode: () => "fullscreen",
        getEffort: () => "high",
        getReducedMotion: () => true,
        onNotice: (msg) => notices.push(msg)
      })

      expect(dispatcher.openModal("skills")).toBe(true)
      const topEntry = modalCoordinator.stack.top()
      expect(topEntry?.descriptor.kind).toBe("skills-modal")

      const getModalState = () => topEntry!.descriptor.getState() as SkillsModalState
      const initialModalSkill = getModalState().skills.find((s) => s.name === "release-audit")
      expect(initialModalSkill).toBeDefined()
      expect(initialModalSkill?.enabled).toBe(false)

      // Navigate to `release-audit` and press `Space` to re-enable in `local` settings
      const targetIdx = filterSkillsForView(getModalState()).findIndex(
        (s) => s.name === "release-audit"
      )
      expect(targetIdx).toBeGreaterThanOrEqual(0)
      for (let i = 0; i < targetIdx; i += 1) {
        modalCoordinator.dispatchKey(k("down"))
      }
      modalCoordinator.dispatchKey(k("space", { sequence: " " }))

      // Verify persisted on disk AND immediately active in `commandRegistry` without restarting!
      const persistedAfterEnable = JSON.parse(
        fs.readFileSync(path.join(repo, ".openagents", "settings.local.json"), "utf8")
      ) as { readonly skills: { readonly rules: ReadonlyArray<SkillEnableRule> } }
      expect(persistedAfterEnable.skills.rules).toEqual([
        { name: "release-audit", enabled: true }
      ])
      expect(notices.some((n) => n.includes("/release-audit enabled [on]"))).toBe(true)
      expect(
        commandRegistry.toAutocompleteDescriptors().some((d) => d.name === "release-audit")
      ).toBe(true)

      const enabledDispatch = commandRegistry.dispatch("/release-audit ship-v1", adapter)
      expect(enabledDispatch.kind).toBe("prompt")
      if (enabledDispatch.kind === "prompt") {
        expect(enabledDispatch.prompt).toContain('<skill name="release-audit"')
        expect(enabledDispatch.prompt).toContain("User request: ship-v1")
      }
      expect(recordedInvocations).toEqual([{ name: "release-audit", source: "slash" }])

      // Toggle `release-audit` back `[off]` via `t` in the open modal -> immediately disabled again!
      modalCoordinator.dispatchKey(k("t"))
      expect(
        commandRegistry.toAutocompleteDescriptors().some((d) => d.name === "release-audit")
      ).toBe(false)
      expect(commandRegistry.dispatch("/release-audit", adapter)).toEqual({
        kind: "output",
        text: "Skill '/release-audit' is disabled in settings. Run /skills to enable it."
      })

      // Also verify helper `createSkillsModalDescriptor` works standalone with `SkillModalItem`
      const standaloneItems: ReadonlyArray<SkillModalItem> = [
        {
          name: "demo",
          description: "Demo skill",
          skillPath: customSkillPath,
          source: "workspace"
        }
      ]
      expect(createSkillsModalDescriptor({ skills: standaloneItems }).controller.getState().skills[0]?.enabled).toBe(
        true
      )
    })
  )
})
