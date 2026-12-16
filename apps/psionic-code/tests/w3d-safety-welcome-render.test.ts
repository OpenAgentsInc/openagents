import { execFileSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"
import { FORBIDDEN_BUNDLE_STRINGS } from "../scripts/verify-local-bundle.ts"
import { LARGE_INSTRUCTION_ADVISORY_CHARS } from "../src/chat/instructions.ts"
import type { SettingsWarning } from "../src/runtime/settingsCascade.ts"
import { createModalStackController, type ModalKeyInput } from "../src/tui/modalPrimitives.ts"
import {
  createBypassPermissionsDialogDescriptor,
  createInvalidSettingsDialogDescriptor,
  createMCPServerMultiselectDialogDescriptor,
  createWorktreeExitDialogDescriptor
} from "../src/tui/modals/safetyGuards.ts"
import {
  buildStartupStatusNotices,
  computeWelcomeCardLayout,
  formatRelativeTime,
  formatWelcomeCardLines
} from "../src/tui/welcomeCard.ts"

const HERE = path.dirname(fileURLToPath(import.meta.url))
const PKG_DIR = path.resolve(HERE, "..")

function k(name: string, extra: Partial<ModalKeyInput> = {}): ModalKeyInput {
  return {
    name,
    sequence: extra.sequence ?? (name.length === 1 ? name : ""),
    ctrl: extra.ctrl ?? false,
    meta: extra.meta ?? false,
    shift: extra.shift ?? false
  }
}

describe("Wave 3D — 4 Safety Guards, WelcomeCard, Purity & OpenTUI Live Render", () => {
  it("BypassPermissionsDialog defaults to cancel, blocks stack & requires explicit confirmation", () => {
    const stack = createModalStackController()
    const { descriptor } = createBypassPermissionsDialogDescriptor({
      currentMode: "default",
      cwd: "/repo"
    })
    stack.push(descriptor)
    expect(stack.hasBlocking()).toBe(true)

    // Esc safely cancels
    const esc = stack.dispatchKey(k("escape"))
    expect(esc.handled && esc.close).toBe(true)
    if (esc.handled && esc.close) {
      expect(esc.result).toEqual({ confirmed: false, action: "cancel" })
    }

    // Explicit down -> Enter confirms
    const d2 = createBypassPermissionsDialogDescriptor({ currentMode: "acceptEdits" })
    stack.push(d2.descriptor)
    stack.dispatchKey(k("down"))
    const confirmed = stack.dispatchKey(k("return"))
    expect(confirmed.handled && confirmed.close).toBe(true)
    if (confirmed.handled && confirmed.close) {
      expect(confirmed.result).toEqual({ confirmed: true, action: "confirm" })
    }
  })

  it("InvalidSettingsDialog lists warnings, scrolls & supports recovery actions", () => {
    const warnings: ReadonlyArray<SettingsWarning> = Array.from({ length: 8 }, (_, i) => ({
      code: "malformed_json",
      layer: i % 2 === 0 ? "project" : "user",
      filePath: `/repo/.psionic/settings-${i}.json`,
      message: `Unexpected token at line ${i + 1}`
    }))

    const { controller } = createInvalidSettingsDialogDescriptor({
      warnings,
      maxVisibleErrors: 3
    })
    expect(controller.getState().options.map((o) => o.action)).toEqual([
      "continue-defaults",
      "open-editor",
      "reset-file",
      "exit"
    ])

    controller.handleKey(k("pagedown"))
    expect(controller.getState().scrollOffset).toBe(3)
    controller.handleKey(k("pageup"))
    expect(controller.getState().scrollOffset).toBe(0)

    // Quick-pick '2' selects open-editor
    const res = controller.handleKey(k("2"))
    expect(res.handled && res.close).toBe(true)
    if (res.handled && res.close) {
      expect(res.result?.action).toBe("open-editor")
      expect(res.result?.targetFilePath).toBe("/repo/.psionic/settings-0.json")
    }
  })

  it("MCPServerMultiselectDialog toggles per-server approval, supports all/none & Esc reject-all", () => {
    const servers = [
      { name: "postgres", transport: "stdio" as const, target: "npx pg-mcp", sourcePath: ".mcp.json" },
      { name: "linear", transport: "http" as const, target: "https://mcp.linear.app", sourcePath: ".mcp.json" },
      { name: "docs", transport: "sse" as const, target: "http://127.0.0.1:4100/sse", sourcePath: ".mcp.json" }
    ]

    const { controller } = createMCPServerMultiselectDialogDescriptor({ servers })
    // Select first & third
    controller.handleKey(k("space", { sequence: " " }))
    controller.handleKey(k("down"))
    controller.handleKey(k("down"))
    controller.handleKey(k("space", { sequence: " " }))
    const res = controller.handleKey(k("return"))
    expect(res.handled && res.close).toBe(true)
    if (res.handled && res.close) {
      expect(res.result).toEqual({
        action: "confirm",
        approved: ["postgres", "docs"],
        rejected: ["linear"]
      })
    }

    // Select all then Esc rejects all
    const d2 = createMCPServerMultiselectDialogDescriptor({ servers })
    d2.controller.handleKey(k("a"))
    expect(d2.controller.getState().approvedNames.length).toBe(3)
    const rej = d2.controller.handleKey(k("escape"))
    expect(rej.handled && rej.close).toBe(true)
    if (rej.handled && rej.close) {
      expect(rej.result).toEqual({
        action: "reject-all",
        approved: [],
        rejected: ["postgres", "linear", "docs"]
      })
    }
  })

  it("WorktreeExitDialog warns on dirty worktree and returns keep / discard / cancel", () => {
    const baseOpts = {
      worktreePath: "/tmp/wt-feature",
      branchLabel: "wt/feature",
      statusLines: [" M src/index.ts", "?? notes.txt"]
    }
    const dKeep = createWorktreeExitDialogDescriptor(baseOpts)
    const keepRes = dKeep.controller.handleKey(k("return"))
    expect(keepRes.handled && keepRes.close && keepRes.result?.choice).toBe("keep")

    const dDiscard = createWorktreeExitDialogDescriptor(baseOpts)
    const discardRes = dDiscard.controller.handleKey(k("2"))
    expect(discardRes.handled && discardRes.close && discardRes.result?.choice).toBe("discard")

    const dCancel = createWorktreeExitDialogDescriptor(baseOpts)
    const cancelRes = dCancel.controller.handleKey(k("escape"))
    expect(cancelRes.handled && cancelRes.close && cancelRes.result?.choice).toBe("cancel")
  })

  it("WelcomeCard adapts cleanly between wide (>=80 cols) and narrow (<80 cols) with local StatusNotices", () => {
    const nowMs = Date.parse("2026-12-16T18:30:00.000Z")
    expect(formatRelativeTime("2026-12-16T18:25:00.000Z", nowMs)).toBe("5m ago")

    const notices = buildStartupStatusNotices({
      cwd: "/Users/dev",
      homeDir: "/Users/dev",
      totalInstructionChars: LARGE_INSTRUCTION_ADVISORY_CHARS + 4000,
      invalidSettingsCount: 1,
      untrustedWorkspaceWarning: "Workspace not yet trusted.",
      failedMcpServers: 2,
      hostShellSandboxEnabled: true
    })
    expect(notices.map((n) => n.code)).toEqual([
      "home_dir_workspace",
      "large_instructions",
      "invalid_settings",
      "untrusted_workspace",
      "mcp_failures",
      "sandbox_active"
    ])

    const input = {
      version: "0.2.0",
      modelName: "PQ4A",
      endpointUrl: "http://127.0.0.1:8093/v1",
      reasoningEffort: "high",
      cwd: "/Users/dev/work/openagents",
      homeDir: "/Users/dev",
      gitBranch: "main",
      recentSessions: [
        {
          sessionId: "s-1",
          updatedAt: "2026-12-16T18:10:00.000Z",
          firstPrompt: "Wire up Wave 3 modals",
          turns: 6
        }
      ],
      statusNotices: notices,
      nowMs
    }

    const wideLayout = computeWelcomeCardLayout(input, 104)
    expect(wideLayout.mode).toBe("wide")
    const wideLines = formatWelcomeCardLines(input, 104)
    expect(wideLines[0]).toContain("┬") // 2-column top border
    expect(wideLines.join("\n")).toContain("http://127.0.0.1:8093/v1")
    expect(wideLines.join("\n")).toContain("Wire up Wave 3 modals")
    expect(wideLines.join("\n")).toContain("/resume for more")
    for (const line of wideLines) {
      expect(line.length).toBeLessThanOrEqual(104)
    }

    const narrowLayout = computeWelcomeCardLayout(input, 60)
    expect(narrowLayout.mode).toBe("narrow")
    const narrowLines = formatWelcomeCardLines(input, 60)
    expect(narrowLines[0]).not.toContain("┬") // single-column stacked
    for (const line of narrowLines) {
      expect(line.length).toBeLessThanOrEqual(60)
    }
  })

  it("all 10 Wave 3D source files contain zero forbidden cloud/BYOK/non-Psionic/tbench strings", () => {
    const ownedFiles = [
      "src/tui/modals/pluginsModal.ts",
      "src/tui/modals/hooksModal.ts",
      "src/tui/modals/agentsModal.ts",
      "src/tui/modals/skillsModal.ts",
      "src/tui/modals/memoryModal.ts",
      "src/tui/modals/sandboxModal.ts",
      "src/tui/modals/teamModal.ts",
      "src/tui/modals/exportModal.ts",
      "src/tui/modals/safetyGuards.ts",
      "src/tui/welcomeCard.ts"
    ]
    for (const rel of ownedFiles) {
      const text = fs.readFileSync(path.join(PKG_DIR, rel), "utf8").toLowerCase()
      for (const forbidden of FORBIDDEN_BUNDLE_STRINGS) {
        expect(text, `Forbidden string '${forbidden}' found in ${rel}`).not.toContain(
          forbidden.toLowerCase()
        )
      }
      expect(text, `Forbidden '/login' nudge found in ${rel}`).not.toContain("/login")
      expect(text, `Forbidden 'ollama' reference found in ${rel}`).not.toContain("ollama")
      expect(text, `Forbidden 'lm studio' reference found in ${rel}`).not.toContain("lm studio")
    }
  })

  it("renders all 8 management modals, 4 safety guards & wide/narrow WelcomeCard in real OpenTUI", () => {
    const smokeScript = `
      import { createTestRenderer } from "@opentui/core/testing"
      import { BoxRenderable } from "@opentui/core"
      import { DARKLIT_PSIONIC_THEME } from "./src/tui/theme.ts"
      import { createPluginsModalDescriptor, renderPluginsModal } from "./src/tui/modals/pluginsModal.ts"
      import { createHooksModalDescriptor, renderHooksModal } from "./src/tui/modals/hooksModal.ts"
      import { createAgentsModalDescriptor, renderAgentsModal } from "./src/tui/modals/agentsModal.ts"
      import { createSkillsModalDescriptor, renderSkillsModal } from "./src/tui/modals/skillsModal.ts"
      import { createMemoryModalDescriptor, renderMemoryModal } from "./src/tui/modals/memoryModal.ts"
      import { createSandboxModalDescriptor, renderSandboxModal } from "./src/tui/modals/sandboxModal.ts"
      import { createTeamModalDescriptor, renderTeamModal } from "./src/tui/modals/teamModal.ts"
      import { createExportModalDescriptor, renderExportModal } from "./src/tui/modals/exportModal.ts"
      import {
        createBypassPermissionsDialogDescriptor,
        renderBypassPermissionsDialog,
        createInvalidSettingsDialogDescriptor,
        renderInvalidSettingsDialog,
        createMCPServerMultiselectDialogDescriptor,
        renderMCPServerMultiselectDialog,
        createWorktreeExitDialogDescriptor,
        renderWorktreeExitDialog
      } from "./src/tui/modals/safetyGuards.ts"
      import { renderWelcomeCard, buildStartupStatusNotices } from "./src/tui/welcomeCard.ts"

      const setup = await createTestRenderer({ width: 104, height: 34 })
      try {
        const { renderer } = setup
        const container = new BoxRenderable(renderer, { width: "100%", flexDirection: "column" })
        renderer.root.add(container)

        const assertFrame = async (label, mustInclude) => {
          await setup.renderOnce()
          const frame = setup.captureCharFrame()
          for (const needle of mustInclude) {
            if (!frame.includes(needle)) {
              throw new Error(label + " missing expected text: " + needle)
            }
          }
        }

        // 1. PluginsModal
        const plugins = createPluginsModalDescriptor({
          installed: [{
            name: "fmt-kit", version: "1.0.0", description: "Formatter", layer: "project",
            enabled: true, rootDir: "/repo/p", manifestPath: "/repo/p/plugin.json",
            commandCount: 1, skillCount: 0, agentCount: 0, hookCount: 0, mcpServerCount: 0, lspServerCount: 0
          }]
        })
        renderPluginsModal(renderer, container, DARKLIT_PSIONIC_THEME, plugins.controller.getState())
        await assertFrame("PluginsModal", ["Plugins", "fmt-kit", "Discover", "Marketplaces"])

        // 2. HooksModal
        const hooks = createHooksModalDescriptor({
          hooks: [{ name: "pre-check", event: "PreToolUse", type: "command", command: "echo hi" }]
        })
        renderHooksModal(renderer, container, DARKLIT_PSIONIC_THEME, hooks.controller.getState())
        await assertFrame("HooksModal", ["Lifecycle Hooks", "27 events", "PreToolUse"])

        // 3. AgentsModal
        const agents = createAgentsModalDescriptor()
        renderAgentsModal(renderer, container, DARKLIT_PSIONIC_THEME, agents.controller.getState())
        await assertFrame("AgentsModal", ["Subagents", "explore", "+ Create"])

        // 4. SkillsModal
        const skills = createSkillsModalDescriptor({
          skills: [{ name: "verify", description: "Run tests", skillPath: "<bundled>:verify", source: "bundled", content: "# Verify Skill" }]
        })
        renderSkillsModal(renderer, container, DARKLIT_PSIONIC_THEME, skills.controller.getState())
        await assertFrame("SkillsModal", ["Skills", "/verify", "Verify Skill"])

        // 5. MemoryModal
        const memory = createMemoryModalDescriptor({
          hierarchyEntries: [{
            id: "1", label: "AGENTS.md", filePath: "/repo/AGENTS.md", category: "project",
            exists: true, bytes: 1200, estimatedTokens: 300, largeAdvisory: false
          }]
        })
        renderMemoryModal(renderer, container, DARKLIT_PSIONIC_THEME, memory.controller.getState())
        await assertFrame("MemoryModal", ["Memory & Instructions", "AGENTS.md", "300 tok"])

        // 6. SandboxModal
        const sandbox = createSandboxModalDescriptor({ cwd: "/repo" })
        renderSandboxModal(renderer, container, DARKLIT_PSIONIC_THEME, sandbox.controller.getState())
        await assertFrame("SandboxModal", ["Unsandboxed full-access bash by default", "Opt-in Host Shell Sandbox"])

        // 7. TeamModal
        const team = createTeamModalDescriptor({
          teamName: "Alpha",
          members: [{
            id: "w1", name: "builder", role: "general", kind: "subagent", status: "running",
            model: "local/pq4a", turnCount: 1, toolCount: 2, tokenCount: 500, unreadMessages: 0
          }]
        })
        renderTeamModal(renderer, container, DARKLIT_PSIONIC_THEME, team.controller.getState())
        await assertFrame("TeamModal", ["Team — Alpha", "[RUNNING]", "builder"])

        // 8. ExportModal (Options tab + Preview tab)
        const exp = createExportModalDescriptor({
          sessionId: "s-1", cwd: "/repo", model: "local/pq4a",
          history: [{ role: "user", content: "Hello local Psionic" }]
        })
        renderExportModal(renderer, container, DARKLIT_PSIONIC_THEME, exp.controller.getState())
        await assertFrame("ExportModal options", ["Export Conversation", "Markdown (.md)", "# Psionic Code Session"])
        exp.controller.handleKey({ name: "tab", sequence: "\\t", ctrl: false, meta: false, shift: false })
        renderExportModal(renderer, container, DARKLIT_PSIONIC_THEME, exp.controller.getState())
        await assertFrame("ExportModal preview", ["Hello local Psionic"])

        // 9-12. 4 Safety Guards
        const bypass = createBypassPermissionsDialogDescriptor({ currentMode: "default" })
        renderBypassPermissionsDialog(renderer, container, DARKLIT_PSIONIC_THEME, bypass.controller.getState())
        await assertFrame("BypassPermissionsDialog", ["bypassPermissions", "without confirmation"])

        const invalid = createInvalidSettingsDialogDescriptor({
          warnings: [{ code: "malformed_json", layer: "project", filePath: "/repo/.psionic/settings.json", message: "Bad JSON" }]
        })
        renderInvalidSettingsDialog(renderer, container, DARKLIT_PSIONIC_THEME, invalid.controller.getState())
        await assertFrame("InvalidSettingsDialog", ["Invalid Settings Detected", "Bad JSON"])

        const mcp = createMCPServerMultiselectDialogDescriptor({
          servers: [{ name: "sqlite", transport: "stdio", target: "mcp-sqlite", sourcePath: ".mcp.json" }]
        })
        renderMCPServerMultiselectDialog(renderer, container, DARKLIT_PSIONIC_THEME, mcp.controller.getState())
        await assertFrame("MCPServerMultiselectDialog", ["New Project MCP Servers", "sqlite"])

        const wt = createWorktreeExitDialogDescriptor({
          worktreePath: "/tmp/wt-1", branchLabel: "wt/fix", statusLines: [" M app.ts"]
        })
        renderWorktreeExitDialog(renderer, container, DARKLIT_PSIONIC_THEME, wt.controller.getState())
        await assertFrame("WorktreeExitDialog", ["Dirty Git Worktree", "Keep worktree", "Discard worktree"])

        // 13. WelcomeCard wide & narrow
        const notices = buildStartupStatusNotices({ cwd: "/Users/dev", homeDir: "/Users/dev" })
        const welcomeInput = {
          version: "0.2.0",
          modelName: "PQ4A",
          endpointUrl: "http://127.0.0.1:8093/v1",
          cwd: "/Users/dev/project",
          homeDir: "/Users/dev",
          gitBranch: "main",
          recentSessions: [{ sessionId: "s1", updatedAt: new Date().toISOString(), firstPrompt: "Build modals", turns: 3 }],
          statusNotices: notices
        }
        const wide = renderWelcomeCard(renderer, container, DARKLIT_PSIONIC_THEME, welcomeInput, 104)
        if (wide.mode !== "wide") throw new Error("Expected wide mode")
        await assertFrame("WelcomeCard wide", ["Psionic Code v0.2.0", "http://127.0.0.1:8093/v1", "Build modals", "home directory"])

        const narrow = renderWelcomeCard(renderer, container, DARKLIT_PSIONIC_THEME, welcomeInput, 64)
        if (narrow.mode !== "narrow") throw new Error("Expected narrow mode")
        await assertFrame("WelcomeCard narrow", ["Psionic Code v0.2.0", "PQ4A", "Recent sessions"])

        process.stdout.write("W3D_ALL_13_OPENTUI_COMPONENTS_VERIFIED")
      } finally {
        await setup.dispose()
      }
    `
    const out = execFileSync("bun", ["-e", smokeScript], {
      cwd: PKG_DIR,
      encoding: "utf8",
      timeout: 20_000
    })
    expect(out).toContain("W3D_ALL_13_OPENTUI_COMPONENTS_VERIFIED")
  })
})
