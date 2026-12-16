import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { describe, expect, it } from "vitest"
import type { CustomAgentProfile } from "../src/agents/customProfiles.ts"
import { HOOK_EVENT_NAMES, type HookDefinition } from "../src/hooks/schema.ts"
import type { RejectedPluginRecord } from "../src/plugins/loader.ts"
import { createModalStackController, type ModalKeyInput } from "../src/tui/modalPrimitives.ts"
import {
  BUILTIN_SUBAGENT_PROFILES,
  createAgentsModalDescriptor,
  serializeCustomAgentMarkdown,
  validateAgentName,
  type CreatedAgentPayload
} from "../src/tui/modals/agentsModal.ts"
import {
  buildSampleHookPayload,
  createHooksModalDescriptor
} from "../src/tui/modals/hooksModal.ts"
import {
  createPluginsModalDescriptor,
  type DiscoverPluginEntry,
  type InstalledPluginViewItem,
  type PluginMarketplaceEntry
} from "../src/tui/modals/pluginsModal.ts"
import {
  createSkillsModalDescriptor,
  type SkillModalItem
} from "../src/tui/modals/skillsModal.ts"

function k(
  name: string,
  extra: Partial<ModalKeyInput> = {}
): ModalKeyInput {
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

describe("Wave 3D — Management Modals (/plugins, /hooks, /agents, /skills)", () => {
  it("pluginsModal manages Installed/Discover/Marketplaces/Errors tabs, filter, toggle, install & uninstall", () => {
    const installed: ReadonlyArray<InstalledPluginViewItem> = [
      {
        name: "lint-kit",
        version: "1.2.0",
        description: "Local linter integration",
        layer: "project",
        enabled: true,
        rootDir: "/repo/.openagents/plugins/lint-kit",
        manifestPath: "/repo/.openagents/plugins/lint-kit/plugin.json",
        commandCount: 2,
        skillCount: 1,
        agentCount: 0,
        hookCount: 1,
        mcpServerCount: 0,
        lspServerCount: 1
      },
      {
        name: "corp-guard",
        version: "0.9.0",
        description: "Managed policy plugin",
        layer: "managed",
        enabled: true,
        rootDir: "/etc/psionic/plugins/corp-guard",
        manifestPath: "/etc/psionic/plugins/corp-guard/plugin.json",
        commandCount: 0,
        skillCount: 0,
        agentCount: 0,
        hookCount: 2,
        mcpServerCount: 0,
        lspServerCount: 0
      }
    ]
    const discover: ReadonlyArray<DiscoverPluginEntry> = [
      {
        name: "rust-analyzer-pack",
        version: "2.0.1",
        description: "Rust LSP & cargo skills",
        marketplace: "local-registry",
        source: "/tmp/plugins/rust-analyzer-pack",
        tags: ["rust", "lsp"]
      }
    ]
    const marketplaces: ReadonlyArray<PluginMarketplaceEntry> = [
      {
        id: "local-reg",
        name: "Local Registry",
        source: "file:///Users/dev/.openagents/marketplaces/local.json",
        enabled: true,
        pluginCount: 12
      }
    ]
    const errors: ReadonlyArray<RejectedPluginRecord> = [
      {
        name: "broken-plugin",
        layer: "user",
        manifestPath: "/tmp/broken/plugin.json",
        code: "invalid_manifest",
        reason: "Missing required version field"
      }
    ]

    const toggled: Array<{ name: string; enabled: boolean }> = []
    const uninstalled: Array<string> = []
    const installedEvents: Array<string> = []
    const marketToggled: Array<{ id: string; enabled: boolean }> = []

    const { controller, descriptor } = createPluginsModalDescriptor({
      installed,
      discover,
      marketplaces,
      errors,
      onToggleEnable: (name, enabled) => toggled.push({ name, enabled }),
      onUninstall: (name) => uninstalled.push(name),
      onInstall: (entry) => installedEvents.push(entry.name),
      onToggleMarketplace: (id, enabled) => marketToggled.push({ id, enabled })
    })

    const stack = createModalStackController()
    stack.push(descriptor)

    // Toggle enable/disable on first plugin
    stack.dispatchKey(k("space", { sequence: " " }))
    expect(controller.getState().installed[0]?.enabled).toBe(false)
    expect(toggled).toEqual([{ name: "lint-kit", enabled: false }])

    // Inspect detail & toggle back
    stack.dispatchKey(k("return"))
    expect(controller.getState().inspecting).toBe(true)
    stack.dispatchKey(k("escape"))
    expect(controller.getState().inspecting).toBe(false)

    // Managed plugin refuses uninstall
    stack.dispatchKey(k("down"))
    stack.dispatchKey(k("u"))
    expect(controller.getState().confirmUninstallName).toBeUndefined()
    expect(controller.getState().notice).toContain("Managed plugin")

    // Uninstall project plugin with confirmation
    stack.dispatchKey(k("up"))
    stack.dispatchKey(k("u"))
    expect(controller.getState().confirmUninstallName).toBe("lint-kit")
    stack.dispatchKey(k("y"))
    expect(uninstalled).toEqual(["lint-kit"])
    expect(controller.getState().installed.map((p) => p.name)).toEqual(["corp-guard"])

    // Switch to Discover tab and install
    stack.dispatchKey(k("tab"))
    expect(controller.getState().activeTabId).toBe("discover")
    stack.dispatchKey(k("return"))
    expect(installedEvents).toEqual(["rust-analyzer-pack"])
    expect(controller.getState().installed.some((p) => p.name === "rust-analyzer-pack")).toBe(true)

    // Switch to Marketplaces tab and toggle
    stack.dispatchKey(k("tab"))
    expect(controller.getState().activeTabId).toBe("marketplaces")
    stack.dispatchKey(k("space", { sequence: " " }))
    expect(marketToggled).toEqual([{ id: "local-reg", enabled: false }])

    // Switch to Errors tab
    stack.dispatchKey(k("tab"))
    expect(controller.getState().activeTabId).toBe("errors")
    expect(controller.getState().errors.length).toBe(1)

    // Filter mode
    stack.dispatchKey(k("/", { sequence: "/" }))
    typeText((key) => stack.dispatchKey(key), "broken")
    stack.dispatchKey(k("return"))
    expect(controller.getState().filterQuery).toBe("broken")

    // Esc clears filter first, second Esc closes modal
    stack.dispatchKey(k("escape"))
    expect(controller.getState().filterQuery).toBe("")
    expect(stack.isOpen()).toBe(true)
    stack.dispatchKey(k("escape"))
    expect(stack.isOpen()).toBe(false)
  })

  it("hooksModal lists all 27 HOOK_EVENT_NAMES, supports CRUD for command/http/prompt/agent & real dryRunHooks", () => {
    const initialHooks: ReadonlyArray<HookDefinition> = [
      {
        name: "lint-bash",
        event: "PreToolUse",
        type: "command",
        matcher: "bash",
        command: "echo ok",
        source: "projectSettings",
        onFailure: "block"
      },
      {
        name: "webhook-audit",
        event: "PreToolUse",
        type: "http",
        matcher: "*",
        url: "http://127.0.0.1:9999/hook",
        async: true,
        source: "localSettings"
      }
    ]

    const added: Array<HookDefinition> = []
    const updated: Array<{ idx: number; hook: HookDefinition }> = []
    const deleted: Array<HookDefinition> = []

    const { controller } = createHooksModalDescriptor({
      hooks: initialHooks,
      initialEvent: "PreToolUse",
      onAddHook: (h) => added.push(h),
      onUpdateHook: (idx, hook) => updated.push({ idx, hook }),
      onDeleteHook: (_idx, removed) => deleted.push(removed)
    })

    // All 27 events are present and build valid sample payloads
    expect(controller.getState().events.length).toBe(27)
    expect(HOOK_EVENT_NAMES.length).toBe(27)
    for (const eventName of HOOK_EVENT_NAMES) {
      const sample = buildSampleHookPayload(eventName, { subject: "bash" })
      expect(sample.event).toBe(eventName)
    }

    // Dry-run matches both PreToolUse hooks for subject "bash"
    const reportBash = controller.runDryRunForSelectedEvent("bash")
    expect(reportBash.matchedCount).toBe(2)
    expect(reportBash.syncMatchedCount).toBe(1)
    expect(reportBash.asyncMatchedCount).toBe(1)
    expect(reportBash.invalidMatchedCount).toBe(0)

    // Dry-run with subject "read" skips bash-only hook
    const reportRead = controller.runDryRunForSelectedEvent("read")
    expect(reportRead.matchedCount).toBe(1)
    expect(reportRead.entries.find((e) => e.hookName === "lint-bash")?.skipReason).toBe(
      "matcher_mismatch"
    )

    // Add a new `agent` hook via CRUD editor
    controller.handleKey(k("a"))
    expect(controller.getState().editor?.mode).toBe("add")
    typeText((key) => controller.handleKey(key), "guard-agent")
    controller.handleKey(k("down")) // type field
    // command -> http -> prompt -> agent
    controller.handleKey(k("right"))
    expect(controller.getState().editor?.type).toBe("http")
    controller.handleKey(k("right"))
    expect(controller.getState().editor?.type).toBe("prompt")
    controller.handleKey(k("right"))
    expect(controller.getState().editor?.type).toBe("agent")
    controller.handleKey(k("down")) // matcher
    controller.handleKey(k("down")) // target (prompt)
    typeText((key) => controller.handleKey(key), "Verify no secrets are staged")
    controller.handleKey(k("s", { ctrl: true }))

    expect(added.length).toBe(1)
    expect(added[0]?.type).toBe("agent")
    expect(added[0]?.name).toBe("guard-agent")
    expect(added[0]?.prompt).toBe("Verify no secrets are staged")

    // Edit newly added hook (switch to prompt backend)
    expect(controller.getState().activeTabId).toBe("hooks")
    controller.handleKey(k("e"))
    expect(controller.getState().editor?.mode).toBe("edit")
    controller.handleKey(k("down")) // type
    controller.handleKey(k("left")) // agent -> prompt
    controller.handleKey(k("s", { ctrl: true }))
    expect(updated.length).toBe(1)
    expect(updated[0]?.hook.type).toBe("prompt")

    // Delete hook with confirmation
    controller.handleKey(k("d"))
    expect(controller.getState().confirmDeleteIndex).toBeDefined()
    controller.handleKey(k("y"))
    expect(deleted.length).toBe(1)
    expect(controller.getState().hooks.length).toBe(2)
  })

  it("agentsModal browses built-in & custom subagents and completes multi-step Create-Agent wizard", () => {
    const custom: ReadonlyArray<CustomAgentProfile> = [
      {
        name: "sql-reviewer",
        description: "Checks SQL migrations",
        systemPrompt: "Review SQL migrations carefully.",
        filePath: "/repo/.agents/agents/sql-reviewer.md",
        realPath: "/repo/.agents/agents/sql-reviewer.md",
        tier: "project",
        allowedTools: ["read", "grep"],
        model: "inherit"
      }
    ]
    let createdPayload: CreatedAgentPayload | undefined
    const deletedNames: Array<string> = []

    const { controller } = createAgentsModalDescriptor({
      customProfiles: custom,
      cwd: "/repo",
      homeDir: "/Users/dev",
      onCreateAgent: (payload) => {
        createdPayload = payload
      },
      onDeleteAgent: (profile) => deletedNames.push(profile.name)
    })

    expect(controller.getState().builtins.length).toBe(BUILTIN_SUBAGENT_PROFILES.length)
    // Verify name validator rejects invalid/duplicate names
    expect(validateAgentName("Bad Name", new Set()).ok).toBe(false)
    expect(validateAgentName("explore", new Set(["explore"])).ok).toBe(false)
    expect(validateAgentName("perf-auditor", new Set(["explore"])).ok).toBe(true)

    // Delete built-in blocked
    controller.handleKey(k("d"))
    expect(controller.getState().notice).toContain("cannot be deleted")

    // Switch to Custom tab and delete custom agent
    controller.handleKey(k("tab")) // builtin
    controller.handleKey(k("tab")) // custom
    expect(controller.getState().activeTabId).toBe("custom")
    controller.handleKey(k("d"))
    expect(deletedNames).toEqual(["sql-reviewer"])

    // Open Create-Agent wizard with 'c'
    controller.handleKey(k("c"))
    expect(controller.getState().activeTabId).toBe("create")

    // Step 1: name
    typeText((key) => controller.handleKey(key), "perf-auditor")
    controller.handleKey(k("return"))
    expect(controller.getState().wizard.stepIndex).toBe(1)

    // Step 2: scope (toggle project -> user)
    controller.handleKey(k("space", { sequence: " " }))
    expect(controller.getState().wizard.scope).toBe("user")
    controller.handleKey(k("return"))

    // Step 3: description
    typeText((key) => controller.handleKey(key), "Profiles hot loops and memory allocations")
    controller.handleKey(k("return"))

    // Step 4: tools (toggle bash on)
    for (let i = 0; i < 6; i += 1) controller.handleKey(k("down")) // index 6 = bash
    controller.handleKey(k("space", { sequence: " " }))
    expect(controller.getState().wizard.selectedTools).toContain("bash")
    controller.handleKey(k("return"))

    // Step 5: prompt
    typeText((key) => controller.handleKey(key), "Inspect hot functions and suggest zero-alloc fixes.")
    controller.handleKey(k("return"))
    expect(controller.getState().wizard.stepIndex).toBe(5)

    // Step 6: confirm
    const outcome = controller.handleKey(k("return"))
    expect(outcome.handled && outcome.close).toBe(true)
    expect(createdPayload).toBeDefined()
    expect(createdPayload?.name).toBe("perf-auditor")
    expect(createdPayload?.scope).toBe("user")
    expect(createdPayload?.filePath).toBe(
      "/Users/dev/.openagents/psionic-code/agents/perf-auditor.md"
    )
    expect(createdPayload?.markdown).toContain("name: perf-auditor")
    expect(createdPayload?.markdown).toContain("model: inherit")

    const md = serializeCustomAgentMarkdown({
      name: "demo",
      description: "Demo agent",
      allowedTools: ["read", "grep"],
      prompt: "Be concise."
    })
    expect(md).toContain("allowed-tools: [read, grep]")
  })

  it("skillsModal groups by source, filters triggers, loads SKILL.md preview & invokes with args", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "w3d-skills-"))
    const skillFile = path.join(tmpDir, "SKILL.md")
    const skillBody = [
      "---",
      "name: release-check",
      "description: Verify local build purity",
      "---",
      "# Release Check",
      ...Array.from({ length: 18 }, (_, i) => `Step ${i + 1}: verify invariant`)
    ].join("\n")
    fs.writeFileSync(skillFile, skillBody, "utf8")

    try {
      const skills: ReadonlyArray<SkillModalItem> = [
        {
          name: "release-check",
          description: "Verify local build purity",
          skillPath: skillFile,
          source: "workspace",
          paths: ["scripts/**"],
          argumentHint: "[--strict]"
        },
        {
          name: "verify",
          description: "Run project checks and test suite",
          skillPath: "<bundled>:verify",
          source: "bundled",
          content: "# /verify\nRuns typecheck and unit tests."
        }
      ]

      const invoked: Array<{ name: string; args: string }> = []
      const { controller } = createSkillsModalDescriptor({
        skills,
        previewViewportLines: 6,
        onInvoke: (skill, args) => invoked.push({ name: skill.name, args })
      })

      expect(controller.getState().previewContent).toContain("# Release Check")

      // Scroll preview
      controller.handleKey(k("pagedown"))
      expect(controller.getState().previewScrollOffset).toBeGreaterThan(0)

      // Filter by trigger / description
      controller.handleKey(k("/", { sequence: "/" }))
      typeText((key) => controller.handleKey(key), "verify")
      controller.handleKey(k("return"))
      expect(controller.getState().filterQuery).toBe("verify")

      // Invoke with inline args ('a')
      controller.handleKey(k("a"))
      typeText((key) => controller.handleKey(key), "--strict")
      const res = controller.handleKey(k("return"))
      expect(res.handled && res.close).toBe(true)
      expect(invoked).toEqual([{ name: "release-check", args: "--strict" }])
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})
