import http from "node:http"
import { describe, expect, it } from "vitest"
import { Context, Effect, Layer } from "effect"
import { McpClient, McpProtocol } from "effect/ai"
import { FetchHttpClient, HttpRouter, HttpServer } from "effect/http"
import {
  admitCasRevision,
  admitGetInvoke,
  admitTagBatch,
  effectSatisfies,
  resolveRowAccessMode,
  shouldEmitPolicyHints
} from "@openagentsinc/shared/action-catalog.ts"
import { ActionCatalogBridgeLive } from "../mcp/ActionCatalogBridgeLive.ts"
import { McpHttpRoutes } from "../mcp/HttpRoutes.ts"
import { ActionInvokeService } from "../server/ActionInvokeService.ts"
import { Auth, signSessionToken } from "../server/Auth.ts"
import { DesktopHostHub } from "../server/DesktopHostHub.ts"
import { ActionInvokeRoutes } from "../server/routes/actionInvokeRoutes.ts"
import { WorkerBackend } from "../server/SandboxBridge.ts"
import { SessionEventStore } from "../server/SessionEventStore.ts"
import { SessionHub } from "../server/SessionHub.ts"
import { WorkspaceService } from "../server/WorkspaceService.ts"

describe("Foundation 1 (#14467): Uniform Action Bus, Catalog Export & Cross-Resource Tags", () => {
  it("mirrors #authority workspace-action-policy.coax invariants for effect lattice, redaction, GET admission, CAS, and policy hints", () => {
    expect(effectSatisfies("view", "view")).toBe(true)
    expect(effectSatisfies("view", "read")).toBe(false)
    expect(effectSatisfies("grant", "manage")).toBe(true)

    expect(resolveRowAccessMode(false, true)).toBe("hidden")
    expect(resolveRowAccessMode(true, false)).toBe("view")
    expect(resolveRowAccessMode(true, true)).toBe("read")

    expect(admitGetInvoke("no_side_effects", 256, 1)).toBe("admit")
    expect(admitGetInvoke("no_side_effects", 8193, 1)).toBe("url_too_long")
    expect(admitGetInvoke("no_side_effects", 256, 0)).toBe("invalid_version")
    expect(admitGetInvoke("idempotency_key", 256, 1)).toBe("side_effect_forbidden")

    expect(admitCasRevision(true, undefined, 2)).toBe("missing")
    expect(admitCasRevision(true, 1, 2)).toBe("conflict")
    expect(admitCasRevision(true, 2, 2)).toBe("ok")

    expect(
      shouldEmitPolicyHints({
        isDenied: true,
        hasForbidMatch: false,
        violatesBoundary: false,
        violatesProtected: false,
        candidatePolicyIds: ["policy_openagents_write"]
      })
    ).toBe(true)
    expect(
      shouldEmitPolicyHints({
        isDenied: true,
        hasForbidMatch: true,
        violatesBoundary: false,
        violatesProtected: false,
        candidatePolicyIds: ["policy_openagents_write"]
      })
    ).toBe(false)

    expect(admitTagBatch(200, "factory-alpha")).toBe(true)
    expect(admitTagBatch(201, "factory-alpha")).toBe(false)
  })

  it("serves live POST /api/v1/invoke, cacheable GET /api/v1/invoke with ETag/304, GET /api/v1/catalog/export, CAS tags, view/read redaction, and MCP tools", async () => {
    const secret = "foundation-1-action-bus-secret-0123456789!"
    const storeCtx = await Effect.runPromise(
      Effect.scoped(Layer.build(SessionEventStore.layerMemory))
    )
    const storeInstance = Context.get(storeCtx, SessionEventStore)
    const actionInvokeInstance = ActionInvokeService.makeMemory()
    actionInvokeInstance.registerWorkspaceResourceForListing({
      id: "res_agent_alpha",
      resourceType: "agent",
      scope: "team",
      scopeId: "team_autonomous_ops",
      displayName: "Release Refinery Agent",
      visibility: "workspace",
      ownerAccountId: "acct_alice",
      configuration: { model: "google/gemini-4-neon", systemPrompt: "Verify PRs." },
      createdAtMs: 1_796_675_000_000
    })

    const authInstance = Auth.make({
      mode: "required",
      sessionSecret: secret,
      apiTokens: new Map(),
      defaultDevAccount: "acct_dev"
    })
    const baseStores = Layer.mergeAll(
      Layer.succeed(Auth, authInstance),
      Layer.succeed(SessionEventStore, storeInstance),
      Layer.succeed(ActionInvokeService, actionInvokeInstance),
      WorkerBackend.layerUnattached(),
      DesktopHostHub.layerMemory,
      WorkspaceService.layerFromEnv
    )
    const controlPlane = SessionHub.layer.pipe(Layer.provideMerge(baseStores))
    const bridgeLayer = ActionCatalogBridgeLive.pipe(Layer.provideMerge(controlPlane))
    const serverLayer = Layer.mergeAll(
      ActionInvokeRoutes,
      McpHttpRoutes,
      HttpServer.layerServices
    ).pipe(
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
      const webReq = new Request(`http://127.0.0.1:${addr.port}${req.url || "/"}`, init)
      const webRes = await handler(webReq)
      res.statusCode = webRes.status
      webRes.headers.forEach((v, k) => res.setHeader(k, v))
      res.end(Buffer.from(await webRes.arrayBuffer()))
    })

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()))
    try {
      const addr = server.address() as { port: number }
      const origin = `http://127.0.0.1:${addr.port}`
      const token = signSessionToken(
        { accountId: "acct_alice", kind: "person", label: "Alice", email: "alice@openagents.com" },
        secret
      )
      const authHeaders = {
        authorization: `Bearer ${token}`,
        "content-type": "application/json"
      }

      // 1. Export full catalog with SHA-256 digests and bridged ProgressiveGateway actions
      const catRes = await fetch(`${origin}/api/v1/catalog/export?catalog=all`, {
        headers: authHeaders
      })
      expect(catRes.status).toBe(200)
      const catalog = (await catRes.json()) as {
        catalogMode: string
        count: number
        actions: Array<{ name: string; mcpName: string; digest: string; effect: string }>
      }
      expect(catalog.catalogMode).toBe("all")
      expect(catalog.count).toBeGreaterThanOrEqual(80)
      const tagAssignContract = catalog.actions.find((a) => a.name === "openagents.tag.assign")
      expect(tagAssignContract).toBeDefined()
      expect(tagAssignContract!.mcpName).toBe("openagents--tag--assign")
      expect(tagAssignContract!.digest.startsWith("sha256:")).toBe(true)

      // 2. Invoke bridged conversation creation via POST /api/v1/invoke
      const createConvRes = await fetch(`${origin}/api/v1/invoke`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          action: "openagents.conversations.create",
          input: { title: "Action Bus Bridged Session" },
          options: { version: 1, idempotency_key: "idem-conv-1" }
        })
      })
      expect(createConvRes.status).toBe(200)
      const createConvJson = (await createConvRes.json()) as {
        request_id: string
        action: string
        options: { replayed?: boolean }
        result: { conversation: { id: string; title: string } }
      }
      expect(createConvJson.result.conversation.title).toBe("Action Bus Bridged Session")
      expect(createConvJson.options.replayed).toBeUndefined()

      // Replay with identical idempotency_key -> returns exact stored envelope with replayed: true
      const replayRes = await fetch(`${origin}/api/v1/invoke`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          action: "openagents.conversations.create",
          input: { title: "Action Bus Bridged Session" },
          options: { version: 1, idempotency_key: "idem-conv-1" }
        })
      })
      expect(replayRes.status).toBe(200)
      const replayJson = (await replayRes.json()) as typeof createConvJson
      expect(replayJson.request_id).toBe(createConvJson.request_id)
      expect(replayJson.options.replayed).toBe(true)

      // Replay with mismatched payload -> 409 conflict + outcome: "not_started"
      const mismatchRes = await fetch(`${origin}/api/v1/invoke`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          action: "openagents.conversations.create",
          input: { title: "Different Title" },
          options: { version: 1, idempotency_key: "idem-conv-1" }
        })
      })
      expect(mismatchRes.status).toBe(409)
      const mismatchErr = (await mismatchRes.json()) as {
        error: { code: string; details: { outcome: string } }
      }
      expect(mismatchErr.error.code).toBe("conflict")
      expect(mismatchErr.error.details.outcome).toBe("not_started")

      // 3. Atomic multi-resource system tagging + CAS expected_revision
      const assignRes = await fetch(`${origin}/api/v1/invoke`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          action: "openagents.tag.assign",
          scope: "team",
          scope_id: "team_autonomous_ops",
          input: {
            tag: "software-factory",
            targets: [
              { resource_type: "agent", resource_id: "res_agent_alpha" },
              { resource_type: "conversation", resource_id: createConvJson.result.conversation.id }
            ]
          },
          options: { version: 1 }
        })
      })
      expect(assignRes.status).toBe(200)
      const assignJson = (await assignRes.json()) as {
        result: { tag: { tag_id: string; revision: number; target_count: number }; added_count: number }
      }
      expect(assignJson.result.added_count).toBe(2)
      expect(assignJson.result.tag.target_count).toBe(2)

      // Stale CAS revision on rename fails closed with 409 conflict + current_revision
      const staleRename = await fetch(`${origin}/api/v1/invoke`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          action: "openagents.tag.rename",
          scope: "team",
          scope_id: "team_autonomous_ops",
          input: {
            tag_id: assignJson.result.tag.tag_id,
            new_name: "release-factory",
            expected_revision: 1
          },
          options: { version: 1 }
        })
      })
      expect(staleRename.status).toBe(409)
      const staleErr = (await staleRename.json()) as {
        error: { code: string; details: { current_revision?: number } }
      }
      expect(staleErr.error.details.current_revision).toBe(assignJson.result.tag.revision)

      // 4. Cacheable GET /api/v1/invoke/:scope/:scopeId/v1/:action -> ETag + 304 Not Modified
      const getItemsUrl = `${origin}/api/v1/invoke/team/team_autonomous_ops/v1/openagents.tag.items?input=${encodeURIComponent(
        JSON.stringify({ tag: "software-factory" })
      )}`
      const get1 = await fetch(getItemsUrl, { headers: { authorization: `Bearer ${token}` } })
      expect(get1.status).toBe(200)
      const etag = get1.headers.get("etag")
      expect(etag).toBeTruthy()
      expect(get1.headers.get("cache-control")).toContain("private")

      const get304 = await fetch(getItemsUrl, {
        headers: {
          authorization: `Bearer ${token}`,
          "if-none-match": etag!
        }
      })
      expect(get304.status).toBe(304)

      // Mutating action over GET fails closed with 405 method_not_allowed
      const badMutateGet = await fetch(
        `${origin}/api/v1/invoke/team/team_autonomous_ops/v1/openagents.tag.assign`,
        { headers: { authorization: `Bearer ${token}` } }
      )
      expect(badMutateGet.status).toBe(405)

      // 5. Row-level view vs read redaction
      const fullReadRes = await fetch(
        `${origin}/api/v1/invoke/team/team_autonomous_ops/v1/openagents.workspace.list_resources_redacted`,
        { headers: { authorization: `Bearer ${token}` } }
      )
      expect(fullReadRes.status).toBe(200)
      const fullReadJson = (await fullReadRes.json()) as {
        result: { resources: Array<{ access: string; configuration: unknown }> }
      }
      expect(fullReadJson.result.resources[0]?.access).toBe("read")
      expect(fullReadJson.result.resources[0]?.configuration).not.toBeNull()

      // 6. Live MCP 2026-07-28 client calling read_openagents_docs & tag_of
      await Effect.runPromise(
        Effect.gen(function*() {
          const client = yield* McpClient.McpClient
          const tools = yield* client.listTools()
          const docsTool = tools.find((t) => t.name === "read_openagents_docs")
          const tagOfTool = tools.find((t) => t.name === "tag_of")
          expect(docsTool).toBeDefined()
          expect(tagOfTool).toBeDefined()

          const docsReply = yield* client.callTool({
            tool: docsTool!,
            arguments: { query: "tag" }
          })
          expect(docsReply.isError).not.toBe(true)

          const tagOfReply = yield* client.callTool({
            tool: tagOfTool!,
            arguments: {
              scope: "team",
              scope_id: "team_autonomous_ops",
              resource_type: "agent",
              resource_id: "res_agent_alpha"
            }
          })
          expect(tagOfReply.isError).not.toBe(true)
          const structured = tagOfReply.structuredContent as { count: number }
          expect(structured.count).toBe(1)
        }).pipe(
          Effect.scoped,
          Effect.provide(
            McpClient.layerHttp({
              name: "action-bus-test-client",
              version: "1.0.0",
              url: `${origin}/mcp`,
              protocol: McpProtocol.v2026_07_28,
              headers: { authorization: `Bearer ${token}` }
            }).pipe(Layer.provide(FetchHttpClient.layer))
          )
        )
      )
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()))
      await dispose()
    }
  })
})
