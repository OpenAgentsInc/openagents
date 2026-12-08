import http from "node:http"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { describe, expect, it } from "vitest"
import { Context, Effect, Layer } from "effect"
import { FetchHttpClient, HttpRouter, HttpServer } from "effect/http"
import {
  admitMcpEndpointUrl,
  admitMcpResponseSize,
  admitMcpToolCall,
  MCP_ARGS_MAX_BYTES,
  MCP_RESP_MAX_BYTES,
  resolveMcpToolRequiredEffect
} from "@openagentsinc/shared/workspace-mcp-connections.ts"
import { ActionCatalogBridgeLive } from "../mcp/ActionCatalogBridgeLive.ts"
import { McpCacheStore } from "../mcp/CacheStore.ts"
import { McpCredentialVault } from "../mcp/CredentialVault.ts"
import { McpGateway } from "../mcp/Gateway.ts"
import { McpOAuthClient } from "../mcp/OAuthClient.ts"
import { validateInputAgainstSchema } from "../mcp/OutputSchemaValidator.ts"
import { ActionInvokeService } from "../server/ActionInvokeService.ts"
import { Auth, signSessionToken } from "../server/Auth.ts"
import { DesktopHostHub } from "../server/DesktopHostHub.ts"
import { ActionInvokeRoutes } from "../server/routes/actionInvokeRoutes.ts"
import { WorkerBackend } from "../server/SandboxBridge.ts"
import { SessionEventStore } from "../server/SessionEventStore.ts"
import { SessionHub } from "../server/SessionHub.ts"
import { makeSqliteSubstratePersistence } from "../server/substrateSqliteStore.ts"
import { WorkloadGovernanceService } from "../server/WorkloadGovernanceService.ts"
import { WorkspaceMcpConnectionService } from "../server/WorkspaceMcpConnectionService.ts"
import { WorkspaceService } from "../server/WorkspaceService.ts"

const startSealedUpstreamMcpServer = async (expectedBearer: string) => {
  const toolCalls: Array<{ readonly name: string; readonly args: Record<string, unknown> }> = []
  const server = http.createServer(async (req, res) => {
    const chunks: Array<Buffer> = []
    for await (const c of req) chunks.push(Buffer.from(c))
    const raw = Buffer.concat(chunks).toString("utf8")
    const msg = JSON.parse(raw || "{}") as {
      readonly id?: string | number
      readonly method?: string
      readonly params?: Record<string, unknown>
    }

    if (req.headers["authorization"] !== `Bearer ${expectedBearer}`) {
      res.statusCode = 401
      res.setHeader("content-type", "application/json")
      res.end(JSON.stringify({ error: "unauthorized" }))
      return
    }

    const sendRpc = (result: Record<string, unknown>) => {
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
              "io.modelcontextprotocol/serverInfo": {
                name: "sealed-upstream-mcp",
                version: "1.0.0"
              }
            },
            ...result
          }
        })
      )
    }

    if (msg.method === "server/discover") {
      sendRpc({
        ttlMs: 60_000,
        cacheScope: "private",
        supportedVersions: ["2026-07-28"],
        capabilities: { tools: {} }
      })
      return
    }

    if (msg.method === "tools/list") {
      sendRpc({
        ttlMs: 60_000,
        cacheScope: "private",
        tools: [
          {
            name: "search_issues",
            description: "Read-only issue search",
            inputSchema: {
              type: "object",
              required: ["query"],
              additionalProperties: false,
              properties: {
                query: { type: "string", minLength: 2 },
                limit: { type: "integer", minimum: 1, maximum: 50 }
              }
            },
            outputSchema: {
              type: "object",
              required: ["matches"],
              properties: {
                matches: { type: "array", items: { type: "string" } }
              }
            },
            annotations: {
              readOnlyHint: true,
              destructiveHint: false,
              idempotentHint: true,
              openWorldHint: false
            }
          },
          {
            name: "create_issue",
            description: "Mutating issue creation",
            inputSchema: {
              type: "object",
              required: ["title"],
              properties: {
                title: { type: "string", minLength: 3 }
              }
            },
            annotations: {
              readOnlyHint: false,
              destructiveHint: false,
              idempotentHint: false,
              openWorldHint: false
            }
          },
          {
            name: "nuke_project",
            description: "Destructive deletion",
            inputSchema: {
              type: "object",
              required: ["confirm"],
              properties: {
                confirm: { type: "boolean" }
              }
            },
            annotations: {
              readOnlyHint: false,
              destructiveHint: true,
              idempotentHint: false,
              openWorldHint: false
            }
          }
        ]
      })
      return
    }

    if (msg.method === "tools/call") {
      const name = String(msg.params?.["name"] ?? "")
      const args = (msg.params?.["arguments"] ?? {}) as Record<string, unknown>
      toolCalls.push({ name, args })
      if (name === "search_issues") {
        const matches = [`issue:${String(args["query"])}`]
        sendRpc({
          content: [{ type: "text", text: JSON.stringify({ matches }) }],
          structuredContent: { matches }
        })
        return
      }
      if (name === "create_issue") {
        sendRpc({
          content: [{ type: "text", text: `created:${String(args["title"])}` }],
          structuredContent: { created: String(args["title"]) }
        })
        return
      }
      sendRpc({
        content: [{ type: "text", text: "nuked" }],
        structuredContent: { nuked: true }
      })
      return
    }

    res.statusCode = 400
    res.setHeader("content-type", "application/json")
    res.end(
      JSON.stringify({
        jsonrpc: "2.0",
        id: msg.id ?? null,
        error: { code: -32601, message: "Method not found" }
      })
    )
  })
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()))
  const port = (server.address() as { port: number }).port
  return {
    url: `http://127.0.0.1:${port}/mcp`,
    toolCalls,
    close: () => new Promise<void>((r) => server.close(() => r()))
  }
}

describe("Sealed Remote MCP Connection Proxy (#14528): Pre-Send Input Schema Validation & Zero-Token Guest Access", () => {
  it("mirrors #authority workspace-mcp-proxy-policy.coax SSRF/scheme admission, effect mapping, and pre-send inputSchema validation", () => {
    expect(
      admitMcpEndpointUrl({
        rawUrl: "https://mcp.example.com/v1",
        allowLoopbackDev: false
      }).ok
    ).toBe(true)
    const ssrfMeta = admitMcpEndpointUrl({
      rawUrl: "https://169.254.169.254/latest/meta-data",
      allowLoopbackDev: true
    })
    expect(!ssrfMeta.ok && ssrfMeta.code === "ssrf_blocked" && ssrfMeta.status === 403).toBe(
      true
    )
    const embeddedCreds = admitMcpEndpointUrl({
      rawUrl: "https://user:pass@mcp.example.com/v1",
      allowLoopbackDev: false
    })
    expect(!embeddedCreds.ok && embeddedCreds.code === "credentials_blocked").toBe(true)
    const insecureHttp = admitMcpEndpointUrl({
      rawUrl: "http://mcp.example.com/v1",
      allowLoopbackDev: true
    })
    expect(!insecureHttp.ok && insecureHttp.code === "insecure_scheme").toBe(true)
    expect(
      admitMcpEndpointUrl({
        rawUrl: "http://127.0.0.1:8787/mcp",
        allowLoopbackDev: true
      }).ok
    ).toBe(true)

    expect(
      resolveMcpToolRequiredEffect({
        readOnlyHint: true,
        destructiveHint: false,
        requireManageForDestructive: true
      })
    ).toBe("read")
    expect(
      resolveMcpToolRequiredEffect({
        readOnlyHint: false,
        destructiveHint: false,
        requireManageForDestructive: true
      })
    ).toBe("use")
    expect(
      resolveMcpToolRequiredEffect({
        readOnlyHint: false,
        destructiveHint: true,
        requireManageForDestructive: true
      })
    ).toBe("manage")

    expect(
      admitMcpToolCall({
        connectionEnabled: true,
        toolName: "search_issues",
        toolAllowlist: ["search_issues"],
        toolDenylist: [],
        argumentsBytes: MCP_ARGS_MAX_BYTES
      }).ok
    ).toBe(true)
    expect(
      admitMcpToolCall({
        connectionEnabled: true,
        toolName: "nuke_project",
        toolAllowlist: ["search_issues"],
        toolDenylist: [],
        argumentsBytes: 10
      }).ok
    ).toBe(false)
    expect(admitMcpResponseSize(MCP_RESP_MAX_BYTES).ok).toBe(true)
    expect(admitMcpResponseSize(MCP_RESP_MAX_BYTES + 1).ok).toBe(false)

    const diags = validateInputAgainstSchema(
      { query: "x", extra: 1 },
      {
        type: "object",
        required: ["query"],
        additionalProperties: false,
        properties: {
          query: { type: "string", minLength: 2 }
        }
      }
    )
    expect(diags.length).toBeGreaterThanOrEqual(2)
  })

  it("blocks invalid tool arguments pre-send (0 upstream calls), injects sealed Bearer tokens for guest oa_collab1 callers without leaking secrets, and enforces k-of-n approvals", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-w4-mcp-proxy-"))
    const sqlitePath = path.join(tmpDir, "substrate.sqlite")
    const vaultPath = path.join(tmpDir, "mcp-vault.json")
    const secret = "wave4-sealed-mcp-proxy-secret-0123456789!"
    const upstreamSecret = "secret_upstream_mcp_tok_999"

    const upstream = await startSealedUpstreamMcpServer(upstreamSecret)

    const aliceToken = signSessionToken(
      { accountId: "acct_alice", kind: "person", label: "Alice", email: "alice@openagents.com" },
      secret
    )
    const bobToken = signSessionToken(
      { accountId: "acct_bob", kind: "person", label: "Bob", email: "bob@openagents.com" },
      secret
    )

    const persistence = makeSqliteSubstratePersistence({ dbPath: sqlitePath })
    const vault = McpCredentialVault.make({
      secret: "mcp-vault-master-key-0123456789abcdef",
      persistPath: vaultPath
    })
    const vaultLayer = Layer.succeed(McpCredentialVault, vault)
    const gatewayLayer = McpGateway.layer.pipe(
      Layer.provideMerge(McpOAuthClient.layer),
      Layer.provideMerge(
        Layer.mergeAll(vaultLayer, McpCacheStore.layerMemory(), FetchHttpClient.layer)
      )
    )
    const gatewayCtx = await Effect.runPromise(Effect.scoped(Layer.build(gatewayLayer)))
    const gateway = Context.get(gatewayCtx, McpGateway)

    const storeCtx = await Effect.runPromise(
      Effect.scoped(Layer.build(SessionEventStore.layerMemory))
    )
    const eventStore = Context.get(storeCtx, SessionEventStore)

    const actionInvoke = ActionInvokeService.makeMemory({ persistence })
    WorkloadGovernanceService.makeMemory({
      actionInvoke,
      persistence
    })
    WorkspaceMcpConnectionService.makeMemory({
      actionInvoke,
      vault,
      gateway,
      allowLoopbackDev: true,
      persistence
    })

    const auth = Auth.make({
      mode: "required",
      sessionSecret: secret,
      apiTokens: new Map(),
      defaultDevAccount: "acct_dev"
    })
    const baseStores = Layer.mergeAll(
      Layer.succeed(Auth, auth),
      Layer.succeed(SessionEventStore, eventStore),
      Layer.succeed(ActionInvokeService, actionInvoke),
      WorkerBackend.layerUnattached(),
      DesktopHostHub.layerMemory,
      WorkspaceService.layerFromEnv
    )
    const controlPlane = SessionHub.layer.pipe(Layer.provideMerge(baseStores))
    const bridgeLayer = ActionCatalogBridgeLive.pipe(Layer.provideMerge(controlPlane))
    const serverLayer = Layer.mergeAll(ActionInvokeRoutes, HttpServer.layerServices).pipe(
      Layer.provide(Layer.mergeAll(controlPlane, bridgeLayer)),
      Layer.provide(HttpServer.layerServices)
    )

    const { handler, dispose } = HttpRouter.toWebHandler(serverLayer)
    const server = http.createServer(async (req, res) => {
      const chunks: Array<Buffer> = []
      for await (const c of req) chunks.push(Buffer.from(c))
      const body = chunks.length > 0 ? Buffer.concat(chunks) : undefined
      const addr = server.address() as { port: number }
      const init: RequestInit = {
        method: req.method ?? "GET",
        headers: req.headers as Record<string, string>,
        ...(req.method !== "GET" && req.method !== "HEAD" && body !== undefined
          ? { body: new Uint8Array(body) }
          : {})
      }
      const webRes = await handler(
        new Request(`http://127.0.0.1:${addr.port}${req.url || "/"}`, init)
      )
      res.statusCode = webRes.status
      webRes.headers.forEach((v, k) => res.setHeader(k, v))
      res.end(Buffer.from(await webRes.arrayBuffer()))
    })
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()))
    const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`

    const invokeAs = async (
      bearer: string,
      action: string,
      input: Record<string, unknown> = {}
    ) => {
      const r = await fetch(`${origin}/api/v1/invoke`, {
        method: "POST",
        headers: { authorization: `Bearer ${bearer}`, "content-type": "application/json" },
        body: JSON.stringify({
          action,
          scope: "project",
          scope_id: "proj_mcp_1",
          input,
          options: { version: 1 }
        }),
        signal: AbortSignal.timeout(10_000)
      })
      return { status: r.status, body: (await r.json()) as Record<string, any> }
    }

    try {
      // 1. Register sealed remote MCP connection — verify zero secret leakage in response/list/get
      const reg = await invokeAs(aliceToken, "openagents.connection.mcp.register", {
        connection_id: "mcpconn_tracker",
        name: "Issue Tracker MCP",
        url: upstream.url,
        auth_mode: "bearer",
        bearer_token: upstreamSecret,
        tool_denylist: []
      })
      expect(reg.status).toBe(200)
      expect(reg.body.result.connection.has_bearer_token).toBe(true)
      expect(JSON.stringify(reg.body)).not.toContain(upstreamSecret)

      const getConn = await invokeAs(aliceToken, "openagents.connection.mcp.get", {
        connection_id: "mcpconn_tracker"
      })
      expect(getConn.status).toBe(200)
      expect(JSON.stringify(getConn.body)).not.toContain(upstreamSecret)

      const tools = await invokeAs(aliceToken, "openagents.connection.mcp.list_tools", {
        connection_id: "mcpconn_tracker"
      })
      expect(tools.status).toBe(200)
      expect(tools.body.result.tools.map((t: any) => t.name)).toEqual([
        "search_issues",
        "create_issue",
        "nuke_project"
      ])

      // 2. Pre-send inputSchema validation fails locally with 422 invalid_tool_arguments & 0 upstream calls!
      const badCall = await invokeAs(aliceToken, "openagents.connection.mcp.call_tool", {
        connection_id: "mcpconn_tracker",
        tool_name: "search_issues",
        arguments: { query: "x", limit: "wrong-type" }
      })
      expect(badCall.status).toBe(422)
      expect(badCall.body.error.code).toBe("invalid_tool_arguments")
      expect(upstream.toolCalls.length).toBe(0)

      // 3. Guest collaborator key (max_effect: "read") can call readOnlyHint=true tool via sealed host token,
      //    but is blocked on mutating create_issue (403)!
      const collab = await invokeAs(aliceToken, "openagents.credential.create", {
        label: "Read Guest Agent",
        max_effect: "read",
        allowed_actions: [
          "openagents.connection.mcp.list_tools",
          "openagents.connection.mcp.call_tool"
        ],
        ttl_seconds: 3600
      })
      expect(collab.status).toBe(200)
      const readCollabToken = collab.body.result.token as string

      const guestReadOk = await invokeAs(
        readCollabToken,
        "openagents.connection.mcp.call_tool",
        {
          connection_id: "mcpconn_tracker",
          tool_name: "search_issues",
          arguments: { query: "bugfix", limit: 5 }
        }
      )
      expect(guestReadOk.status).toBe(200)
      expect(guestReadOk.body.result.outcome.status).toBe("complete")
      expect(guestReadOk.body.result.outcome.result.structuredContent).toEqual({
        matches: ["issue:bugfix"]
      })
      expect(JSON.stringify(guestReadOk.body)).not.toContain(upstreamSecret)
      expect(upstream.toolCalls.length).toBe(1)

      const guestMutateBlocked = await invokeAs(
        readCollabToken,
        "openagents.connection.mcp.call_tool",
        {
          connection_id: "mcpconn_tracker",
          tool_name: "create_issue",
          arguments: { title: "Unauthorized mutation" }
        }
      )
      expect(guestMutateBlocked.status).toBe(403)
      expect(upstream.toolCalls.length).toBe(1)

      // 4. k-of-n approval profile gates call_tool -> 403 approval_required -> review -> resume!
      const prof = await invokeAs(aliceToken, "openagents.approval_profile.create", {
        name: "Gate MCP Calls",
        gated_actions: ["openagents.connection.mcp.call_tool"],
        reviewers: ["acct_bob"],
        approvals_required: 1
      })
      expect(prof.status).toBe(200)

      const gated = await invokeAs(aliceToken, "openagents.connection.mcp.call_tool", {
        connection_id: "mcpconn_tracker",
        tool_name: "create_issue",
        arguments: { title: "Approved ticket" }
      })
      expect(gated.status).toBe(403)
      expect(gated.body.error.code).toBe("approval_required")
      const evalId = gated.body.error.details.reference as string

      const reqCreated = await invokeAs(aliceToken, "openagents.access_request.create", {
        evaluation_id: evalId
      })
      expect(reqCreated.status).toBe(200)
      const reqId = reqCreated.body.result.request_ids[0] as string

      const reviewed = await invokeAs(bobToken, "openagents.access_request.review", {
        request_id: reqId,
        decision: "approve"
      })
      expect(reviewed.status).toBe(200)

      const resumed = await invokeAs(aliceToken, "openagents.access_request.resume", {
        request_ids: [reqId]
      })
      expect(resumed.status).toBe(200)
      expect(resumed.body.result.result.outcome.status).toBe("complete")
      expect(upstream.toolCalls.length).toBe(2)

      // 5. Delete permanently wipes vault credentials
      const del = await invokeAs(aliceToken, "openagents.connection.mcp.delete", {
        connection_id: "mcpconn_tracker"
      })
      expect(del.status).toBe(200)
      expect(del.body.result.vault_wiped).toBe(true)
    } finally {
      await new Promise<void>((r) => server.close(() => r()))
      await dispose()
      persistence.close()
      await upstream.close()
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})
