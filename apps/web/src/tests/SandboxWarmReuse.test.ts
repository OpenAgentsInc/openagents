import { execFileSync, spawn, type ChildProcess } from "node:child_process"
import fs from "node:fs/promises"
import http from "node:http"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import { Readable } from "node:stream"
import { pipeline } from "node:stream/promises"
import { assert, describe, it } from "@effect/vitest"
import { Layer } from "effect"
import { HttpRouter, HttpServer } from "effect/http"
import { ApiRoutes } from "../server/apiRoutes.ts"
import { Auth } from "../server/Auth.ts"
import { DesktopHostHub } from "../server/DesktopHostHub.ts"
import { EnvironmentStore } from "../server/EnvironmentStore.ts"
import { WorkerBackend } from "../server/SandboxBridge.ts"
import { SessionEventStore } from "../server/SessionEventStore.ts"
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
  // arch-allow-timer: live sandbox warm-reuse subprocess readiness poll
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url, { headers })
      if (res.status === 200) return (await res.json()) as Record<string, unknown>
    } catch {
      // retry until bridge starts listening
    }
    await new Promise((r) => setTimeout(r, 50))
  }
  throw new Error(`Timed out waiting for ${url}`)
}

const waitUntil = async (
  predicate: () => Promise<boolean>,
  timeoutMs = 10_000,
  stepMs = 50
): Promise<void> => {
  const deadline = Date.now() + timeoutMs
  // arch-allow-timer: live sandbox warm-reuse subprocess condition poll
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

describe("Sandbox warm follow-up reuse, passive streams, zero-copy cache hydration, and turn-end checkpoints", () => {
  it("keeps idle /stream viewers passive without spawning workers, promotes them on /turn, hydrates shallow cache via alternates + symlinked coax/bin, and takes warm fast-path on Turn 2", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "oa-warm-reuse-"))
    const upstreamDir = path.join(tmpDir, "upstream-demo")
    const cacheDir = path.join(tmpDir, "cache")
    const demoCacheDir = path.join(cacheDir, "demo")
    const ws = path.join(tmpDir, "workspace")
    const workerScript = path.join(tmpDir, "warm-worker.mjs")
    await fs.mkdir(upstreamDir, { recursive: true })
    await fs.mkdir(cacheDir, { recursive: true })
    await fs.mkdir(ws, { recursive: true })

    // Create a shallow cached repo (matching Dockerfile.sandbox's `git clone --depth=1`)
    execFileSync("git", ["init", "-b", "main"], { cwd: upstreamDir })
    execFileSync("git", ["config", "user.name", "Test"], { cwd: upstreamDir })
    execFileSync("git", ["config", "user.email", "test@openagents.com"], { cwd: upstreamDir })
    await fs.writeFile(path.join(upstreamDir, ".gitignore"), "coax/bin/\n", "utf8")
    await fs.writeFile(path.join(upstreamDir, "index.html"), "<h1>v1</h1>\n", "utf8")
    await fs.mkdir(path.join(upstreamDir, "coax"), { recursive: true })
    await fs.writeFile(path.join(upstreamDir, "coax", "README.md"), "# coax\n", "utf8")
    execFileSync("git", ["add", "."], { cwd: upstreamDir })
    execFileSync("git", ["commit", "-m", "c1"], { cwd: upstreamDir })
    await fs.writeFile(path.join(upstreamDir, "index.html"), "<h1>v2</h1>\n", "utf8")
    execFileSync("git", ["add", "index.html"], { cwd: upstreamDir })
    execFileSync("git", ["commit", "-m", "c2"], { cwd: upstreamDir })

    execFileSync("git", ["clone", "--depth=1", `file://${upstreamDir}`, demoCacheDir])
    execFileSync("git", ["remote", "set-url", "origin", "https://github.com/OpenAgentsInc/demo.git"], {
      cwd: demoCacheDir
    })
    await fs.mkdir(path.join(demoCacheDir, "coax", "bin"), { recursive: true })
    await fs.writeFile(path.join(demoCacheDir, "coax", "bin", "coax"), "#!/bin/sh\necho ok\n", {
      mode: 0o755
    })

    await fs.writeFile(
      workerScript,
      `#!/usr/bin/env node
import readline from "node:readline"
if (process.argv.includes("--auth")) {
  process.stdout.write(JSON.stringify({ ready: true, source: "mock", label: "Warm Worker" }) + "\\n")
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
  emit({ kind: "turn", turn, source: "worker", id: "t-" + turn, text: "" })
  const reply = "pid=" + process.pid + " turn=" + turn + " task=" + msg.task
  emit({ kind: "reply", text: reply })
  emit({ kind: "ended", ending: "finished", text: reply })
})
`,
      { mode: 0o755 }
    )

    const bridgePort = await getFreePort()
    const bridgeBaseUrl = `http://127.0.0.1:${bridgePort}`
    const bridgeToken = "warm_reuse_tok_123"
    const stdoutLogs: Array<string> = []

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
          OA_SANDBOX_REPO_CACHE: cacheDir,
          OA_DEFAULT_REPOS: "OpenAgentsInc/demo"
        },
        stdio: ["ignore", "pipe", "pipe"]
      }
    )
    bridge.stdout.setEncoding("utf8")
    bridge.stdout.on("data", (chunk: string) => stdoutLogs.push(chunk))

    const streamController = new AbortController()
    try {
      await waitForHealth(`${bridgeBaseUrl}/health`, { "x-oa-sandbox-token": bridgeToken })

      // 1. Open GET /stream on an idle session -> MUST stay passive (0 spawned workers, 0 workspace dirs)
      const sessionId = "passive-to-warm-1"
      const streamRes = await fetch(`${bridgeBaseUrl}/sessions/${sessionId}/stream`, {
        headers: { "x-oa-sandbox-token": bridgeToken },
        signal: streamController.signal
      })
      assert.strictEqual(streamRes.status, 200)
      assert.strictEqual(streamRes.headers.get("x-oa-worker-running"), "0")

      const receivedLines: Array<Record<string, unknown>> = []
      const reader = streamRes.body!.getReader()
      const decoder = new TextDecoder()
      let lineBuf = ""
      const pumpDone = (async () => {
        try {
          while (true) {
            const { done, value } = await reader.read()
            if (done) break
            lineBuf += decoder.decode(value, { stream: true })
            let nl = lineBuf.indexOf("\n")
            while (nl !== -1) {
              const raw = lineBuf.slice(0, nl).trim()
              lineBuf = lineBuf.slice(nl + 1)
              if (raw.length > 0) {
                receivedLines.push(JSON.parse(raw) as Record<string, unknown>)
              }
              nl = lineBuf.indexOf("\n")
            }
          }
        } catch {
          // aborted at test end
        }
      })()

      await waitUntil(async () => receivedLines.some((l) => l["kind"] === "ready"))

      const healthIdle = await waitForHealth(`${bridgeBaseUrl}/health`, {
        "x-oa-sandbox-token": bridgeToken
      })
      assert.strictEqual(healthIdle["activeSessions"], 0)
      assert.strictEqual(healthIdle["passiveStreams"], 1)
      const wsEntriesBefore = await fs.readdir(ws)
      assert.strictEqual(wsEntriesBefore.length, 0)

      // 2. Dispatch Turn 1 -> passive stream promotes automatically and receives live output
      const t1Res = await fetch(`${bridgeBaseUrl}/sessions/${sessionId}/turn`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-oa-sandbox-token": bridgeToken
        },
        body: JSON.stringify({
          task: "Edit index.html",
          model: "google/gemini-4-neon",
          bootSandbox: true,
          repos: [{ slug: "OpenAgentsInc/demo", ref: "main" }]
        })
      })
      assert.strictEqual(t1Res.status, 202)
      await waitUntil(async () =>
        receivedLines.some((l) => l["kind"] === "ended" && String(l["text"] ?? "").includes("turn=1"))
      )

      const healthAfterT1 = await waitForHealth(`${bridgeBaseUrl}/health`, {
        "x-oa-sandbox-token": bridgeToken
      })
      assert.strictEqual(healthAfterT1["activeSessions"], 1)
      assert.strictEqual(healthAfterT1["passiveStreams"], 0)

      // Verify zero-copy shallow alternates + symlinked coax/bin
      const sessionRepo = path.join(ws, sessionId, "demo")
      const alternates = await fs.readFile(
        path.join(sessionRepo, ".git", "objects", "info", "alternates"),
        "utf8"
      )
      assert.strictEqual(alternates.trim(), path.resolve(demoCacheDir, ".git", "objects"))
      const shallowExists = await fs
        .stat(path.join(sessionRepo, ".git", "shallow"))
        .then(() => true)
        .catch(() => false)
      assert.isTrue(shallowExists)
      const coaxStat = await fs.lstat(path.join(sessionRepo, "coax", "bin", "coax"))
      assert.isTrue(coaxStat.isSymbolicLink())

      // 3. Dispatch Turn 2 ("Go") -> MUST reuse exact same oa-worker PID and take warm fast-path
      const t1EndIdx = receivedLines.length
      const t1Ended = receivedLines.find(
        (l) => l["kind"] === "ended" && String(l["text"] ?? "").includes("turn=1")
      )
      const pid1Match = /pid=(\d+)/.exec(String(t1Ended?.["text"] ?? ""))
      assert.isNotNull(pid1Match)

      const t2Res = await fetch(`${bridgeBaseUrl}/sessions/${sessionId}/turn`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-oa-sandbox-token": bridgeToken
        },
        body: JSON.stringify({
          task: "Go",
          model: "google/gemini-4-neon",
          bootSandbox: true,
          repos: [{ slug: "OpenAgentsInc/demo", ref: "main" }]
        })
      })
      assert.strictEqual(t2Res.status, 202)
      await waitUntil(async () =>
        receivedLines
          .slice(t1EndIdx)
          .some((l) => l["kind"] === "ended" && String(l["text"] ?? "").includes("turn=2"))
      )

      const t2Lines = receivedLines.slice(t1EndIdx)
      const t2Ended = t2Lines.find((l) => l["kind"] === "ended")
      const pid2Match = /pid=(\d+)/.exec(String(t2Ended?.["text"] ?? ""))
      assert.strictEqual(pid2Match?.[1], pid1Match?.[1])

      const t2Phases = t2Lines
        .filter((l) => l["kind"] === "phase")
        .map((l) => String(l["phase"] ?? ""))
      assert.include(t2Phases, "waiting_for_model")
      assert.notInclude(t2Phases, "cloning_repos")
      assert.notInclude(t2Phases, "preparing_workspace")
      assert.include(stdoutLogs.join(""), "fastPath=true")

      streamController.abort()
      await pumpDone
    } finally {
      streamController.abort()
      if (bridge.exitCode === null) bridge.kill("SIGKILL")
      await fs.rm(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
    }
  }, 20_000)

  it("checkpoints staged edits at end of Turn 1 (pre_exit) and restores them automatically on follow-up Turn 2 ('Go') even after a full sandbox container restart", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "oa-followup-ckpt-"))
    const cacheDir = path.join(tmpDir, "cache")
    const demoRepoDir = path.join(cacheDir, "demo")
    const ws1 = path.join(tmpDir, "ws1")
    const ws2 = path.join(tmpDir, "ws2")
    const workerScript = path.join(tmpDir, "staged-worker.mjs")
    await fs.mkdir(demoRepoDir, { recursive: true })
    await fs.mkdir(ws1, { recursive: true })
    await fs.mkdir(ws2, { recursive: true })

    execFileSync("git", ["init", "-b", "main"], { cwd: demoRepoDir })
    execFileSync("git", ["config", "user.name", "Test"], { cwd: demoRepoDir })
    execFileSync("git", ["config", "user.email", "test@openagents.com"], { cwd: demoRepoDir })
    execFileSync("git", ["remote", "add", "origin", "https://github.com/OpenAgentsInc/demo.git"], {
      cwd: demoRepoDir
    })
    await fs.writeFile(path.join(demoRepoDir, "index.html"), "<h1>before</h1>\n", "utf8")
    execFileSync("git", ["add", "index.html"], { cwd: demoRepoDir })
    execFileSync("git", ["commit", "-m", "init"], { cwd: demoRepoDir })

    // Turn 1 edits & stages `demo/index.html` and finishes cleanly.
    // Turn 2 ("Go") runs after a simulated container restart on empty `ws2` and verifies
    // the staged edit was restored cleanly onto disk!
    await fs.writeFile(
      workerScript,
      `#!/usr/bin/env node
import { execFileSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import readline from "node:readline"
if (process.argv.includes("--auth")) {
  process.stdout.write(JSON.stringify({ ready: true, source: "mock", label: "Staged Worker" }) + "\\n")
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
  emit({ kind: "turn", turn, source: "worker", id: "t-" + turn, text: "" })
  if (msg.task.includes("Stage index.html")) {
    const repo = path.join(cwd, "demo")
    fs.writeFileSync(path.join(repo, "index.html"), "<h1>staged-change</h1>\\n", "utf8")
    execFileSync("git", ["-C", repo, "add", "index.html"])
    const reply = "The change to index.html is staged and ready to commit and push."
    emit({ kind: "reply", text: reply })
    emit({ kind: "ended", ending: "finished", text: reply })
    return
  }
  const html = fs.readFileSync(path.join(cwd, "demo", "index.html"), "utf8")
  const hasNote = msg.task.includes("[Workspace restored from previous turn checkpoint")
  const ok = html.includes("staged-change") && hasNote
  const reply = ok
    ? "Committed and pushed restored index.html change!"
    : "Missing staged change: " + html.trim()
  emit({ kind: "reply", text: reply })
  emit({ kind: "ended", ending: "finished", text: reply })
})
`,
      { mode: 0o755 }
    )

    const bridgeToken = "followup_ckpt_tok_456"
    const prevBridgeToken = process.env["OA_SANDBOX_BRIDGE_TOKEN"]
    process.env["OA_SANDBOX_BRIDGE_TOKEN"] = bridgeToken

    const bridgePort = await getFreePort()
    const bridgeBaseUrl = `http://127.0.0.1:${bridgePort}`

    const layer = Layer.mergeAll(ApiRoutes, HttpServer.layerServices).pipe(
      Layer.provide(
        SessionHub.layer.pipe(
          Layer.provideMerge(
            Layer.mergeAll(
              Auth.layerDev("acct_followup"),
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
              OA_RECOVERY_DELAY_MS: "120"
            },
            stdio: ["ignore", "pipe", "pipe"]
          }
        )

      bridge1 = startBridge(ws1)
      await waitForHealth(`${bridgeBaseUrl}/health`, { "x-oa-sandbox-token": bridgeToken })

      // Turn 1: stage edit to index.html and complete cleanly
      const sessionId = "followup-restore-1"
      const t1 = await fetch(`${srv.url}/api/sessions/${sessionId}/turn`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          task: "Stage index.html update",
          repos: [{ slug: "OpenAgentsInc/demo", ref: "main" }]
        })
      })
      assert.strictEqual(t1.status, 202)

      await waitUntil(async () => {
        const r = await fetch(`${srv.url}/api/sessions/${sessionId}/snapshot`)
        if (!r.ok) return false
        const snap = (await r.json()) as SessionSnapshot
        return (
          snap.status === "ready" &&
          snap.messages.some((m) => m.role === "assistant" && m.text.includes("staged and ready"))
        )
      }, 10_000)

      // arch-allow-timer: let fire-and-forget pre_exit checkpoint HTTP POST land before killing bridge1
      await new Promise((r) => setTimeout(r, 250))

      // Simulate container restart with a completely empty workspace (`ws2`)
      bridge1.kill("SIGTERM")
      await waitForExit(bridge1, 8_000)
      bridge1 = null

      bridge2 = startBridge(ws2)
      await waitForHealth(`${bridgeBaseUrl}/health`, { "x-oa-sandbox-token": bridgeToken })

      // Turn 2: user replies "Go" -> SessionHub attaches Turn 1's checkpoint -> bridge2 restores staged edit!
      const t2 = await fetch(`${srv.url}/api/sessions/${sessionId}/turn`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          task: "Go",
          repos: [{ slug: "OpenAgentsInc/demo", ref: "main" }]
        })
      })
      assert.strictEqual(t2.status, 202)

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
              m.text.includes("Committed and pushed restored index.html change!")
          )
        ) {
          finalSnap = snap
          return true
        }
        return false
      }, 10_000)

      assert.isDefined(finalSnap)
      const restoredHtml = await fs.readFile(path.join(ws2, sessionId, "demo", "index.html"), "utf8")
      assert.include(restoredHtml, "staged-change")
    } finally {
      if (prevBridgeToken === undefined) delete process.env["OA_SANDBOX_BRIDGE_TOKEN"]
      else process.env["OA_SANDBOX_BRIDGE_TOKEN"] = prevBridgeToken
      if (bridge1 && bridge1.exitCode === null) bridge1.kill("SIGKILL")
      if (bridge2 && bridge2.exitCode === null) bridge2.kill("SIGKILL")
      await srv.close()
      await cp.dispose()
      await fs.rm(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
    }
  }, 25_000)
})
