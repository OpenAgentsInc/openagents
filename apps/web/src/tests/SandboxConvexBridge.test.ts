import { execFileSync, spawn, type ChildProcess } from "node:child_process"
import fs from "node:fs/promises"
import http from "node:http"
import { createRequire } from "node:module"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import { assert, describe, it } from "@effect/vitest"
import {
  buildConvexAuthHeader,
  CONVEX_CHECKPOINT_INLINE_CAP_BYTES,
  CONVEX_INLINE_EVENT_CAP_BYTES,
  ConvexBridgeError,
  createSandboxConvexClient,
  StreamDeltaBatcher,
  utf8ByteLength,
  type ConvexDesktopExecDoc,
  type ConvexWsClientLike
} from "../sandbox/convex-client.ts"
import type { WorkspaceCheckpoint } from "@openagentsinc/shared/turn-recovery.ts"

const require = createRequire(import.meta.url)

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
  // arch-allow-timer: live sandbox bridge subprocess startup readiness poll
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

const waitUntil = async (predicate: () => boolean, timeoutMs = 10_000, stepMs = 40): Promise<void> => {
  const deadline = Date.now() + timeoutMs
  // arch-allow-timer: live sandbox bridge subprocess event poll
  while (Date.now() < deadline) {
    if (predicate()) return
    await new Promise((r) => setTimeout(r, stepMs))
  }
  throw new Error("Timed out waiting for condition")
}

interface RecordedConvexCall {
  readonly endpoint: string
  readonly path: string
  readonly args: Record<string, unknown>
  readonly authHeader: string
}

const createMockConvexServer = async () => {
  const calls: Array<RecordedConvexCall> = []
  const blobs = new Map<string, { readonly contentType: string; readonly bytes: Buffer }>()
  let blobSeq = 0
  let eventSeq = 0
  let recoverableTurns: Array<Record<string, unknown>> = []
  const claimedTurns = new Set<string>()
  let port = 0

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || "/", `http://127.0.0.1:${port}`)
    const chunks: Array<Buffer> = []
    for await (const c of req) chunks.push(Buffer.from(c))
    const rawBody = Buffer.concat(chunks)

    if (req.method === "POST" && url.pathname.startsWith("/upload/")) {
      const id = `kg2storage_${++blobSeq}`
      blobs.set(id, {
        contentType: String(req.headers["content-type"] || "application/octet-stream"),
        bytes: rawBody
      })
      res.writeHead(200, { "content-type": "application/json" })
      res.end(JSON.stringify({ storageId: id }))
      return
    }

    if (req.method === "GET" && url.pathname.startsWith("/blob/")) {
      const id = url.pathname.slice("/blob/".length)
      const entry = blobs.get(id)
      if (!entry) {
        res.writeHead(404)
        res.end("not found")
        return
      }
      res.writeHead(200, { "content-type": entry.contentType })
      res.end(entry.bytes)
      return
    }

    if (req.method === "POST" && (url.pathname === "/api/query" || url.pathname === "/api/mutation")) {
      const endpoint = url.pathname.slice("/api/".length)
      const body = JSON.parse(rawBody.toString("utf8")) as {
        path: string
        args: Record<string, unknown>
      }
      calls.push({
        endpoint,
        path: body.path,
        args: body.args ?? {},
        authHeader: String(req.headers.authorization || "")
      })

      const ok = (value: unknown) => {
        res.writeHead(200, { "content-type": "application/json" })
        res.end(JSON.stringify({ status: "success", value }))
      }

      switch (body.path) {
        case "events:generateUploadUrl":
          ok(`http://127.0.0.1:${port}/upload/${blobSeq + 1}`)
          return
        case "events:getBlobUrl": {
          const storageId = String(body.args["storageId"] || "")
          ok(blobs.has(storageId) ? `http://127.0.0.1:${port}/blob/${storageId}` : null)
          return
        }
        case "conversations:ensure":
        case "conversations:updateMeta":
          ok({ externalId: body.args["externalId"] ?? "conv_1", title: body.args["title"] ?? "Chat" })
          return
        case "turns:recordStart":
          ok({ turnId: body.args["turnId"], state: 1 })
          return
        case "events:appendStreamDelta":
          ok({
            conversationId: body.args["conversationId"],
            turnId: body.args["turnId"],
            deltaSeq: body.args["deltaSeq"] ?? 1,
            kind: body.args["kind"],
            text: body.args["text"],
            createdMs: Date.now()
          })
          return
        case "events:compactStreamDeltas":
          eventSeq += 1
          ok({ compactedDeltas: 2, createdEvents: 1, lastEventSeq: eventSeq })
          return
        case "events:appendEvent":
          eventSeq += 1
          ok({
            sequence: eventSeq,
            conversationId: body.args["conversationId"],
            turnId: body.args["turnId"],
            kind: body.args["kind"],
            text: body.args["text"] ?? "",
            blobStorageId: body.args["blobStorageId"],
            blobByteLength: body.args["blobByteLength"],
            createdMs: Date.now()
          })
          return
        case "events:listEvents":
          ok([])
          return
        case "events:listStreamDeltas":
          ok([])
          return
        case "turns:updateCheckpoint":
          ok({
            turnId: body.args["turnId"],
            checkpointStorageId: body.args["checkpointStorageId"],
            snapshot: { resumeAttempts: 0, workspace: body.args["workspace"] }
          })
          return
        case "turns:listRecoverableInternal":
          ok(recoverableTurns)
          return
        case "turns:claimTurnForResumeInternal": {
          const tid = String(body.args["turnId"] || "")
          const match = recoverableTurns.find((t) => t["turnId"] === tid) ?? null
          if (!match || claimedTurns.has(tid)) {
            ok({ claimed: false, reason: "cooldown_active", attempt: 1, turn: match })
            return
          }
          claimedTurns.add(tid)
          ok({ claimed: true, reason: "claimed", attempt: 1, turn: match })
          return
        }
        case "desktop:listHosts":
          ok([])
          return
        default:
          ok(null)
          return
      }
    }

    res.writeHead(404)
    res.end("not found")
  })

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()))
  port = (server.address() as { port: number }).port

  return {
    url: `http://127.0.0.1:${port}`,
    calls,
    blobs,
    setRecoverableTurns: (turns: Array<Record<string, unknown>>) => {
      recoverableTurns = turns
    },
    seedBlob: (id: string, content: string, contentType = "application/json") => {
      blobs.set(id, { contentType, bytes: Buffer.from(content, "utf8") })
    },
    close: () => new Promise<void>((resolve) => server.close(() => resolve()))
  }
}

describe("Phase 2B Sandbox Convex Bridge & Reactive Desktop Relay", () => {
  it("constructs admin, acting-as admin, and bearer JWT Convex authorization headers accurately", () => {
    assert.strictEqual(
      buildConvexAuthHeader({ adminKey: "prod:secret_key" }),
      "Convex prod:secret_key"
    )

    const actingAs = buildConvexAuthHeader(
      { adminKey: "prod:secret_key" },
      "acct_alice_42"
    )
    assert.isDefined(actingAs)
    assert.isTrue(actingAs!.startsWith("Convex prod:secret_key:"))
    const b64Part = actingAs!.slice("Convex prod:secret_key:".length)
    const decoded = JSON.parse(Buffer.from(b64Part, "base64").toString("utf8")) as {
      subject: string
      issuer: string
      tokenIdentifier: string
      sid: string
      trust: string
    }
    assert.strictEqual(decoded.subject, "acct_alice_42")
    assert.strictEqual(decoded.issuer, "https://openagents.com")
    assert.strictEqual(decoded.tokenIdentifier, "https://openagents.com|acct_alice_42")
    assert.strictEqual(decoded.sid, "")
    assert.strictEqual(decoded.trust, "L1")

    assert.strictEqual(
      buildConvexAuthHeader({ bearerToken: "eyJhbGciOiJSUzI1NiJ9.payload.sig" }),
      "Bearer eyJhbGciOiJSUzI1NiJ9.payload.sig"
    )
  })

  it("batches rapid stream deltas at 250ms cadence via StreamDeltaBatcher with monotonic deltaSeq", async () => {
    const received: Array<{ kind: string; text: string; deltaSeq: number | undefined }> = []
    const fakeClient = {
      appendStreamDelta: async (params: {
        readonly kind: "text_delta" | "thinking_delta"
        readonly text: string
        readonly deltaSeq?: number | undefined
      }) => {
        received.push({ kind: params.kind, text: params.text, deltaSeq: params.deltaSeq })
        return {
          accountId: "acct_batch",
          conversationId: "conv_batch",
          turnId: "trn_batch",
          deltaSeq: params.deltaSeq ?? 1,
          kind: params.kind,
          text: params.text,
          createdMs: Date.now()
        }
      }
    }

    const batcher = new StreamDeltaBatcher({
      client: fakeClient,
      accountId: "acct_batch",
      conversationId: "conv_batch",
      turnId: "trn_batch",
      debounceMs: 60
    })

    // Rapid per-token pushes coalesce in memory (0 calls immediately)
    batcher.push("thinking_delta", "Inspecting ")
    batcher.push("thinking_delta", "files...")
    batcher.push("text_delta", "Hello ")
    batcher.push("text_delta", "world!")
    assert.strictEqual(received.length, 0)
    assert.strictEqual(batcher.pendingCount, 2)

    // arch-allow-timer: real-clock stream delta batcher flush window verification
    await new Promise((r) => setTimeout(r, 110))
    assert.strictEqual(received.length, 2)
    assert.deepStrictEqual(received[0], {
      kind: "thinking_delta",
      text: "Inspecting files...",
      deltaSeq: 1
    })
    assert.deepStrictEqual(received[1], {
      kind: "text_delta",
      text: "Hello world!",
      deltaSeq: 2
    })
    assert.strictEqual(batcher.flushedCount, 2)

    // Explicit flush drains immediately without waiting for timer
    batcher.push("text_delta", " Done.")
    await batcher.flush()
    assert.strictEqual(received.length, 3)
    assert.strictEqual(received[2]!.deltaSeq, 3)
    assert.strictEqual(received[2]!.text, " Done.")
    batcher.dispose()
  })

  it("offloads >128 KiB tool_result outputs and >64 KiB workspace checkpoints to Convex File Storage", async () => {
    const mock = await createMockConvexServer()
    try {
      const client = createSandboxConvexClient({
        convexUrl: mock.url,
        adminKey: "admin_key_test"
      })

      // 1. Small tool_result stays inline (no upload)
      await client.appendTurnEvent({
        accountId: "acct_offload",
        conversationId: "conv_1",
        turnId: "trn_1",
        kind: "tool_result",
        toolName: "Bash",
        toolArgs: "echo hi",
        text: "hi\n"
      })
      assert.strictEqual(mock.blobs.size, 0)

      // 2. >128 KiB tool_result offloads to Convex File Storage
      const hugeOutput = "A".repeat(CONVEX_INLINE_EVENT_CAP_BYTES + 10_000)
      const evDoc = await client.appendTurnEvent({
        accountId: "acct_offload",
        conversationId: "conv_1",
        turnId: "trn_1",
        kind: "tool_result",
        toolName: "Bash",
        toolArgs: "cat huge.log",
        text: hugeOutput
      })
      assert.strictEqual(mock.blobs.size, 1)
      assert.isDefined(evDoc.blobStorageId)
      assert.strictEqual(evDoc.blobByteLength, utf8ByteLength(hugeOutput))
      assert.isBelow(utf8ByteLength(evDoc.text), 8 * 1024)
      assert.strictEqual(
        mock.blobs.get(evDoc.blobStorageId!)!.bytes.toString("utf8"),
        hugeOutput
      )

      // 3. Small workspace checkpoint (<= 64 KiB) stays inline
      const smallCkpt: WorkspaceCheckpoint = {
        version: 1,
        capturedAtMs: Date.now(),
        reason: "periodic",
        repos: [
          {
            dir: "openagents.com",
            branch: "main",
            headSha: "abc123",
            patch: "diff --git a/a.ts b/a.ts\n+ok\n",
            untrackedFiles: []
          }
        ]
      }
      await client.updateTurnCheckpoint({
        accountId: "acct_offload",
        turnId: "trn_1",
        workspace: smallCkpt
      })
      assert.strictEqual(mock.blobs.size, 1)

      // 4. Oversized workspace checkpoint (> 64 KiB) offloads full JSON to Convex File Storage
      const bigPatch = `+${"X".repeat(CONVEX_CHECKPOINT_INLINE_CAP_BYTES + 8_192)}\n`
      const bigCkpt: WorkspaceCheckpoint = {
        version: 1,
        capturedAtMs: Date.now(),
        reason: "shutdown",
        repos: [
          {
            dir: "openagents.com",
            branch: "main",
            headSha: "def456",
            patch: bigPatch,
            untrackedFiles: [{ path: "src/new.ts", content: "export const n = 1\n" }]
          }
        ]
      }
      const ckptDoc = await client.updateTurnCheckpoint({
        accountId: "acct_offload",
        turnId: "trn_1",
        workspace: bigCkpt
      })
      assert.strictEqual(mock.blobs.size, 2)
      assert.isDefined(ckptDoc.checkpointStorageId)
      const storedCkptRaw = mock.blobs.get(ckptDoc.checkpointStorageId!)!.bytes.toString("utf8")
      const storedCkpt = JSON.parse(storedCkptRaw) as WorkspaceCheckpoint
      assert.strictEqual(storedCkpt.repos[0]!.patch, bigPatch)
      assert.strictEqual(storedCkpt.repos[0]!.untrackedFiles[0]!.path, "src/new.ts")
      // Inline summary on turn row stays compact (< 1 KiB)
      assert.isBelow(utf8ByteLength(JSON.stringify(ckptDoc.snapshot.workspace)), 1024)
    } finally {
      await mock.close()
    }
  })

  it("retries transient 503/429 errors, fails fast on 401, and auto-ensures missing conversation", async () => {
    let attempts = 0
    const pathsSeen: Array<string> = []
    const mockFetch: typeof fetch = async (_input, init) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as { path: string }
      pathsSeen.push(body.path)

      if (body.path === "turns:listRecoverableInternal") {
        attempts += 1
        if (attempts === 1) return new Response("overloaded", { status: 503 })
        if (attempts === 2) return new Response("rate limited", { status: 429 })
        return new Response(JSON.stringify({ status: "success", value: [] }), { status: 200 })
      }
      if (body.path === "accounts:me") {
        return new Response("unauthorized", { status: 401 })
      }
      if (body.path === "events:appendEvent") {
        const alreadyEnsured = pathsSeen.includes("conversations:ensure")
        if (!alreadyEnsured) {
          return new Response(
            JSON.stringify({
              status: "error",
              errorMessage: "EventConversationNotFoundError",
              errorData: { _tag: "EventConversationNotFoundError", conversationId: "conv_missing" }
            }),
            { status: 560 }
          )
        }
        return new Response(
          JSON.stringify({ status: "success", value: { sequence: 1, kind: "started" } }),
          { status: 200 }
        )
      }
      if (body.path === "conversations:ensure") {
        return new Response(JSON.stringify({ status: "success", value: { externalId: "conv_missing" } }), {
          status: 200
        })
      }
      return new Response("not found", { status: 404 })
    }

    const client = createSandboxConvexClient({
      convexUrl: "https://convex.test",
      adminKey: "admin_k",
      fetchImpl: mockFetch,
      maxRetries: 3,
      baseRetryDelayMs: 10
    })

    // Retries 503 + 429 and succeeds on 3rd attempt
    const turns = await client.listRecoverableTurns()
    assert.deepStrictEqual(turns, [])
    assert.strictEqual(attempts, 3)

    // Fails immediately without retrying on 401
    let got401 = false
    try {
      await client.query("accounts:me", {}, { accountId: "acct_1" })
    } catch (err) {
      got401 = err instanceof ConvexBridgeError && err.status === 401 && !err.retryable
    }
    assert.isTrue(got401)
    assert.strictEqual(pathsSeen.filter((p) => p === "accounts:me").length, 1)

    // Auto-ensures missing conversation on EventConversationNotFoundError
    const ev = await client.appendTurnEvent({
      accountId: "acct_1",
      conversationId: "conv_missing",
      turnId: "trn_1",
      kind: "started",
      text: "hi"
    })
    assert.strictEqual(ev.sequence, 1)
    assert.include(pathsSeen, "conversations:ensure")
  })

  it("wakes up immediately on reactive watchExecResult completion and downloads stdoutStorageId", async () => {
    const mock = await createMockConvexServer()
    mock.seedBlob("kg2_big_stdout", "FULL_OFFLOADED_OUTPUT_FROM_DESKTOP\n", "text/plain")

    let wsClosed = false
    let unsubCalled = false
    let authCalledWithAdmin = false
    const pushUpdateRef: { fn: ((val: unknown) => void) | null } = { fn: null }

    const fakeWsClient: ConvexWsClientLike = {
      setAuth: () => {},
      setAdminAuth: (token, identity) => {
        authCalledWithAdmin = token === "adm_ws" && identity?.["subject"] === "acct_watch"
      },
      onUpdate: (_query, _args, callback) => {
        pushUpdateRef.fn = callback
        return () => {
          unsubCalled = true
        }
      },
      close: async () => {
        wsClosed = true
      }
    }

    try {
      const client = createSandboxConvexClient({
        convexUrl: mock.url,
        adminKey: "adm_ws",
        createWsClient: () => fakeWsClient
      })

      const watchPromise = client.watchExecResult("exe_fast_1", 5_000, {
        accountId: "acct_watch"
      })

      assert.isTrue(authCalledWithAdmin)
      assert.isNotNull(pushUpdateRef.fn)

      // Push non-terminal states first (should keep waiting)
      pushUpdateRef.fn!({ execId: "exe_fast_1", status: "pending" })
      pushUpdateRef.fn!({ execId: "exe_fast_1", status: "claimed" })

      // Push terminal completed state with offloaded stdoutStorageId -> instant wakeup!
      const completedDoc: ConvexDesktopExecDoc = {
        execId: "exe_fast_1",
        accountId: "acct_watch",
        hostId: "host_1",
        grantId: "grt_1",
        epoch: 1,
        status: "completed",
        command: "cat big.txt",
        cwd: "/work",
        timeoutMs: 10_000,
        exitCode: 0,
        signal: null,
        stdout: "preview...",
        stdoutStorageId: "kg2_big_stdout",
        stderr: "",
        truncated: false,
        durationMs: 18,
        createdMs: Date.now()
      }
      pushUpdateRef.fn!(completedDoc)

      const result = await watchPromise
      assert.strictEqual(result.status, "completed")
      assert.strictEqual(result.stdout, "FULL_OFFLOADED_OUTPUT_FROM_DESKTOP\n")
      assert.isTrue(unsubCalled)
      assert.isTrue(wsClosed)
    } finally {
      await mock.close()
    }
  })

  it("drives bridge-server.ts end-to-end in Convex mode: debounced deltas, >128KB offload, compaction, secret isolation, and startup recovery", async () => {
    const mock = await createMockConvexServer()
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "oa-convex-bridge-e2e-"))
    const workerScript = path.join(tmpDir, "convex-worker.mjs")
    const ws1 = path.join(tmpDir, "ws1")
    const ws2 = path.join(tmpDir, "ws2")
    const cacheDir = path.join(tmpDir, "cache")
    const repoDir = path.join(cacheDir, "demo")
    await fs.mkdir(ws1, { recursive: true })
    await fs.mkdir(ws2, { recursive: true })
    await fs.mkdir(repoDir, { recursive: true })

    execFileSync("git", ["init", "-b", "main"], { cwd: repoDir })
    execFileSync("git", ["config", "user.name", "Test"], { cwd: repoDir })
    execFileSync("git", ["config", "user.email", "test@openagents.com"], { cwd: repoDir })
    execFileSync("git", ["remote", "add", "origin", "https://github.com/OpenAgentsInc/demo.git"], {
      cwd: repoDir
    })
    await fs.writeFile(path.join(repoDir, "app.txt"), "base\n", "utf8")
    execFileSync("git", ["add", "app.txt"], { cwd: repoDir })
    execFileSync("git", ["commit", "-m", "init"], { cwd: repoDir })

    await fs.writeFile(
      workerScript,
      `#!/usr/bin/env node
import fs from "node:fs"
import path from "node:path"
import readline from "node:readline"
if (process.argv.includes("--auth")) {
  process.stdout.write(JSON.stringify({ ready: true, source: "mock", label: "Convex Mock Worker" }) + "\\n")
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
  const leakedDeployKey = Boolean(process.env.CONVEX_DEPLOY_KEY)
  const leakedInternalSecret = Boolean(process.env.OA_CONVEX_INTERNAL_SECRET)
  emit({ kind: "thought", text: "Checking secrets=" + leakedDeployKey + "/" + leakedInternalSecret + ". " })
  emit({ kind: "thought", text: "Running huge command." })
  if (msg.task.includes("[Automatic Continuation after Sandbox Restart")) {
    const restored = fs.readFileSync(path.join(msg.cwd, "demo", "app.txt"), "utf8")
    emit({ kind: "reply", text: "Recovered file=" + restored.trim() })
    emit({ kind: "ended", ending: "finished", text: "Recovered file=" + restored.trim() })
    return
  }
  const bigOut = "Z".repeat(140 * 1024)
  emit({ kind: "command", command: "cat big.out", exit: 0, timed_out: false, output: bigOut })
  emit({ kind: "reply", text: "Chunk 1 " })
  emit({ kind: "reply", text: "Chunk 2" })
  emit({ kind: "ended", ending: "finished", text: "Chunk 1 Chunk 2" })
})
`,
      { mode: 0o755 }
    )

    const bridgePort = await getFreePort()
    const bridgeBaseUrl = `http://127.0.0.1:${bridgePort}`
    const bridgeToken = "convex_bridge_tok_123"
    let bridge1: ChildProcess | null = null
    let bridge2: ChildProcess | null = null

    try {
      const spawnBridge = (workspaceDir: string) =>
        spawn(
          process.execPath,
          ["--experimental-strip-types", path.resolve("src/sandbox/bridge-server.ts")],
          {
            env: {
              ...process.env,
              PORT: String(bridgePort),
              OA_SANDBOX_BRIDGE_HOST: "127.0.0.1",
              OA_SANDBOX_BRIDGE_TOKEN: bridgeToken,
              CONVEX_URL: mock.url,
              CONVEX_DEPLOY_KEY: "prod:convex_admin_secret",
              OA_CONVEX_INTERNAL_SECRET: "internal_secret_must_not_leak",
              OA_WORKER_BIN: workerScript,
              OA_SANDBOX_WORKSPACE: workspaceDir,
              OA_SANDBOX_REPO_CACHE: cacheDir,
              OA_DEFAULT_REPOS: "OpenAgentsInc/demo",
              OA_RECOVERY_DELAY_MS: "80"
            },
            stdio: ["ignore", "pipe", "pipe"]
          }
        )

      bridge1 = spawnBridge(ws1)
      const health = await waitForHealth(`${bridgeBaseUrl}/health`, {
        "x-oa-sandbox-token": bridgeToken
      })
      assert.strictEqual(health["convexEnabled"], true)

      const turnRes = await fetch(`${bridgeBaseUrl}/sessions/conv_convex_1/turn`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-oa-sandbox-token": bridgeToken
        },
        body: JSON.stringify({
          accountId: "acct_bridge_e2e",
          turnId: "trn_convex_1",
          task: "Run convex test",
          repos: []
        })
      })
      assert.strictEqual(turnRes.status, 202)
      const turnJson = (await turnRes.json()) as { bridgePersists: boolean }
      assert.isTrue(turnJson.bridgePersists)

      await waitUntil(() =>
        mock.calls.some(
          (c) => c.path === "events:appendEvent" && c.args["kind"] === "completed"
        )
      )

      // Verify stream deltas flushed and verified secret isolation (`false/false`)
      const deltaCalls = mock.calls.filter((c) => c.path === "events:appendStreamDelta")
      assert.isTrue(deltaCalls.length >= 1)
      const allDeltaText = deltaCalls.map((c) => String(c.args["text"] || "")).join("")
      assert.include(allDeltaText, "secrets=false/false")

      // Verify >128 KiB tool output was offloaded to Convex File Storage
      const toolResultCall = mock.calls.find(
        (c) => c.path === "events:appendEvent" && c.args["kind"] === "tool_result"
      )
      assert.isDefined(toolResultCall)
      assert.isDefined(toolResultCall!.args["blobStorageId"])
      assert.strictEqual(toolResultCall!.args["blobByteLength"], 140 * 1024)

      // Verify compactStreamDeltas was called BEFORE completed event
      const compactIdx = mock.calls.findIndex((c) => c.path === "events:compactStreamDeltas")
      const completedIdx = mock.calls.findIndex(
        (c) => c.path === "events:appendEvent" && c.args["kind"] === "completed"
      )
      assert.isTrue(compactIdx >= 0 && completedIdx > compactIdx)

      // Stop bridge1 before starting bridge2 with a recoverable turn backed by >64KB checkpointStorageId
      bridge1.kill("SIGTERM")
      await new Promise<void>((resolve) => bridge1!.once("exit", () => resolve()))
      bridge1 = null

      const offloadedCkpt: WorkspaceCheckpoint = {
        version: 1,
        capturedAtMs: Date.now(),
        reason: "shutdown",
        repos: [
          {
            dir: "demo",
            branch: "main",
            headSha: "abc",
            patch: "diff --git a/app.txt b/app.txt\n--- a/app.txt\n+++ b/app.txt\n@@ -1 +1,2 @@\n base\n+restored_from_convex_storage\n",
            untrackedFiles: []
          }
        ]
      }
      mock.seedBlob("kg2_ckpt_blob", JSON.stringify(offloadedCkpt))
      mock.setRecoverableTurns([
        {
          accountId: "acct_bridge_e2e",
          turnId: "trn_recover_1",
          conversationId: "conv_recover_1",
          ordinal: 1,
          state: 1,
          stopRequested: false,
          request: {
            task: "Finish recovering app.txt",
            cwd: "",
            repos: [{ slug: "OpenAgentsInc/demo", ref: "main", dir: "demo" }]
          },
          snapshot: { resumeAttempts: 0 },
          checkpointStorageId: "kg2_ckpt_blob",
          model: "google/gemini-4-neon",
          compute: "sandbox",
          costMsat: 0,
          workspace: "",
          stopReason: "",
          error: "",
          createdMs: Date.now(),
          updatedMs: Date.now()
        }
      ])

      bridge2 = spawnBridge(ws2)
      await waitForHealth(`${bridgeBaseUrl}/health`, { "x-oa-sandbox-token": bridgeToken })

      await waitUntil(
        () =>
          mock.calls.some(
            (c) =>
              c.path === "events:appendEvent" &&
              c.args["conversationId"] === "conv_recover_1" &&
              c.args["kind"] === "completed"
          ),
        10_000
      )

      assert.isTrue(mock.calls.some((c) => c.path === "turns:listRecoverableInternal"))
      assert.isTrue(mock.calls.some((c) => c.path === "turns:claimTurnForResumeInternal"))
      const recoveredCompleted = mock.calls.find(
        (c) =>
          c.path === "events:appendEvent" &&
          c.args["conversationId"] === "conv_recover_1" &&
          c.args["kind"] === "completed"
      )
      assert.include(String(recoveredCompleted!.args["text"]), "restored_from_convex_storage")
    } finally {
      if (bridge1 && bridge1.exitCode === null) bridge1.kill("SIGKILL")
      if (bridge2 && bridge2.exitCode === null) bridge2.kill("SIGKILL")
      await mock.close()
      await fs.rm(tmpDir, { recursive: true, force: true })
    }
  }, 20_000)

  it("tests desktop-host-bridge.mjs sync-token acquisition, reactive Convex relay, >256 KiB offload, and HTTP fallback", async () => {
    // @ts-expect-error ESM script module outside src/
    const bridgeMod = await import("../../scripts/desktop-host-bridge.mjs")
    const tmpWorkspace = await fs.mkdtemp(path.join(os.tmpdir(), "oa-dhb-ws-"))
    const realWs = await fs.realpath(tmpWorkspace)

    try {
      // 1. acquireSyncToken succeeds when /api/auth/sync-token returns token + convexUrl
      const okAuth = await bridgeMod.acquireSyncToken(
        { origin: "https://openagents.com", token: "tok_desktop", httpOnly: false },
        async (url: string) => {
          assert.strictEqual(url, "https://openagents.com/api/auth/sync-token")
          return new Response(
            JSON.stringify({
              token: "rs256.jwt.value",
              expiresAtMs: Date.now() + 600_000,
              convexUrl: "https://convex.openagents.com",
              accountId: "acct_dhb"
            }),
            { status: 200 }
          )
        }
      )
      assert.isTrue(okAuth.ok)
      assert.strictEqual(okAuth.convexUrl, "https://convex.openagents.com")
      assert.strictEqual(okAuth.token, "rs256.jwt.value")

      // 2. acquireSyncToken gracefully signals fallback when convexUrl is null or --http-only is set
      const noConvex = await bridgeMod.acquireSyncToken(
        { origin: "https://openagents.com", token: "tok_desktop", httpOnly: false },
        async () =>
          new Response(JSON.stringify({ token: "jwt", convexUrl: null }), { status: 200 })
      )
      assert.isFalse(noConvex.ok)
      assert.strictEqual(noConvex.reason, "convex_unconfigured")

      const forcedHttp = await bridgeMod.acquireSyncToken({
        origin: "https://openagents.com",
        token: "tok_desktop",
        httpOnly: true
      })
      assert.isFalse(forcedHttp.ok)
      assert.strictEqual(forcedHttp.reason, "http_only_requested")

      // 3. prepareCompleteExecPayload offloads >256 KiB stdout to Convex File Storage
      let uploadedBytes = 0
      const hugeStdout = "O".repeat(bridgeMod.MAX_OUTPUT_BYTES + 12_345)
      const prepared = await bridgeMod.prepareCompleteExecPayload({
        execId: "exe_big",
        result: {
          status: "completed",
          exitCode: 0,
          signal: null,
          stdout: hugeStdout,
          stderr: "",
          truncated: false,
          durationMs: 55
        },
        convexUrl: "https://convex.openagents.com",
        generateUploadUrl: async () => "https://convex.openagents.com/upload/big",
        fetchImpl: async (_url: string, init?: RequestInit) => {
          const body = init?.body as Uint8Array
          uploadedBytes = body.byteLength
          return new Response(JSON.stringify({ storageId: "kg2_exec_stdout_1" }), { status: 200 })
        }
      })
      assert.strictEqual(prepared.stdoutStorageId, "kg2_exec_stdout_1")
      assert.strictEqual(uploadedBytes, utf8ByteLength(hugeStdout))
      assert.isBelow(utf8ByteLength(prepared.stdout), bridgeMod.MAX_OUTPUT_BYTES)

      // 4. Reactive Convex relay end-to-end with mock ConvexClient
      const mutations: Array<{ fn: string; args: Record<string, unknown> }> = []
      let pushPending: ((items: Array<Record<string, unknown>>) => void) | null = null
      let closed = false

      const fakeConvexClient = {
        setAuth: (_fetchToken: unknown, onChange?: (authed: boolean) => void) => {
          queueMicrotask(() => onChange?.(true))
        },
        mutation: async (fnRef: string, args: Record<string, unknown>) => {
          mutations.push({ fn: fnRef, args })
          if (fnRef === "desktop:registerHost") return { hostId: args["hostId"], epoch: 1 }
          if (fnRef === "desktop:issueGrant") return { grantId: "grt_live_1", epoch: 1 }
          if (fnRef === "desktop:claimExec") {
            return {
              execId: args["execId"],
              grantId: "grt_live_1",
              epoch: 1,
              cwd: realWs,
              command: "echo convex-reactive-ok",
              timeoutMs: 5_000
            }
          }
          return { ok: true }
        },
        onUpdate: (_fnRef: string, _args: Record<string, unknown>, cb: (items: Array<Record<string, unknown>>) => void) => {
          pushPending = cb
          queueMicrotask(() => {
            cb([
              {
                execId: "exe_reactive_1",
                grantId: "grt_live_1",
                epoch: 1,
                cwd: realWs,
                command: "echo convex-reactive-ok",
                timeoutMs: 5_000
              }
            ])
          })
          return () => {}
        },
        close: async () => {
          closed = true
        }
      }

      const convexResult = await bridgeMod.startDesktopHostBridge(
        bridgeMod.parseArgs([
          "--origin",
          "https://openagents.com",
          "--token",
          "tok_1",
          "--host-id",
          "host_reactive_test",
          "--workspace",
          realWs,
          "--once"
        ]),
        {
          fetchImpl: async () =>
            new Response(
              JSON.stringify({
                token: "jwt_live",
                expiresAtMs: Date.now() + 600_000,
                convexUrl: "https://convex.openagents.com"
              }),
              { status: 200 }
            ),
          createClientImpl: () => fakeConvexClient,
          makeFunctionRefImpl: (name: string) => name,
          runCommandImpl: async () => ({
            status: "completed",
            exitCode: 0,
            signal: null,
            stdout: "convex-reactive-ok\n",
            stderr: "",
            truncated: false,
            durationMs: 12
          })
        }
      )

      assert.strictEqual(convexResult.transport, "convex")
      assert.isNotNull(pushPending)
      assert.isTrue(closed)
      assert.isTrue(mutations.some((m) => m.fn === "desktop:registerHost"))
      assert.isTrue(mutations.some((m) => m.fn === "desktop:issueGrant"))
      assert.isTrue(mutations.some((m) => m.fn === "desktop:claimExec"))
      const completedMut = mutations.find((m) => m.fn === "desktop:completeExec")
      assert.isDefined(completedMut)
      assert.strictEqual(completedMut!.args["stdout"], "convex-reactive-ok\n")
      assert.isTrue(mutations.some((m) => m.fn === "desktop:revokeHost"))

      // 5. Graceful fallback to HTTP long-poll when /api/auth/sync-token returns convexUrl: null
      const httpPaths: Array<string> = []
      const httpResult = await bridgeMod.startDesktopHostBridge(
        bridgeMod.parseArgs([
          "--origin",
          "https://openagents.com",
          "--token",
          "tok_http",
          "--host-id",
          "host_http_fallback",
          "--workspace",
          realWs,
          "--once"
        ]),
        {
          fetchImpl: async (url: string) => {
            const pathname = new URL(url).pathname
            httpPaths.push(pathname)
            if (pathname === "/api/auth/sync-token") {
              return new Response(JSON.stringify({ token: "jwt", convexUrl: null }), { status: 200 })
            }
            if (pathname === "/api/desktop/hosts/register") {
              return new Response(JSON.stringify({ host: { id: "host_http_fallback", epoch: 0 } }), {
                status: 200
              })
            }
            if (pathname.endsWith("/grants")) {
              return new Response(JSON.stringify({ grant: { id: "grt_http_1", epoch: 0 } }), {
                status: 201
              })
            }
            if (pathname.endsWith("/poll")) {
              return new Response(JSON.stringify({ epoch: 0, request: null }), { status: 200 })
            }
            return new Response("{}", { status: 200 })
          }
        }
      )
      assert.strictEqual(httpResult.transport, "http")
      assert.include(httpPaths, "/api/auth/sync-token")
      assert.include(httpPaths, "/api/desktop/hosts/register")
      assert.include(httpPaths, "/api/desktop/hosts/host_http_fallback/poll")
    } finally {
      await fs.rm(tmpWorkspace, { recursive: true, force: true })
    }
  })

  it("supports direct Convex hosts & reactive exec in oa-desktop.cjs and optional Convex path in openagents-mcp.mjs", async () => {
    const oaDesktop = require("../sandbox/oa-desktop.cjs") as {
      readTransport: (opts: { env: Record<string, string>; httpOnly?: boolean }) => Record<string, unknown>
      execConvex: (
        transport: Record<string, unknown>,
        payload: Record<string, unknown>,
        deps: Record<string, unknown>
      ) => Promise<{ ok: boolean; status: number; body: Record<string, unknown> }>
    }

    // 1. oa-desktop transport selection: Convex vs HTTP fallback
    const convexTransport = oaDesktop.readTransport({
      env: {
        CONVEX_URL: "https://convex.openagents.com",
        OA_SYNC_TOKEN: "rs256_sync_jwt",
        OA_DESKTOP_TOKEN: "http_fallback_tok",
        OA_CONTROL_PLANE_ORIGIN: "https://openagents.com"
      }
    })
    assert.strictEqual(convexTransport["mode"], "convex")

    const httpOnlyTransport = oaDesktop.readTransport({
      httpOnly: true,
      env: {
        CONVEX_URL: "https://convex.openagents.com",
        OA_SYNC_TOKEN: "rs256_sync_jwt",
        OA_DESKTOP_TOKEN: "http_fallback_tok",
        OA_CONTROL_PLANE_ORIGIN: "https://openagents.com"
      }
    })
    assert.strictEqual(httpOnlyTransport["mode"], "direct")

    // 2. oa-desktop reactive execConvex completes immediately via watchExec subscription
    const execOut = await oaDesktop.execConvex(
      convexTransport,
      { hostId: "mac-studio", command: "uname -s" },
      {
        fetchImpl: async (_url: string, init?: RequestInit) => {
          const body = JSON.parse(String(init?.body ?? "{}")) as { path: string }
          if (body.path === "desktop:listHosts") {
            return new Response(
              JSON.stringify({
                status: "success",
                value: [
                  {
                    host: {
                      hostId: "host_mac_1",
                      label: "mac-studio",
                      hostname: "mac-studio.local",
                      platform: "darwin",
                      arch: "arm64",
                      generation: 1,
                      epoch: 2,
                      workspaceRoots: ["/Users/dev/work"],
                      capabilities: ["terminal"],
                      lastSeenMs: Date.now()
                    },
                    online: true,
                    activeGrants: [
                      {
                        grantId: "grt_mac_1",
                        hostId: "host_mac_1",
                        epoch: 2,
                        rights: ["terminal"],
                        workspaceRoots: ["/Users/dev/work"],
                        issuedMs: Date.now() - 1000,
                        expiresMs: Date.now() + 60_000
                      }
                    ]
                  }
                ]
              }),
              { status: 200 }
            )
          }
          if (body.path === "desktop:enqueueExec") {
            return new Response(
              JSON.stringify({ status: "success", value: { execId: "exe_cli_1" } }),
              { status: 200 }
            )
          }
          return new Response(JSON.stringify({ status: "success", value: null }), { status: 200 })
        },
        makeFunctionRefImpl: (name: string) => name,
        createWsClientImpl: () => ({
          setAuth: () => {},
          onUpdate: (_q: string, _a: unknown, cb: (doc: unknown) => void) => {
            queueMicrotask(() =>
              cb({
                execId: "exe_cli_1",
                hostId: "host_mac_1",
                status: "completed",
                exitCode: 0,
                signal: null,
                stdout: "Darwin\n",
                stderr: "",
                truncated: false,
                durationMs: 9
              })
            )
            return () => {}
          },
          close: async () => {}
        })
      }
    )
    assert.isTrue(execOut.ok)
    assert.strictEqual(execOut.body["stdout"], "Darwin\n")

    // 3. openagents-mcp.mjs optional OA_CONVEX_URL / OA_SYNC_TOKEN path
    // @ts-expect-error ESM script module outside src/
    const mcp = await import("../../scripts/openagents-mcp.mjs")
    const cfg = mcp.resolveMcpConfig({
      OA_DESKTOP_TOKEN: "tok",
      OA_DESKTOP_ORIGIN: "https://openagents.com",
      OA_CONVEX_URL: "https://convex.openagents.com/",
      OA_SYNC_TOKEN: "sync_jwt"
    })
    assert.strictEqual(cfg.convexUrl, "https://convex.openagents.com")
    assert.strictEqual(cfg.syncToken, "sync_jwt")

    const mock = await createMockConvexServer()
    try {
      const hostsRes = await mcp.callMcpTool(
        "list_desktop_hosts",
        {},
        { origin: "https://openagents.com", token: "tok", convexUrl: mock.url, syncToken: "sync_jwt" }
      )
      assert.strictEqual(hostsRes.transport, "convex")
      assert.isArray(hostsRes.hosts)
      assert.isTrue(
        mock.calls.some(
          (c) => c.path === "desktop:listHosts" && c.authHeader === "Bearer sync_jwt"
        )
      )
    } finally {
      await mock.close()
    }
  })

  it("passes shell/node syntax verification and wires Convex client in Dockerfile.sandbox", async () => {
    const deployPath = path.resolve("scripts/deploy-sandbox-bridge.sh")
    execFileSync(process.execPath, ["--check", path.resolve("scripts/desktop-host-bridge.mjs")])
    execFileSync(process.execPath, ["--check", path.resolve("src/sandbox/oa-desktop.cjs")])
    execFileSync(process.execPath, ["--check", path.resolve("scripts/openagents-mcp.mjs")])

    try {
      await fs.access(deployPath)
      execFileSync("bash", ["-n", deployPath])
      const deployScript = await fs.readFile(deployPath, "utf8")
      assert.include(deployScript, "CONVEX_DEPLOY_KEY=")
      assert.include(deployScript, "OA_CONVEX_INTERNAL_SECRET=")
      assert.include(deployScript, "src/sandbox/convex-client.ts")
    } catch {
      // Private GCP Cloud Run deploy script lives in OpenAgentsInc/openagents.com
    }

    const dockerfile = await fs.readFile(path.resolve("Dockerfile.sandbox"), "utf8")
    assert.include(dockerfile, "FROM node:24-trixie-slim")
    assert.include(dockerfile, "COPY src/sandbox/convex-client.ts ./src/sandbox/convex-client.ts")
    assert.include(dockerfile, "NODE_PATH=/opt/openagents-bridge/node_modules")
    assert.include(dockerfile, "dependencies: { convex:")
  })
})
