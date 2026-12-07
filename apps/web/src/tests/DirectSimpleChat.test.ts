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

  it("streams cross-instance SSE snapshots via Convex without triggering false sandbox recovery", async () => {
    const { Effect, Layer, Stream } = await import("effect")
    const { SessionHub } = await import("../server/SessionHub.ts")
    const { SessionEventStore } = await import("../server/SessionEventStore.ts")
    const { WorkerBackend } = await import("../server/SandboxBridge.ts")

    const origFetch = globalThis.fetch
    const origKey = process.env["GEMINI_API_KEY"]
    const origFlag = process.env["OA_DIRECT_SIMPLE_CHAT"]
    try {
      process.env["GEMINI_API_KEY"] = "test-key"
      process.env["OA_DIRECT_SIMPLE_CHAT"] = "1"

      let releaseSecondChunk!: () => void
      const secondChunkGate = new Promise<void>((resolve) => {
        releaseSecondChunk = resolve
      })

      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const reqUrl =
          typeof input === "string"
            ? input
            : input instanceof URL
              ? input.toString()
              : input.url
        if (reqUrl.includes("/decisions")) {
          return new Response(
            JSON.stringify({
              answers: {
                route: { choice: "simple_chat", confidence: 0.99 },
                needs_cloud_container: { noul: 0.02, confidence: 0.99 },
                can_use_connected_device: { noul: 0.01, confidence: 0.99 },
                target_device: { choice: "none", confidence: 0.99 }
              }
            }),
            { status: 200, headers: { "Content-Type": "application/json" } }
          )
        }
        if (!reqUrl.includes(":streamGenerateContent")) {
          // Return instant non-streaming response for title helper fetches.
          return new Response("Not Found", { status: 404 })
        }
        return new Response(
          new ReadableStream({
            async start(controller) {
              const enc = new TextEncoder()
              controller.enqueue(
                enc.encode(
                  'data: {"candidates":[{"content":{"parts":[{"text":"Streaming first chunk — "}]}}]}\n\n'
                )
              )
              await secondChunkGate
              controller.enqueue(
                enc.encode(
                  'data: {"candidates":[{"content":{"parts":[{"text":"second chunk complete."}]}}],"usageMetadata":{"promptTokenCount":10,"candidatesTokenCount":8}}\n\n'
                )
              )
              controller.close()
            }
          }),
          { status: 200, headers: { "Content-Type": "text/event-stream" } }
        )
      }) as typeof fetch

      let sandboxAttachCount = 0
      let sandboxDirectTaskCount = 0
      const fakeRemoteBackend = WorkerBackend.of({
        mode: "remote_sandbox",
        health: () =>
          Effect.succeed({
            controlPlaneOk: true,
            mode: "remote_sandbox" as const,
            worker: {
              binary: "oa-worker",
              source: "mock",
              ready: true,
              label: "mock-remote"
            }
          }),
        attach: () =>
          Effect.sync(() => {
            sandboxAttachCount += 1
            return {
              pid: null,
              sandboxId: "sb_mock",
              mode: "remote_sandbox" as const,
              persistEvents: false,
              bridgePersists: true,
              workerRunning: false,
              detach: () => Effect.void,
              sendTask: () => Effect.void,
              sendAnswer: () => Effect.void,
              sendSteer: () => Effect.void,
              sendStop: () => Effect.void
            }
          }),
        direct: {
          sendTask: () =>
            Effect.sync(() => {
              sandboxDirectTaskCount += 1
            }),
          sendAnswer: () => Effect.void,
          sendSteer: () => Effect.void,
          sendStop: () => Effect.void
        }
      })

      // Share a single durable store across two independent SessionHub instances (simulating Vercel Instance A + B).
      const sharedStore = await Effect.runPromise(
        Effect.gen(function*() {
          return yield* SessionEventStore
        }).pipe(Effect.provide(SessionEventStore.layerMemory))
      )
      await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function*() {
            const sharedDeps = Layer.mergeAll(
              Layer.succeed(WorkerBackend, fakeRemoteBackend),
              Layer.succeed(SessionEventStore, sharedStore)
            )
            const hubA = yield* Effect.gen(function*() {
              return yield* SessionHub
            }).pipe(Effect.provide(SessionHub.layer.pipe(Layer.provide(sharedDeps))))
            const hubB = yield* Effect.gen(function*() {
              return yield* SessionHub
            }).pipe(Effect.provide(SessionHub.layer.pipe(Layer.provide(sharedDeps))))

            yield* sharedStore.ensureConversation("acct_mobile", "conv_mobile_1", {
              sourceDevice: "android",
              executionTarget: "cloud"
            })

            // Instance A handles POST /api/sessions/:id/turn
            yield* hubA.startTurn(
              "conv_mobile_1",
              {
                task: "Hello!",
                model: "google/gemini-2.5-flash",
                executionTarget: "cloud"
              },
              {
                accountId: "acct_mobile",
                accountKind: "person",
                callbackUrl: "https://openagents.com/api/internal/sandbox/events"
              }
            )

            const latestTurn = yield* sharedStore.getLatestTurn("acct_mobile", "conv_mobile_1")
            expect(latestTurn?.compute).toBe("cloud")

            // Instance B handles GET /api/sessions/:id/stream
            const streamB = yield* hubB.subscribe("conv_mobile_1", {
              accountId: "acct_mobile",
              accountKind: "person",
              callbackUrl: "https://openagents.com/api/internal/sandbox/events",
              afterSeq: -1
            })

            const observedTexts: Array<{ text: string; streaming: boolean }> = []
            yield* Stream.runForEach(
              streamB.pipe(
                Stream.takeUntil((snap) => {
                  const last = snap.messages[snap.messages.length - 1]
                  return Boolean(last && last.role === "assistant" && !last.streaming)
                })
              ),
              (snap) =>
                Effect.sync(() => {
                  const asst = [...snap.messages].reverse().find((m) => m.role === "assistant")
                  if (asst) {
                    observedTexts.push({ text: asst.text, streaming: asst.streaming })
                    if (asst.text.includes("Streaming first chunk")) {
                      releaseSecondChunk()
                    }
                  }
                })
            )

            expect(sandboxAttachCount).toBe(0)
            expect(sandboxDirectTaskCount).toBe(0)
            expect(
              observedTexts.some(
                (item) => item.streaming && item.text.includes("Streaming first chunk")
              )
            ).toBe(true)
            expect(
              observedTexts.some(
                (item) =>
                  !item.streaming &&
                  item.text === "Streaming first chunk — second chunk complete."
              )
            ).toBe(true)
          })
        )
      )
    } finally {
      globalThis.fetch = origFetch
      if (origKey === undefined) delete process.env["GEMINI_API_KEY"]
      else process.env["GEMINI_API_KEY"] = origKey
      if (origFlag === undefined) delete process.env["OA_DIRECT_SIMPLE_CHAT"]
      else process.env["OA_DIRECT_SIMPLE_CHAT"] = origFlag
    }
  }, 20_000)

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
