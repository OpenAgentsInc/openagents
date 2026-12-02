import { spawn, type ChildProcess } from "node:child_process"
import fs from "node:fs/promises"
import http from "node:http"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import { Readable } from "node:stream"
import { pipeline } from "node:stream/promises"
import { Query } from "effect/ui"
import { assert, describe, it } from "@effect/vitest"
import { Effect, Fiber, Layer, Stream } from "effect"
import { HttpRouter, HttpServer } from "effect/http"
import { SessionStream } from "../client/queries/SessionStream.ts"
import { ApiRoutes } from "../server/apiRoutes.ts"
import { Auth } from "../server/Auth.ts"
import { EnvironmentStore } from "../server/EnvironmentStore.ts"
import { WorkerBackend } from "../server/SandboxBridge.ts"
import { loadAllConversationEvents, SessionEventStore } from "../server/SessionEventStore.ts"
import { SessionHub } from "../server/SessionHub.ts"
import { WorkOSService } from "../server/WorkOSContract.ts"
import { WorkspaceService } from "../server/WorkspaceService.ts"
import type { SessionSnapshot } from "@openagentsinc/shared/wire.ts"

const getFreePort = (): Promise<number> =>
  new Promise((resolve, reject) => {
    const srv = net.createServer()
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address()
      const port = typeof addr === "object" && addr ? addr.port : 0
      srv.close(() => resolve(port))
    })
    srv.on("error", reject)
  })

const waitForHealth = async (url: string, headers: Record<string, string>, timeoutMs = 10_000) => {
  const deadline = Date.now() + timeoutMs
  // arch-allow-timer: live HTTP server subprocess readiness poll
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url, { headers })
      if (res.status === 200) return
    } catch {
      // retry until server listens
    }
    await new Promise((r) => setTimeout(r, 80))
  }
  throw new Error(`Timed out waiting for ${url}`)
}

const waitUntil = async (
  predicate: () => Promise<boolean>,
  timeoutMs = 8_000,
  stepMs = 60
): Promise<void> => {
  const deadline = Date.now() + timeoutMs
  // arch-allow-timer: live HTTP reconnect subprocess condition poll
  while (Date.now() < deadline) {
    if (await predicate()) return
    await new Promise((r) => setTimeout(r, stepMs))
  }
  throw new Error("Timed out waiting for condition")
}

const startWebHandlerServer = async (
  handler: (req: Request) => Promise<Response>
): Promise<{ readonly url: string; readonly close: () => Promise<void> }> => {
  const srv = http.createServer(async (req, res) => {
    const controller = new AbortController()
    req.once("aborted", () => controller.abort())
    res.once("close", () => {
      if (!res.writableEnded) controller.abort()
    })
    const headers = new Headers()
    for (const [k, v] of Object.entries(req.headers)) {
      if (v === undefined || k.startsWith(":")) continue
      for (const item of Array.isArray(v) ? v : [v]) headers.append(k, item)
    }
    const method = req.method || "GET"
    const host = req.headers.host || "127.0.0.1"
    const webReq = new Request(`http://${host}${req.url || "/"}`, {
      method,
      headers,
      signal: controller.signal,
      ...(method === "GET" || method === "HEAD"
        ? {}
        : { body: Readable.toWeb(req) as unknown as BodyInit, duplex: "half" } as RequestInit)
    })
    const webRes = await handler(webReq)
    res.statusCode = webRes.status
    webRes.headers.forEach((v, k) => {
      res.setHeader(k, v)
    })
    if (!webRes.body) {
      res.end()
      return
    }
    try {
      await pipeline(Readable.fromWeb(webRes.body as unknown as import("node:stream/web").ReadableStream), res)
    } catch {
      if (!res.writableEnded) res.end()
    }
  })
  await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", resolve))
  const addr = srv.address()
  const port = typeof addr === "object" && addr ? addr.port : 0
  return {
    url: `http://127.0.0.1:${port}`,
    close: () =>
      new Promise<void>((resolve) => {
        srv.close(() => resolve())
      })
  }
}

const readSseSnapshots = async (
  url: string,
  opts: {
    readonly until: (snap: SessionSnapshot, all: ReadonlyArray<SessionSnapshot>) => boolean
    readonly timeoutMs?: number
  }
): Promise<Array<SessionSnapshot>> => {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? 8_000)
  const out: Array<SessionSnapshot> = []
  try {
    const res = await fetch(url, {
      headers: { accept: "text/event-stream" },
      signal: controller.signal
    })
    assert.strictEqual(res.status, 200)
    const reader = res.body!.getReader()
    const decoder = new TextDecoder()
    let buf = ""
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      buf += decoder.decode(value, { stream: true }).replace(/\r\n/g, "\n")
      let idx = buf.indexOf("\n\n")
      while (idx !== -1) {
        const frame = buf.slice(0, idx)
        buf = buf.slice(idx + 2)
        const dataLine = frame.split("\n").find((l) => l.startsWith("data: "))
        if (dataLine) {
          const snap = JSON.parse(dataLine.slice(6)) as SessionSnapshot
          out.push(snap)
          if (opts.until(snap, out)) {
            controller.abort()
            await reader.cancel().catch(() => undefined)
            return out
          }
        }
        idx = buf.indexOf("\n\n")
      }
    }
    return out
  } catch (err) {
    if (controller.signal.aborted && out.length > 0) return out
    throw err
  } finally {
    clearTimeout(timer)
  }
}

describe("Session persistence, click-away completion, replay handoff, and client SSE reconnect", () => {
  it("persists full turn via signed bridge callback after client clicks away, preserves running state on mid-turn reconnect, and detaches cleanly", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "oa-bridge-e2e-"))
    const workerScript = path.join(tmpDir, "fake-oa-worker.mjs")
    const workspaceDir = path.join(tmpDir, "workspace")
    await fs.mkdir(workspaceDir, { recursive: true })

    // Executable mock oa-worker speaking mcworker-wire over stdio:
    // - `--auth` prints ready JSON
    // - task containing "CLICKAWAY" emits initial thought+tool, waits 450ms (while client disconnects!),
    //   then emits git push tool + final reply + ended
    // - task containing "MIDTURN" emits initial thought+tool, waits 450ms (client2 attaches mid-turn!),
    //   then emits reply + ended
    await fs.writeFile(
      workerScript,
      `#!/usr/bin/env node
import readline from "node:readline"
if (process.argv.includes("--auth")) {
  process.stdout.write(JSON.stringify({ ready: true, source: "mock", label: "Mock Worker" }) + "\\n")
  process.exit(0)
}
const emit = (obj) => process.stdout.write(JSON.stringify(obj) + "\\n")
emit({ kind: "ready" })
const rl = readline.createInterface({ input: process.stdin })
let turn = 0
rl.on("line", (line) => {
  let msg
  try { msg = JSON.parse(line) } catch { return }
  if (msg.stop) process.exit(0)
  if (typeof msg.task !== "string") return
  turn += 1
  const task = msg.task
  emit({ kind: "turn", turn, source: "worker", id: "t-" + turn, text: "" })
  emit({ kind: "thought", text: "Step 1: Inspecting sidebar layout. " })
  emit({ kind: "view", path: "openagents.com/src/client/components/Sidebar.ts", found: true })
  setTimeout(() => {
    emit({ kind: "thought", text: "Step 2: Applying edits and pushing to main." })
    emit({ kind: "command", command: "git push origin main", exit: 0, timed_out: false, output: "main -> main" })
    emit({ kind: "reply", text: "Completed " + task + " " })
    emit({ kind: "reply", text: "and pushed commit to main." })
    emit({ kind: "stats", ttft_ms: 120, decode_ms: 200, output_tokens: 42 })
    emit({ kind: "ended", ending: "finished", text: "Completed " + task + " and pushed commit to main." })
  }, 450)
})
`,
      { mode: 0o755 }
    )

    const bridgeToken = "test_bridge_shared_secret_123456"
    const prevBridgeToken = process.env["OA_SANDBOX_BRIDGE_TOKEN"]
    process.env["OA_SANDBOX_BRIDGE_TOKEN"] = bridgeToken

    const bridgePort = await getFreePort()
    const bridgeBaseUrl = `http://127.0.0.1:${bridgePort}`
    const bridgeProc: ChildProcess = spawn(
      process.execPath,
      ["--experimental-strip-types", path.resolve("src/sandbox/bridge-server.ts")],
      {
        env: {
          ...process.env,
          PORT: String(bridgePort),
          OA_SANDBOX_BRIDGE_HOST: "127.0.0.1",
          OA_SANDBOX_BRIDGE_TOKEN: bridgeToken,
          OA_WORKER_BIN: workerScript,
          OA_SANDBOX_WORKSPACE: workspaceDir,
          OA_SANDBOX_REPO_CACHE: path.join(tmpDir, "empty-cache"),
          OA_DEFAULT_REPOS: ""
        },
        stdio: ["ignore", "pipe", "pipe"]
      }
    )

    const sharedEventStore = SessionEventStore.layerMemory
    const makeControlPlane = () => {
      const layer = Layer.mergeAll(ApiRoutes, HttpServer.layerServices).pipe(
        Layer.provide(
          SessionHub.layer.pipe(
            Layer.provideMerge(
              Layer.mergeAll(
                Auth.layerDev("acct_e2e"),
                sharedEventStore,
                EnvironmentStore.layerMemory,
                WorkOSService.layerDisabled,
                Layer.succeed(
                  WorkerBackend,
                  WorkerBackend.makeRemote({
                    baseUrl: bridgeBaseUrl,
                    token: bridgeToken
                  })
                ),
                WorkspaceService.layerFromEnv
              )
            )
          )
        ),
        Layer.provide(HttpServer.layerServices)
      )
      return HttpRouter.toWebHandler(layer)
    }

    const cp1 = makeControlPlane()
    const srv1 = await startWebHandlerServer(cp1.handler)

    try {
      await waitForHealth(`${bridgeBaseUrl}/health`, { "x-oa-sandbox-token": bridgeToken })

      // Verify /api/internal/sandbox/events rejects invalid token with 401
      const badIngest = await fetch(`${srv1.url}/api/internal/sandbox/events`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-oa-sandbox-token": "wrong" },
        body: JSON.stringify({
          accountId: "acct_e2e",
          conversation: "clickaway-1",
          turn: "trn_00000000000000000000000000000001",
          operation: "op_bad",
          events: []
        })
      })
      assert.strictEqual(badIngest.status, 401)

      // ---- Scenario A: Click away mid-turn; task finishes with ZERO viewers; return & see full result ----
      const sessionA = "clickaway-1"
      const ssePromise = readSseSnapshots(`${srv1.url}/api/sessions/${sessionA}/stream`, {
        until: (snap) =>
          snap.messages.some(
            (m) => m.role === "assistant" && m.tools.some((t) => t.path.includes("Sidebar.ts"))
          )
      })

      // arch-allow-timer: wait for live SSE stream subscription handshake before submitting turn
      await new Promise((r) => setTimeout(r, 120))
      const turnRes = await fetch(`${srv1.url}/api/sessions/${sessionA}/turn`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ task: "CLICKAWAY sidebar task", repos: [] })
      })
      assert.strictEqual(turnRes.status, 202)

      // Client 1 sees initial thought + Read Sidebar.ts, then IMMEDIATELY clicks away (aborts SSE)!
      const initialSnaps = await ssePromise
      assert.isTrue(initialSnaps.length >= 1)

      // Wait for mock worker (450ms) + bridge callback flush to persist the completed turn
      // while ZERO browser SSE clients are connected!
      let finalSnap: SessionSnapshot | undefined
      await waitUntil(async () => {
        const r = await fetch(`${srv1.url}/api/sessions/${sessionA}/snapshot`)
        if (!r.ok) return false
        const s = (await r.json()) as SessionSnapshot
        if (s.status === "ready" && s.messages.some((m) => m.text.includes("pushed commit to main"))) {
          finalSnap = s
          return true
        }
        return false
      }, 6_000)

      if (!finalSnap) throw new Error("Expected completed snapshot after click-away")
      const asstA = finalSnap.messages.find((m) => m.role === "assistant")!
      assert.isDefined(asstA)
      assert.include(asstA.thinking, "Step 1: Inspecting sidebar layout.")
      assert.include(asstA.thinking, "Step 2: Applying edits and pushing to main.")
      assert.isTrue(asstA.tools.some((t) => t.path.includes("Sidebar.ts")))
      assert.isTrue(asstA.tools.some((t) => t.command === "git push origin main"))
      assert.deepStrictEqual(
        (asstA.activity ?? []).map((item) => item.kind),
        ["thought", "view", "thought", "command"]
      )
      assert.include(asstA.activity?.[0]?.text ?? "", "Step 1: Inspecting sidebar layout.")
      assert.include(asstA.activity?.[1]?.path ?? "", "Sidebar.ts")
      assert.include(asstA.activity?.[2]?.text ?? "", "Step 2: Applying edits and pushing to main.")
      assert.strictEqual(asstA.activity?.[3]?.command, "git push origin main")
      assert.include(asstA.text, "Completed CLICKAWAY sidebar task and pushed commit to main.")
      assert.isFalse(asstA.streaming)

      // Re-opening SSE stream on the same session immediately emits the complete persisted snapshot
      const returnedSnaps = await readSseSnapshots(`${srv1.url}/api/sessions/${sessionA}/stream`, {
        until: (snap) =>
          snap.status === "ready" && snap.messages.some((m) => m.text.includes("pushed commit to main"))
      })
      assert.isTrue(returnedSnaps.length >= 1)

      // ---- Scenario B: Mid-turn attach preserves status="running" & delivers final reply cleanly ----
      const sessionB = "midturn-1"
      // Submit directly via POST /turn with NO prior SSE subscriber (tests direct POST dispatch + callback!)
      const turnB = await fetch(`${srv1.url}/api/sessions/${sessionB}/turn`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ task: "MIDTURN live handoff", repos: [] })
      })
      assert.strictEqual(turnB.status, 202)

      // arch-allow-timer: wait for live worker Step 1 emission while Step 2 remains in flight
      await new Promise((r) => setTimeout(r, 140))

      const midTurnSnaps = await readSseSnapshots(`${srv1.url}/api/sessions/${sessionB}/stream`, {
        until: (snap) =>
          snap.status === "ready" &&
          snap.messages.some((m) => m.role === "assistant" && !m.streaming && m.text.includes("MIDTURN live handoff"))
      })
      // Must have observed running state before completion (not prematurely stomped to ready!)
      assert.isTrue(midTurnSnaps.some((s) => s.status === "running"))
      const finalB = midTurnSnaps[midTurnSnaps.length - 1]!
      assert.strictEqual(finalB.status, "ready")
      const assistantMsgsB = finalB.messages.filter((m) => m.role === "assistant")
      // Should be a single cohesive assistant message (no duplicate split on mid-turn attach)
      assert.strictEqual(assistantMsgsB.length, 1)
      assert.include(assistantMsgsB[0]!.text, "Completed MIDTURN live handoff and pushed commit to main.")
      assert.isTrue(assistantMsgsB[0]!.tools.some((t) => t.command === "git push origin main"))
    } finally {
      if (prevBridgeToken === undefined) delete process.env["OA_SANDBOX_BRIDGE_TOKEN"]
      else process.env["OA_SANDBOX_BRIDGE_TOKEN"] = prevBridgeToken
      bridgeProc.kill("SIGTERM")
      await srv1.close()
      await cp1.dispose()
      await fs.rm(tmpDir, { recursive: true, force: true })
    }
  }, 20_000)

  it.effect("loads >1000 persisted events via loadAllConversationEvents without truncating at 1000", () =>
    Effect.gen(function*() {
      const store = yield* SessionEventStore
      const conv = yield* store.createConversation("acct_big", { title: "Long Session" })
      const turnId = "trn_0123456789abcdef0123456789abcdef"

      yield* store.appendEvent("acct_big", {
        conversation: conv.id,
        turn: turnId,
        event: { kind: "user_message", text: "Do a long coding session" },
        compute: "sandbox"
      })
      for (let i = 0; i < 2150; i += 1) {
        yield* store.appendEvent("acct_big", {
          conversation: conv.id,
          turn: turnId,
          event: { kind: "thinking_delta", text: "x" },
          compute: "sandbox"
        })
      }
      yield* store.appendEvent("acct_big", {
        conversation: conv.id,
        turn: turnId,
        event: { kind: "completed", text: "All 2150 steps finished!", stopReason: "finished" },
        compute: "sandbox"
      })

      const all = yield* loadAllConversationEvents(store, "acct_big", conv.id)
      assert.strictEqual(all.length, 2152)
      assert.strictEqual(all[all.length - 1]!.kind, "completed")
      assert.strictEqual(all[all.length - 1]!.text, "All 2150 steps finished!")
    }).pipe(Effect.provide(SessionEventStore.layerMemory)))

  it("SessionStream.layerBrowser automatically reconnects across clean EOF and transient fetch errors", async () => {
    const encoder = new TextEncoder()
    const origFetch = globalThis.fetch
    let callCount = 0

    const makeSnap = (seq: number, status: SessionSnapshot["status"], text: string): SessionSnapshot => ({
      sessionId: "reconnect-test",
      seq,
      status,
      activeTurn: 1,
      title: "Reconnect Test",
      cwd: "/workspace",
      model: "google/gemini-4-neon",
      messages: [
        {
          id: "msg-1",
          role: "user",
          turn: 1,
          thinking: "",
          text: "Ship the fix",
          tools: [],
          ending: null,
          streaming: false
        },
        {
          id: "msg-2",
          role: "assistant",
          turn: 1,
          thinking: "",
          text,
          tools: [],
          ending: status === "ready" ? "finished" : null,
          streaming: status === "running"
        }
      ],
      pendingPermit: null,
      todos: [],
      stats: null,
      lastError: null,
      workerPid: null
    })

    globalThis.fetch = (async () => {
      callCount += 1
      if (callCount === 1) {
        // Attempt 1: emits running snapshot then closes cleanly (e.g. Vercel Fluid Compute maxDuration)
        const body = new ReadableStream<Uint8Array>({
          start(c) {
            c.enqueue(encoder.encode(`event: snapshot\nid: 1\ndata: ${JSON.stringify(makeSnap(1, "running", "Working..."))}\n\n`))
            c.close()
          }
        })
        return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } })
      }
      if (callCount === 2) {
        // Attempt 2: transient network error
        throw new TypeError("network reset")
      }
      // Attempt 3: succeeds with completed snapshot
      const body = new ReadableStream<Uint8Array>({
        start(c) {
          c.enqueue(encoder.encode(`event: snapshot\nid: 2\ndata: ${JSON.stringify(makeSnap(2, "ready", "Committed and pushed!"))}\n\n`))
        }
      })
      return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } })
    }) as typeof fetch

    try {
      const received = await Effect.runPromise(
        Effect.gen(function*() {
          const streamSvc = yield* SessionStream
          const stream = streamSvc({ sessionId: "reconnect-test" })
          const fiber = yield* Stream.runCollect(Stream.take(stream, 2)).pipe(Effect.forkChild)
          return yield* Fiber.join(fiber)
        }).pipe(Effect.provide(Layer.mergeAll(Query.layer(), SessionStream.layerBrowser)))
      )

      assert.strictEqual(callCount, 3)
      assert.strictEqual(received.length, 2)
      assert.strictEqual(received[0]!.status, "running")
      assert.strictEqual(received[0]!.messages[1]!.text, "Working...")
      assert.strictEqual(received[1]!.status, "ready")
      assert.strictEqual(received[1]!.messages[1]!.text, "Committed and pushed!")
    } finally {
      globalThis.fetch = origFetch
    }
  }, 15_000)

  it("settles phantom streaming markers on 429 stream error, rolls back running status on 429 turn failure, and never storms upstream streams", async () => {
    let streamCalls = 0
    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === "string" ? input : input.toString()
      if (url.endsWith("/health")) {
        return new Response(JSON.stringify({ ok: false }), { status: 429 })
      }
      if (url.includes("/stream")) {
        streamCalls += 1
        return new Response("Rate exceeded.", { status: 429 })
      }
      return new Response("Rate exceeded.", { status: 429 })
    }

    const layer = SessionHub.layer.pipe(
      Layer.provideMerge(
        Layer.mergeAll(
          SessionEventStore.layerMemory,
          Layer.succeed(
            WorkerBackend,
            WorkerBackend.makeRemote({
              baseUrl: "https://sandbox.test",
              token: "tok",
              fetchImpl: mockFetch
            })
          )
        )
      )
    )

    await Effect.runPromise(
      Effect.gen(function*() {
        const store = yield* SessionEventStore
        const hub = yield* SessionHub
        // Seed an incomplete prior turn (user_message + started, no completed) that would
        // normally fold with streaming: true ("Thinking...").
        yield* store.appendEvent("acct_429", {
          conversation: "conv-429",
          turn: "trn_00000000000000000000000000000042",
          event: { kind: "user_message", text: "Hello" },
          compute: "sandbox"
        })
        yield* store.appendEvent("acct_429", {
          conversation: "conv-429",
          turn: "trn_00000000000000000000000000000042",
          event: { kind: "started", text: "Hello" },
          compute: "sandbox"
        })

        // 1. Subscribing when bridge returns 429 must clear streaming markers (no phantom "Thinking...")
        const s = yield* hub.subscribe("conv-429", {
          accountId: "acct_429",
          accountKind: "person"
        })
        const first = yield* Stream.runCollect(Stream.take(s, 1))
        assert.strictEqual(first.length, 1)
        assert.strictEqual(first[0]!.status, "error")
        assert.include(first[0]!.lastError ?? "", "429")
        assert.isTrue(first[0]!.messages.every((m) => !m.streaming))
        assert.strictEqual(streamCalls, 1)

        // 2. Submitting a turn when bridge returns 429 must roll status back from "running" to "error"
        const exit = yield* Effect.exit(
          hub.startTurn("conv-429-turn", { task: "Run task" }, {
            accountId: "acct_429",
            accountKind: "person",
            callbackUrl: "https://openagents.com/api/internal/sandbox/events"
          })
        )
        assert.strictEqual(exit._tag, "Failure")
        const snap = yield* hub.getSnapshot("conv-429-turn", {
          accountId: "acct_429",
          accountKind: "person"
        })
        assert.strictEqual(snap.status, "error")
        assert.include(snap.lastError ?? "", "Rate exceeded")
      }).pipe(Effect.provide(layer))
    )
  })
})
