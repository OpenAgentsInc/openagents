// Firm reason: 6 (Approved apps/web TypeScript Effect v4 unit tests for @openagentsinc/agent ExternalSubagentAdapter seam, #14282).
import { describe, expect, it, vi } from "vitest"
import {
  OpenAgentsEngine,
  type EngineSubagentDetail,
  type ExternalSubagentAdapter,
  type OpenAgentsEngineEvent
} from "@openagentsinc/agent"

const makeExtSubagent = (overrides: Partial<EngineSubagentDetail> = {}): EngineSubagentDetail => ({
  id: "ext_claude_1",
  parentSessionId: "conv_1",
  agent: "claude",
  title: "Write migration tests",
  description: "Write migration tests",
  prompt: "Write tests for auth migration",
  directory: "/tmp/repo",
  status: "running",
  startedAtMs: 1_700_000_000_000,
  endedAtMs: null,
  toolCount: 2,
  currentAction: "Running tests…",
  waitingPermission: false,
  reply: "",
  errorText: "",
  runtime: "claude-sdk",
  costUsd: 0.04,
  turns: 2,
  activity: [],
  ...overrides
})

describe("OpenAgentsEngine ExternalSubagentAdapter seam (#14282)", () => {
  it("routes getSubagentDetail, stopSubagent, sendSubagentMessage, and hydration by idPrefix", async () => {
    const events: Array<OpenAgentsEngineEvent> = []
    const sub1 = makeExtSubagent({ id: "ext_claude_b", startedAtMs: 2000 })
    const sub0 = makeExtSubagent({ id: "ext_claude_a", startedAtMs: 1000 })
    const stopSpy = vi.fn(async () => ({ ok: true }))
    const sendSpy = vi.fn(async () => ({ ok: true }))
    const closeSpy = vi.fn(async () => undefined)

    const adapter: ExternalSubagentAdapter = {
      idPrefix: "ext_claude_",
      listForConversation: (convId) => (convId === "conv_1" ? [sub1, sub0] : []),
      getDetail: (id) => (id === sub1.id ? sub1 : id === sub0.id ? sub0 : null),
      stop: stopSpy,
      sendMessage: sendSpy,
      close: closeSpy
    }

    const engine = new OpenAgentsEngine({
      cwd: process.cwd(),
      databasePath: ":memory:",
      requireAuth: false,
      externalSubagentAdapters: [adapter],
      onEvent: (ev) => events.push(ev)
    })

    engine.setConversation("conv_1")
    const detail = await engine.getSubagentDetail("ext_claude_b")
    expect(detail?.id).toBe("ext_claude_b")
    expect(detail?.runtime).toBe("claude-sdk")

    const hydrated = await engine.hydrateSubagentsForConversation("conv_1")
    expect(hydrated.map((item) => item.id)).toEqual(["ext_claude_a", "ext_claude_b"])
    const syncEvents = events.filter((ev) => ev.kind === "subagents_sync")
    expect(syncEvents.length).toBeGreaterThanOrEqual(1)
    const lastSync = syncEvents[syncEvents.length - 1]
    expect(lastSync && lastSync.kind === "subagents_sync" ? lastSync.subagents.map((s) => s.id) : []).toEqual([
      "ext_claude_a",
      "ext_claude_b"
    ])

    const stopRes = await engine.stopSubagent("ext_claude_a")
    expect(stopRes).toEqual({ ok: true })
    expect(stopSpy).toHaveBeenCalledWith("ext_claude_a")

    const sendRes = await engine.sendSubagentMessage("ext_claude_b", "Also check edge cases")
    expect(sendRes).toEqual({ ok: true })
    expect(sendSpy).toHaveBeenCalledWith("ext_claude_b", "Also check edge cases")

    // Empty message rejected before adapter dispatch
    const badSend = await engine.sendSubagentMessage("ext_claude_b", "   ")
    expect(badSend.ok).toBe(false)

    await engine.close()
    expect(closeSpy).toHaveBeenCalledTimes(1)
  })

  it("emits external subagent events and routes replyPermission to matching adapter", async () => {
    const events: Array<OpenAgentsEngineEvent> = []
    const replySpy = vi.fn(async (requestId: string, decision: "once" | "always" | "reject") => {
      return requestId === "extperm_claude_42" && (decision === "once" || decision === "reject")
    })

    const engine = new OpenAgentsEngine({
      cwd: process.cwd(),
      databasePath: ":memory:",
      requireAuth: false,
      onEvent: (ev) => events.push(ev)
    })

    const unregister = engine.registerExternalSubagentAdapter({
      idPrefix: "ext_claude_",
      listForConversation: () => [],
      getDetail: () => null,
      stop: async () => ({ ok: true }),
      sendMessage: async () => ({ ok: true }),
      replyPermission: replySpy
    })

    engine.setConversation("conv_perm")
    const ticket = engine.nextExternalTicket()
    expect(ticket).toBeGreaterThanOrEqual(1)

    engine.emitExternalSubagentEvent({
      kind: "permission_asked",
      id: "extperm_claude_42",
      sessionId: "ext_claude_1",
      action: "Bash",
      resources: ["rm -rf dist"],
      message: "Claude wants to run Bash",
      conversationId: "conv_perm",
      defaultToNo: true,
      suppressAlwaysAllowRule: true
    })

    const asked = events.find((ev) => ev.kind === "permission_asked")
    expect(asked).toBeDefined()
    if (asked && asked.kind === "permission_asked") {
      expect(asked.defaultToNo).toBe(true)
      expect(asked.suppressAlwaysAllowRule).toBe(true)
    }

    const handled = await engine.replyPermission("extperm_claude_42", "once", "ext_claude_1")
    expect(handled).toBe(true)
    expect(replySpy).toHaveBeenCalledWith("extperm_claude_42", "once", "ext_claude_1", undefined)
    expect(events.some((ev) => ev.kind === "permission_replied" && ev.id === "extperm_claude_42")).toBe(true)

    // Unhandled permission returns false cleanly when OpenCode is not booted
    const unhandled = await engine.replyPermission("perm_other", "reject")
    expect(unhandled).toBe(false)

    unregister()
    expect(await engine.getSubagentDetail("ext_claude_1")).toBeNull()
    await engine.close()
  })
})
