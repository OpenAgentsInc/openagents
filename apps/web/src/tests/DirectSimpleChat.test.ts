/**
 * Firm reason: 4 (TypeScript Vitest test in apps/web)
 *
 * Verifies the container-free `simple_chat` streaming fast-path:
 * - Streams Gemini SSE chunks directly into ManagedSession + persistWorkerEvent
 * - Falls back cleanly (`returns false`) when upstream rejects before streaming
 */
import { describe, expect, it } from "vitest"
import type { SessionSnapshot, WorkerEvent } from "@openagentsinc/shared/wire.ts"
import { tryStartDirectSimpleChat } from "../server/session/directSimpleChat.ts"
import type { ManagedSession } from "../server/session/sessionHubTypes.ts"
import type { SessionStateManager } from "../server/session/sessionStateManager.ts"

const makeMockSession = () => {
  const published: Array<SessionSnapshot> = []
  const persisted: Array<WorkerEvent> = []
  const managed = {
    accountId: "acct_test",
    sessionId: "sess_direct_1",
    currentTurnId: "turn_1",
    activeRoute: "simple_chat",
    activeTargetHostId: null,
    activeTargetHostLabel: null,
    activeTurnStartedAtMs: Date.now(),
    lastEventAtMs: Date.now(),
    nextMsgSeq: 1,
    persistChain: Promise.resolve(),
    snapshot: {
      seq: 1,
      sessionId: "sess_direct_1",
      title: "",
      status: "running",
      cwd: "",
      model: "google/gemini-2.5-flash",
      activeTurn: 1,
      messages: [
        {
          id: "msg-1",
          role: "user",
          turn: 1,
          thinking: "",
          text: "Who are you?",
          tools: [],
          ending: null,
          streaming: false
        }
      ],
      todos: [],
      pendingPermit: null,
      lastError: null,
      phase: "Waiting for model…",
      phaseDetail: "gemini-2.5-flash"
    }
  } as unknown as ManagedSession

  let resolveEnded!: () => void
  const endedPromise = new Promise<void>((resolve) => {
    resolveEnded = resolve
  })

  const stateMgr = {
    publish: (_m: ManagedSession, next: SessionSnapshot) => {
      managed.snapshot = next
      published.push(next)
    },
    persistWorkerEvent: (_m: ManagedSession, ev: WorkerEvent) => {
      persisted.push(ev)
      if (ev.kind === "ended") resolveEnded()
    }
  } as unknown as SessionStateManager

  return { managed, stateMgr, published, persisted, endedPromise }
}

describe("tryStartDirectSimpleChat", () => {
  it("streams Gemini SSE directly without touching a sandbox container", async () => {
    const origFetch = globalThis.fetch
    const origKey = process.env["GEMINI_API_KEY"]
    const origFlag = process.env["OA_DIRECT_SIMPLE_CHAT"]
    try {
      process.env["GEMINI_API_KEY"] = "test-key"
      process.env["OA_DIRECT_SIMPLE_CHAT"] = "1"
      const sseBody = [
        'data: {"candidates":[{"content":{"parts":[{"text":"I am "}]}}]}\n\n',
        'data: {"candidates":[{"content":{"parts":[{"text":"OpenAgents."}]}}],"usageMetadata":{"promptTokenCount":12,"candidatesTokenCount":4}}\n\n'
      ].join("")
      globalThis.fetch = (async () =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(new TextEncoder().encode(sseBody))
              controller.close()
            }
          }),
          { status: 200, headers: { "Content-Type": "text/event-stream" } }
        )) as typeof fetch

      const { managed, stateMgr, persisted, endedPromise } = makeMockSession()
      const started = await tryStartDirectSimpleChat({
        managed,
        stateMgr,
        model: "google/gemini-2.5-flash",
        task: "Who are you?"
      })
      expect(started).toBe(true)

      await endedPromise
      await managed.persistChain
      const replyText = persisted
        .filter((e): e is Extract<WorkerEvent, { kind: "reply" }> => e.kind === "reply")
        .map((e) => e.text)
        .join("")
      expect(replyText).toBe("I am OpenAgents.")
      expect(persisted.some((e) => e.kind === "ended" && e.ending === "end_turn")).toBe(true)
      expect(managed.activeRoute).toBeNull()
    } finally {
      globalThis.fetch = origFetch
      if (origKey === undefined) delete process.env["GEMINI_API_KEY"]
      else process.env["GEMINI_API_KEY"] = origKey
      if (origFlag === undefined) delete process.env["OA_DIRECT_SIMPLE_CHAT"]
      else process.env["OA_DIRECT_SIMPLE_CHAT"] = origFlag
    }
  })

  it("returns false to fall back to sandbox bridge when provider returns 404", async () => {
    const origFetch = globalThis.fetch
    const origKey = process.env["GEMINI_API_KEY"]
    const origOr = process.env["OPENROUTER_API_KEY"]
    const origFlag = process.env["OA_DIRECT_SIMPLE_CHAT"]
    try {
      process.env["GEMINI_API_KEY"] = "test-key"
      delete process.env["OPENROUTER_API_KEY"]
      process.env["OA_DIRECT_SIMPLE_CHAT"] = "1"
      globalThis.fetch = (async () => new Response("Not Found", { status: 404 })) as typeof fetch

      const { managed, stateMgr } = makeMockSession()
      const started = await tryStartDirectSimpleChat({
        managed,
        stateMgr,
        model: "google/gemini-4-neon",
        task: "Who are you?"
      })
      expect(started).toBe(false)
    } finally {
      globalThis.fetch = origFetch
      if (origKey === undefined) delete process.env["GEMINI_API_KEY"]
      else process.env["GEMINI_API_KEY"] = origKey
      if (origOr === undefined) delete process.env["OPENROUTER_API_KEY"]
      else process.env["OPENROUTER_API_KEY"] = origOr
      if (origFlag === undefined) delete process.env["OA_DIRECT_SIMPLE_CHAT"]
      else process.env["OA_DIRECT_SIMPLE_CHAT"] = origFlag
    }
  })
})
