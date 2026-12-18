import { createHash } from "node:crypto"
import { gzipSync } from "node:zlib"
import { Effect, Layer } from "effect"
import { HttpRouter, HttpServer } from "effect/http"
import { describe, expect, it } from "vitest"
import { makeMcpHttpRoutes } from "../mcp/HttpRoutes.ts"
import { signMcpAccessToken } from "../mcp/OAuthServer.ts"
import { ApiRoutes } from "../server/apiRoutes.ts"
import { Auth, signNativeAccessToken, signSessionToken } from "../server/Auth.ts"
import type { ConvexAdminClientApi } from "../server/ConvexAdminClient.ts"
import {
  ConversationImportUploadStore,
  IMPORT_UPLOAD_TTL_MS,
  MAX_IMPORT_UPLOAD_PART_BYTES,
  MAX_IMPORT_UPLOAD_PARTS
} from "../server/ConversationImportUploadStore.ts"
import { LocalDevKmsAdapter } from "../server/crypto/CloudKmsProvider.ts"
import {
  EncryptionKeyService,
  hasVaultV2BytesPrefix,
  makeEncryptionKeyService
} from "../server/crypto/EncryptionKeyService.ts"
import { isVaultCryptoV2Envelope } from "../server/crypto/VaultCryptoV2.ts"
import { DesktopHostHub } from "../server/DesktopHostHub.ts"
import { GoalVerifier } from "../server/GoalVerifier.ts"
import { WorkerBackend } from "../server/SandboxBridge.ts"
import { SessionEventStore } from "../server/SessionEventStore.ts"
import { SessionHub } from "../server/SessionHub.ts"
import { SyncTokenService } from "../server/SyncTokenService.ts"
import { TraceArchiveStore } from "../server/TraceArchiveStore.ts"
import { WorkspaceService } from "../server/WorkspaceService.ts"

const SECRET = "test-session-secret-0123456789abcdef0123456789abcdef"

const sampleCanonicalAtif = (opts?: {
  readonly sessionId?: string
  readonly userMsg?: string
  readonly agentMsg?: string
  readonly model?: string
}) => {
  const sid = opts?.sessionId ?? "atif-import-sess-001"
  const userMsg = opts?.userMsg ?? "Please audit our ATIF conversation importer"
  const agentMsg =
    opts?.agentMsg ??
    "Audited the ATIF importer: full messages, thinking, and tool calls are preserved for continuation."
  const model = opts?.model ?? "gemini-4-neon"
  return (
    [
      JSON.stringify({
        type: "meta",
        meta: {
          schema_version: "ATIF-v2.0",
          document_type: "trajectories",
          create_time: "2026-12-03T12:00:00Z"
        }
      }),
      JSON.stringify({
        type: "session",
        session_id: sid,
        session: {
          title: "ATIF Importer Audit",
          start_time: "2026-12-03T12:00:00Z",
          end_time: "2026-12-03T12:00:05Z"
        }
      }),
      JSON.stringify({
        type: "trajectory",
        session_id: sid,
        trajectory_id: sid,
        trajectory: {
          title: "ATIF Importer Audit",
          status: "completed",
          start_time: "2026-12-03T12:00:00Z",
          end_time: "2026-12-03T12:00:05Z",
          agent: { name: "antigravity", model: { name: model } },
          environments: [{ name: "host", cwd: "/work/openagents" }],
          extensions: {
            "com.openagents.trace": {
              source_harness: "antigravity",
              title: "ATIF Importer Audit",
              cwd: "/work/openagents"
            }
          }
        }
      }),
      JSON.stringify({
        type: "step",
        session_id: sid,
        trajectory_id: sid,
        step: {
          step_id: 1,
          start_time: "2026-12-03T12:00:01Z",
          source: "user",
          content: [{ type: "text", text: userMsg }]
        }
      }),
      JSON.stringify({
        type: "step",
        session_id: sid,
        trajectory_id: sid,
        step: {
          step_id: 2,
          start_time: "2026-12-03T12:00:03Z",
          source: "agent",
          model: { name: model },
          content: [
            { type: "reasoning", reasoning: { text: "Checking apps/web/src/server/ConversationImportService.ts" } },
            { type: "text", text: agentMsg },
            { type: "action", action_id: "call_1" }
          ],
          actions: [
            {
              action_id: "call_1",
              type: "tool",
              name: "read",
              arguments: { path: "apps/web/src/server/ConversationImportService.ts" },
              output: [{ type: "text", text: "export const importConversationFromRaw = ..." }]
            }
          ],
          metrics: { input_tokens: 900, output_tokens: 150, cache_read_tokens: 300, cost_usd: 0.008 }
        }
      })
    ].join("\n") + "\n"
  )
}

const buildTestHandler = (opts?: {
  readonly nowMs?: (() => number) | undefined
  readonly withEncryption?: boolean | undefined
}) => {
  const authLayer = Layer.succeed(
    Auth,
    Auth.make({
      mode: "required",
      sessionSecret: SECRET,
      apiTokens: new Map(),
      defaultDevAccount: "acct_dev"
    })
  )
  const encryptionService = opts?.withEncryption
    ? makeEncryptionKeyService({
        kmsProvider: new LocalDevKmsAdapter({ seed: "chunked-import-test-seed" }),
        defaultKeyResource:
          "projects/example-project/locations/us-central1/keyRings/oa-ring/cryptoKeys/oa-kek"
      })
    : null
  const traceStore = TraceArchiveStore.makeMemory({ encryptionService })
  const importUploadStore = ConversationImportUploadStore.makeMemory({
    encryptionService,
    nowMs: opts?.nowMs
  })
  const baseLayer = Layer.mergeAll(
    authLayer,
    GoalVerifier.layerFromEnv,
    SessionEventStore.layerMemory,
    WorkerBackend.layerFromEnv,
    WorkspaceService.layerFromEnv,
    Layer.succeed(TraceArchiveStore, traceStore),
    Layer.succeed(ConversationImportUploadStore, importUploadStore),
    ...(encryptionService ? [Layer.succeed(EncryptionKeyService, encryptionService)] : []),
    DesktopHostHub.layerMemory.pipe(
      Layer.provideMerge(Layer.succeed(SyncTokenService, SyncTokenService.makeEphemeral()))
    )
  )
  const fullLayer = SessionHub.layer.pipe(Layer.provideMerge(baseLayer))
  const router = Layer.mergeAll(ApiRoutes, makeMcpHttpRoutes(), HttpServer.layerServices).pipe(
    Layer.provide(fullLayer)
  )
  const { handler, dispose } = HttpRouter.toWebHandler(router)
  return { handler, dispose, traceStore, importUploadStore, encryptionService }
}

const bearerFor = (accountId: string) =>
  `Bearer ${signNativeAccessToken({ accountId, kind: "person", label: accountId }, SECRET)}`

describe("Full ATIF Conversation Importer & Cloud Continuation (#14334)", () => {
  it("imports ATIF-v2.0 into Convex/SessionEventStore, hydrates SessionHub snapshot, and cross-archives trace", async () => {
    const { handler, dispose } = buildTestHandler()
    try {
      const auth = bearerFor("acct_alice")
      const atif = sampleCanonicalAtif()

      const res = await handler(
        new Request("http://localhost/api/v1/conversations/import", {
          method: "POST",
          headers: {
            authorization: auth,
            "content-type": "application/json"
          },
          body: JSON.stringify({
            content: atif,
            title: "Imported Antigravity Thread",
            archiveTrace: true
          })
        })
      )
      expect(res.status).toBe(201)
      const body = (await res.json()) as {
        ok: boolean
        conversation: { id: string; title: string; lastEventId: number; sourceDevice: string }
        importedTurns: number
        importedMessages: number
        importedEvents: number
        detectedFormat: string
        source: string
        traceId?: string
      }
      expect(body.ok).toBe(true)
      expect(body.detectedFormat).toBe("atif_jsonl")
      expect(body.source).toBe("antigravity")
      expect(body.importedTurns).toBe(1)
      expect(body.importedMessages).toBe(2)
      expect(body.importedEvents).toBeGreaterThanOrEqual(6)
      expect(body.conversation.title).toBe("Imported Antigravity Thread")
      expect(body.conversation.sourceDevice).toBe("import:antigravity")
      expect(body.conversation.lastEventId).toBe(body.importedEvents)
      expect(body.traceId).toBeTruthy()

      // Verify conversation appears in GET /api/v1/conversations sidebar list
      const listRes = await handler(
        new Request("http://localhost/api/v1/conversations", {
          headers: { authorization: auth }
        })
      )
      expect(listRes.status).toBe(200)
      const listBody = (await listRes.json()) as { conversations: Array<{ id: string; title: string }> }
      expect(listBody.conversations.some((c) => c.id === body.conversation.id)).toBe(true)

      // Verify GET /api/v1/conversations/:id hydrates the full folded snapshot ready for cloud continuation
      const convRes = await handler(
        new Request(`http://localhost/api/v1/conversations/${body.conversation.id}`, {
          headers: { authorization: auth }
        })
      )
      expect(convRes.status).toBe(200)
      const convBody = (await convRes.json()) as {
        conversation: { id: string; title: string; lastEventId: number }
        events: Array<{ kind: string; text: string }>
        snapshot: {
          sessionId: string
          status: string
          messages: Array<{
            role: string
            text: string
            thinking: string
            streaming: boolean
            tools: Array<{ path: string; output: string }>
          }>
        }
      }
      expect(convBody.events.length).toBe(body.importedEvents)
      const snap = convBody.snapshot
      expect(snap.sessionId).toBe(body.conversation.id)
      expect(snap.status).toBe("ready")
      expect(snap.messages.length).toBe(2)
      expect(snap.messages[0]!.role).toBe("user")
      expect(snap.messages[0]!.text).toContain("audit our ATIF conversation importer")
      expect(snap.messages[1]!.role).toBe("assistant")
      expect(snap.messages[1]!.streaming).toBe(false)
      expect(snap.messages[1]!.thinking).toContain("ConversationImportService")
      expect(snap.messages[1]!.tools.length).toBe(1)
      expect(snap.messages[1]!.tools[0]!.path).toBe("apps/web/src/server/ConversationImportService.ts")

      // Verify account isolation: Bob cannot read Alice's imported conversation
      const bobRes = await handler(
        new Request(`http://localhost/api/v1/conversations/${body.conversation.id}`, {
          headers: { authorization: bearerFor("acct_bob") }
        })
      )
      expect(bobRes.status).toBe(404)
    } finally {
      await dispose()
    }
  })

  it("promotes an archived ATIF trace via POST /api/v1/traces/:id/import and enforces secret gate", async () => {
    const { handler, dispose } = buildTestHandler()
    try {
      const aliceAuth = bearerFor("acct_alice")
      const bobAuth = bearerFor("acct_bob")

      // 1. Upload an ATIF trace to /api/v1/traces
      const upRes = await handler(
        new Request("http://localhost/api/v1/traces", {
          method: "POST",
          headers: {
            authorization: aliceAuth,
            "content-type": "application/x-ndjson"
          },
          body: sampleCanonicalAtif({ sessionId: "promote-trace-001" })
        })
      )
      expect(upRes.status).toBe(201)
      const upBody = (await upRes.json()) as { trace: { id: string } }
      const traceId = upBody.trace.id

      // 2. Bob cannot promote Alice's trace
      const bobPromote = await handler(
        new Request(`http://localhost/api/v1/traces/${traceId}/import`, {
          method: "POST",
          headers: { authorization: bobAuth, "content-type": "application/json" },
          body: JSON.stringify({})
        })
      )
      expect(bobPromote.status).toBe(404)

      // 3. Alice promotes her trace into a live continuable conversation
      const alicePromote = await handler(
        new Request(`http://localhost/api/v1/traces/${traceId}/import`, {
          method: "POST",
          headers: { authorization: aliceAuth, "content-type": "application/json" },
          body: JSON.stringify({ title: "Continued From Trace" })
        })
      )
      expect(alicePromote.status).toBe(201)
      const promoted = (await alicePromote.json()) as {
        ok: boolean
        traceId: string
        conversation: { id: string; title: string }
        importedMessages: number
      }
      expect(promoted.ok).toBe(true)
      expect(promoted.traceId).toBe(traceId)
      expect(promoted.conversation.title).toBe("Continued From Trace")
      expect(promoted.importedMessages).toBe(2)

      // 4. Unredacted secret with redact=false fails closed with 422
      const leaky = sampleCanonicalAtif({
        userMsg: "Use token sk-proj-ABCDEFGHIJKLMNOPQRSTUVWXYZ1234567890abcd"
      })
      const blocked = await handler(
        new Request("http://localhost/api/v1/conversations/import", {
          method: "POST",
          headers: { authorization: aliceAuth, "content-type": "application/json" },
          body: JSON.stringify({ content: leaky, redact: false })
        })
      )
      expect(blocked.status).toBe(422)
      const blockedBody = (await blocked.json()) as { code: string }
      expect(blockedBody.code).toBe("secret_detected")
    } finally {
      await dispose()
    }
  })

  it("imports native Claude Code JSONL via MCP import_trace_conversation tool", async () => {
    const { handler, dispose } = buildTestHandler()
    try {
      const token = signMcpAccessToken(
        {
          accountId: "acct_mcp",
          aud: "http://localhost/mcp",
          scopes: ["mcp:read", "mcp:write"]
        },
        SECRET
      )
      const claudeJsonl = [
        JSON.stringify({
          type: "user",
          sessionId: "mcp_cc_1",
          timestamp: "2026-12-03T13:00:00Z",
          message: { role: "user", content: "Summarize the importer spec" }
        }),
        JSON.stringify({
          type: "assistant",
          sessionId: "mcp_cc_1",
          timestamp: "2026-12-03T13:00:02Z",
          message: { role: "assistant", model: "claude-sonnet-4-6", content: "Here is the summary." }
        })
      ].join("\n")

      const rpcRes = await handler(
        new Request("http://localhost/mcp", {
          method: "POST",
          headers: {
            host: "localhost",
            authorization: `Bearer ${token}`,
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
            "mcp-protocol-version": "2026-07-28",
            "mcp-method": "tools/call",
            "mcp-name": "import_trace_conversation"
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: {
              name: "import_trace_conversation",
              arguments: {
                content: claudeJsonl,
                title: "MCP Imported Claude Chat"
              },
              _meta: {
                "io.modelcontextprotocol/protocolVersion": "2026-07-28",
                "io.modelcontextprotocol/clientCapabilities": {}
              }
            }
          })
        })
      )
      expect(rpcRes.status).toBe(200)
      const rpcText = await rpcRes.text()
      expect(rpcText).toContain("MCP Imported Claude Chat")
      expect(rpcText).toContain("conversation_id")
    } finally {
      await dispose()
    }
  })
})

const buildLargeSyntheticClaudeJsonl = (opts: {
  readonly turns: number
  readonly targetMinBytes: number
}): { readonly raw: string; readonly expectedMessages: number } => {
  const lines: Array<string> = []
  const pad = "Chunked transcript payload verification line. ".repeat(140) // ~6.4 KB
  const noisePad = "Repeated api-request-blob noise payload. ".repeat(180) // ~7.4 KB
  const baseMs = 1_765_000_000_000

  let i = 0
  let byteCount = 0
  while (i < opts.turns || byteCount < opts.targetMinBytes) {
    const userMsg = {
      role: "user",
      content: `Turn ${i}: inspect module_${i}.ts\n${pad}`
    }
    const uLine = JSON.stringify({
      type: "user",
      uuid: `u_${i}`,
      sessionId: "cc_large_session_001",
      cwd: "/work/openagents",
      timestamp: new Date(baseMs + i * 3_000).toISOString(),
      message: userMsg
    })
    const aLine = JSON.stringify({
      type: "assistant",
      uuid: `a_${i}`,
      sessionId: "cc_large_session_001",
      cwd: "/work/openagents",
      timestamp: new Date(baseMs + i * 3_000 + 1_000).toISOString(),
      message: {
        role: "assistant",
        model: "claude-opus-4-6",
        content: [
          { type: "tool_use", id: `call_${i}`, name: "Read", input: { file_path: `src/module_${i}.ts` } },
          { type: "text", text: `Inspected module_${i}.ts for turn ${i}.` }
        ]
      }
    })
    const trLine = JSON.stringify({
      type: "user",
      uuid: `tr_${i}`,
      sessionId: "cc_large_session_001",
      cwd: "/work/openagents",
      timestamp: new Date(baseMs + i * 3_000 + 1_500).toISOString(),
      message: {
        role: "user",
        content: [
          {
            type: "tool_result",
            tool_use_id: `call_${i}`,
            content: `export const mod${i} = "${pad}"`
          }
        ]
      }
    })
    const blobNoiseLine = JSON.stringify({
      type: "api-request-blob",
      uuid: `blob_${i}`,
      sessionId: "cc_large_session_001",
      timestamp: new Date(baseMs + i * 3_000 + 2_000).toISOString(),
      message: { role: "user", content: `NOISE_${i}: ${noisePad}` }
    })

    lines.push(uLine, aLine, trLine, blobNoiseLine)
    byteCount +=
      uLine.length + aLine.length + trLine.length + blobNoiseLine.length + 4
    i += 1
  }

  return {
    raw: `${lines.join("\n")}\n`,
    expectedMessages: i * 2
  }
}

const splitIntoParts = (text: string, partCount: number): ReadonlyArray<string> => {
  const chunkLen = Math.ceil(text.length / partCount)
  const parts: Array<string> = []
  for (let i = 0; i < partCount; i += 1) {
    parts.push(text.slice(i * chunkLen, (i + 1) * chunkLen))
  }
  return parts
}

describe("Multi-part (chunked) conversation import", () => {
  it("round-trips a >10 MB Claude Code JSONL (user, assistant, tool_result + api-request-blob noise) compressed & split into 5 out-of-order parts, encrypted at rest, with matching dry-run counts", async () => {
    const { handler, dispose, importUploadStore } = buildTestHandler({ withEncryption: true })
    try {
      const { raw, expectedMessages } = buildLargeSyntheticClaudeJsonl({
        turns: 25,
        targetMinBytes: 10_500_000
      })
      expect(Buffer.byteLength(raw, "utf8")).toBeGreaterThan(10 * 1024 * 1024)

      const encoded = gzipSync(Buffer.from(raw, "utf8")).toString("base64")
      const fullSha256 = createHash("sha256").update(encoded, "utf8").digest("hex")
      const parts = splitIntoParts(encoded, 5)
      expect(parts.length).toBe(5)
      expect(parts.join("")).toBe(encoded)

      const mcpWriteToken = signMcpAccessToken(
        {
          accountId: "acct_alice",
          aud: "http://localhost/api/v1",
          scopes: ["mcp:read", "mcp:write"]
        },
        SECRET
      )
      const aliceAuth = `Bearer ${mcpWriteToken}`

      // 1. Dry run via chunked upload (out-of-order upload: 3, 1, 4, 0, 2)
      const dryStartRes = await handler(
        new Request("http://localhost/api/v1/conversations/import/uploads", {
          method: "POST",
          headers: { authorization: aliceAuth, "content-type": "application/json" },
          body: JSON.stringify({
            title: "Large Claude Session Dry Run",
            format: "claude_jsonl",
            contentEncoding: "gzip+base64",
            redact: true
          })
        })
      )
      expect(dryStartRes.status).toBe(201)
      const dryStart = (await dryStartRes.json()) as {
        ok: boolean
        uploadId: string
        maxPartBytes: number
        expiresAtMs: number
      }
      expect(dryStart.ok).toBe(true)
      expect(dryStart.uploadId).toMatch(/^iupl_/)
      expect(dryStart.maxPartBytes).toBe(MAX_IMPORT_UPLOAD_PART_BYTES)
      expect(dryStart.expiresAtMs).toBeGreaterThan(Date.now())

      for (const idx of [3, 1, 4, 0, 2]) {
        const putRes = await handler(
          new Request(
            `http://localhost/api/v1/conversations/import/uploads/${dryStart.uploadId}/parts/${idx}`,
            {
              method: "PUT",
              headers: {
                authorization: aliceAuth,
                "content-type": "application/octet-stream"
              },
              body: parts[idx]!
            }
          )
        )
        expect(putRes.status).toBe(200)
        const putBody = (await putRes.json()) as {
          ok: boolean
          index: number
          byteLength: number
          sha256: string
        }
        expect(putBody.ok).toBe(true)
        expect(putBody.index).toBe(idx)
        expect(putBody.byteLength).toBe(Buffer.byteLength(parts[idx]!, "utf8"))
        expect(putBody.sha256).toBe(createHash("sha256").update(parts[idx]!, "utf8").digest("hex"))
      }

      // Inspect stored upload before completion: metadata & every part must be oa_v2: encrypted!
      const rawStored = await Effect.runPromise(
        importUploadStore.getRawStoredUploadForInspection!("acct_alice", dryStart.uploadId)
      )
      expect(rawStored).not.toBeNull()
      expect(rawStored!.metadataEncrypted).toBe(true)
      expect(isVaultCryptoV2Envelope(rawStored!.storedMetadata)).toBe(true)
      expect(rawStored!.storedMetadata).not.toContain("Large Claude Session Dry Run")
      expect(rawStored!.parts.length).toBe(5)
      for (const p of rawStored!.parts) {
        expect(p.encrypted).toBe(true)
        expect(hasVaultV2BytesPrefix(p.storedBytes)).toBe(true)
        expect(Buffer.from(p.storedBytes).toString("utf8")).not.toContain(parts[p.index]!.slice(0, 32))
      }

      const dryCompleteRes = await handler(
        new Request(
          `http://localhost/api/v1/conversations/import/uploads/${dryStart.uploadId}/complete`,
          {
            method: "POST",
            headers: { authorization: aliceAuth, "content-type": "application/json" },
            body: JSON.stringify({ partCount: 5, sha256: fullSha256, dryRun: true })
          }
        )
      )
      expect(dryCompleteRes.status).toBe(200)
      const dryBody = (await dryCompleteRes.json()) as {
        ok: boolean
        dryRun: boolean
        preview: {
          importedMessages: number
          importedTurns: number
          importedEvents: number
          detectedFormat: string
          source: string
        }
      }
      expect(dryBody.ok).toBe(true)
      expect(dryBody.dryRun).toBe(true)
      expect(dryBody.preview.detectedFormat).toBe("claude_jsonl")
      expect(dryBody.preview.source).toBe("claude")
      expect(dryBody.preview.importedMessages).toBe(expectedMessages)

      // Parts must be deleted after completion
      const afterDry = await Effect.runPromise(
        importUploadStore.getRawStoredUploadForInspection!("acct_alice", dryStart.uploadId)
      )
      expect(afterDry).toBeNull()

      // 2. Live import using web session cookie & metadata passed at completion
      const sessionCookie = `oa_session=${signSessionToken(
        { accountId: "acct_alice", kind: "person", label: "Alice", sessionId: "ses_web_alice" },
        SECRET
      )}`
      const liveStartRes = await handler(
        new Request("http://localhost/api/v1/conversations/import/uploads", {
          method: "POST",
          headers: { cookie: sessionCookie, "content-type": "application/json" },
          body: JSON.stringify({})
        })
      )
      expect(liveStartRes.status).toBe(201)
      const { uploadId } = (await liveStartRes.json()) as { uploadId: string }

      for (const idx of [4, 2, 0, 3, 1]) {
        const putRes = await handler(
          new Request(
            `http://localhost/api/v1/conversations/import/uploads/${uploadId}/parts/${idx}`,
            {
              method: "PUT",
              headers: { cookie: sessionCookie, "content-type": "application/octet-stream" },
              body: parts[idx]!
            }
          )
        )
        expect(putRes.status).toBe(200)
      }

      const liveCompleteRes = await handler(
        new Request(`http://localhost/api/v1/conversations/import/uploads/${uploadId}/complete`, {
          method: "POST",
          headers: { cookie: sessionCookie, "content-type": "application/json" },
          body: JSON.stringify({
            partCount: 5,
            sha256: fullSha256,
            title: "Large Claude Session Live",
            format: "claude_jsonl",
            contentEncoding: "gzip+base64",
            redact: true
          })
        })
      )
      expect(liveCompleteRes.status).toBe(201)
      const liveBody = (await liveCompleteRes.json()) as {
        ok: boolean
        conversation: { id: string; title: string }
        importedMessages: number
        importedTurns: number
        importedEvents: number
        detectedFormat: string
      }
      expect(liveBody.ok).toBe(true)
      expect(liveBody.detectedFormat).toBe("claude_jsonl")
      expect(liveBody.conversation.title).toBe("Large Claude Session Live")
      expect(liveBody.importedMessages).toBe(expectedMessages)
      expect(liveBody.importedMessages).toBe(dryBody.preview.importedMessages)
      expect(liveBody.importedTurns).toBe(dryBody.preview.importedTurns)
      expect(liveBody.importedEvents).toBe(dryBody.preview.importedEvents)

      // Exactly one conversation created in Alice's list
      const listRes = await handler(
        new Request("http://localhost/api/v1/conversations", {
          headers: { authorization: aliceAuth }
        })
      )
      expect(listRes.status).toBe(200)
      const listBody = (await listRes.json()) as { conversations: Array<{ id: string }> }
      expect(listBody.conversations.length).toBe(1)
      expect(listBody.conversations[0]!.id).toBe(liveBody.conversation.id)

      // Upload parts are deleted after completion
      const afterLive = await Effect.runPromise(
        importUploadStore.getRawStoredUploadForInspection!("acct_alice", uploadId)
      )
      expect(afterLive).toBeNull()
    } finally {
      await dispose()
    }
  }, 30_000)

  it("replaces a part idempotently on retry, returns 409 on missing part, 404 on unknown/expired/foreign upload, and enforces limits & scopes", async () => {
    let now = 1_765_100_000_000
    const { handler, dispose } = buildTestHandler({ nowMs: () => now, withEncryption: true })
    try {
      const aliceAuth = bearerFor("acct_alice")
      const bobAuth = bearerFor("acct_bob")
      const atif = sampleCanonicalAtif({ sessionId: "chunked-retry-001" })
      const encoded = gzipSync(Buffer.from(atif, "utf8")).toString("base64")
      const parts = splitIntoParts(encoded, 4)

      // Start upload as Alice
      const startRes = await handler(
        new Request("http://localhost/api/v1/conversations/import/uploads", {
          method: "POST",
          headers: { authorization: aliceAuth, "content-type": "application/json" },
          body: JSON.stringify({ contentEncoding: "gzip+base64", title: "Retry & Missing Test" })
        })
      )
      expect(startRes.status).toBe(201)
      const { uploadId } = (await startRes.json()) as { uploadId: string }

      // Bob cannot upload a part to, complete, or abort Alice's upload (404)
      const bobPut = await handler(
        new Request(`http://localhost/api/v1/conversations/import/uploads/${uploadId}/parts/0`, {
          method: "PUT",
          headers: { authorization: bobAuth },
          body: parts[0]!
        })
      )
      expect(bobPut.status).toBe(404)

      const bobComplete = await handler(
        new Request(`http://localhost/api/v1/conversations/import/uploads/${uploadId}/complete`, {
          method: "POST",
          headers: { authorization: bobAuth, "content-type": "application/json" },
          body: JSON.stringify({ partCount: 1 })
        })
      )
      expect(bobComplete.status).toBe(404)

      const bobDelete = await handler(
        new Request(`http://localhost/api/v1/conversations/import/uploads/${uploadId}`, {
          method: "DELETE",
          headers: { authorization: bobAuth }
        })
      )
      expect(bobDelete.status).toBe(404)

      // Unknown uploadId returns 404
      const unknownPut = await handler(
        new Request("http://localhost/api/v1/conversations/import/uploads/iupl_does_not_exist/parts/0", {
          method: "PUT",
          headers: { authorization: aliceAuth },
          body: parts[0]!
        })
      )
      expect(unknownPut.status).toBe(404)

      const unknownComplete = await handler(
        new Request("http://localhost/api/v1/conversations/import/uploads/iupl_does_not_exist/complete", {
          method: "POST",
          headers: { authorization: aliceAuth, "content-type": "application/json" },
          body: JSON.stringify({ partCount: 1 })
        })
      )
      expect(unknownComplete.status).toBe(404)

      // Upload parts 0, 2, 3 (skipping part 1) + upload corrupted part 2 then replace it idempotently
      for (const idx of [0, 3]) {
        const res = await handler(
          new Request(`http://localhost/api/v1/conversations/import/uploads/${uploadId}/parts/${idx}`, {
            method: "PUT",
            headers: { authorization: aliceAuth },
            body: parts[idx]!
          })
        )
        expect(res.status).toBe(200)
      }
      const badPart2 = await handler(
        new Request(`http://localhost/api/v1/conversations/import/uploads/${uploadId}/parts/2`, {
          method: "PUT",
          headers: { authorization: aliceAuth },
          body: "CORRUPTED_PLACEHOLDER_BYTES"
        })
      )
      expect(badPart2.status).toBe(200)
      const goodPart2 = await handler(
        new Request(`http://localhost/api/v1/conversations/import/uploads/${uploadId}/parts/2`, {
          method: "PUT",
          headers: { authorization: aliceAuth },
          body: parts[2]!
        })
      )
      expect(goodPart2.status).toBe(200)
      const goodPart2Body = (await goodPart2.json()) as { sha256: string; byteLength: number }
      expect(goodPart2Body.sha256).toBe(createHash("sha256").update(parts[2]!, "utf8").digest("hex"))

      // Missing part 1 at completion returns 409 Conflict (and keeps parts intact for retry!)
      const missingRes = await handler(
        new Request(`http://localhost/api/v1/conversations/import/uploads/${uploadId}/complete`, {
          method: "POST",
          headers: { authorization: aliceAuth, "content-type": "application/json" },
          body: JSON.stringify({ partCount: 4 })
        })
      )
      expect(missingRes.status).toBe(409)
      const missingBody = (await missingRes.json()) as { code: string; error: string }
      expect(missingBody.code).toBe("missing_part")
      expect(missingBody.error).toContain("1")

      // Upload missing part 1 and complete successfully (proving replaced part 2 & preserved parts worked)
      const part1Res = await handler(
        new Request(`http://localhost/api/v1/conversations/import/uploads/${uploadId}/parts/1`, {
          method: "PUT",
          headers: { authorization: aliceAuth },
          body: parts[1]!
        })
      )
      expect(part1Res.status).toBe(200)

      const okComplete = await handler(
        new Request(`http://localhost/api/v1/conversations/import/uploads/${uploadId}/complete`, {
          method: "POST",
          headers: { authorization: aliceAuth, "content-type": "application/json" },
          body: JSON.stringify({ partCount: 4 })
        })
      )
      expect(okComplete.status).toBe(201)
      const okBody = (await okComplete.json()) as { importedMessages: number; conversation: { title: string } }
      expect(okBody.importedMessages).toBe(2)
      expect(okBody.conversation.title).toBe("Retry & Missing Test")

      // Limits: oversized part (>3.5 MB -> 413), out-of-range part index (>=32 -> 400), partCount >32 -> 400
      const limitStartRes = await handler(
        new Request("http://localhost/api/v1/conversations/import/uploads", {
          method: "POST",
          headers: { authorization: aliceAuth, "content-type": "application/json" },
          body: JSON.stringify({})
        })
      )
      const { uploadId: limitUploadId } = (await limitStartRes.json()) as { uploadId: string }

      const oversizedPart = await handler(
        new Request(
          `http://localhost/api/v1/conversations/import/uploads/${limitUploadId}/parts/0`,
          {
            method: "PUT",
            headers: { authorization: aliceAuth },
            body: new Uint8Array(MAX_IMPORT_UPLOAD_PART_BYTES + 1)
          }
        )
      )
      expect(oversizedPart.status).toBe(413)

      const badIndex = await handler(
        new Request(
          `http://localhost/api/v1/conversations/import/uploads/${limitUploadId}/parts/${MAX_IMPORT_UPLOAD_PARTS}`,
          {
            method: "PUT",
            headers: { authorization: aliceAuth },
            body: "abc"
          }
        )
      )
      expect(badIndex.status).toBe(400)

      const badPartCount = await handler(
        new Request(
          `http://localhost/api/v1/conversations/import/uploads/${limitUploadId}/complete`,
          {
            method: "POST",
            headers: { authorization: aliceAuth, "content-type": "application/json" },
            body: JSON.stringify({ partCount: MAX_IMPORT_UPLOAD_PARTS + 1 })
          }
        )
      )
      expect(badPartCount.status).toBe(400)

      // Abort deletes upload and subsequent PUT returns 404
      const abortRes = await handler(
        new Request(`http://localhost/api/v1/conversations/import/uploads/${limitUploadId}`, {
          method: "DELETE",
          headers: { authorization: aliceAuth }
        })
      )
      expect(abortRes.status).toBe(200)
      const afterAbortPut = await handler(
        new Request(
          `http://localhost/api/v1/conversations/import/uploads/${limitUploadId}/parts/0`,
          {
            method: "PUT",
            headers: { authorization: aliceAuth },
            body: "abc"
          }
        )
      )
      expect(afterAbortPut.status).toBe(404)

      // Expired upload (after 1 hour) returns 404 on PUT and complete
      const expStartRes = await handler(
        new Request("http://localhost/api/v1/conversations/import/uploads", {
          method: "POST",
          headers: { authorization: aliceAuth, "content-type": "application/json" },
          body: JSON.stringify({})
        })
      )
      const { uploadId: expUploadId } = (await expStartRes.json()) as { uploadId: string }
      now += IMPORT_UPLOAD_TTL_MS + 1_000

      const expPut = await handler(
        new Request(`http://localhost/api/v1/conversations/import/uploads/${expUploadId}/parts/0`, {
          method: "PUT",
          headers: { authorization: aliceAuth },
          body: "late"
        })
      )
      expect(expPut.status).toBe(404)

      const expComplete = await handler(
        new Request(`http://localhost/api/v1/conversations/import/uploads/${expUploadId}/complete`, {
          method: "POST",
          headers: { authorization: aliceAuth, "content-type": "application/json" },
          body: JSON.stringify({ partCount: 1 })
        })
      )
      expect(expComplete.status).toBe(404)

      // oa_mcp1.* token with only mcp:read is rejected with 403
      const readOnlyToken = signMcpAccessToken(
        { accountId: "acct_alice", aud: "http://localhost/api/v1", scopes: ["mcp:read"] },
        SECRET
      )
      const forbiddenStart = await handler(
        new Request("http://localhost/api/v1/conversations/import/uploads", {
          method: "POST",
          headers: { authorization: `Bearer ${readOnlyToken}`, "content-type": "application/json" },
          body: JSON.stringify({})
        })
      )
      expect(forbiddenStart.status).toBe(403)
    } finally {
      await dispose()
    }
  })

  it("persists encrypted oa_v2: parts across independent serverless Convex store instances with zero in-memory state", async () => {
    const encryptionService = makeEncryptionKeyService({
      kmsProvider: new LocalDevKmsAdapter({ seed: "serverless-convex-chunked-seed" }),
      defaultKeyResource:
        "projects/example-project/locations/us-central1/keyRings/oa-ring/cryptoKeys/oa-kek"
    })
    const uploadRows = new Map<string, Record<string, unknown>>()
    const chunkRows = new Map<string, Record<string, unknown>>()
    const blobs = new Map<string, Uint8Array>()
    let blobSeq = 0

    const mockConvex: ConvexAdminClientApi = {
      url: "https://mock.convex.local",
      query: <T>(pathName: string, args?: Record<string, unknown>) => {
        if (pathName === "traces:getChunkUploadInternal") {
          const acct = String(args?.["accountId"] ?? "")
          const uid = String(args?.["uploadId"] ?? "")
          const upload = uploadRows.get(`${acct}\0${uid}`)
          if (!upload) return Effect.succeed(null as unknown as T)
          const chunks = [...chunkRows.values()].filter(
            (c) => c["accountId"] === acct && c["uploadId"] === uid
          )
          return Effect.succeed({ upload, chunks } as unknown as T)
        }
        if (pathName === "traces:getTraceBlobUrlInternal") {
          const sid = String(args?.["storageId"] ?? "")
          return Effect.succeed((blobs.has(sid) ? `https://blob.mock/${sid}` : null) as unknown as T)
        }
        return Effect.succeed(null as unknown as T)
      },
      mutation: <T>(pathName: string, args?: Record<string, unknown>) => {
        if (pathName === "traces:startChunkUploadInternal") {
          const acct = String(args?.["accountId"] ?? "")
          const uid = String(args?.["uploadId"] ?? "")
          const now = Number(args?.["nowMs"] ?? Date.now())
          const doc = {
            ...args,
            createdMs: now,
            expiresMs: now + IMPORT_UPLOAD_TTL_MS
          }
          uploadRows.set(`${acct}\0${uid}`, doc)
          return Effect.succeed(doc as unknown as T)
        }
        if (pathName === "traces:generateTraceUploadUrlInternal") {
          blobSeq += 1
          return Effect.succeed(`https://upload.mock/blob_${blobSeq}` as unknown as T)
        }
        if (pathName === "traces:putUploadChunkInternal") {
          const acct = String(args?.["accountId"] ?? "")
          const uid = String(args?.["uploadId"] ?? "")
          const idx = Number(args?.["chunkIndex"] ?? 0)
          chunkRows.set(`${acct}\0${uid}\0${idx}`, { ...(args ?? {}) })
          return Effect.succeed({ ok: true, chunkIndex: idx } as unknown as T)
        }
        if (pathName === "traces:cleanupChunkUploadInternal") {
          const acct = String(args?.["accountId"] ?? "")
          const uid = String(args?.["uploadId"] ?? "")
          uploadRows.delete(`${acct}\0${uid}`)
          for (const key of [...chunkRows.keys()]) {
            if (key.startsWith(`${acct}\0${uid}\0`)) chunkRows.delete(key)
          }
          return Effect.succeed(null as unknown as T)
        }
        return Effect.succeed(null as unknown as T)
      },
      action: <T>() => Effect.succeed(null as unknown as T),
      watchDesktopExec: () => Effect.succeed(null)
    }

    const mockFetch: typeof fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.startsWith("https://upload.mock/")) {
        const storageId = url.slice("https://upload.mock/".length)
        const body = init?.body as Buffer | Uint8Array
        blobs.set(storageId, Uint8Array.from(body))
        return new Response(JSON.stringify({ storageId }), {
          status: 200,
          headers: { "content-type": "application/json" }
        })
      }
      if (url.startsWith("https://blob.mock/")) {
        const storageId = url.slice("https://blob.mock/".length)
        const data = blobs.get(storageId)
        if (!data) return new Response("not found", { status: 404 })
        return new Response(Buffer.from(data), { status: 200 })
      }
      return new Response("unexpected url", { status: 500 })
    }) as typeof fetch

    const sentinel = "SERVERLESS_PART_PLAINTEXT_SENTINEL_9988"
    const payload = `${sentinel}-part0|${sentinel}-part1`

    // Invocation 1: fresh store instance starts upload
    const store1 = ConversationImportUploadStore.makeConvex(mockConvex, {
      encryptionService,
      fetchImpl: mockFetch
    })
    const started = await Effect.runPromise(
      store1.startUpload("acct_serverless", { title: `Title ${sentinel}`, contentEncoding: "identity" })
    )

    // Invocation 2 & 3: fresh store instances upload parts
    const store2 = ConversationImportUploadStore.makeConvex(mockConvex, {
      encryptionService,
      fetchImpl: mockFetch
    })
    await Effect.runPromise(
      store2.putPart("acct_serverless", started.uploadId, 1, Buffer.from(`|${sentinel}-part1`, "utf8"))
    )
    const store3 = ConversationImportUploadStore.makeConvex(mockConvex, {
      encryptionService,
      fetchImpl: mockFetch
    })
    await Effect.runPromise(
      store3.putPart("acct_serverless", started.uploadId, 0, Buffer.from(`${sentinel}-part0`, "utf8"))
    )

    // Verify stored blobs and metadata in Convex are oa_v2: encrypted and contain zero plaintext
    expect(blobs.size).toBe(2)
    for (const storedBlob of blobs.values()) {
      expect(hasVaultV2BytesPrefix(storedBlob)).toBe(true)
      expect(Buffer.from(storedBlob).toString("utf8")).not.toContain(sentinel)
    }
    const storedUpload = uploadRows.get(`acct_serverless\0${started.uploadId}`)
    expect(isVaultCryptoV2Envelope(String(storedUpload?.["title"] ?? ""))).toBe(true)
    expect(String(storedUpload?.["title"] ?? "")).not.toContain(sentinel)

    // Invocation 4: fresh store instance assembles and cleans up
    const store4 = ConversationImportUploadStore.makeConvex(mockConvex, {
      encryptionService,
      fetchImpl: mockFetch
    })
    const assembled = await Effect.runPromise(
      store4.assembleUpload("acct_serverless", started.uploadId, 2)
    )
    expect(assembled.joinedBytes.toString("utf8")).toBe(payload)
    expect(assembled.metadata.title).toBe(`Title ${sentinel}`)
    await Effect.runPromise(store4.cleanupUpload("acct_serverless", started.uploadId))
    expect(uploadRows.size).toBe(0)
    expect(chunkRows.size).toBe(0)
  })
})
