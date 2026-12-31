import { execFileSync, spawn, type ChildProcess } from "node:child_process"
import fsSync from "node:fs"
import fs from "node:fs/promises"
import http from "node:http"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import { assert, describe, it } from "@effect/vitest"
import { Effect, Schema } from "effect"
import {
  attachEffuseWebSocketServer,
  createBroadcastHub,
  createChannelRegistry,
  createLiveQueryEngine,
  createLiveQueryInvalidator,
  createLiveQueryRegistry,
  ensureLiveQueryInternalChannelRegistered,
  LiveQuery
} from "@openagentsinc/server-core/server"
import {
  buildCloudSyncAuthHeader,
  CLOUD_SYNC_CHECKPOINT_INLINE_CAP_BYTES,
  CLOUD_SYNC_DESKTOP_STDOUT_INLINE_CAP_BYTES,
  CLOUD_SYNC_INLINE_EVENT_CAP_BYTES,
  CloudSyncBridgeError,
  conversationStreamChannel,
  createSandboxCloudSyncClient,
  DEFAULT_CLOUD_SYNC_ORIGIN,
  DEFAULT_STREAM_DELTA_DEBOUNCE_MS,
  IDEMPOTENCY_KEY_HEADER,
  StreamDeltaBatcher,
  toEffuseWebSocketUrl,
  utf8ByteLength,
  type CloudSyncDesktopExecDoc
} from "../sandbox/cloud-sync-client.ts"
import type { WorkspaceCheckpoint } from "@openagentsinc/shared/turn-recovery.ts"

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

const waitUntil = async (
  predicate: () => boolean,
  timeoutMs = 10_000,
  stepMs = 40
): Promise<void> => {
  const deadline = Date.now() + timeoutMs
  // arch-allow-timer: live sandbox bridge subprocess event poll
  while (Date.now() < deadline) {
    if (predicate()) return
    await new Promise((r) => setTimeout(r, stepMs))
  }
  throw new Error("Timed out waiting for condition")
}

interface RecordedSyncCall {
  readonly endpoint: "query" | "mutate"
  readonly path: string
  readonly args: Record<string, unknown>
  readonly actingAs: string | undefined
  readonly authHeader: string
  readonly idempotencyKey: string
}

const createMockEffuseSyncServer = async (opts: {
  readonly uploadMode?: "presigned_put" | "legacy_post" | undefined
} = {}) => {
  const uploadMode = opts.uploadMode ?? "presigned_put"
  const calls: Array<RecordedSyncCall> = []
  const blobs = new Map<
    string,
    { readonly contentType: string; readonly bytes: Buffer; readonly method: string }
  >()
  const execDocs = new Map<string, CloudSyncDesktopExecDoc>()
  let pendingDesktopExecs: Array<Record<string, unknown>> = []
  let blobSeq = 0
  let eventSeq = 0
  let recoverableTurns: Array<Record<string, unknown>> = []
  const claimedTurns = new Set<string>()
  let port = 0

  const hub = createBroadcastHub({ registry: createChannelRegistry() })
  ensureLiveQueryInternalChannelRegistered(hub)
  await Effect.runPromise(Effect.ignore(hub.startBackplane()))
  const invalidator = createLiveQueryInvalidator(hub)

  const watchExecDef = LiveQuery.define({
    name: "desktop:watchExec",
    argsSchema: Schema.Struct({
      execId: Schema.String,
      accountId: Schema.optional(Schema.String)
    }),
    resultSchema: Schema.Unknown,
    topics: (args) => [`desktop:exec:${args.execId}`],
    authorize: () => true,
    run: (args) => Effect.succeed(execDocs.get(args.execId) ?? null)
  })

  const pendingExecsDef = LiveQuery.define({
    name: "desktop:pendingExecs",
    argsSchema: Schema.Struct({
      hostId: Schema.String,
      accountId: Schema.optional(Schema.String)
    }),
    resultSchema: Schema.Unknown,
    topics: (args) => [`desktop:pending:${args.hostId}`],
    authorize: () => true,
    run: () => Effect.succeed(pendingDesktopExecs)
  })

  const liveQueryEngine = createLiveQueryEngine({
    hub,
    registry: createLiveQueryRegistry([watchExecDef, pendingExecsDef])
  })

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || "/", `http://127.0.0.1:${port}`)
    const chunks: Array<Buffer> = []
    for await (const c of req) chunks.push(Buffer.from(c))
    const rawBody = Buffer.concat(chunks)

    if (req.method === "PUT" && url.pathname.startsWith("/_effuse/storage/upload/")) {
      const id = url.pathname.slice("/_effuse/storage/upload/".length)
      blobs.set(id, {
        contentType: String(req.headers["content-type"] || "application/octet-stream"),
        bytes: rawBody,
        method: "PUT"
      })
      res.writeHead(200)
      res.end()
      return
    }

    if (req.method === "POST" && url.pathname.startsWith("/upload/")) {
      const id = `blob_post_${++blobSeq}`
      blobs.set(id, {
        contentType: String(req.headers["content-type"] || "application/octet-stream"),
        bytes: rawBody,
        method: "POST"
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

    if (req.method === "POST" && url.pathname === "/api/auth/sync-token") {
      res.writeHead(200, { "content-type": "application/json" })
      res.end(
        JSON.stringify({
          token: "oa3e_test_sync_token",
          expiresAtMs: Date.now() + 600_000,
          syncUrl: `http://127.0.0.1:${port}`,
          accountId: "acct_dhb_live",
          sid: "sid_dhb_live"
        })
      )
      return
    }

    if (
      req.method === "POST" &&
      (url.pathname === "/api/sync/query" || url.pathname === "/api/sync/mutate")
    ) {
      const endpoint = url.pathname.endsWith("/mutate") ? "mutate" : "query"
      const body = JSON.parse(rawBody.toString("utf8")) as {
        path: string
        args: Record<string, unknown>
        actingAs?: string | undefined
      }
      calls.push({
        endpoint,
        path: body.path,
        args: body.args ?? {},
        actingAs: body.actingAs,
        authHeader: String(req.headers.authorization || ""),
        idempotencyKey: String(req.headers["idempotency-key"] || "")
      })

      const ok = (value: unknown) => {
        res.writeHead(200, { "content-type": "application/json" })
        res.end(JSON.stringify({ status: "success", value }))
      }

      switch (body.path) {
        case "events:generateUploadUrl": {
          if (uploadMode === "presigned_put") {
            const id = `blob_put_${++blobSeq}`
            ok({
              url: `http://127.0.0.1:${port}/_effuse/storage/upload/${id}`,
              method: "PUT",
              headers: { "x-effuse-storage-disk": "local" },
              storageId: id,
              expiresAtIso: new Date(Date.now() + 300_000).toISOString()
            })
          } else {
            ok(`http://127.0.0.1:${port}/upload/${blobSeq + 1}`)
          }
          return
        }
        case "events:getBlobUrl": {
          const storageId = String(body.args["storageId"] || "")
          ok(blobs.has(storageId) ? `http://127.0.0.1:${port}/blob/${storageId}` : null)
          return
        }
        case "conversations:ensure":
        case "conversations:updateMeta":
          ok({
            externalId: body.args["externalId"] ?? "conv_effuse_1",
            title: body.args["title"] ?? "Chat",
            updatedMs: Date.now()
          })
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
          ok([
            {
              host: {
                hostId: "host_1",
                label: "Mac Studio",
                hostname: "mac.local",
                platform: "darwin",
                arch: "arm64",
                generation: 1,
                epoch: 1,
                workspaceRoots: ["/work"],
                capabilities: ["terminal"],
                lastSeenMs: Date.now(),
                updatedMs: Date.now()
              },
              online: true,
              activeGrants: []
            }
          ])
          return
        case "desktop:registerHost":
          ok({ hostId: body.args["hostId"], epoch: 1 })
          return
        case "desktop:issueGrant":
          ok({ grantId: "grt_effuse_1", epoch: 1 })
          return
        case "desktop:heartbeatHost":
          ok({ epoch: 1 })
          return
        case "desktop:claimExec": {
          const eid = String(body.args["execId"] || "")
          const found = pendingDesktopExecs.find((e) => e["execId"] === eid) ?? null
          pendingDesktopExecs = pendingDesktopExecs.filter((e) => e["execId"] !== eid)
          ok(found)
          return
        }
        case "desktop:completeExec":
          ok({ ok: true })
          return
        case "desktop:revokeHost":
          ok({ revoked: true, hostId: body.args["hostId"] })
          return
        default:
          ok(null)
          return
      }
    }

    res.writeHead(404)
    res.end("not found")
  })

  let attachedWs = attachEffuseWebSocketServer({
    server,
    hub,
    liveQueryEngine,
    path: "/_effuse/ws"
  })

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()))
  port = (server.address() as { port: number }).port

  return {
    url: `http://127.0.0.1:${port}`,
    wsUrl: `ws://127.0.0.1:${port}/_effuse/ws`,
    calls,
    blobs,
    activeWsCount: () => attachedWs.activeConnectionCount(),
    dropActiveWebSockets: async (code = 1001, reason = "rolling deploy") => {
      await attachedWs.closeAll(code, reason)
      attachedWs = attachEffuseWebSocketServer({
        server,
        hub,
        liveQueryEngine,
        path: "/_effuse/ws"
      })
    },
    setRecoverableTurns: (turns: Array<Record<string, unknown>>) => {
      recoverableTurns = turns
    },
    seedBlob: (id: string, content: string, contentType = "application/json") => {
      blobs.set(id, { contentType, bytes: Buffer.from(content, "utf8"), method: "SEED" })
    },
    publishExecDoc: async (doc: CloudSyncDesktopExecDoc) => {
      execDocs.set(doc.execId, doc)
      await Effect.runPromise(invalidator.invalidateTopics([`desktop:exec:${doc.execId}`]))
    },
    publishPendingExecs: async (hostId: string, items: Array<Record<string, unknown>>) => {
      pendingDesktopExecs = items
      await Effect.runPromise(invalidator.invalidateTopics([`desktop:pending:${hostId}`]))
    },
    close: async () => {
      await attachedWs.closeAll(1000, "test done")
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  }
}

describe("EC-M3b (#15136): Sandbox Cloud Sync Bridge & Standalone Effuse CLI Relays", () => {
  it("resolves Effuse endpoints, Bearer headers, and /_effuse/ws URLs with zero legacy hostnames", () => {
    assert.strictEqual(DEFAULT_CLOUD_SYNC_ORIGIN, "https://openagents.com")
    assert.strictEqual(DEFAULT_STREAM_DELTA_DEBOUNCE_MS, 250)
    assert.strictEqual(
      conversationStreamChannel("conv_abc"),
      "conversations.conv_abc.stream"
    )
    assert.strictEqual(
      toEffuseWebSocketUrl("https://openagents.com"),
      "wss://openagents.com/_effuse/ws"
    )
    assert.strictEqual(
      toEffuseWebSocketUrl("http://127.0.0.1:5179/"),
      "ws://127.0.0.1:5179/_effuse/ws"
    )
    assert.strictEqual(
      buildCloudSyncAuthHeader({ bearerToken: "pss1.oa3e_token" }),
      "Bearer pss1.oa3e_token"
    )
    assert.strictEqual(
      buildCloudSyncAuthHeader({ adminKey: "sbx_sync_secret" }, "acct_alice_42"),
      "Bearer sbx_sync_secret"
    )
    const defaultClient = createSandboxCloudSyncClient({ bearerToken: "pss1.tok" })
    assert.strictEqual(defaultClient.baseUrl, "https://openagents.com")
    void defaultClient.dispose()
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

    batcher.push("text_delta", " Done.")
    await batcher.flush()
    assert.strictEqual(received.length, 3)
    assert.strictEqual(received[2]!.deltaSeq, 3)
    assert.strictEqual(received[2]!.text, " Done.")
    batcher.dispose()
  })

  it("offloads >128 KiB event payloads and >64 KiB workspace checkpoints via Storage.temporaryUploadUrl presigned PUT", async () => {
    const mock = await createMockEffuseSyncServer({ uploadMode: "presigned_put" })
    try {
      const client = createSandboxCloudSyncClient({
        baseUrl: mock.url,
        adminKey: "sync_secret_test"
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

      // 2. >128 KiB tool_result offloads via presigned PUT
      const hugeOutput = "A".repeat(CLOUD_SYNC_INLINE_EVENT_CAP_BYTES + 10_000)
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
      const uploadedEventBlob = mock.blobs.get(evDoc.blobStorageId!)!
      assert.strictEqual(uploadedEventBlob.method, "PUT")
      assert.strictEqual(uploadedEventBlob.bytes.toString("utf8"), hugeOutput)

      // 3. Small workspace checkpoint (<= 64 KiB) stays inline
      const smallCkpt: WorkspaceCheckpoint = {
        version: 1,
        capturedAtMs: Date.now(),
        reason: "periodic",
        repos: [
          {
            dir: "openagents",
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

      // 4. Oversized workspace checkpoint (> 64 KiB) offloads full JSON via presigned PUT
      const bigPatch = `+${"X".repeat(CLOUD_SYNC_CHECKPOINT_INLINE_CAP_BYTES + 8_192)}\n`
      const bigCkpt: WorkspaceCheckpoint = {
        version: 1,
        capturedAtMs: Date.now(),
        reason: "shutdown",
        repos: [
          {
            dir: "openagents",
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
      const storedCkptEntry = mock.blobs.get(ckptDoc.checkpointStorageId!)!
      assert.strictEqual(storedCkptEntry.method, "PUT")
      const storedCkpt = JSON.parse(storedCkptEntry.bytes.toString("utf8")) as WorkspaceCheckpoint
      assert.strictEqual(storedCkpt.repos[0]!.patch, bigPatch)
      assert.strictEqual(storedCkpt.repos[0]!.untrackedFiles[0]!.path, "src/new.ts")
      assert.isBelow(utf8ByteLength(JSON.stringify(ckptDoc.snapshot.workspace)), 1024)

      await client.dispose()
    } finally {
      await mock.close()
    }
  })

  it("preserves Idempotency-Key across 502/503 retries, tolerates { data } responses, fails fast on 401, and auto-ensures missing conversation", async () => {
    let queryAttempts = 0
    let mutateAttempts = 0
    const mutateIdempotencyKeys: Array<string> = []
    const pathsSeen: Array<string> = []

    const mockFetch: typeof fetch = async (input, init) => {
      const reqUrl = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url
      const body = JSON.parse(String(init?.body ?? "{}")) as {
        path: string
        actingAs?: string
      }
      const headersObj = (init?.headers ?? {}) as Record<string, string>
      pathsSeen.push(body.path)

      if (body.path === "turns:listRecoverableInternal") {
        assert.isTrue(reqUrl.endsWith("/api/sync/query"))
        queryAttempts += 1
        if (queryAttempts === 1) return new Response("bad gateway", { status: 502 })
        if (queryAttempts === 2) return new Response("rate limited", { status: 429 })
        // Direct { data } response shape
        return new Response(JSON.stringify({ data: [] }), { status: 200 })
      }
      if (body.path === "conversations:updateMeta") {
        assert.isTrue(reqUrl.endsWith("/api/sync/mutate"))
        assert.strictEqual(body.actingAs, "acct_idem")
        mutateIdempotencyKeys.push(String(headersObj[IDEMPOTENCY_KEY_HEADER] || ""))
        mutateAttempts += 1
        if (mutateAttempts < 3) return new Response("service unavailable", { status: 503 })
        return new Response(JSON.stringify({ status: "success", value: { ok: true } }), {
          status: 200
        })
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
            { status: 404 }
          )
        }
        return new Response(
          JSON.stringify({ status: "success", value: { sequence: 1, kind: "started" } }),
          { status: 200 }
        )
      }
      if (body.path === "conversations:ensure") {
        return new Response(
          JSON.stringify({ status: "success", value: { externalId: "conv_missing" } }),
          { status: 200 }
        )
      }
      return new Response("not found", { status: 404 })
    }

    const client = createSandboxCloudSyncClient({
      baseUrl: "https://openagents.test",
      adminKey: "sync_k",
      fetchImpl: mockFetch,
      maxRetries: 3,
      baseRetryDelayMs: 10
    })

    const turns = await client.listRecoverableTurns()
    assert.deepStrictEqual(turns, [])
    assert.strictEqual(queryAttempts, 3)

    await client.updateConversationMeta({
      accountId: "acct_idem",
      externalId: "conv_idem",
      title: "Idempotent Title"
    })
    assert.strictEqual(mutateAttempts, 3)
    assert.strictEqual(mutateIdempotencyKeys.length, 3)
    assert.isAbove(mutateIdempotencyKeys[0]!.length, 8)
    assert.strictEqual(mutateIdempotencyKeys[1], mutateIdempotencyKeys[0])
    assert.strictEqual(mutateIdempotencyKeys[2], mutateIdempotencyKeys[0])

    let got401 = false
    try {
      await client.query("accounts:me", {}, { accountId: "acct_1" })
    } catch (err) {
      got401 = err instanceof CloudSyncBridgeError && err.status === 401 && !err.retryable
    }
    assert.isTrue(got401)
    assert.strictEqual(pathsSeen.filter((p) => p === "accounts:me").length, 1)

    const ev = await client.appendTurnEvent({
      accountId: "acct_1",
      conversationId: "conv_missing",
      turnId: "trn_1",
      kind: "started",
      text: "hi"
    })
    assert.strictEqual(ev.sequence, 1)
    assert.include(pathsSeen, "conversations:ensure")
    await client.dispose()
  })

  it("wakes up immediately over real RFC 6455 /_effuse/ws LiveQuery (0 polling), survives socket drop reconnect, and hydrates >256 KiB stdoutStorageId", async () => {
    const mock = await createMockEffuseSyncServer()
    const bigStdout = `${"OUT_LINE_".repeat(32_000)}\n`
    assert.isAbove(utf8ByteLength(bigStdout), CLOUD_SYNC_DESKTOP_STDOUT_INLINE_CAP_BYTES)
    mock.seedBlob("blob_big_exec_stdout", bigStdout, "text/plain")

    try {
      await mock.publishExecDoc({
        execId: "exe_ws_live_1",
        accountId: "acct_watch",
        hostId: "host_1",
        grantId: "grt_1",
        epoch: 1,
        status: "pending",
        command: "cat big.txt",
        cwd: "/work",
        timeoutMs: 10_000,
        exitCode: null,
        signal: null,
        stdout: "",
        stderr: "",
        truncated: false,
        createdMs: Date.now()
      })

      const client = createSandboxCloudSyncClient({
        baseUrl: mock.url,
        adminKey: "adm_ws_live",
        baseRetryDelayMs: 25
      })

      const watchPromise = client.watchExecResult("exe_ws_live_1", 8_000, {
        accountId: "acct_watch"
      })

      await waitUntil(() => mock.activeWsCount() === 1, 3_000, 15)

      // Force server-side 1001 Going Away disconnect -> client reconnects & replays subscription
      await mock.dropActiveWebSockets(1001, "rolling deploy")
      await waitUntil(() => mock.activeWsCount() === 1, 4_000, 15)

      // Zero HTTP polling occurred during wait (only 0 query calls so far)
      assert.strictEqual(
        mock.calls.filter((c) => c.path === "desktop:watchExec").length,
        0
      )

      const publishStart = Date.now()
      await mock.publishExecDoc({
        execId: "exe_ws_live_1",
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
        stdoutStorageId: "blob_big_exec_stdout",
        stderr: "",
        truncated: false,
        durationMs: 14,
        createdMs: Date.now(),
        completedMs: Date.now()
      })

      const result = await watchPromise
      const wakeupElapsedMs = Date.now() - publishStart
      assert.strictEqual(result.status, "completed")
      assert.strictEqual(result.stdout, bigStdout)
      assert.isBelow(wakeupElapsedMs, 1_500)
      await client.dispose()
    } finally {
      await mock.close()
    }
  })

  it("drives bridge-server.ts E2E under bare node --experimental-strip-types: debounced deltas, >128 KiB PUT offload, compaction, secret scrubbing, and crash recovery", async () => {
    const mock = await createMockEffuseSyncServer({ uploadMode: "presigned_put" })
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "oa-effuse-bridge-e2e-"))
    const workerScript = path.join(tmpDir, "effuse-worker.mjs")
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
  process.stdout.write(JSON.stringify({ ready: true, source: "mock", label: "Effuse Mock Worker" }) + "\\n")
  process.exit(0)
}
const emit = (obj) => process.stdout.write(JSON.stringify(obj) + "\\n")
emit({ kind: "ready" })
const rl = readline.createInterface({ input: process.stdin })
rl.on("line", (line) => {
  let msg
  try { msg = JSON.parse(line) } catch { return }
  if (msg.stop) process.exit(0)
  if (typeof msg.task !== "string") return
  const leakedSyncToken = Boolean(process.env.OA_CLOUD_SYNC_TOKEN)
  const leakedInternalSecret = Boolean(process.env.OA_SYNC_INTERNAL_SECRET)
  emit({ kind: "thought", text: "Checking secrets=" + leakedSyncToken + "/" + leakedInternalSecret + ". " })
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
    const bridgeToken = "effuse_bridge_tok_123"
    let bridge1: ChildProcess | null = null
    let bridge2: ChildProcess | null = null

    try {
      const spawnBridge = (workspaceDir: string) =>
        spawn(
          process.execPath,
          [
            "--conditions=development",
            "--experimental-strip-types",
            path.resolve("src/sandbox/bridge-server.ts")
          ],
          {
            env: {
              ...process.env,
              PORT: String(bridgePort),
              OA_SANDBOX_BRIDGE_HOST: "127.0.0.1",
              OA_SANDBOX_BRIDGE_TOKEN: bridgeToken,
              OA_API_URL: mock.url,
              OA_CLOUD_SYNC_TOKEN: "prod_cloud_sync_secret",
              OA_SYNC_INTERNAL_SECRET: "internal_secret_must_not_leak",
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
      assert.strictEqual(health["cloudSyncEnabled"], true)

      const turnRes = await fetch(`${bridgeBaseUrl}/sessions/conv_effuse_1/turn`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-oa-sandbox-token": bridgeToken
        },
        body: JSON.stringify({
          accountId: "acct_bridge_e2e",
          turnId: "trn_effuse_1",
          task: "Run effuse sync test",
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

      const deltaCalls = mock.calls.filter((c) => c.path === "events:appendStreamDelta")
      assert.isTrue(deltaCalls.length >= 1)
      const allDeltaText = deltaCalls.map((c) => String(c.args["text"] || "")).join("")
      assert.include(allDeltaText, "secrets=false/false")

      const toolResultCall = mock.calls.find(
        (c) => c.path === "events:appendEvent" && c.args["kind"] === "tool_result"
      )
      assert.isDefined(toolResultCall)
      assert.isDefined(toolResultCall!.args["blobStorageId"])
      assert.strictEqual(toolResultCall!.args["blobByteLength"], 140 * 1024)
      assert.strictEqual(
        mock.blobs.get(String(toolResultCall!.args["blobStorageId"]))?.method,
        "PUT"
      )

      const compactIdx = mock.calls.findIndex((c) => c.path === "events:compactStreamDeltas")
      const completedIdx = mock.calls.findIndex(
        (c) => c.path === "events:appendEvent" && c.args["kind"] === "completed"
      )
      assert.isTrue(compactIdx >= 0 && completedIdx > compactIdx)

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
            patch:
              "diff --git a/app.txt b/app.txt\n--- a/app.txt\n+++ b/app.txt\n@@ -1 +1,2 @@\n base\n+restored_from_effuse_storage\n",
            untrackedFiles: []
          }
        ]
      }
      mock.seedBlob("blob_ckpt_1", JSON.stringify(offloadedCkpt))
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
          checkpointStorageId: "blob_ckpt_1",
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
      assert.include(String(recoveredCompleted!.args["text"]), "restored_from_effuse_storage")
    } finally {
      if (bridge1 && bridge1.exitCode === null) bridge1.kill("SIGKILL")
      if (bridge2 && bridge2.exitCode === null) bridge2.kill("SIGKILL")
      await mock.close()
      await fs.rm(tmpDir, { recursive: true, force: true })
    }
  }, 20_000)

  it("drives standalone desktop-host-bridge.mjs over live Effuse /_effuse/ws + presigned PUT >256 KiB offload + HTTP fallback", async () => {
    // @ts-expect-error ESM script module outside src/
    const bridgeMod = await import("../../scripts/desktop-host-bridge.mjs")
    const tmpWorkspace = await fs.mkdtemp(path.join(os.tmpdir(), "oa-dhb-effuse-ws-"))
    const realWs = await fs.realpath(tmpWorkspace)
    const mock = await createMockEffuseSyncServer({ uploadMode: "presigned_put" })

    try {
      // 1. acquireSyncToken defaults syncUrl to same-origin https://openagents.com when omitted
      const okAuth = await bridgeMod.acquireSyncToken(
        { origin: "https://openagents.com", token: "pss1.desktop_tok", httpOnly: false },
        async (url: string) => {
          assert.strictEqual(url, "https://openagents.com/api/auth/sync-token")
          return new Response(
            JSON.stringify({
              token: "pss1.scoped_sync_token",
              expiresAtMs: Date.now() + 600_000,
              accountId: "acct_dhb"
            }),
            { status: 200 }
          )
        }
      )
      assert.isTrue(okAuth.ok)
      assert.strictEqual(okAuth.syncUrl, "https://openagents.com")
      assert.strictEqual(okAuth.token, "pss1.scoped_sync_token")

      // 2. acquireSyncToken signals fallback when syncUrl is null or --http-only is set
      const disabledSync = await bridgeMod.acquireSyncToken(
        { origin: "https://openagents.com", token: "pss1.tok", httpOnly: false },
        async () =>
          new Response(JSON.stringify({ token: "jwt", syncUrl: null }), { status: 200 })
      )
      assert.isFalse(disabledSync.ok)
      assert.strictEqual(disabledSync.reason, "sync_unconfigured")

      const forcedHttp = await bridgeMod.acquireSyncToken({
        origin: "https://openagents.com",
        token: "pss1.tok",
        httpOnly: true
      })
      assert.isFalse(forcedHttp.ok)
      assert.strictEqual(forcedHttp.reason, "http_only_requested")

      // 3. prepareCompleteExecPayload offloads >256 KiB stdout via presigned PUT
      let uploadedMethod = ""
      let uploadedBytes = 0
      const hugeStdout = "O".repeat(bridgeMod.MAX_OUTPUT_BYTES + 12_345)
      const prepared = await bridgeMod.prepareCompleteExecPayload({
        execId: "exe_big_put",
        result: {
          status: "completed",
          exitCode: 0,
          signal: null,
          stdout: hugeStdout,
          stderr: "",
          truncated: false,
          durationMs: 42
        },
        syncUrl: "https://openagents.com",
        generateUploadUrl: async () => ({
          url: "https://storage.googleapis.com/upload/exe_big_put?X-Amz-Signature=abc",
          method: "PUT",
          storageId: "blob_exec_stdout_put_1"
        }),
        fetchImpl: async (_url: string, init?: RequestInit) => {
          uploadedMethod = String(init?.method || "")
          const body = init?.body as Uint8Array
          uploadedBytes = body.byteLength
          return new Response("", { status: 200 })
        }
      })
      assert.strictEqual(uploadedMethod, "PUT")
      assert.strictEqual(prepared.stdoutStorageId, "blob_exec_stdout_put_1")
      assert.strictEqual(uploadedBytes, utf8ByteLength(hugeStdout))
      assert.isBelow(utf8ByteLength(prepared.stdout), bridgeMod.MAX_OUTPUT_BYTES)

      // 4. Real built-in Effuse relay end-to-end against live /_effuse/ws + /api/sync/mutate
      await mock.publishPendingExecs("host_effuse_live", [
        {
          execId: "exe_effuse_live_1",
          grantId: "grt_effuse_1",
          epoch: 1,
          cwd: realWs,
          command: "echo effuse-reactive-ok",
          timeoutMs: 5_000,
          createdMs: Date.now()
        }
      ])

      const effuseResult = await bridgeMod.startDesktopHostBridge(
        bridgeMod.parseArgs([
          "--origin",
          mock.url,
          "--token",
          "pss1.live_tok",
          "--host-id",
          "host_effuse_live",
          "--workspace",
          realWs,
          "--once"
        ]),
        {
          runCommandImpl: async () => ({
            status: "completed",
            exitCode: 0,
            signal: null,
            stdout: "effuse-reactive-ok\n",
            stderr: "",
            truncated: false,
            durationMs: 9
          })
        }
      )

      assert.strictEqual(effuseResult.transport, "effuse")
      assert.isTrue(mock.calls.some((c) => c.path === "desktop:registerHost"))
      assert.isTrue(mock.calls.some((c) => c.path === "desktop:issueGrant"))
      assert.isTrue(mock.calls.some((c) => c.path === "desktop:claimExec"))
      const completedMut = mock.calls.find((c) => c.path === "desktop:completeExec")
      assert.isDefined(completedMut)
      assert.strictEqual(completedMut!.args["stdout"], "effuse-reactive-ok\n")
      assert.isAbove(completedMut!.idempotencyKey.length, 8)
      assert.isTrue(mock.calls.some((c) => c.path === "desktop:revokeHost"))

      // 5. Graceful fallback to HTTP long-poll when /api/auth/sync-token returns syncUrl: null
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
              return new Response(JSON.stringify({ token: "jwt", syncUrl: null }), { status: 200 })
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
      await mock.close()
      await fs.rm(tmpWorkspace, { recursive: true, force: true })
    }
  }, 20_000)

  it("drives standalone openagents-mcp.mjs over Effuse /api/sync/{query,mutate} with Idempotency-Key", async () => {
    // @ts-expect-error ESM script module outside src/
    const mcp = await import("../../scripts/openagents-mcp.mjs")
    const cfg = mcp.resolveMcpConfig({
      OA_DESKTOP_TOKEN: "tok",
      OA_DESKTOP_ORIGIN: "https://openagents.com",
      OA_CLOUD_SYNC_URL: "https://openagents.com/",
      OA_CLOUD_SYNC_TOKEN: "pss1.mcp_sync"
    })
    assert.strictEqual(cfg.syncUrl, "https://openagents.com")
    assert.strictEqual(cfg.syncToken, "pss1.mcp_sync")

    const mock = await createMockEffuseSyncServer()
    try {
      const hostsRes = await mcp.callMcpTool(
        "list_desktop_hosts",
        {},
        { origin: "https://openagents.com", token: "tok", syncUrl: mock.url, syncToken: "pss1.mcp_sync" }
      )
      assert.strictEqual(hostsRes.transport, "effuse")
      assert.isArray(hostsRes.hosts)
      assert.strictEqual(hostsRes.hosts.length, 1)

      const createdConv = await mcp.callMcpTool(
        "create_conversation",
        { title: "Effuse MCP Sync Chat" },
        { origin: "https://openagents.com", token: "tok", syncUrl: mock.url, syncToken: "pss1.mcp_sync" }
      )
      assert.strictEqual(createdConv.transport, "effuse")
      const ensureCall = mock.calls.find((c) => c.path === "conversations:ensure")
      assert.isDefined(ensureCall)
      assert.strictEqual(ensureCall!.endpoint, "mutate")
      assert.strictEqual(ensureCall!.authHeader, "Bearer pss1.mcp_sync")
      assert.isAbove(ensureCall!.idempotencyKey.length, 8)
    } finally {
      await mock.close()
    }
  })

  it("enforces 0 legacy Convex browser/server imports or endpoints across sandbox, standalone, public bundles, and Dockerfile.sandbox", async () => {
    execFileSync(process.execPath, ["--check", path.resolve("scripts/desktop-host-bridge.mjs")])
    execFileSync(process.execPath, ["--check", path.resolve("scripts/openagents-mcp.mjs")])
    execFileSync(process.execPath, ["--check", path.resolve("public/desktop-host-bridge.mjs")])
    execFileSync(process.execPath, ["--check", path.resolve("public/openagents-mcp.mjs")])

    const walkTsAndMjs = (dir: string): Array<string> => {
      const out: Array<string> = []
      for (const entry of fsSync.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name)
        if (entry.isDirectory()) out.push(...walkTsAndMjs(full))
        else if (/\.(ts|mjs|cjs|js)$/.test(entry.name)) out.push(full)
      }
      return out
    }

    const auditedFiles = [
      ...walkTsAndMjs(path.resolve("src/sandbox")),
      ...walkTsAndMjs(path.resolve("src/standalone")),
      path.resolve("public/desktop-host-bridge.mjs"),
      path.resolve("public/openagents-mcp.mjs"),
      path.resolve("Dockerfile.sandbox")
    ]

    const legacyPkg = ["convex", "browser"].join("/")
    const legacySrv = ["convex", "server"].join("/")
    const legacyHost = ["convex", "openagents", "com"].join(".")

    for (const filePath of auditedFiles) {
      const content = await fs.readFile(filePath, "utf8")
      assert.notInclude(content, legacyPkg, `${filePath} must not reference ${legacyPkg}`)
      assert.notInclude(content, legacySrv, `${filePath} must not reference ${legacySrv}`)
      assert.notInclude(content, legacyHost, `${filePath} must not reference ${legacyHost}`)
    }

    const dockerfile = await fs.readFile(path.resolve("Dockerfile.sandbox"), "utf8")
    assert.include(dockerfile, "FROM node:24-trixie-slim")
    assert.include(dockerfile, "COPY src/sandbox/ ./src/sandbox/")
    assert.include(dockerfile, "COPY packages/effuse/ ./packages/effuse/")
    assert.include(dockerfile, "ln -s /opt/openagents-bridge/packages/effuse ./node_modules/@openagentsinc/server-core")
    assert.notInclude(dockerfile, "CONVEX_VER")
  })
})
