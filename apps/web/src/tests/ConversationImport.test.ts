import { Layer } from "effect"
import { HttpRouter, HttpServer } from "effect/http"
import { describe, expect, it } from "vitest"
import { makeMcpHttpRoutes } from "../mcp/HttpRoutes.ts"
import { signMcpAccessToken } from "../mcp/OAuthServer.ts"
import { ApiRoutes } from "../server/apiRoutes.ts"
import { Auth, signNativeAccessToken } from "../server/Auth.ts"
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
        record: "session",
        schema_version: "ATIF-v1.8",
        at: "2026-12-03T12:00:00Z",
        session: {
          trajectory_id: sid,
          session_id: sid,
          agent: { name: "antigravity", model_name: model },
          extra: { source_harness: "antigravity", title: "ATIF Importer Audit", cwd: "/work/openagents" }
        }
      }),
      JSON.stringify({
        record: "step",
        step: {
          step_id: 1,
          timestamp: "2026-12-03T12:00:01Z",
          source: "user",
          message: userMsg
        }
      }),
      JSON.stringify({
        record: "step",
        step: {
          step_id: 2,
          timestamp: "2026-12-03T12:00:03Z",
          source: "agent",
          model_name: model,
          reasoning_content: "Checking apps/web/src/server/ConversationImportService.ts",
          message: agentMsg,
          tool_calls: [
            {
              tool_call_id: "call_1",
              function_name: "read",
              arguments: { path: "apps/web/src/server/ConversationImportService.ts" }
            }
          ],
          observation: {
            results: [
              {
                source_call_id: "call_1",
                content: "export const importConversationFromRaw = ..."
              }
            ]
          },
          metrics: { prompt_tokens: 900, completion_tokens: 150, cached_tokens: 300, cost_usd: 0.008 }
        }
      }),
      JSON.stringify({ record: "end", at: "2026-12-03T12:00:05Z", state: "ended" })
    ].join("\n") + "\n"
  )
}

const buildTestHandler = () => {
  const authLayer = Layer.succeed(
    Auth,
    Auth.make({
      mode: "required",
      sessionSecret: SECRET,
      apiTokens: new Map(),
      defaultDevAccount: "acct_dev"
    })
  )
  const traceStore = TraceArchiveStore.makeMemory()
  const baseLayer = Layer.mergeAll(
    authLayer,
    GoalVerifier.layerFromEnv,
    SessionEventStore.layerMemory,
    WorkerBackend.layerFromEnv,
    WorkspaceService.layerFromEnv,
    Layer.succeed(TraceArchiveStore, traceStore),
    DesktopHostHub.layerMemory.pipe(
      Layer.provideMerge(Layer.succeed(SyncTokenService, SyncTokenService.makeEphemeral()))
    )
  )
  const fullLayer = SessionHub.layer.pipe(Layer.provideMerge(baseLayer))
  const router = Layer.mergeAll(ApiRoutes, makeMcpHttpRoutes(), HttpServer.layerServices).pipe(
    Layer.provide(fullLayer)
  )
  const { handler, dispose } = HttpRouter.toWebHandler(router)
  return { handler, dispose, traceStore }
}

const bearerFor = (accountId: string) =>
  `Bearer ${signNativeAccessToken({ accountId, kind: "person", label: accountId }, SECRET)}`

describe("Full ATIF Conversation Importer & Cloud Continuation (#14334)", () => {
  it("imports ATIF-v1.8 into Convex/SessionEventStore, hydrates SessionHub snapshot, and cross-archives trace", async () => {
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
