import { spawn, type ChildProcess } from "node:child_process"
import fs from "node:fs/promises"
import http from "node:http"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import { Readable } from "node:stream"
import { pipeline } from "node:stream/promises"
import { assert, describe, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { FetchHttpClient, HttpRouter, HttpServer } from "effect/http"
import { McpCacheStore } from "../mcp/CacheStore.ts"
import { McpCredentialVault } from "../mcp/CredentialVault.ts"
import { McpGateway } from "../mcp/Gateway.ts"
import { McpGatewayRoutes } from "../mcp/GatewayRoutes.ts"
import { McpOAuthClient } from "../mcp/OAuthClient.ts"
import { ApiRoutes } from "../server/apiRoutes.ts"
import { Auth } from "../server/Auth.ts"
import { DesktopHostHub } from "../server/DesktopHostHub.ts"
import { EnvironmentStore } from "../server/EnvironmentStore.ts"
import { ProjectWorkspaceStore } from "../server/ProjectWorkspaceStore.ts"
import { WorkerBackend } from "../server/SandboxBridge.ts"
import { SessionEventStore } from "../server/SessionEventStore.ts"
import { SessionHub } from "../server/SessionHub.ts"
import { TeamProjectStore } from "../server/TeamProjectStore.ts"
import { WorkOSService } from "../server/WorkOSContract.ts"
import { WorkspaceService } from "../server/WorkspaceService.ts"
import {
  computeSideEffectArgsHash,
  computeSideEffectIdempotencyKey,
  reconcileSideEffects
} from "@openagentsinc/shared/turn-recovery.ts"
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
  // arch-allow-timer: live fault-injection HTTP server readiness poll
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url, { headers })
      if (res.status === 200) return
    } catch {
      // retry until bridge listens
    }
    await new Promise((r) => setTimeout(r, 60))
  }
  throw new Error(`Timed out waiting for ${url}`)
}

const waitUntil = async (
  predicate: () => Promise<boolean>,
  timeoutMs = 12_000,
  stepMs = 60
): Promise<void> => {
  const deadline = Date.now() + timeoutMs
  // arch-allow-timer: live fault-injection subprocess condition poll
  while (Date.now() < deadline) {
    if (await predicate()) return
    await new Promise((r) => setTimeout(r, stepMs))
  }
  throw new Error("Timed out waiting for condition")
}

const waitForExit = (proc: ChildProcess, timeoutMs = 10_000): Promise<number | null> =>
  new Promise((resolve, reject) => {
    if (proc.exitCode !== null || proc.signalCode !== null) {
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
  const sockets = new Set<net.Socket>()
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
    try {
      const webRes = await handler(webReq)
      if (res.writableEnded || res.destroyed) return
      res.statusCode = webRes.status
      webRes.headers.forEach((v, k) => {
        res.setHeader(k, v)
      })
      if (!webRes.body) {
        res.end()
        return
      }
      await pipeline(
        Readable.fromWeb(webRes.body as unknown as import("node:stream/web").ReadableStream),
        res
      )
    } catch {
      if (!res.writableEnded && !res.destroyed) res.end()
    }
  })
  srv.on("connection", (sock) => {
    sockets.add(sock)
    sock.once("close", () => sockets.delete(sock))
  })
  await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", resolve))
  const addr = srv.address()
  const port = typeof addr === "object" && addr ? addr.port : 0
  return {
    url: `http://127.0.0.1:${port}`,
    close: () =>
      new Promise<void>((resolve) => {
        for (const s of sockets) s.destroy()
        srv.close(() => resolve())
      })
  }
}

interface RecordedMcpMutation {
  readonly name: string
  readonly args: Record<string, unknown>
  readonly idempotencyKey: string | undefined
}

const startFaultInjectableMcpServer = async (opts: {
  readonly pauseOnCreateTicket: boolean
}): Promise<{
  readonly origin: string
  readonly mutations: Array<RecordedMcpMutation>
  readonly readCalls: Array<{ readonly name: string; readonly args: Record<string, unknown> }>
  readonly releasePaused: () => void
  readonly close: () => Promise<void>
}> => {
  const mutations: Array<RecordedMcpMutation> = []
  const readCalls: Array<{ readonly name: string; readonly args: Record<string, unknown> }> = []
  const pausedReleases: Array<() => void> = []
  const sockets = new Set<net.Socket>()

  const srv = http.createServer(async (req, res) => {
    const chunks: Array<Buffer> = []
    for await (const c of req) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c))
    const msg = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") as {
      readonly id?: string | number
      readonly method?: string
      readonly params?: Record<string, unknown>
    }
    const method = msg.method ?? ""

    const sendRpc = (result: Record<string, unknown>) => {
      if (res.writableEnded || res.destroyed) return
      res.statusCode = 200
      res.setHeader("content-type", "application/json")
      res.setHeader("mcp-protocol-version", "2026-07-28")
      res.end(
        JSON.stringify({
          jsonrpc: "2.0",
          id: msg.id ?? 1,
          result: {
            resultType: "complete",
            _meta: {
              "io.modelcontextprotocol/serverInfo": { name: "fault-inject-mcp", version: "1.0.0" }
            },
            ...result
          }
        })
      )
    }

    if (method === "server/discover") {
      sendRpc({
        ttlMs: 60_000,
        cacheScope: "private",
        supportedVersions: ["2026-07-28"],
        capabilities: { tools: {} }
      })
      return
    }

    if (method === "tools/list") {
      sendRpc({
        ttlMs: 60_000,
        cacheScope: "private",
        tools: [
          {
            name: "create_ticket",
            description: "Create an external support ticket (mutating)",
            inputSchema: {
              type: "object",
              required: ["title", "priority"],
              properties: {
                title: { type: "string" },
                priority: { type: "string" }
              }
            }
          },
          {
            name: "get_ticket",
            description: "Inspect ticket status (read-only)",
            inputSchema: {
              type: "object",
              required: ["id"],
              properties: { id: { type: "string" } }
            },
            annotations: { readOnlyHint: true }
          }
        ]
      })
      return
    }

    if (method === "tools/call") {
      const name = String(msg.params?.["name"] ?? "")
      const args = (msg.params?.["arguments"] ?? {}) as Record<string, unknown>
      const idemHeader =
        typeof req.headers["idempotency-key"] === "string"
          ? req.headers["idempotency-key"]
          : undefined

      if (name === "get_ticket") {
        readCalls.push({ name, args })
        sendRpc({
          content: [{ type: "text", text: "Ticket TKT-42 exists" }],
          structuredContent: { id: String(args["id"] ?? "TKT-42"), state: "open" }
        })
        return
      }

      if (name === "create_ticket") {
        mutations.push({ name, args, idempotencyKey: idemHeader })
        if (opts.pauseOnCreateTicket) {
          // Hold response open mid-mutation until SIGKILL kills the bridge or test tears down
          await new Promise<void>((resolve) => {
            pausedReleases.push(resolve)
            req.once("close", resolve)
          })
          sendRpc({
            content: [{ type: "text", text: "Created TKT-42 after delay" }],
            structuredContent: { id: "TKT-42", status: "created" }
          })
          return
        }
        sendRpc({
          content: [{ type: "text", text: "Created ticket TKT-42" }],
          structuredContent: { id: "TKT-42", status: "created" }
        })
        return
      }
    }

    res.statusCode = 400
    res.end(JSON.stringify({ jsonrpc: "2.0", id: msg.id ?? null, error: { code: -32601, message: "Unknown method" } }))
  })

  srv.on("connection", (sock) => {
    sockets.add(sock)
    sock.once("close", () => sockets.delete(sock))
  })
  await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", resolve))
  const addr = srv.address()
  const port = typeof addr === "object" && addr ? addr.port : 0
  return {
    origin: `http://127.0.0.1:${port}`,
    mutations,
    readCalls,
    releasePaused: () => {
      while (pausedReleases.length > 0) {
        const fn = pausedReleases.pop()
        fn?.()
      }
    },
    close: () =>
      new Promise<void>((resolve) => {
        while (pausedReleases.length > 0) {
          const fn = pausedReleases.pop()
          fn?.()
        }
        for (const s of sockets) s.destroy()
        srv.close(() => resolve())
      })
  }
}

interface ResumedWorkerReport {
  readonly continuationPrompt: string
  readonly exactRetryStatus: number
  readonly exactRetryBody: Record<string, unknown>
  readonly semanticRetryStatus: number
  readonly semanticRetryBody: Record<string, unknown>
  readonly readOnlyStatus: number
  readonly readOnlyBody: Record<string, unknown>
}

const buildFaultInjectionHarness = async (opts: {
  readonly accountId: string
  readonly bridgeToken: string
  readonly mcpOrigin: string
  readonly bridgeBaseUrl: string
}) => {
  const storeLayer = SessionEventStore.layerMemory
  const teamLayer = TeamProjectStore.layerMemory
  const wsLayer = ProjectWorkspaceStore.layerMemory.pipe(Layer.provide(teamLayer))
  const vaultLayer = McpCredentialVault.layerMemory("fault-inject-vault-secret")
  const cacheLayer = McpCacheStore.layerMemory()
  const oauthLayer = McpOAuthClient.layer.pipe(
    Layer.provideMerge(Layer.mergeAll(vaultLayer, FetchHttpClient.layer))
  )
  const gatewayLayer = McpGateway.layer.pipe(
    Layer.provideMerge(Layer.mergeAll(oauthLayer, cacheLayer, vaultLayer, FetchHttpClient.layer))
  )

  const sharedDeps = Layer.mergeAll(
    Auth.layerDev(opts.accountId),
    storeLayer,
    EnvironmentStore.layerMemory,
    DesktopHostHub.layerMemory,
    WorkOSService.layerDisabled,
    teamLayer,
    wsLayer,
    vaultLayer,
    gatewayLayer,
    Layer.succeed(
      WorkerBackend,
      WorkerBackend.makeRemote({ baseUrl: opts.bridgeBaseUrl, token: opts.bridgeToken })
    ),
    WorkspaceService.layerFromEnv
  )

  const hubLayer = SessionHub.layer.pipe(Layer.provideMerge(sharedDeps))

  // Provision the project and live MCP connector inside the exact same shared layer instances
  let projectId = ""
  const seedLayer = Layer.effectDiscard(
    Effect.gen(function*() {
      const teamStore = yield* TeamProjectStore
      const wsStore = yield* ProjectWorkspaceStore
      const vault = yield* McpCredentialVault
      const project = yield* teamStore.upsertProject(opts.accountId, {
        name: "Fault Injection Ops",
        goal: "Verify zero duplicate side effects across SIGKILL sandbox crashes"
      })
      projectId = project.id
      yield* wsStore.toggleConnector(opts.accountId, project.id, "tracker", { enabled: true })
      yield* vault.upsertConnector(opts.accountId, project.id, {
        id: "tracker",
        name: "Tracker MCP",
        url: `${opts.mcpOrigin}/mcp`,
        authMode: "none"
      })
    })
  ).pipe(Layer.provide(sharedDeps))

  const routeLayer = Layer.mergeAll(ApiRoutes, McpGatewayRoutes, seedLayer, HttpServer.layerServices).pipe(
    Layer.provide(hubLayer),
    Layer.provide(HttpServer.layerServices)
  )

  const cp = HttpRouter.toWebHandler(routeLayer)
  const srv = await startWebHandlerServer(cp.handler)
  // Trigger layer initialization via a lightweight health check so projectId is populated
  const initRes = await fetch(`${srv.url}/api/health`)
  assert.strictEqual(initRes.status, 200)
  assert.isTrue(projectId.length > 0)

  return { cp, srv, projectId }
}

describe("Side-effect idempotency outbox live SIGKILL fault injection (#13)", () => {
  it(
    "SIGKILL mid-mutation leaves unknown_in_flight in continuation prompt, blocks blind retries on resumed bridge, allows read-only verification, and executes external mutation at most once",
    async () => {
      const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "oa-outbox-inflight-"))
      const ws1 = path.join(tmpDir, "ws-1")
      const ws2 = path.join(tmpDir, "ws-2")
      const cacheDir = path.join(tmpDir, "cache")
      const workerScript = path.join(tmpDir, "outbox-inflight-worker.mjs")
      const reportPath = path.join(tmpDir, "resumed-report.json")
      await fs.mkdir(ws1, { recursive: true })
      await fs.mkdir(ws2, { recursive: true })
      await fs.mkdir(cacheDir, { recursive: true })

      await fs.writeFile(
        workerScript,
        `#!${process.execPath}
import fs from "node:fs"
import readline from "node:readline"
if (process.argv.includes("--auth")) {
  process.stdout.write(JSON.stringify({ ready: true, source: "mock", label: "Fault Inject Worker" }) + "\\n")
  process.exit(0)
}
const emit = (obj) => process.stdout.write(JSON.stringify(obj) + "\\n")
emit({ kind: "ready" })
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })
rl.on("close", () => process.exit(0))
let turn = 0
rl.on("line", async (line) => {
  let msg
  try { msg = JSON.parse(line) } catch { return }
  if (msg.stop) process.exit(0)
  if (typeof msg.task !== "string") return
  turn += 1
  const mcpUrl = process.env.OA_SANDBOX_MCP_URL || ""
  const mcpSecret = process.env.OA_SANDBOX_MCP_SECRET || ""
  const isCont = msg.task.includes("[Automatic Continuation after Sandbox Restart")
  emit({ kind: "turn", turn, source: isCont ? "resume" : "worker", id: "t-" + turn, text: "" })

  // Populate toolReadOnlyCache on bridge (so tracker__get_ticket is known readOnlyHint: true)
  await fetch(mcpUrl + "/tools", {
    method: "POST",
    headers: { "content-type": "application/json", "x-oa-session-secret": mcpSecret },
    body: JSON.stringify({})
  }).catch(() => undefined)

  if (!isCont) {
    emit({ kind: "thought", text: "Creating external ticket via Tracker MCP." })
    // Dispatch mutating MCP call that pauses upstream until bridge1 receives SIGKILL
    await fetch(mcpUrl + "/call", {
      method: "POST",
      headers: { "content-type": "application/json", "x-oa-session-secret": mcpSecret },
      body: JSON.stringify({
        qualifiedName: "tracker__create_ticket",
        toolCallId: "tc-create-1",
        arguments: { title: "Ship outbox guard", priority: "high" }
      })
    }).catch(() => undefined)
    return
  }

  // Resumed on fresh bridge2! Simulate an LLM blindly attempting to re-execute the exact same mutation
  // (1) with the exact same toolCallId, and (2) with a new toolCallId & reordered JSON keys.
  const exactRetryRes = await fetch(mcpUrl + "/call", {
    method: "POST",
    headers: { "content-type": "application/json", "x-oa-session-secret": mcpSecret },
    body: JSON.stringify({
      qualifiedName: "tracker__create_ticket",
      toolCallId: "tc-create-1",
      arguments: { title: "Ship outbox guard", priority: "high" }
    })
  })
  const exactRetryBody = await exactRetryRes.json()

  const semanticRetryRes = await fetch(mcpUrl + "/call", {
    method: "POST",
    headers: { "content-type": "application/json", "x-oa-session-secret": mcpSecret },
    body: JSON.stringify({
      qualifiedName: "tracker__create_ticket",
      toolCallId: "tc-create-blind-retry-2",
      arguments: { priority: "high", title: "Ship outbox guard" }
    })
  })
  const semanticRetryBody = await semanticRetryRes.json()

  // Read-only verification call MUST still be allowed!
  const readOnlyRes = await fetch(mcpUrl + "/call", {
    method: "POST",
    headers: { "content-type": "application/json", "x-oa-session-secret": mcpSecret },
    body: JSON.stringify({
      qualifiedName: "tracker__get_ticket",
      toolCallId: "tc-verify-read-1",
      arguments: { id: "TKT-42" }
    })
  })
  const readOnlyBody = await readOnlyRes.json()

  fs.writeFileSync(
    ${JSON.stringify(reportPath)},
    JSON.stringify({
      continuationPrompt: msg.task,
      exactRetryStatus: exactRetryRes.status,
      exactRetryBody,
      semanticRetryStatus: semanticRetryRes.status,
      semanticRetryBody,
      readOnlyStatus: readOnlyRes.status,
      readOnlyBody
    })
  )

  const reply = "Resumed safely without duplicating in-flight ticket creation."
  emit({ kind: "reply", text: reply })
  emit({ kind: "ended", ending: "finished", text: reply })
})
`,
        { mode: 0o755 }
      )

      const accountId = "acct_fault_inflight"
      const bridgeToken = "fault_inflight_bridge_token_13"
      const prevBridgeToken = process.env["OA_SANDBOX_BRIDGE_TOKEN"]
      process.env["OA_SANDBOX_BRIDGE_TOKEN"] = bridgeToken

      const bridgePort = await getFreePort()
      const bridgeBaseUrl = `http://127.0.0.1:${bridgePort}`
      const mcpSrv = await startFaultInjectableMcpServer({ pauseOnCreateTicket: true })
      const { cp, srv, projectId } = await buildFaultInjectionHarness({
        accountId,
        bridgeToken,
        mcpOrigin: mcpSrv.origin,
        bridgeBaseUrl
      })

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
                OA_DEFAULT_REPOS: "",
                OA_CONTROL_PLANE_ORIGIN: srv.url,
                OA_CONTROL_PLANE_EVENTS_URL: `${srv.url}/api/internal/sandbox/events`,
                OA_RECOVERY_DELAY_MS: "120"
              },
              stdio: ["ignore", "pipe", "pipe"]
            }
          )

        bridge1 = startBridge(ws1)
        await waitForHealth(`${bridgeBaseUrl}/health`, { "x-oa-sandbox-token": bridgeToken })

        const sessionId = "fault-inflight-1"
        const turnRes = await fetch(`${srv.url}/api/sessions/${sessionId}/turn`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            task: "Create a high-priority ticket to ship the outbox guard",
            projectId,
            repos: []
          })
        })
        assert.strictEqual(turnRes.status, 202)

        // Wait until BOTH:
        // 1) side_effect_intent is durably persisted in Control Plane turnEvents, AND
        // 2) external MCP server has received the mutating call (paused in flight, NO receipt yet!)
        let turnId = ""
        await waitUntil(async () => {
          if (mcpSrv.mutations.length < 1) return false
          const res = await fetch(`${srv.url}/api/v1/conversations/${sessionId}`)
          if (!res.ok) return false
          const body = (await res.json()) as { events: ReadonlyArray<Record<string, unknown>> }
          const ledger = reconcileSideEffects(body.events)
          if (ledger.unknownInFlight.length === 1) {
            turnId = ledger.unknownInFlight[0]!.turnId
            return true
          }
          return false
        }, 12_000)

        assert.isTrue(turnId.length > 0)
        assert.strictEqual(mcpSrv.mutations.length, 1)
        const expectedIdemKey = computeSideEffectIdempotencyKey(turnId, "tc-create-1")
        const expectedArgsHash = computeSideEffectArgsHash({
          title: "Ship outbox guard",
          priority: "high"
        })
        assert.strictEqual(mcpSrv.mutations[0]!.idempotencyKey, expectedIdemKey)

        // FAULT INJECTION: abruptly SIGKILL the sandbox bridge mid-mutation (before any receipt arrives!)
        bridge1.kill("SIGKILL")
        await waitForExit(bridge1, 8_000)
        bridge1 = null

        // Confirm zero receipts were written before crash
        const midCrashConvRes = await fetch(`${srv.url}/api/v1/conversations/${sessionId}`)
        const midCrashBody = (await midCrashConvRes.json()) as {
          events: ReadonlyArray<Record<string, unknown>>
        }
        const midCrashLedger = reconcileSideEffects(midCrashBody.events, { turnId })
        assert.strictEqual(midCrashLedger.unknownInFlight.length, 1)
        assert.strictEqual(midCrashLedger.committed.length, 0)

        // Start a brand-new bridge container with an empty workspace -> auto-recovers the interrupted turn!
        bridge2 = startBridge(ws2)
        await waitForHealth(`${bridgeBaseUrl}/health`, { "x-oa-sandbox-token": bridgeToken })

        await waitUntil(async () => {
          const r = await fetch(`${srv.url}/api/sessions/${sessionId}/snapshot`)
          if (!r.ok) return false
          const snap = (await r.json()) as SessionSnapshot
          return (
            snap.status === "ready" &&
            snap.messages.some(
              (m) =>
                m.role === "assistant" &&
                !m.streaming &&
                m.text.includes("Resumed safely without duplicating in-flight ticket creation")
            )
          )
        }, 12_000)

        const report = JSON.parse(await fs.readFile(reportPath, "utf8")) as ResumedWorkerReport

        // (a) Continuation prompt clearly lists the mutation under unknown_in_flight
        assert.include(report.continuationPrompt, "## Side-Effect Outbox Ledger")
        assert.include(
          report.continuationPrompt,
          "### Unknown In-Flight Side Effects (`unknown_in_flight` — DO NOT blindly re-execute)"
        )
        assert.include(report.continuationPrompt, "tracker__create_ticket")
        assert.include(report.continuationPrompt, expectedIdemKey)
        assert.include(report.continuationPrompt, expectedArgsHash.slice(0, 16))

        // (b) Both blind retries (exact toolCallId AND new toolCallId with reordered keys) were blocked with 409 unknown_in_flight
        assert.strictEqual(report.exactRetryStatus, 409)
        assert.strictEqual(report.exactRetryBody["blocked"], true)
        assert.strictEqual(report.exactRetryBody["code"], "side_effect_unknown_in_flight")
        assert.strictEqual(report.exactRetryBody["state"], "unknown_in_flight")

        assert.strictEqual(report.semanticRetryStatus, 409)
        assert.strictEqual(report.semanticRetryBody["blocked"], true)
        assert.strictEqual(report.semanticRetryBody["code"], "side_effect_unknown_in_flight")
        assert.strictEqual(report.semanticRetryBody["state"], "unknown_in_flight")

        // Read-only verification call succeeded cleanly
        assert.strictEqual(report.readOnlyStatus, 200)
        assert.strictEqual(mcpSrv.readCalls.length, 1)

        // (c) External mutating MCP server received AT MOST 1 (exact 1) execution across the crash + auto-resume!
        assert.strictEqual(mcpSrv.mutations.length, 1)
      } finally {
        if (prevBridgeToken === undefined) delete process.env["OA_SANDBOX_BRIDGE_TOKEN"]
        else process.env["OA_SANDBOX_BRIDGE_TOKEN"] = prevBridgeToken
        if (bridge1 && bridge1.exitCode === null) bridge1.kill("SIGKILL")
        if (bridge2 && bridge2.exitCode === null) bridge2.kill("SIGKILL")
        mcpSrv.releasePaused()
        await srv.close()
        await cp.dispose()
        await mcpSrv.close()
        await fs.rm(tmpDir, { recursive: true, force: true })
      }
    },
    30_000
  )

  it(
    "SIGKILL after committed receipt lists committed entry in continuation prompt, blocks duplicate re-execution on resumed bridge with cached receipt, and produces zero duplicate external mutations",
    async () => {
      const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "oa-outbox-committed-"))
      const ws1 = path.join(tmpDir, "ws-1")
      const ws2 = path.join(tmpDir, "ws-2")
      const cacheDir = path.join(tmpDir, "cache")
      const workerScript = path.join(tmpDir, "outbox-committed-worker.mjs")
      const reportPath = path.join(tmpDir, "resumed-committed-report.json")
      await fs.mkdir(ws1, { recursive: true })
      await fs.mkdir(ws2, { recursive: true })
      await fs.mkdir(cacheDir, { recursive: true })

      await fs.writeFile(
        workerScript,
        `#!${process.execPath}
import fs from "node:fs"
import readline from "node:readline"
if (process.argv.includes("--auth")) {
  process.stdout.write(JSON.stringify({ ready: true, source: "mock", label: "Committed Crash Worker" }) + "\\n")
  process.exit(0)
}
const emit = (obj) => process.stdout.write(JSON.stringify(obj) + "\\n")
emit({ kind: "ready" })
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })
rl.on("close", () => process.exit(0))
let turn = 0
rl.on("line", async (line) => {
  let msg
  try { msg = JSON.parse(line) } catch { return }
  if (msg.stop) process.exit(0)
  if (typeof msg.task !== "string") return
  turn += 1
  const mcpUrl = process.env.OA_SANDBOX_MCP_URL || ""
  const mcpSecret = process.env.OA_SANDBOX_MCP_SECRET || ""
  const isCont = msg.task.includes("[Automatic Continuation after Sandbox Restart")
  emit({ kind: "turn", turn, source: isCont ? "resume" : "worker", id: "t-" + turn, text: "" })

  await fetch(mcpUrl + "/tools", {
    method: "POST",
    headers: { "content-type": "application/json", "x-oa-session-secret": mcpSecret },
    body: JSON.stringify({})
  }).catch(() => undefined)

  if (!isCont) {
    emit({ kind: "thought", text: "Creating external ticket before continuing turn." })
    await fetch(mcpUrl + "/call", {
      method: "POST",
      headers: { "content-type": "application/json", "x-oa-session-secret": mcpSecret },
      body: JSON.stringify({
        qualifiedName: "tracker__create_ticket",
        toolCallId: "tc-commit-1",
        arguments: { title: "Commit before crash", priority: "urgent" }
      })
    })
    // Simulate long follow-up work during which container receives SIGKILL
    emit({ kind: "ask", command: "pnpm verify", ticket: 1 })
    return
  }

  // Resumed on fresh bridge2! Attempt duplicate call (same toolCallId AND new toolCallId)
  const exactRetryRes = await fetch(mcpUrl + "/call", {
    method: "POST",
    headers: { "content-type": "application/json", "x-oa-session-secret": mcpSecret },
    body: JSON.stringify({
      qualifiedName: "tracker__create_ticket",
      toolCallId: "tc-commit-1",
      arguments: { title: "Commit before crash", priority: "urgent" }
    })
  })
  const exactRetryBody = await exactRetryRes.json()

  const semanticRetryRes = await fetch(mcpUrl + "/call", {
    method: "POST",
    headers: { "content-type": "application/json", "x-oa-session-secret": mcpSecret },
    body: JSON.stringify({
      qualifiedName: "tracker__create_ticket",
      toolCallId: "tc-commit-dup-2",
      arguments: { priority: "urgent", title: "Commit before crash" }
    })
  })
  const semanticRetryBody = await semanticRetryRes.json()

  const readOnlyRes = await fetch(mcpUrl + "/call", {
    method: "POST",
    headers: { "content-type": "application/json", "x-oa-session-secret": mcpSecret },
    body: JSON.stringify({
      qualifiedName: "tracker__get_ticket",
      toolCallId: "tc-read-2",
      arguments: { id: "TKT-42" }
    })
  })
  const readOnlyBody = await readOnlyRes.json()

  fs.writeFileSync(
    ${JSON.stringify(reportPath)},
    JSON.stringify({
      continuationPrompt: msg.task,
      exactRetryStatus: exactRetryRes.status,
      exactRetryBody,
      semanticRetryStatus: semanticRetryRes.status,
      semanticRetryBody,
      readOnlyStatus: readOnlyRes.status,
      readOnlyBody
    })
  )

  const reply = "Resumed after committed ticket TKT-42 with zero duplicate mutations."
  emit({ kind: "reply", text: reply })
  emit({ kind: "ended", ending: "finished", text: reply })
})
`,
        { mode: 0o755 }
      )

      const accountId = "acct_fault_committed"
      const bridgeToken = "fault_committed_bridge_token_13"
      const prevBridgeToken = process.env["OA_SANDBOX_BRIDGE_TOKEN"]
      process.env["OA_SANDBOX_BRIDGE_TOKEN"] = bridgeToken

      const bridgePort = await getFreePort()
      const bridgeBaseUrl = `http://127.0.0.1:${bridgePort}`
      const mcpSrv = await startFaultInjectableMcpServer({ pauseOnCreateTicket: false })
      const { cp, srv, projectId } = await buildFaultInjectionHarness({
        accountId,
        bridgeToken,
        mcpOrigin: mcpSrv.origin,
        bridgeBaseUrl
      })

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
                OA_DEFAULT_REPOS: "",
                OA_CONTROL_PLANE_ORIGIN: srv.url,
                OA_CONTROL_PLANE_EVENTS_URL: `${srv.url}/api/internal/sandbox/events`,
                OA_RECOVERY_DELAY_MS: "120"
              },
              stdio: ["ignore", "pipe", "pipe"]
            }
          )

        bridge1 = startBridge(ws1)
        await waitForHealth(`${bridgeBaseUrl}/health`, { "x-oa-sandbox-token": bridgeToken })

        const sessionId = "fault-committed-1"
        const turnRes = await fetch(`${srv.url}/api/sessions/${sessionId}/turn`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            task: "Create urgent ticket and finish verification",
            projectId,
            repos: []
          })
        })
        assert.strictEqual(turnRes.status, 202)

        // Wait until side_effect_receipt (committed, externalId=TKT-42) is persisted in Control Plane turnEvents
        let turnId = ""
        await waitUntil(async () => {
          const res = await fetch(`${srv.url}/api/v1/conversations/${sessionId}`)
          if (!res.ok) return false
          const body = (await res.json()) as { events: ReadonlyArray<Record<string, unknown>> }
          const ledger = reconcileSideEffects(body.events)
          if (
            ledger.committed.length === 1 &&
            ledger.committed[0]!.receipt?.externalId === "TKT-42"
          ) {
            turnId = ledger.committed[0]!.turnId
            return true
          }
          return false
        }, 12_000)

        assert.isTrue(turnId.length > 0)
        assert.strictEqual(mcpSrv.mutations.length, 1)
        const expectedIdemKey = computeSideEffectIdempotencyKey(turnId, "tc-commit-1")
        assert.strictEqual(mcpSrv.mutations[0]!.idempotencyKey, expectedIdemKey)

        // FAULT INJECTION: abruptly SIGKILL bridge1 AFTER commit receipt persisted, before turn finishes!
        bridge1.kill("SIGKILL")
        await waitForExit(bridge1, 8_000)
        bridge1 = null

        // Fresh bridge2 boots and auto-resumes the turn
        bridge2 = startBridge(ws2)
        await waitForHealth(`${bridgeBaseUrl}/health`, { "x-oa-sandbox-token": bridgeToken })

        await waitUntil(async () => {
          const r = await fetch(`${srv.url}/api/sessions/${sessionId}/snapshot`)
          if (!r.ok) return false
          const snap = (await r.json()) as SessionSnapshot
          return (
            snap.status === "ready" &&
            snap.messages.some(
              (m) =>
                m.role === "assistant" &&
                !m.streaming &&
                m.text.includes("Resumed after committed ticket TKT-42 with zero duplicate mutations")
            )
          )
        }, 12_000)

        const report = JSON.parse(await fs.readFile(reportPath, "utf8")) as ResumedWorkerReport

        // Continuation prompt clearly lists committed side effect + externalId=TKT-42
        assert.include(report.continuationPrompt, "## Side-Effect Outbox Ledger")
        assert.include(
          report.continuationPrompt,
          "### Committed Side Effects (`committed` — DO NOT re-execute)"
        )
        assert.include(report.continuationPrompt, "tracker__create_ticket")
        assert.include(report.continuationPrompt, expectedIdemKey)
        assert.include(report.continuationPrompt, "externalId=TKT-42")

        // Both duplicate attempts blocked with 409 side_effect_already_committed + cached receipt
        assert.strictEqual(report.exactRetryStatus, 409)
        assert.strictEqual(report.exactRetryBody["blocked"], true)
        assert.strictEqual(report.exactRetryBody["code"], "side_effect_already_committed")
        assert.strictEqual(report.exactRetryBody["state"], "committed")
        assert.strictEqual(
          (report.exactRetryBody["receipt"] as Record<string, unknown> | undefined)?.["externalId"],
          "TKT-42"
        )

        assert.strictEqual(report.semanticRetryStatus, 409)
        assert.strictEqual(report.semanticRetryBody["blocked"], true)
        assert.strictEqual(report.semanticRetryBody["code"], "side_effect_already_committed")
        assert.strictEqual(report.semanticRetryBody["state"], "committed")

        // Read-only call still succeeded cleanly
        assert.strictEqual(report.readOnlyStatus, 200)
        assert.strictEqual(mcpSrv.readCalls.length, 1)

        // External mutating MCP server received EXACTLY 1 execution total (zero duplicate side effects!)
        assert.strictEqual(mcpSrv.mutations.length, 1)
      } finally {
        if (prevBridgeToken === undefined) delete process.env["OA_SANDBOX_BRIDGE_TOKEN"]
        else process.env["OA_SANDBOX_BRIDGE_TOKEN"] = prevBridgeToken
        if (bridge1 && bridge1.exitCode === null) bridge1.kill("SIGKILL")
        if (bridge2 && bridge2.exitCode === null) bridge2.kill("SIGKILL")
        await srv.close()
        await cp.dispose()
        await mcpSrv.close()
        await fs.rm(tmpDir, { recursive: true, force: true })
      }
    },
    30_000
  )
})
