import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { describe, expect, it } from "vitest"
import type { MailboxMessage } from "../src/agents/mailbox.ts"
import { LARGE_INSTRUCTION_ADVISORY_CHARS } from "../src/chat/instructions.ts"
import type { ChatMessage } from "../src/chat/provider.ts"
import type { ModalKeyInput } from "../src/tui/modalPrimitives.ts"
import {
  createExportModalDescriptor,
  formatExportContent,
  type ExportModalResult
} from "../src/tui/modals/exportModal.ts"
import {
  buildMemoryHierarchyEntries,
  createMemoryModalDescriptor,
  estimateTokensFromChars,
  type MemoryFileItem
} from "../src/tui/modals/memoryModal.ts"
import {
  SANDBOX_V02_DEFAULT_POLICY_BANNER,
  createSandboxModalDescriptor
} from "../src/tui/modals/sandboxModal.ts"
import {
  createTeamModalDescriptor,
  formatMemberStatusBadge,
  formatTaskStatusBadge,
  mailboxMessageToTeamItem
} from "../src/tui/modals/teamModal.ts"

function k(name: string, extra: Partial<ModalKeyInput> = {}): ModalKeyInput {
  return {
    name,
    sequence: extra.sequence ?? (name.length === 1 ? name : ""),
    ctrl: extra.ctrl ?? false,
    meta: extra.meta ?? false,
    shift: extra.shift ?? false
  }
}

describe("Wave 3D — Ops Modals (/memory, /sandbox, /team, /export)", () => {
  it("memoryModal lists hierarchy with token size badges, opens in $EDITOR & toggles auto-memory", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "w3d-memory-"))
    const autoDir = path.join(tmpDir, "auto-mem")
    fs.mkdirSync(autoDir, { recursive: true })
    const agentsMd = path.join(tmpDir, "AGENTS.md")
    const claudeMd = path.join(tmpDir, "CLAUDE.md")
    fs.writeFileSync(agentsMd, "# Project Rules\nKeep inference local.\n", "utf8")
    fs.writeFileSync(claudeMd, "A".repeat(LARGE_INSTRUCTION_ADVISORY_CHARS + 200), "utf8")
    fs.writeFileSync(path.join(autoDir, "MEMORY.md"), "- Learned: use vitest\n", "utf8")

    try {
      const entries = buildMemoryHierarchyEntries({ cwd: tmpDir, homeDir: tmpDir })
      const agentsEntry = entries.find((e) => e.filePath === path.resolve(agentsMd))
      const claudeEntry = entries.find((e) => e.filePath === path.resolve(claudeMd))
      expect(agentsEntry?.exists).toBe(true)
      expect(agentsEntry?.estimatedTokens).toBeGreaterThan(0)
      expect(agentsEntry?.largeAdvisory).toBe(false)
      expect(claudeEntry?.largeAdvisory).toBe(true)
      expect(estimateTokensFromChars(400)).toBe(100)

      let openedEntry: MemoryFileItem | undefined
      let autoMemState: boolean | undefined

      const { controller } = createMemoryModalDescriptor({
        cwd: tmpDir,
        homeDir: tmpDir,
        autoMemoryDir: autoDir,
        autoMemoryEnabled: true,
        onOpenInEditor: (entry) => {
          openedEntry = entry
        },
        onToggleAutoMemory: (enabled) => {
          autoMemState = enabled
        }
      })

      expect(controller.getState().autoMemoryEntries.length).toBe(1)

      // Toggle auto-memory
      controller.handleKey(k("a"))
      expect(controller.getState().autoMemoryEnabled).toBe(false)
      expect(autoMemState).toBe(false)

      // Switch to Auto Memory tab and open in $EDITOR
      controller.handleKey(k("tab"))
      expect(controller.getState().activeTabId).toBe("auto")
      const res = controller.handleKey(k("return"))
      expect(res.handled && res.close).toBe(true)
      expect(openedEntry?.label).toBe("MEMORY.md")
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it("sandboxModal reflects v0.2 unsandboxed full-access bash default with opt-in host sandbox toggle", () => {
    const toggled: Array<boolean> = []
    const autoToggled: Array<boolean> = []

    const { controller } = createSandboxModalDescriptor({
      cwd: "/repo",
      platform: "darwin",
      sandboxConfig: {
        extraAllowedWriteDirs: ["/tmp/build-cache"],
        extraDeniedWriteDirs: ["/etc"]
      },
      networkConfig: {
        noProxy: "127.0.0.1,localhost,::1"
      },
      onToggleSandbox: (enabled) => toggled.push(enabled),
      onToggleAutoAllow: (enabled) => autoToggled.push(enabled)
    })

    // Default v0.2 state: unsandboxed full-access bash
    expect(controller.getState().hostShellSandboxEnabled).toBe(false)
    expect(controller.getState().backendStatus).toBe("off")
    expect(controller.getFrame().subtitle).toContain("Unsandboxed full-access bash by default")
    expect(SANDBOX_V02_DEFAULT_POLICY_BANNER).toContain("Unsandboxed full-access bash by default")

    // Opt-in toggle ON
    controller.handleKey(k("space", { sequence: " " }))
    expect(controller.getState().hostShellSandboxEnabled).toBe(true)
    expect(controller.getState().backendStatus).toBe("macos_seatbelt")
    expect(toggled).toEqual([true])

    // Toggle auto-allow-when-sandboxed
    controller.handleKey(k("down"))
    controller.handleKey(k("space", { sequence: " " }))
    expect(controller.getState().autoAllowWhenSandboxed).toBe(true)
    expect(autoToggled).toEqual([true])

    // Cycle through Paths -> Network -> Receipts tabs
    controller.handleKey(k("tab"))
    expect(controller.getState().activeTabId).toBe("paths")
    controller.handleKey(k("tab"))
    expect(controller.getState().activeTabId).toBe("network")
    controller.handleKey(k("tab"))
    expect(controller.getState().activeTabId).toBe("receipts")

    const closeRes = controller.handleKey(k("escape"))
    expect(closeRes.handled && closeRes.close).toBe(true)
    if (closeRes.handled && closeRes.close) {
      expect(closeRes.result?.changed).toBe(true)
      expect(closeRes.result?.hostShellSandboxEnabled).toBe(true)
    }
  })

  it("teamModal displays roster/tasks/mailbox with badges and stop/inspect actions", () => {
    const rawMsg: MailboxMessage = {
      id: "msg-1",
      teamId: "team-1",
      from: "worker-1",
      to: "leader",
      kind: "direct",
      body: "Finished parsing AST.",
      createdAt: "2026-12-16T18:00:00.000Z"
    }
    const mapped = mailboxMessageToTeamItem(rawMsg)
    expect(mapped.from).toBe("worker-1")
    expect(mapped.unread).toBe(true)

    const stoppedMembers: Array<string> = []
    const stoppedTasks: Array<string> = []
    const { controller } = createTeamModalDescriptor({
      teamName: "Wave 3 Swarm",
      members: [
        {
          id: "leader",
          name: "lead",
          role: "coordinator",
          kind: "leader",
          status: "running",
          model: "local/pq4a",
          turnCount: 4,
          toolCount: 8,
          tokenCount: 4200,
          unreadMessages: 1
        },
        {
          id: "worker-1",
          name: "worker-ast",
          role: "explore",
          kind: "subagent",
          status: "running",
          model: "local/pq4a",
          turnCount: 2,
          toolCount: 5,
          tokenCount: 1800,
          unreadMessages: 0,
          worktreePath: "/tmp/wt-ast"
        }
      ],
      tasks: [
        {
          id: "t-1",
          title: "Refactor diff engine",
          status: "in_progress",
          owner: "worker-ast"
        }
      ],
      mailboxMessages: [rawMsg],
      onStopMember: (id) => stoppedMembers.push(id),
      onStopTask: (id) => stoppedTasks.push(id)
    })

    expect(formatMemberStatusBadge("running")).toBe("[RUNNING]")
    expect(formatTaskStatusBadge("blocked")).toBe("[BLOCKED]")

    // Cannot stop leader
    controller.handleKey(k("x"))
    expect(stoppedMembers).toEqual([])
    expect(controller.getState().notice).toContain("Cannot stop")

    // Move to worker-ast, inspect, then stop
    controller.handleKey(k("down"))
    controller.handleKey(k("return"))
    expect(controller.getState().inspecting).toBe(true)
    controller.handleKey(k("x"))
    expect(stoppedMembers).toEqual(["worker-1"])
    expect(controller.getState().members[1]?.status).toBe("stopped")

    // Switch to Tasks tab and cancel task
    controller.handleKey(k("tab"))
    expect(controller.getState().activeTabId).toBe("tasks")
    controller.handleKey(k("x"))
    expect(stoppedTasks).toEqual(["t-1"])
    expect(controller.getState().tasks[0]?.status).toBe("failed")

    // Switch to Mailbox tab
    controller.handleKey(k("tab"))
    expect(controller.getState().activeTabId).toBe("mailbox")
    expect(controller.getState().mailbox.length).toBe(1)
  })

  it("exportModal selects clipboard vs file, cycles Markdown/JSONL/Plain text, redacts secrets & previews", () => {
    const history: ReadonlyArray<ChatMessage> = [
      { role: "user", content: "Inspect token sk-ant-api03-secretsecretsecretsecret1234567890" },
      {
        role: "assistant",
        content: "Checked locally.",
        toolCalls: [{ id: "tc-1", name: "read", arguments: '{"path":"README.md"}' }]
      }
    ]

    const mdRedacted = formatExportContent({
      sessionId: "sess-42",
      cwd: "/repo",
      model: "local/pq4a",
      provider: "psionic-local",
      history,
      format: "markdown",
      redactSecrets: true,
      includeToolCalls: true
    })
    expect(mdRedacted).toContain("# Psionic Code Session — sess-42")
    expect(mdRedacted).not.toContain("secretsecretsecretsecret1234567890")
    expect(mdRedacted).toContain("read(")

    const jsonlOut = formatExportContent({
      sessionId: "sess-42",
      cwd: "/repo",
      model: "local/pq4a",
      provider: "psionic-local",
      history,
      format: "jsonl",
      redactSecrets: true,
      includeToolCalls: false
    })
    const parsedLines = jsonlOut
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { type: string })
    expect(parsedLines[0]?.type).toBe("session_meta")
    expect(parsedLines.length).toBe(3)

    const plainOut = formatExportContent({
      sessionId: "sess-42",
      cwd: "/repo",
      model: "local/pq4a",
      provider: "psionic-local",
      history,
      format: "text",
      redactSecrets: true,
      includeToolCalls: true
    })
    expect(plainOut).toContain("[Turn 1 - User]")
    expect(plainOut).toContain("[Assistant]")

    let exported: ExportModalResult | undefined
    const { controller } = createExportModalDescriptor({
      sessionId: "sess-42",
      cwd: "/repo",
      model: "local/pq4a",
      history,
      onExport: (res) => {
        exported = res
      }
    })

    // Default filePath ends with .md
    expect(controller.getState().filePath.endsWith(".md")).toBe(true)

    // Cycle format: markdown -> jsonl -> text
    controller.handleKey(k("down")) // format field
    controller.handleKey(k("right"))
    expect(controller.getState().format).toBe("jsonl")
    expect(controller.getState().filePath.endsWith(".jsonl")).toBe(true)
    controller.handleKey(k("right"))
    expect(controller.getState().format).toBe("text")
    expect(controller.getState().filePath.endsWith(".txt")).toBe(true)

    // Switch destination to clipboard
    controller.handleKey(k("up"))
    controller.handleKey(k("space", { sequence: " " }))
    expect(controller.getState().destination).toBe("clipboard")

    // Switch to preview tab & commit export
    controller.handleKey(k("tab"))
    expect(controller.getState().activeTabId).toBe("preview")
    const outcome = controller.handleKey(k("return"))
    expect(outcome.handled && outcome.close).toBe(true)
    expect(exported?.action).toBe("export")
    expect(exported?.destination).toBe("clipboard")
    expect(exported?.format).toBe("text")
    expect(exported?.content).toContain("[Turn 1 - User]")
  })
})
