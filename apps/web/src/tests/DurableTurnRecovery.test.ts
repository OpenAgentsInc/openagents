import { execFileSync, spawn, type ChildProcess } from "node:child_process"
import { createHash } from "node:crypto"
import fs from "node:fs/promises"
import http from "node:http"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import { Readable } from "node:stream"
import { pipeline } from "node:stream/promises"
import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { assert, describe, it } from "@effect/vitest"
import { Effect, Layer, Schema } from "effect"
import { FetchHttpClient, HttpRouter, HttpServer } from "effect/http"
import { renderMessageRow } from "../client/components/MessageRow.ts"
import { McpCacheStore } from "../mcp/CacheStore.ts"
import { McpCredentialVault } from "../mcp/CredentialVault.ts"
import { McpGateway } from "../mcp/Gateway.ts"
import { McpOAuthClient } from "../mcp/OAuthClient.ts"
import { ApiRoutes } from "../server/apiRoutes.ts"
import { Auth } from "../server/Auth.ts"
import { DesktopHostHub } from "../server/DesktopHostHub.ts"
import { EnvironmentStore } from "../server/EnvironmentStore.ts"
import { GitHubPrService } from "../server/GitHubPrService.ts"
import { WorkerBackend } from "../server/SandboxBridge.ts"
import { SessionEventStore } from "../server/SessionEventStore.ts"
import { SessionHub } from "../server/SessionHub.ts"
import { executeWithSideEffectOutbox, SideEffectBlockedError } from "../server/SideEffectOutbox.ts"
import { WorkOSService } from "../server/WorkOSContract.ts"
import { WorkspaceService } from "../server/WorkspaceService.ts"
import {
  buildContinuationPrompt,
  canonicalJson,
  checkSideEffectDuplicate,
  computeSideEffectArgsHash,
  computeSideEffectIdempotencyKey,
  createSideEffectIntent,
  createSideEffectReceipt,
  encodeSideEffectIntentForTurnEvent,
  encodeSideEffectReceiptForTurnEvent,
  isMcpToolMutating,
  isSafeRelativeFilePath,
  MAX_AUTO_RESUME_ATTEMPTS,
  parseWorkspaceCheckpoint,
  reconcileSideEffects,
  sha256Hex,
  summarizeInterruptedTurnEvents,
  TURN_STATE_CANCELLED,
  TURN_STATE_COMPLETED,
  TURN_STATE_FAILED,
  TURN_STATE_RUNNING
} from "@openagentsinc/shared/turn-recovery.ts"
import type { ChatMessage, SessionSnapshot } from "@openagentsinc/shared/wire.ts"
import { classifyActivityItem, formatActivitySummary } from "@openagentsinc/ui/ai/ActivityGroup.ts"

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
  // arch-allow-timer: live subprocess HTTP server startup readiness poll
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url, { headers })
      if (res.status === 200) return
    } catch {
      // retry until server listens
    }
    await new Promise((r) => setTimeout(r, 60))
  }
  throw new Error(`Timed out waiting for ${url}`)
}

const waitUntil = async (
  predicate: () => Promise<boolean>,
  timeoutMs = 10_000,
  stepMs = 60
): Promise<void> => {
  const deadline = Date.now() + timeoutMs
  // arch-allow-timer: live subprocess integration condition poll
  while (Date.now() < deadline) {
    if (await predicate()) return
    await new Promise((r) => setTimeout(r, stepMs))
  }
  throw new Error("Timed out waiting for condition")
}

const waitForExit = (proc: ChildProcess, timeoutMs = 10_000): Promise<number | null> =>
  new Promise((resolve, reject) => {
    if (proc.exitCode !== null) {
      resolve(proc.exitCode)
      return
    }
    const timer = setTimeout(() => reject(new Error("Timed out waiting for process exit")), timeoutMs)
    proc.once("exit", (code) => {
      clearTimeout(timer)
      resolve(code)
    })
  })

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
        : ({ body: Readable.toWeb(req) as unknown as BodyInit, duplex: "half" } as RequestInit))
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
      await pipeline(
        Readable.fromWeb(webRes.body as unknown as import("node:stream/web").ReadableStream),
        res
      )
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
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? 10_000)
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

describe("Durable cloud turn recovery, workspace checkpointing, and stream rollover", () => {
  it("survives mid-turn SIGTERM container rollout, restores workspace diff + untracked files on a fresh container, and finishes automatically with zero browsers connected", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "oa-durable-e2e-"))
    const workerScript = path.join(tmpDir, "durable-worker.mjs")
    const cacheDir = path.join(tmpDir, "cache")
    const demoRepoDir = path.join(cacheDir, "demo")
    const ws1 = path.join(tmpDir, "workspace-1")
    const ws2 = path.join(tmpDir, "workspace-2")
    await fs.mkdir(demoRepoDir, { recursive: true })
    await fs.mkdir(ws1, { recursive: true })
    await fs.mkdir(ws2, { recursive: true })

    // Create a real cached git repo (`OpenAgentsInc/demo`) so bridge hydrates via local clone
    execFileSync("git", ["init", "-b", "main"], { cwd: demoRepoDir })
    execFileSync("git", ["config", "user.name", "Test User"], { cwd: demoRepoDir })
    execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: demoRepoDir })
    execFileSync("git", ["remote", "add", "origin", "https://github.com/OpenAgentsInc/demo.git"], {
      cwd: demoRepoDir
    })
    await fs.writeFile(path.join(demoRepoDir, ".gitignore"), "coax/bin/\n", "utf8")
    await fs.writeFile(path.join(demoRepoDir, "hello.txt"), "initial line\n", "utf8")
    await fs.mkdir(path.join(demoRepoDir, "coax"), { recursive: true })
    await fs.writeFile(path.join(demoRepoDir, "coax", "README.md"), "# coax\n", "utf8")
    execFileSync("git", ["add", ".gitignore", "hello.txt", "coax/README.md"], { cwd: demoRepoDir })
    execFileSync("git", ["commit", "-m", "init"], { cwd: demoRepoDir })
    // Simulate pre-baked coax/bin/coax inside /workspace-cache/openagents (gitignored)
    await fs.mkdir(path.join(demoRepoDir, "coax", "bin"), { recursive: true })
    await fs.writeFile(path.join(demoRepoDir, "coax", "bin", "coax"), "#!/bin/sh\necho coax-ok\n", {
      mode: 0o755
    })

    // Mock oa-worker:
    // - Initial turn: edits `demo/hello.txt`, creates untracked `demo/new-feature.ts`, emits Edit + ask,
    //   then waits (simulating a long test command interrupted by Cloud Run SIGTERM).
    // - Automatic continuation turn: verifies BOTH the patched `hello.txt` and untracked `new-feature.ts`
    //   were restored onto the brand-new container's workspace, then finishes with final prose + ended!
    await fs.writeFile(
      workerScript,
      `#!/usr/bin/env node
import fs from "node:fs"
import path from "node:path"
import readline from "node:readline"
if (process.argv.includes("--auth")) {
  process.stdout.write(JSON.stringify({ ready: true, source: "mock", label: "Durable Mock Worker" }) + "\\n")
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
  const cwd = msg.cwd || process.cwd()
  const isCont = msg.task.includes("[Automatic Continuation after Sandbox Restart")
  emit({ kind: "turn", turn, source: isCont ? "resume" : "worker", id: "t-" + turn, text: "" })

  if (!isCont) {
    emit({ kind: "thought", text: "Editing hello.txt and adding new-feature.ts before running tests." })
    fs.writeFileSync(path.join(cwd, "demo", "hello.txt"), "initial line\\nedited before restart\\n", "utf8")
    fs.writeFileSync(path.join(cwd, "demo", "new-feature.ts"), "export const restored = true\\n", "utf8")
    emit({
      kind: "command",
      command: "Edit demo/hello.txt",
      exit: 0,
      timed_out: false,
      output: "@@ -1 +1,2 @@\\n initial line\\n+edited before restart"
    })
    emit({ kind: "ask", command: "cd demo && pnpm test", ticket: 1 })
    // Hold open until container SIGTERM interrupts mid-command
    return
  }

  // Resumed on fresh container! Verify workspace checkpoint was actually restored onto fresh tmpfs!
  const hello = fs.readFileSync(path.join(cwd, "demo", "hello.txt"), "utf8")
  const untracked = fs.readFileSync(path.join(cwd, "demo", "new-feature.ts"), "utf8")
  const ok = hello.includes("edited before restart") && untracked.includes("restored = true")
  emit({ kind: "thought", text: ok ? "Verified restored checkpoint files on fresh sandbox." : "MISSING CHECKPOINT!" })
  emit({
    kind: "command",
    command: "cd demo && pnpm test",
    exit: ok ? 0 : 1,
    timed_out: false,
    output: ok ? "all tests passed" : "checkpoint missing"
  })
  const reply = ok
    ? "Finished implementing the feature after seamless sandbox recovery — all tests pass."
    : "Failed: workspace checkpoint was not restored."
  emit({ kind: "reply", text: reply })
  emit({ kind: "ended", ending: "finished", text: reply })
})
`,
      { mode: 0o755 }
    )

    const bridgeToken = "durable_test_token_987654"
    const prevBridgeToken = process.env["OA_SANDBOX_BRIDGE_TOKEN"]
    process.env["OA_SANDBOX_BRIDGE_TOKEN"] = bridgeToken

    const bridgePort = await getFreePort()
    const bridgeBaseUrl = `http://127.0.0.1:${bridgePort}`

    // Share one durable store instance across the control plane
    const memStoreLayer = SessionEventStore.layerMemory
    const layer = Layer.mergeAll(ApiRoutes, HttpServer.layerServices).pipe(
      Layer.provide(
        SessionHub.layer.pipe(
          Layer.provideMerge(
            Layer.mergeAll(
              Auth.layerDev("acct_durable"),
              memStoreLayer,
              EnvironmentStore.layerMemory,
              DesktopHostHub.layerMemory,
              WorkOSService.layerDisabled,
              Layer.succeed(
                WorkerBackend,
                WorkerBackend.makeRemote({ baseUrl: bridgeBaseUrl, token: bridgeToken })
              ),
              WorkspaceService.layerFromEnv
            )
          )
        )
      ),
      Layer.provide(HttpServer.layerServices)
    )
    const cp = HttpRouter.toWebHandler(layer)
    const srv = await startWebHandlerServer(cp.handler)

    let bridge1: ChildProcess | null = null
    let bridge2: ChildProcess | null = null

    try {
      const startBridge = (workspaceDir: string) =>
        spawn(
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
              OA_SANDBOX_REPO_CACHE: cacheDir,
              OA_DEFAULT_REPOS: "OpenAgentsInc/demo",
              OA_CONTROL_PLANE_EVENTS_URL: `${srv.url}/api/internal/sandbox/events`,
              OA_CHECKPOINT_DEBOUNCE_MS: "5000",
              OA_RECOVERY_DELAY_MS: "120"
            },
            stdio: ["ignore", "pipe", "pipe"]
          }
        )

      bridge1 = startBridge(ws1)
      await waitForHealth(`${bridgeBaseUrl}/health`, { "x-oa-sandbox-token": bridgeToken })

      // Start turn with NO browser SSE connected (tests full background durability)
      const sessionId = "durable-sigterm-1"
      const turnRes = await fetch(`${srv.url}/api/sessions/${sessionId}/turn`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          task: "Edit hello.txt, add new-feature.ts, and run tests",
          repos: [{ slug: "OpenAgentsInc/demo", ref: "main" }]
        })
      })
      assert.strictEqual(turnRes.status, 202)

      // Wait until the pre-restart Edit + in-flight `cd demo && pnpm test` are persisted
      await waitUntil(async () => {
        const res = await fetch(`${srv.url}/api/v1/conversations/${sessionId}`)
        if (!res.ok) return false
        const body = (await res.json()) as { events: ReadonlyArray<{ kind: string; toolArgs: string }> }
        return body.events.some(
          (e) => e.kind === "tool_progress" && e.toolArgs.includes("pnpm test")
        )
      }, 8_000)

      // Simulate Cloud Run container rollout: send SIGTERM mid-command!
      bridge1.kill("SIGTERM")
      const exitCode = await waitForExit(bridge1, 8_000)
      bridge1 = null
      assert.strictEqual(exitCode, 0)

      // Start a brand-new bridge container with a COMPLETELY EMPTY workspace directory (ws2)!
      // On boot, bridge2 automatically calls POST /api/internal/sandbox/recover -> resumes turn!
      bridge2 = startBridge(ws2)
      await waitForHealth(`${bridgeBaseUrl}/health`, { "x-oa-sandbox-token": bridgeToken })

      // Wait for automatic completion WITHOUT any browser or user intervention!
      let finalSnap: SessionSnapshot | undefined
      await waitUntil(async () => {
        const r = await fetch(`${srv.url}/api/sessions/${sessionId}/snapshot`)
        if (!r.ok) return false
        const snap = (await r.json()) as SessionSnapshot
        if (
          snap.status === "ready" &&
          snap.messages.some(
            (m) =>
              m.role === "assistant" &&
              !m.streaming &&
              m.text.includes("seamless sandbox recovery")
          )
        ) {
          finalSnap = snap
          return true
        }
        return false
      }, 10_000)

      if (!finalSnap) throw new Error("Expected turn to auto-resume and finish on bridge2")
      // Exactly 1 user message (NO duplicate user prompt from continuation!)
      const userMsgs = finalSnap.messages.filter((m) => m.role === "user")
      assert.strictEqual(userMsgs.length, 1)
      assert.strictEqual(userMsgs[0]!.text, "Edit hello.txt, add new-feature.ts, and run tests")

      // Single cohesive assistant message with concluding response
      const asstMsgs = finalSnap.messages.filter((m) => m.role === "assistant")
      assert.strictEqual(asstMsgs.length, 1)
      const asst = asstMsgs[0]!
      assert.isFalse(asst.streaming)
      assert.strictEqual(asst.ending, "finished")
      assert.include(asst.text, "Finished implementing the feature after seamless sandbox recovery")

      // Timeline preserves pre-restart Edit, marks interrupted command accurately, shows recovery note, and finishes cleanly
      const activity = asst.activity ?? []
      assert.isTrue(activity.some((it) => it.kind === "command" && it.command === "Edit demo/hello.txt"))
      assert.isTrue(
        activity.some(
          (it) =>
            it.kind === "command" &&
            it.command === "cd demo && pnpm test" &&
            it.interrupted === true
        )
      )
      assert.isTrue(
        activity.some(
          (it) =>
            it.kind === "thought" &&
            (it.text ?? "").includes("restored workspace checkpoint")
        )
      )
      assert.isTrue(
        activity.some(
          (it) =>
            it.kind === "command" &&
            it.command === "cd demo && pnpm test" &&
            it.exit === 0 &&
            it.interrupted !== true
        )
      )

      // Verify restored files physically exist in bridge2's fresh workspace directory,
      // and pre-baked coax/bin/coax was seeded from /workspace-cache automatically!
      const restoredHello = await fs.readFile(path.join(ws2, sessionId, "demo", "hello.txt"), "utf8")
      const restoredNew = await fs.readFile(path.join(ws2, sessionId, "demo", "new-feature.ts"), "utf8")
      const seededCoax = await fs.readFile(path.join(ws2, sessionId, "demo", "coax", "bin", "coax"), "utf8")
      assert.include(restoredHello, "edited before restart")
      assert.include(restoredNew, "restored = true")
      assert.include(seededCoax, "coax-ok")

      // Verify /health exposes sandbox C/C++ toolchain availability
      const healthRes = await fetch(`${bridgeBaseUrl}/health`, {
        headers: { "x-oa-sandbox-token": bridgeToken }
      })
      assert.strictEqual(healthRes.status, 200)
      const healthJson = (await healthRes.json()) as { toolchain?: Record<string, string> }
      assert.isDefined(healthJson.toolchain)
      assert.isTrue((healthJson.toolchain?.["cc"] ?? "").length > 0)
    } finally {
      if (prevBridgeToken === undefined) delete process.env["OA_SANDBOX_BRIDGE_TOKEN"]
      else process.env["OA_SANDBOX_BRIDGE_TOKEN"] = prevBridgeToken
      if (bridge1 && bridge1.exitCode === null) bridge1.kill("SIGKILL")
      if (bridge2 && bridge2.exitCode === null) bridge2.kill("SIGKILL")
      await srv.close()
      await cp.dispose()
      await fs.rm(tmpDir, { recursive: true, force: true })
    }
  }, 25_000)

  it("handles 4-minute bridge stream rollover seamlessly without interrupting the turn or flashing a false error, and never auto-resumes user-stopped turns", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "oa-rollover-e2e-"))
    const workerScript = path.join(tmpDir, "rollover-worker.mjs")
    const ws = path.join(tmpDir, "workspace")
    await fs.mkdir(ws, { recursive: true })

    await fs.writeFile(
      workerScript,
      `#!/usr/bin/env node
import readline from "node:readline"
if (process.argv.includes("--auth")) {
  process.stdout.write(JSON.stringify({ ready: true, source: "mock", label: "Rollover Worker" }) + "\\n")
  process.exit(0)
}
const emit = (obj) => process.stdout.write(JSON.stringify(obj) + "\\n")
emit({ kind: "ready" })
const rl = readline.createInterface({ input: process.stdin })
let turn = 0
rl.on("line", (line) => {
  let msg
  try { msg = JSON.parse(line) } catch { return }
  if (msg.stop || msg.interrupt) {
    emit({ kind: "ended", ending: "stopped", text: "" })
    return
  }
  if (typeof msg.task !== "string") return
  turn += 1
  emit({ kind: "turn", turn, source: "worker", id: "t-" + turn, text: "" })
  emit({ kind: "thought", text: "Started long command before stream rollover." })
  emit({ kind: "ask", command: "sleep 1", ticket: 1 })
  if (msg.task.includes("HOLD_FOR_STOP")) return
  setTimeout(() => {
    emit({ kind: "command", command: "sleep 1", exit: 0, timed_out: false, output: "ok" })
    emit({ kind: "reply", text: "Survived stream rollover without interruption!" })
    emit({ kind: "ended", ending: "finished", text: "Survived stream rollover without interruption!" })
  }, 1100)
})
`,
      { mode: 0o755 }
    )

    const bridgeToken = "rollover_test_token_123"
    const prevBridgeToken = process.env["OA_SANDBOX_BRIDGE_TOKEN"]
    process.env["OA_SANDBOX_BRIDGE_TOKEN"] = bridgeToken

    const bridgePort = await getFreePort()
    const bridgeBaseUrl = `http://127.0.0.1:${bridgePort}`

    const layer = Layer.mergeAll(ApiRoutes, HttpServer.layerServices).pipe(
      Layer.provide(
        SessionHub.layer.pipe(
          Layer.provideMerge(
            Layer.mergeAll(
              Auth.layerDev("acct_rollover"),
              SessionEventStore.layerMemory,
              EnvironmentStore.layerMemory,
              DesktopHostHub.layerMemory,
              WorkOSService.layerDisabled,
              Layer.succeed(
                WorkerBackend,
                WorkerBackend.makeRemote({ baseUrl: bridgeBaseUrl, token: bridgeToken })
              ),
              WorkspaceService.layerFromEnv
            )
          )
        )
      ),
      Layer.provide(HttpServer.layerServices)
    )
    const cp = HttpRouter.toWebHandler(layer)
    const srv = await startWebHandlerServer(cp.handler)

    const bridge = spawn(
      process.execPath,
      ["--experimental-strip-types", path.resolve("src/sandbox/bridge-server.ts")],
      {
        env: {
          ...process.env,
          PORT: String(bridgePort),
          OA_SANDBOX_BRIDGE_HOST: "127.0.0.1",
          OA_SANDBOX_BRIDGE_TOKEN: bridgeToken,
          OA_WORKER_BIN: workerScript,
          OA_SANDBOX_WORKSPACE: ws,
          OA_SANDBOX_REPO_CACHE: path.join(tmpDir, "empty"),
          OA_DEFAULT_REPOS: "",
          OA_CONTROL_PLANE_EVENTS_URL: `${srv.url}/api/internal/sandbox/events`,
          // Force stream rollover after 650ms while worker runs for 1100ms
          OA_MAX_STREAM_MS: "650"
        },
        stdio: ["ignore", "pipe", "pipe"]
      }
    )

    try {
      await waitForHealth(`${bridgeBaseUrl}/health`, { "x-oa-sandbox-token": bridgeToken })

      // 1. Stream rollover test
      const sessionId = "rollover-session-1"
      const ssePromise = readSseSnapshots(`${srv.url}/api/sessions/${sessionId}/stream`, {
        timeoutMs: 8_000,
        until: (snap) =>
          snap.status === "ready" &&
          snap.messages.some((m) => m.text.includes("Survived stream rollover"))
      })
      // arch-allow-timer: wait for live SSE stream subscription handshake before posting turn
      await new Promise((r) => setTimeout(r, 100))
      const turnRes = await fetch(`${srv.url}/api/sessions/${sessionId}/turn`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ task: "Run across stream rollover", repos: [] })
      })
      assert.strictEqual(turnRes.status, 202)

      const snaps = await ssePromise
      // Must NEVER flash the false restart error banner during stream rollover!
      assert.isFalse(
        snaps.some((s) => (s.lastError ?? "").includes("Sandbox container restarted mid-turn"))
      )
      const last = snaps[snaps.length - 1]!
      assert.strictEqual(last.status, "ready")
      assert.include(
        last.messages.find((m) => m.role === "assistant")?.text ?? "",
        "Survived stream rollover without interruption!"
      )

      // 2. User-stopped turn must NEVER be auto-resumed by /api/internal/sandbox/recover
      const stoppedId = "stopped-session-1"
      const stopTurn = await fetch(`${srv.url}/api/sessions/${stoppedId}/turn`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ task: "HOLD_FOR_STOP long work", repos: [] })
      })
      assert.strictEqual(stopTurn.status, 202)
      // arch-allow-timer: let live worker subprocess enter in-flight step before sending stop
      await new Promise((r) => setTimeout(r, 120))
      const stopRes = await fetch(`${srv.url}/api/sessions/${stoppedId}/stop`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ interrupt: true })
      })
      assert.strictEqual(stopRes.status, 200)

      const recoverRes = await fetch(`${srv.url}/api/internal/sandbox/recover`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-oa-sandbox-token": bridgeToken
        },
        body: JSON.stringify({ reason: "test_check" })
      })
      assert.strictEqual(recoverRes.status, 200)
      const recoverJson = (await recoverRes.json()) as {
        recovered: ReadonlyArray<{ conversation: string }>
      }
      assert.isFalse(recoverJson.recovered.some((r) => r.conversation === stoppedId))
    } finally {
      if (prevBridgeToken === undefined) delete process.env["OA_SANDBOX_BRIDGE_TOKEN"]
      else process.env["OA_SANDBOX_BRIDGE_TOKEN"] = prevBridgeToken
      if (bridge.exitCode === null) bridge.kill("SIGKILL")
      await srv.close()
      await cp.dispose()
      await fs.rm(tmpDir, { recursive: true, force: true })
    }
  }, 20_000)

  it.effect("enforces atomic claimTurnForResume cooldown & max attempts, and rejects unsafe checkpoint paths", () =>
    Effect.gen(function*() {
      const store = yield* SessionEventStore
      const now = 1_700_000_000_000
      const turn = yield* store.recordTurnStart("acct_1", {
        id: "trn_000000000000000000000000000000aa",
        conversation: "conv_claim_1",
        request: { task: "Fix bug", cwd: "/workspace/conv_claim_1" },
        createdAtMs: now
      })
      assert.strictEqual(turn.state, TURN_STATE_RUNNING)

      const c1 = yield* store.claimTurnForResume("acct_1", turn.id, {
        reason: "bridge_startup",
        nowMs: now + 1000,
        cooldownMs: 10_000
      })
      assert.isTrue(c1.claimed)
      assert.strictEqual(c1.attempt, 1)

      // Immediate concurrent trigger hits cooldown -> no double-resume!
      const cDup = yield* store.claimTurnForResume("acct_1", turn.id, {
        reason: "client_reconnect",
        nowMs: now + 2000,
        cooldownMs: 10_000
      })
      assert.isFalse(cDup.claimed)
      assert.strictEqual(cDup.reason, "cooldown")

      // Subsequent attempts succeed after cooldown until MAX_AUTO_RESUME_ATTEMPTS
      const c2 = yield* store.claimTurnForResume("acct_1", turn.id, {
        reason: "restart_2",
        nowMs: now + 20_000,
        cooldownMs: 10_000
      })
      assert.isTrue(c2.claimed)
      assert.strictEqual(c2.attempt, 2)

      const c3 = yield* store.claimTurnForResume("acct_1", turn.id, {
        reason: "restart_3",
        nowMs: now + 40_000,
        cooldownMs: 10_000
      })
      assert.isTrue(c3.claimed)
      assert.strictEqual(c3.attempt, MAX_AUTO_RESUME_ATTEMPTS)

      const c4 = yield* store.claimTurnForResume("acct_1", turn.id, {
        reason: "restart_4",
        nowMs: now + 60_000,
        cooldownMs: 10_000
      })
      assert.isFalse(c4.claimed)
      assert.strictEqual(c4.reason, "exhausted")

      // Completed event transitions turn state cleanly to COMPLETED
      yield* store.appendEvent("acct_1", {
        conversation: "conv_claim_1",
        turn: turn.id,
        event: { kind: "completed", text: "Done", stopReason: "finished", createdAtMs: now + 61_000 }
      })
      const latest = yield* store.getLatestTurn("acct_1", "conv_claim_1")
      assert.strictEqual(latest?.state, TURN_STATE_COMPLETED)

      // Local Desktop turns (compute="local" or request.local=true) must never be listed or claimed for cloud recovery (#14237)
      const localTurn = yield* store.recordTurnStart("acct_1", {
        id: "trn_000000000000000000000000000000bb",
        conversation: "conv_local_desktop",
        compute: "local",
        request: { task: "Local edit", cwd: "/local/project", local: true },
        createdAtMs: now + 62_000
      })
      const sandboxTurn = yield* store.recordTurnStart("acct_1", {
        id: "trn_000000000000000000000000000000cc",
        conversation: "conv_sandbox_cloud",
        compute: "sandbox",
        request: { task: "Cloud work", cwd: "/workspace/cloud" },
        createdAtMs: now + 63_000
      })
      const recoverableList = yield* store.listRecoverableTurns({ nowMs: now + 64_000 })
      assert.deepStrictEqual(
        recoverableList.map((t) => t.id),
        [sandboxTurn.id]
      )
      const localClaim = yield* store.claimTurnForResume("acct_1", localTurn.id, {
        reason: "bridge_startup",
        nowMs: now + 64_000
      })
      assert.isFalse(localClaim.claimed)
      assert.strictEqual(localClaim.reason, "local_compute")

      // Completed events carrying error/interrupted stopReasons map to FAILED/CANCELLED (#14238)
      const errTurn = yield* store.recordTurnStart("acct_1", {
        id: "trn_000000000000000000000000000000dd",
        conversation: "conv_err_stop",
        compute: "sandbox",
        request: { task: "Fail test", cwd: "/workspace/err" },
        createdAtMs: now + 65_000
      })
      yield* store.appendEvent("acct_1", {
        conversation: "conv_err_stop",
        turn: errTurn.id,
        event: { kind: "completed", text: "Provider error", stopReason: "error", createdAtMs: now + 66_000 }
      })
      const latestErr = yield* store.getLatestTurn("acct_1", "conv_err_stop")
      assert.strictEqual(latestErr?.state, TURN_STATE_FAILED)
      assert.strictEqual(latestErr?.error, "Provider error")

      const intTurn = yield* store.recordTurnStart("acct_1", {
        id: "trn_000000000000000000000000000000ee",
        conversation: "conv_int_stop",
        compute: "sandbox",
        request: { task: "Interrupt test", cwd: "/workspace/int" },
        createdAtMs: now + 67_000
      })
      yield* store.appendEvent("acct_1", {
        conversation: "conv_int_stop",
        turn: intTurn.id,
        event: { kind: "completed", text: "", stopReason: "interrupted", createdAtMs: now + 68_000 }
      })
      const latestInt = yield* store.getLatestTurn("acct_1", "conv_int_stop")
      assert.strictEqual(latestInt?.state, TURN_STATE_CANCELLED)

      // Path safety checks for workspace checkpoint sanitizer
      assert.isTrue(isSafeRelativeFilePath("src/client/App.ts"))
      assert.isFalse(isSafeRelativeFilePath("../etc/passwd"))
      assert.isFalse(isSafeRelativeFilePath("/abs/path.ts"))
      assert.isFalse(isSafeRelativeFilePath(".git/config"))
      assert.isFalse(isSafeRelativeFilePath("node_modules/pkg/index.js"))

      const sanitized = parseWorkspaceCheckpoint({
        version: 1,
        capturedAtMs: now,
        reason: "shutdown",
        repos: [
          {
            dir: "openagents.com",
            branch: "main",
            headSha: "abc123",
            patch: "diff --git a/a.ts b/a.ts\n",
            untrackedFiles: [
              { path: "../escape.txt", content: "bad" },
              { path: "src/ok.ts", content: "export const ok = 1\n" },
              { path: "src/bin.dat", content: "abc\0def" }
            ]
          },
          {
            dir: "../evil-repo",
            branch: "main",
            headSha: "abc",
            patch: "bad",
            untrackedFiles: []
          }
        ]
      })
      assert.isDefined(sanitized)
      assert.strictEqual(sanitized!.repos.length, 1)
      assert.strictEqual(sanitized!.repos[0]!.dir, "openagents.com")
      assert.deepStrictEqual(
        sanitized!.repos[0]!.untrackedFiles.map((f) => f.path),
        ["src/ok.ts"]
      )
    }).pipe(Effect.provide(SessionEventStore.layerMemory))
  )

  it.effect("renders unrecoverable interrupted turns honestly with Interrupted command status, notice, and Retry action even without final text", () =>
    Effect.gen(function*() {
      const msg: ChatMessage = {
        id: "msg-interrupted",
        role: "assistant",
        turn: 1,
        thinking: "Checking files",
        text: "",
        tools: [],
        activity: [
          { id: "t-1", kind: "thought", text: "Checking files", running: false },
          {
            id: "c-1",
            kind: "command",
            command: "cd openagents.com && pnpm test",
            exit: null,
            timedOut: false,
            output: "",
            running: false,
            interrupted: true
          }
        ],
        durationMs: 224_000,
        ending: "interrupted",
        streaming: false
      }

      const row = classifyActivityItem(msg.activity![1]!)
      assert.strictEqual(row.verb, "Interrupted")
      assert.strictEqual(row.statusTag, "interrupted")
      assert.isTrue(row.failed)

      const summary = formatActivitySummary(msg.activity!, { live: false, workedSeconds: 224 })
      assert.include(summary, "Worked for 3m 44s")
      assert.include(summary, "1 interrupted")

      let retriedPrompt = ""
      const HarnessMsg = UiSchema.TaggedEnum({
        Retry: { prompt: Schema.String }
      })
      const Harness = Html.component({
        name: "InterruptedTurnHarness",
        model: Schema.Struct({}),
        message: HarnessMsg
      }).make({
        init: () => ({}),
        update: {
          Retry: ($, { prompt }) => {
            retriedPrompt = prompt
            return $.model
          }
        },
        view: (h) =>
          h.div.children(
            renderMessageRow(h, msg, {
              running: false,
              prevUserText: "Add image uploads",
              onRetryPrompt: (prompt) => HarnessMsg.Retry({ prompt })
            })
          )
      })

      yield* Effect.scoped(
        Effect.gen(function*() {
          const play = yield* HtmlPlay.make(Harness, {})
          yield* play
            .expect(Locator.testId("turn-interrupted-notice"))
            .toHaveText("Turn interrupted before finishing — sandbox restarted or disconnected.")
          yield* play.click(HtmlLocator.role("button", { name: "Continue / Retry" }))
          assert.strictEqual(retriedPrompt, "Add image uploads")
        })
      ).pipe(Effect.provide(TestHost.layer()))
    })
  )
})

describe("Side-effect idempotency outbox (#13): ledger reconciliation, duplicate guards, and header forwarding", () => {
  it("computes canonical JSON + SHA-256 identically to node:crypto and reconciles committed, failed, and unknown_in_flight events into continuation prompts", () => {
    const samples = [
      "",
      "hello world",
      "trn_abc:tc_1",
      "unicode-é-🚀-日本語",
      "x".repeat(512)
    ]
    for (const s of samples) {
      const expected = createHash("sha256").update(s, "utf8").digest("hex")
      assert.strictEqual(sha256Hex(s), expected)
    }

    // Key-order invariance for canonicalJson & argsHash
    const argsA = { b: 2, a: 1, nested: { z: true, y: [3, 2, 1], drop: undefined } }
    const argsB = { nested: { y: [3, 2, 1], z: true }, a: 1, b: 2 }
    assert.strictEqual(canonicalJson(argsA), canonicalJson(argsB))
    assert.strictEqual(computeSideEffectArgsHash(argsA), computeSideEffectArgsHash(argsB))

    const turnId = "trn_outbox_reconcile_1"
    const committedKey = computeSideEffectIdempotencyKey(turnId, "tc_pr_create")
    assert.strictEqual(
      committedKey,
      createHash("sha256").update(`${turnId}:tc_pr_create`, "utf8").digest("hex")
    )

    // 1. Committed GitHub PR creation
    const committedIntent = createSideEffectIntent({
      turnId,
      toolCallId: "tc_pr_create",
      target: "github",
      toolName: "github.create_pull_request",
      args: { repoSlug: "OpenAgentsInc/openagents.com", head: "oa/fix-13", base: "main" },
      summary: "Create PR on OpenAgentsInc/openagents.com",
      createdAt: 1_700_000_001_000
    })
    const committedReceipt = createSideEffectReceipt({
      idempotencyKey: committedIntent.idempotencyKey,
      turnId,
      toolCallId: committedIntent.toolCallId,
      status: "committed",
      externalId: "OpenAgentsInc/openagents.com#108",
      commitSha: "deadbeef1234",
      httpStatus: 201,
      completedAt: 1_700_000_002_000
    })

    // 2. Failed webhook dispatch (safe to retry)
    const failedIntent = createSideEffectIntent({
      turnId,
      toolCallId: "tc_deploy_hook",
      target: "webhook",
      toolName: "webhook.notify_release",
      args: { env: "staging", sha: "deadbeef1234" },
      summary: "Notify staging webhook",
      createdAt: 1_700_000_003_000
    })
    const failedReceipt = createSideEffectReceipt({
      idempotencyKey: failedIntent.idempotencyKey,
      turnId,
      toolCallId: failedIntent.toolCallId,
      status: "failed",
      httpStatus: 503,
      error: "Upstream 503 Service Unavailable",
      completedAt: 1_700_000_004_000
    })

    // 3. Crashed mid-mutation (intent persisted, NO receipt -> unknown_in_flight)
    const crashedIntent = createSideEffectIntent({
      turnId,
      toolCallId: "tc_linear_create",
      target: "mcp",
      toolName: "linear__create_issue",
      args: { team: "ENG", title: "Track outbox rollout" },
      summary: "MCP call linear__create_issue",
      createdAt: 1_700_000_005_000
    })

    // Events stored in turnEvents envelope shape (kind: "unknown")
    const events = [
      {
        turn: turnId,
        kind: "thought",
        toolName: "",
        toolArgs: "",
        text: "Creating PR and filing Linear issue.",
        failed: false,
        createdAtMs: 1_700_000_000_000
      },
      { turn: turnId, ...encodeSideEffectIntentForTurnEvent(committedIntent) },
      { turn: turnId, ...encodeSideEffectReceiptForTurnEvent(committedReceipt) },
      { turn: turnId, ...encodeSideEffectIntentForTurnEvent(failedIntent) },
      { turn: turnId, ...encodeSideEffectReceiptForTurnEvent(failedReceipt) },
      { turn: turnId, ...encodeSideEffectIntentForTurnEvent(crashedIntent) },
      // Event from an unrelated turn MUST be excluded
      {
        turn: "trn_other_turn",
        ...encodeSideEffectIntentForTurnEvent(
          createSideEffectIntent({
            turnId: "trn_other_turn",
            toolCallId: "tc_unrelated",
            target: "mcp",
            toolName: "slack__post_message",
            args: { text: "ignore me" }
          })
        )
      }
    ]

    const ledger = reconcileSideEffects(events, { turnId })
    assert.strictEqual(ledger.entries.length, 3)
    assert.strictEqual(ledger.committed.length, 1)
    assert.strictEqual(ledger.failed.length, 1)
    assert.strictEqual(ledger.unknownInFlight.length, 1)
    assert.strictEqual(ledger.committed[0]!.toolName, "github.create_pull_request")
    assert.strictEqual(ledger.committed[0]!.receipt?.externalId, "OpenAgentsInc/openagents.com#108")
    assert.strictEqual(ledger.committed[0]!.receipt?.commitSha, "deadbeef1234")
    assert.strictEqual(ledger.failed[0]!.toolName, "webhook.notify_release")
    assert.strictEqual(ledger.unknownInFlight[0]!.toolName, "linear__create_issue")

    const summary = summarizeInterruptedTurnEvents(events, turnId)
    assert.strictEqual(summary.sideEffects.committed.length, 1)
    assert.strictEqual(summary.sideEffects.failed.length, 1)
    assert.strictEqual(summary.sideEffects.unknownInFlight.length, 1)

    const prompt = buildContinuationPrompt({
      originalTask: "Open PR and file Linear tracking issue",
      summary,
      attempt: 1,
      maxAttempts: MAX_AUTO_RESUME_ATTEMPTS,
      reason: "bridge_startup"
    })
    assert.include(prompt, "## Side-Effect Outbox Ledger")
    assert.include(prompt, "### Committed Side Effects (`committed` — DO NOT re-execute)")
    assert.include(prompt, "github.create_pull_request")
    assert.include(prompt, committedIntent.idempotencyKey)
    assert.include(prompt, "externalId=OpenAgentsInc/openagents.com#108")
    assert.include(prompt, "commitSha=deadbeef1234")
    assert.include(prompt, "### Unknown In-Flight Side Effects (`unknown_in_flight` — DO NOT blindly re-execute)")
    assert.include(prompt, "linear__create_issue")
    assert.include(prompt, crashedIntent.idempotencyKey)
    assert.include(prompt, crashedIntent.argsHash.slice(0, 16))
    assert.include(prompt, "DO NOT blindly re-execute without first querying/verifying external state")
    assert.include(prompt, "### Failed Side Effects (`failed` — safe to retry after addressing the error)")
    assert.include(prompt, "webhook.notify_release")
    assert.include(prompt, "Upstream 503 Service Unavailable")
    assert.notInclude(prompt, "slack__post_message")
  })

  it("duplicate dispatch guard blocks committed and unknown_in_flight mutations while allowing read-only, failed, and explicitly verified/confirmed retries", () => {
    // MCP readOnlyHint classification (defaults non-readOnly / unannotated calls to mutating)
    assert.isFalse(isMcpToolMutating({ readOnlyHint: true }))
    assert.isTrue(isMcpToolMutating({ readOnlyHint: false }))
    assert.isTrue(isMcpToolMutating({ destructiveHint: true }))
    assert.isTrue(isMcpToolMutating({}))
    assert.isTrue(isMcpToolMutating(undefined))

    const turnId = "trn_guard_1"
    const committedArgs = { repo: "OpenAgentsInc/openagents.com", title: "Ship #13" }
    const inFlightArgs = { channel: "#releases", text: "Deploying v2" }
    const failedArgs = { host: "mac-1", command: "pnpm build" }

    const committedIntent = createSideEffectIntent({
      turnId,
      toolCallId: "tc_1",
      target: "github",
      toolName: "github.create_pull_request",
      args: committedArgs
    })
    const committedReceipt = createSideEffectReceipt({
      idempotencyKey: committedIntent.idempotencyKey,
      turnId,
      toolCallId: "tc_1",
      status: "committed",
      externalId: "PR#99",
      httpStatus: 201
    })
    const inFlightIntent = createSideEffectIntent({
      turnId,
      toolCallId: "tc_2",
      target: "mcp",
      toolName: "slack__post_message",
      args: inFlightArgs
    })
    const failedIntent = createSideEffectIntent({
      turnId,
      toolCallId: "tc_3",
      target: "desktop_exec",
      toolName: "desktop.exec",
      args: failedArgs
    })
    const failedReceipt = createSideEffectReceipt({
      idempotencyKey: failedIntent.idempotencyKey,
      turnId,
      toolCallId: "tc_3",
      status: "failed",
      httpStatus: 500,
      error: "Host disconnected"
    })

    const ledger = reconcileSideEffects(
      [committedIntent, committedReceipt, inFlightIntent, failedIntent, failedReceipt],
      { turnId }
    )

    // 1. Committed mutation blocked by exact idempotencyKey (even with verifiedRetry!)
    const dupCommittedExact = checkSideEffectDuplicate(ledger, {
      idempotencyKey: committedIntent.idempotencyKey,
      target: "github",
      toolName: "github.create_pull_request",
      argsHash: computeSideEffectArgsHash(committedArgs),
      verifiedRetry: true
    })
    assert.isFalse(dupCommittedExact.allowed)
    if (!dupCommittedExact.allowed) {
      assert.strictEqual(dupCommittedExact.code, "side_effect_already_committed")
      assert.strictEqual(dupCommittedExact.state, "committed")
      assert.strictEqual(dupCommittedExact.receipt?.externalId, "PR#99")
    }

    // 2. Committed mutation ALSO blocked semantically with a different toolCallId + reordered keys
    const dupCommittedSemantic = checkSideEffectDuplicate(ledger, {
      idempotencyKey: computeSideEffectIdempotencyKey(turnId, "tc_brand_new"),
      target: "github",
      toolName: "github.create_pull_request",
      argsHash: computeSideEffectArgsHash({ title: "Ship #13", repo: "OpenAgentsInc/openagents.com" })
    })
    assert.isFalse(dupCommittedSemantic.allowed)
    if (!dupCommittedSemantic.allowed) {
      assert.strictEqual(dupCommittedSemantic.code, "side_effect_already_committed")
    }

    // 3. Unknown in-flight mutation blocked blindly (exact key AND semantic match)
    const dupInFlightBlind = checkSideEffectDuplicate(ledger, {
      idempotencyKey: computeSideEffectIdempotencyKey(turnId, "tc_retry_without_verify"),
      target: "mcp",
      toolName: "slack__post_message",
      argsHash: computeSideEffectArgsHash({ text: "Deploying v2", channel: "#releases" })
    })
    assert.isFalse(dupInFlightBlind.allowed)
    if (!dupInFlightBlind.allowed) {
      assert.strictEqual(dupInFlightBlind.code, "side_effect_unknown_in_flight")
      assert.strictEqual(dupInFlightBlind.state, "unknown_in_flight")
      assert.include(dupInFlightBlind.message, "unknown_in_flight")
    }

    // 4. Unknown in-flight mutation allowed ONLY with explicit verifiedRetry or confirmationToken
    const retryVerified = checkSideEffectDuplicate(ledger, {
      idempotencyKey: inFlightIntent.idempotencyKey,
      target: "mcp",
      toolName: "slack__post_message",
      argsHash: inFlightIntent.argsHash,
      verifiedRetry: true
    })
    assert.isTrue(retryVerified.allowed)
    if (retryVerified.allowed) assert.strictEqual(retryVerified.reason, "verified_retry")

    const retryConfirmed = checkSideEffectDuplicate(ledger, {
      idempotencyKey: inFlightIntent.idempotencyKey,
      target: "mcp",
      toolName: "slack__post_message",
      argsHash: inFlightIntent.argsHash,
      confirmationToken: "user-confirmed-2026"
    })
    assert.isTrue(retryConfirmed.allowed)
    if (retryConfirmed.allowed) assert.strictEqual(retryConfirmed.reason, "confirmed")

    // 5. Failed mutation is safe to retry without special tokens
    const retryFailed = checkSideEffectDuplicate(ledger, {
      idempotencyKey: failedIntent.idempotencyKey,
      target: "desktop_exec",
      toolName: "desktop.exec",
      argsHash: failedIntent.argsHash
    })
    assert.isTrue(retryFailed.allowed)
    if (retryFailed.allowed) assert.strictEqual(retryFailed.reason, "prior_failed")

    // 6. Distinct new mutation is allowed
    const brandNew = checkSideEffectDuplicate(ledger, {
      idempotencyKey: computeSideEffectIdempotencyKey(turnId, "tc_new"),
      target: "mcp",
      toolName: "slack__post_message",
      argsHash: computeSideEffectArgsHash({ channel: "#releases", text: "Different message" })
    })
    assert.isTrue(brandNew.allowed)
    if (brandNew.allowed) assert.strictEqual(brandNew.reason, "new")
  })

  it("forwards Idempotency-Key HTTP header on outbound MCP callTool and GitHub write requests (and omits it on read/list calls)", async () => {
    // Part A: Outbound MCP Gateway HTTP header forwarding
    const seenMcpRequests: Array<{
      readonly method: string
      readonly idempotencyKey: string | undefined
    }> = []
    const mcpSrv = http.createServer(async (req, res) => {
      const chunks: Array<Buffer> = []
      for await (const c of req) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c))
      const msg = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") as {
        readonly id?: string | number
        readonly method?: string
      }
      const method = msg.method ?? ""
      const headerVal = req.headers["idempotency-key"]
      seenMcpRequests.push({
        method,
        idempotencyKey: typeof headerVal === "string" ? headerVal : undefined
      })
      const sendResult = (result: Record<string, unknown>) => {
        res.statusCode = 200
        res.setHeader("content-type", "application/json")
        res.setHeader("mcp-protocol-version", "2026-07-28")
        res.end(
          JSON.stringify({
            jsonrpc: "2.0",
            id: msg.id ?? 1,
            result: { resultType: "complete", ...result }
          })
        )
      }
      if (method === "server/discover") {
        sendResult({
          ttlMs: 60_000,
          cacheScope: "private",
          supportedVersions: ["2026-07-28"],
          capabilities: { tools: {} }
        })
        return
      }
      if (method === "tools/list") {
        sendResult({
          ttlMs: 60_000,
          cacheScope: "private",
          tools: [
            {
              name: "create_ticket",
              description: "Create a ticket",
              inputSchema: { type: "object", properties: { title: { type: "string" } } }
            }
          ]
        })
        return
      }
      if (method === "tools/call") {
        sendResult({
          content: [{ type: "text", text: "created" }],
          structuredContent: { id: "TKT-7" }
        })
        return
      }
      res.statusCode = 400
      res.end("{}")
    })
    await new Promise<void>((resolve) => mcpSrv.listen(0, "127.0.0.1", resolve))
    const mcpAddr = mcpSrv.address()
    const mcpOrigin = `http://127.0.0.1:${typeof mcpAddr === "object" && mcpAddr ? mcpAddr.port : 0}`

    try {
      const vaultLayer = McpCredentialVault.layerMemory("idem-header-test-secret")
      const cacheLayer = McpCacheStore.layerMemory()
      const oauthLayer = McpOAuthClient.layer.pipe(
        Layer.provideMerge(Layer.mergeAll(vaultLayer, FetchHttpClient.layer))
      )
      const gatewayLayer = McpGateway.layer.pipe(
        Layer.provideMerge(Layer.mergeAll(oauthLayer, cacheLayer, vaultLayer, FetchHttpClient.layer))
      )
      const expectedMcpKey = computeSideEffectIdempotencyKey("trn_hdr_1", "tc_mcp_1")
      await Effect.runPromise(
        Effect.gen(function*() {
          const vault = yield* McpCredentialVault
          const gateway = yield* McpGateway
          yield* vault.upsertConnector("acct_hdr", "proj_hdr", {
            id: "tracker",
            name: "Tracker",
            url: `${mcpOrigin}/mcp`,
            authMode: "none"
          })
          const out = yield* gateway.callConnectorTool({
            accountId: "acct_hdr",
            projectId: "proj_hdr",
            connectorId: "tracker",
            toolName: "create_ticket",
            arguments: { title: "Verify Idempotency-Key" },
            publicOrigin: "http://127.0.0.1:5173",
            idempotencyKey: expectedMcpKey
          })
          assert.strictEqual(out.status, "complete")
        }).pipe(Effect.provide(gatewayLayer))
      )

      const listReq = seenMcpRequests.find((r) => r.method === "tools/list")
      const callReq = seenMcpRequests.find((r) => r.method === "tools/call")
      assert.isDefined(listReq)
      assert.isUndefined(listReq!.idempotencyKey)
      assert.isDefined(callReq)
      assert.strictEqual(callReq!.idempotencyKey, expectedMcpKey)
    } finally {
      await new Promise<void>((resolve) => mcpSrv.close(() => resolve()))
    }

    // Part B: Outbound GitHubPrService write header forwarding (POST & PUT include header; GET omits)
    const seenGhRequests: Array<{
      readonly method: string
      readonly url: string
      readonly idempotencyKey: string | null
    }> = []
    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input.toString()
      const method = (init?.method ?? "GET").toUpperCase()
      const hdrs = new Headers(init?.headers)
      seenGhRequests.push({
        method,
        url,
        idempotencyKey: hdrs.get("Idempotency-Key")
      })
      if (method === "POST" && url.endsWith("/repos/OpenAgentsInc/openagents.com/pulls")) {
        return new Response(
          JSON.stringify({
            number: 131,
            title: "Outbox test PR",
            html_url: "https://github.com/OpenAgentsInc/openagents.com/pull/131",
            state: "open",
            draft: false,
            merged: false,
            merged_at: null,
            mergeable: true,
            mergeable_state: "clean",
            additions: 10,
            deletions: 2,
            head: { ref: "oa/outbox", sha: "sha_131" },
            base: { ref: "main" }
          }),
          { status: 201, headers: { "content-type": "application/json" } }
        )
      }
      if (method === "PUT" && url.endsWith("/repos/OpenAgentsInc/openagents.com/pulls/131/merge")) {
        return new Response(
          JSON.stringify({ merged: true, sha: "merged_sha_131", message: "Pull Request successfully merged" }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      }
      if (url.includes("/reviews")) {
        return new Response("[]", { status: 200, headers: { "content-type": "application/json" } })
      }
      if (url.includes("/check-runs")) {
        return new Response(JSON.stringify({ check_runs: [] }), {
          status: 200,
          headers: { "content-type": "application/json" }
        })
      }
      return new Response("{}", { status: 404 })
    }

    const gh = GitHubPrService.make({
      fetchImpl: mockFetch,
      apiBaseUrl: "https://mock.github.test"
    })

    const createKey = computeSideEffectIdempotencyKey("trn_gh_1", "tc_gh_create")
    const mergeKey = computeSideEffectIdempotencyKey("trn_gh_1", "tc_gh_merge")
    await Effect.runPromise(
      Effect.gen(function*() {
        const token = "gho_test_token"
        const pr = yield* gh.createPullRequest(token, {
          repoSlug: "OpenAgentsInc/openagents.com",
          title: "Outbox test PR",
          head: "oa/outbox",
          base: "main",
          idempotencyKey: createKey
        })
        assert.strictEqual(pr.prNumber, 131)
        const merged = yield* gh.mergePullRequest(token, {
          repoSlug: "OpenAgentsInc/openagents.com",
          prNumber: 131,
          mergeMethod: "squash",
          idempotencyKey: mergeKey
        })
        assert.isTrue(merged.merged)
        assert.strictEqual(merged.sha, "merged_sha_131")
      })
    )

    const postPr = seenGhRequests.find((r) => r.method === "POST")
    const putMerge = seenGhRequests.find((r) => r.method === "PUT")
    const getReqs = seenGhRequests.filter((r) => r.method === "GET")
    assert.isDefined(postPr)
    assert.strictEqual(postPr!.idempotencyKey, createKey)
    assert.isDefined(putMerge)
    assert.strictEqual(putMerge!.idempotencyKey, mergeKey)
    assert.isTrue(getReqs.length >= 1)
    for (const g of getReqs) {
      assert.isNull(g.idempotencyKey)
    }
  })

  it.effect("control-plane executeWithSideEffectOutbox persists intent before dispatch, persists receipt on completion/failure, and blocks duplicate committed or unknown_in_flight calls", () =>
    Effect.gen(function*() {
      const store = yield* SessionEventStore
      const accountId = "acct_outbox_cp"
      const conversationId = "conv_outbox_cp"
      const turnId = "trn_000000000000000000000000000000cc"
      yield* store.recordTurnStart(accountId, {
        id: turnId,
        conversation: conversationId,
        request: { task: "Execute mutating ops", cwd: "/workspace/conv_outbox_cp" }
      })

      // 1. Committed call executes once and records intent + receipt in turnEvents
      let execCount = 0
      const observedKeys: Array<string> = []
      const res1 = yield* executeWithSideEffectOutbox(store, {
        ctx: { accountId, conversationId, turnId, toolCallId: "tc_deploy_1" },
        target: "github",
        toolName: "github.create_pull_request",
        args: { repoSlug: "OpenAgentsInc/openagents.com", head: "oa/feature" },
        execute: (key) =>
          Effect.sync(() => {
            execCount += 1
            observedKeys.push(key)
            return { prNumber: 77, sha: "abc777" }
          }),
        extractReceipt: (r) => ({
          status: "committed",
          externalId: `PR#${r.prNumber}`,
          commitSha: r.sha,
          httpStatus: 201
        })
      })
      assert.strictEqual(res1.prNumber, 77)
      assert.strictEqual(execCount, 1)
      assert.strictEqual(observedKeys[0], computeSideEffectIdempotencyKey(turnId, "tc_deploy_1"))

      // 2. Duplicate call with different toolCallId & reordered args MUST be blocked with SideEffectBlockedError (409)
      const dupErr = yield* executeWithSideEffectOutbox(store, {
        ctx: { accountId, conversationId, turnId, toolCallId: "tc_deploy_duplicate" },
        target: "github",
        toolName: "github.create_pull_request",
        args: { head: "oa/feature", repoSlug: "OpenAgentsInc/openagents.com" },
        execute: () =>
          Effect.sync(() => {
            execCount += 1
            return { prNumber: 78, sha: "should_not_run" }
          })
      }).pipe(Effect.flip)
      assert.instanceOf(dupErr, SideEffectBlockedError)
      assert.strictEqual(dupErr.status, 409)
      assert.strictEqual(dupErr.code, "side_effect_already_committed")
      assert.strictEqual(dupErr.receipt?.externalId, "PR#77")
      assert.strictEqual(execCount, 1)

      // 3. Simulated crash mid-call: persist intent ONLY (no receipt) -> duplicate call blocked as unknown_in_flight
      const crashedIntent = createSideEffectIntent({
        turnId,
        toolCallId: "tc_in_flight_crash",
        target: "desktop_exec",
        toolName: "desktop.exec",
        args: { hostId: "h1", command: "rm -rf build && deploy" }
      })
      yield* store.appendEvent(accountId, {
        conversation: conversationId,
        turn: turnId,
        event: encodeSideEffectIntentForTurnEvent(crashedIntent),
        compute: "sandbox"
      })

      let desktopExecCount = 0
      const inFlightErr = yield* executeWithSideEffectOutbox(store, {
        ctx: { accountId, conversationId, turnId, toolCallId: "tc_in_flight_retry" },
        target: "desktop_exec",
        toolName: "desktop.exec",
        args: { command: "rm -rf build && deploy", hostId: "h1" },
        execute: () =>
          Effect.sync(() => {
            desktopExecCount += 1
            return { ok: true }
          })
      }).pipe(Effect.flip)
      assert.instanceOf(inFlightErr, SideEffectBlockedError)
      assert.strictEqual(inFlightErr.code, "side_effect_unknown_in_flight")
      assert.strictEqual(desktopExecCount, 0)

      // Passing verifiedRetry: true unlocks retry and records committed receipt
      const verifiedOut = yield* executeWithSideEffectOutbox(store, {
        ctx: {
          accountId,
          conversationId,
          turnId,
          toolCallId: "tc_in_flight_crash",
          verifiedRetry: true
        },
        target: "desktop_exec",
        toolName: "desktop.exec",
        args: { hostId: "h1", command: "rm -rf build && deploy" },
        execute: () =>
          Effect.sync(() => {
            desktopExecCount += 1
            return { ok: true }
          })
      })
      assert.isTrue(verifiedOut.ok)
      assert.strictEqual(desktopExecCount, 1)

      // 4. Failed mutation records failed receipt and allows a clean retry
      let flakyAttempts = 0
      const firstFail = yield* executeWithSideEffectOutbox(store, {
        ctx: { accountId, conversationId, turnId, toolCallId: "tc_flaky_1" },
        target: "webhook",
        toolName: "webhook.ping",
        args: { url: "https://example.test/hook" },
        execute: () =>
          Effect.suspend(() => {
            flakyAttempts += 1
            return Effect.fail(new Error("Temporary 503"))
          })
      }).pipe(Effect.flip)
      assert.instanceOf(firstFail, Error)
      assert.strictEqual(flakyAttempts, 1)

      const secondOk = yield* executeWithSideEffectOutbox(store, {
        ctx: { accountId, conversationId, turnId, toolCallId: "tc_flaky_1" },
        target: "webhook",
        toolName: "webhook.ping",
        args: { url: "https://example.test/hook" },
        execute: () =>
          Effect.sync(() => {
            flakyAttempts += 1
            return { delivered: true }
          })
      })
      assert.isTrue(secondOk.delivered)
      assert.strictEqual(flakyAttempts, 2)

      // Verify reconciled turnEvents ledger reflects all 3 entries as committed now
      const allEvents = yield* store.listEvents(accountId, conversationId, 0, 200)
      const finalLedger = reconcileSideEffects(allEvents, { turnId })
      assert.strictEqual(finalLedger.committed.length, 3)
      assert.strictEqual(finalLedger.unknownInFlight.length, 0)
      assert.strictEqual(finalLedger.failed.length, 0)
    }).pipe(Effect.provide(SessionEventStore.layerMemory))
  )
})
