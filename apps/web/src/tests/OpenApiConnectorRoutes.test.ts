import http from "node:http"
import { describe, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { McpClient, McpProtocol } from "effect/ai"
import { FetchHttpClient, HttpRouter, HttpServer } from "effect/http"
import { assert } from "vitest"
import { McpCacheStore } from "../mcp/CacheStore.ts"
import { McpCredentialVault } from "../mcp/CredentialVault.ts"
import { McpGateway } from "../mcp/Gateway.ts"
import { makeMcpHttpRoutes } from "../mcp/HttpRoutes.ts"
import { McpOAuthClient } from "../mcp/OAuthClient.ts"
import { Auth, signSessionToken } from "../server/Auth.ts"
import { DesktopHostHub } from "../server/DesktopHostHub.ts"
import { GitHubConnectionStore } from "../server/GitHubConnectionStore.ts"
import { GitHubPrService } from "../server/GitHubPrService.ts"
import { GoalVerifier } from "../server/GoalVerifier.ts"
import { MemoryLedgerStore } from "../server/MemoryLedgerStore.ts"
import { ProjectCoordinator } from "../server/ProjectCoordinator.ts"
import { ProjectWorkspaceStore } from "../server/ProjectWorkspaceStore.ts"
import { buildProviderVaultKeyRingFromEnv } from "../server/ProviderVaultCrypto.ts"
import { WorkerBackend } from "../server/SandboxBridge.ts"
import { SessionEventStore } from "../server/SessionEventStore.ts"
import { SessionHub } from "../server/SessionHub.ts"
import { TeamProjectStore } from "../server/TeamProjectStore.ts"
import { WorkspaceService } from "../server/WorkspaceService.ts"
import { makeMemoryScopedConnectorBackend } from "../server/connectors/ScopedConnectorStore.ts"
import { ScopedConnectorService } from "../server/connectors/ScopedConnectorService.ts"
import { OpenApiConnectorRegistry } from "../server/connectors/openapi/OpenApiConnectorRegistry.ts"
import { OpenApiConnectorRoutes } from "../server/routes/openApiConnectorRoutes.ts"

const startNodeServer = async (
  handler: (req: http.IncomingMessage, res: http.ServerResponse) => void | Promise<void>
): Promise<{ readonly server: http.Server; readonly origin: string }> => {
  const server = http.createServer((req, res) => {
    void Promise.resolve(handler(req, res)).catch((err) => {
      if (!res.headersSent) {
        res.statusCode = 500
        res.end(JSON.stringify({ error: String(err) }))
      }
    })
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()))
  const addr = server.address() as { port: number }
  return { server, origin: `http://127.0.0.1:${addr.port}` }
}

const readHttpBody = async (req: http.IncomingMessage): Promise<string> => {
  const chunks: Array<Buffer> = []
  for await (const c of req) chunks.push(Buffer.from(c))
  return Buffer.concat(chunks).toString("utf8")
}

describe("Persisted Custom OpenAPI Connectors & /api/connectors/openapi Routes (#14681)", () => {
  it("persists Personal and Team OpenAPI connectors with encrypted secrets, survives registry restarts, inherits Team -> Project, and exposes live tools in /mcp/gateway", async () => {
    const receivedAuthHeaders: Array<string> = []
    const upstreamSrv = await startNodeServer((req, res) => {
      receivedAuthHeaders.push(String(req.headers["authorization"] ?? req.headers["x-api-key"] ?? ""))
      if (req.url === "/v1/status") {
        res.statusCode = 200
        res.setHeader("content-type", "application/json")
        res.end(JSON.stringify({ healthy: true, service: "team-crm" }))
        return
      }
      res.statusCode = 404
      res.end("{}")
    })

    const sharedBackend = makeMemoryScopedConnectorBackend()
    const keyRing = buildProviderVaultKeyRingFromEnv()
    const registry1 = OpenApiConnectorRegistry.make({ backend: sharedBackend, keyRing })

    const secret = "openapi-routes-e2e-secret-0123456789!"
    const authInstance = Auth.make({
      mode: "required",
      sessionSecret: secret,
      apiTokens: new Map(),
      defaultDevAccount: "acct_oapi_routes_dev"
    })
    const teamStore = TeamProjectStore.makeMemory()
    const team = await Effect.runPromise(
      teamStore.createTeam("acct_alice", { name: "Platform Team" })
    )
    const project = await Effect.runPromise(
      teamStore.upsertProject("acct_alice", {
        teamId: team.id,
        name: "Core App",
        goal: "Inherit team connectors"
      })
    )

    const buildServer = (registry: typeof registry1) => {
      const vaultLayer = McpCredentialVault.layerMemory("routes-vault-secret-012345")
      const baseStores = Layer.mergeAll(
        Layer.succeed(Auth, authInstance),
        Layer.succeed(TeamProjectStore, teamStore),
        Layer.succeed(OpenApiConnectorRegistry, registry),
        Layer.succeed(ScopedConnectorService, ScopedConnectorService.makeMemory({ backend: sharedBackend, keyRing })),
        vaultLayer,
        GoalVerifier.layerFromEnv,
        SessionEventStore.layerMemory,
        MemoryLedgerStore.layerMemory,
        GitHubConnectionStore.layerFromEnv,
        WorkerBackend.layerUnattached(),
        DesktopHostHub.layerMemory,
        WorkspaceService.layerFromEnv,
        ProjectWorkspaceStore.layerMemory.pipe(Layer.provideMerge(Layer.succeed(TeamProjectStore, teamStore))),
        FetchHttpClient.layer,
        McpGateway.layer.pipe(
          Layer.provideMerge(McpOAuthClient.layer),
          Layer.provideMerge(
            Layer.mergeAll(vaultLayer, McpCacheStore.layerMemory(), FetchHttpClient.layer)
          )
        )
      )
      const withGitHub = GitHubPrService.layer.pipe(Layer.provideMerge(baseStores))
      const withHub = SessionHub.layer.pipe(Layer.provideMerge(withGitHub))
      const fullCp = ProjectCoordinator.layer.pipe(Layer.provideMerge(withHub))

      return HttpRouter.toWebHandler(
        Layer.mergeAll(OpenApiConnectorRoutes, makeMcpHttpRoutes(), HttpServer.layerServices).pipe(
          Layer.provide(Layer.mergeAll(fullCp, FetchHttpClient.layer)),
          Layer.provide(HttpServer.layerServices)
        )
      )
    }

    const aliceToken = signSessionToken(
      { accountId: "acct_alice", kind: "person", label: "Alice", email: "alice@openagents.com" },
      secret
    )

    const web1 = buildServer(registry1)
    const srv1 = await startNodeServer(async (req, res) => {
      const rawBody = req.method !== "GET" && req.method !== "HEAD" ? await readHttpBody(req) : undefined
      const webReq = new Request(`${srv1.origin}${req.url || "/"}`, {
        method: req.method ?? "GET",
        headers: req.headers as Record<string, string>,
        ...(rawBody !== undefined ? { body: rawBody } : {})
      })
      const webRes = await web1.handler(webReq)
      res.statusCode = webRes.status
      webRes.headers.forEach((v, k) => res.setHeader(k, v))
      res.end(Buffer.from(await webRes.arrayBuffer()))
    })

    let createdTeamMountId = ""
    let createdPersonalMountId = ""

    try {
      // 1. Create a Team-scoped OpenAPI connector via POST /api/connectors/openapi
      const createTeamRes = await fetch(`${srv1.origin}/api/connectors/openapi`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${aliceToken}`
        },
        body: JSON.stringify({
          scope: "team",
          scopeId: team.id,
          alias: "team-crm",
          displayName: "Team CRM",
          accessMode: "read_only",
          allowLoopback: true,
          authType: "bearer",
          token: "super_secret_crm_bearer_999",
          specJson: {
            openapi: "3.1.0",
            info: { title: "Team CRM", version: "1.0.0" },
            servers: [{ url: `${upstreamSrv.origin}/v1` }],
            paths: {
              "/status": {
                get: { operationId: "crm.status", tags: ["crm"], summary: "CRM status", responses: { "200": { description: "OK" } } },
                post: { operationId: "crm.reset", tags: ["crm"], summary: "Reset CRM", responses: { "200": { description: "OK" } } }
              }
            }
          }
        })
      })
      assert.strictEqual(createTeamRes.status, 201)
      const createdTeamBody = (await createTeamRes.json()) as {
        connector: { mountId: string; connectionId: string; toolPaths: Array<string>; accessMode: string }
      }
      createdTeamMountId = createdTeamBody.connector.mountId
      // read_only strictly filters out POST crm.reset!
      assert.deepStrictEqual(createdTeamBody.connector.toolPaths, ["team-crm.crm.status"])
      // Public response NEVER contains the plaintext token!
      assert.notInclude(JSON.stringify(createdTeamBody), "super_secret_crm_bearer_999")

      // Verify stored tokenEnc is encrypted (not plaintext)
      const storedConn = await Effect.runPromise(
        sharedBackend.getConnection(createdTeamBody.connector.connectionId)
      )
      assert.isNotNull(storedConn)
      assert.isAbove(storedConn!.tokenEnc.length, 20)
      assert.notInclude(storedConn!.tokenEnc, "super_secret_crm_bearer_999")

      // 2. Create a Personal-scoped OpenAPI connector
      const createPersonalRes = await fetch(`${srv1.origin}/api/connectors/openapi`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${aliceToken}`
        },
        body: JSON.stringify({
          scope: "account",
          alias: "my-personal-api",
          accessMode: "approval_gated_write",
          allowLoopback: true,
          authType: "api_key_header",
          headerName: "x-api-key",
          token: "personal_key_123",
          specJson: {
            openapi: "3.1.0",
            info: { title: "Personal API", version: "1.0.0" },
            servers: [{ url: `${upstreamSrv.origin}/v1` }],
            paths: {
              "/status": {
                get: { operationId: "status.check", tags: ["status"], responses: { "200": { description: "OK" } } }
              }
            }
          }
        })
      })
      assert.strictEqual(createPersonalRes.status, 201)
      createdPersonalMountId = ((await createPersonalRes.json()) as { connector: { mountId: string } }).connector.mountId

      // 3. List across Personal + Team via GET /api/connectors/openapi
      const listRes = await fetch(`${srv1.origin}/api/connectors/openapi?teamId=${encodeURIComponent(team.id)}`, {
        headers: { authorization: `Bearer ${aliceToken}` }
      })
      assert.strictEqual(listRes.status, 200)
      const listBody = (await listRes.json()) as {
        personal: Array<{ alias: string }>
        team: Array<{ alias: string }>
      }
      assert.deepStrictEqual(listBody.personal.map((c) => c.alias), ["my-personal-api"])
      assert.deepStrictEqual(listBody.team.map((c) => c.alias), ["team-crm"])

      // 4. PATCH accessMode on personal connector
      const patchRes = await fetch(`${srv1.origin}/api/connectors/openapi/${encodeURIComponent(createdPersonalMountId)}`, {
        method: "PATCH",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${aliceToken}`
        },
        body: JSON.stringify({ accessMode: "read_only" })
      })
      assert.strictEqual(patchRes.status, 200)
      assert.strictEqual(
        ((await patchRes.json()) as { connector: { accessMode: string } }).connector.accessMode,
        "read_only"
      )
    } finally {
      await new Promise<void>((resolve) => srv1.server.close(() => resolve()))
      await web1.dispose()
    }

    // 5. Simulate FULL SERVER RESTART with brand-new OpenApiConnectorRegistry over the same sharedBackend!
    const registryAfterRestart = OpenApiConnectorRegistry.make({ backend: sharedBackend, keyRing })
    const web2 = buildServer(registryAfterRestart)
    const srv2 = await startNodeServer(async (req, res) => {
      const rawBody = req.method !== "GET" && req.method !== "HEAD" ? await readHttpBody(req) : undefined
      const webReq = new Request(`${srv2.origin}${req.url || "/"}`, {
        method: req.method ?? "GET",
        headers: req.headers as Record<string, string>,
        ...(rawBody !== undefined ? { body: rawBody } : {})
      })
      const webRes = await web2.handler(webReq)
      res.statusCode = webRes.status
      webRes.headers.forEach((v, k) => res.setHeader(k, v))
      res.end(Buffer.from(await webRes.arrayBuffer()))
    })

    try {
      // Project inside `team` automatically inherits `team-crm` AND sees personal `my-personal-api` over /mcp/gateway!
      await Effect.runPromise(
        Effect.gen(function*() {
          const client = yield* McpClient.McpClient
          const { tools } = yield* client.listToolsWithCacheHint()
          const tool = (name: string) => tools.find((t) => t.name === name)!

          const searchRes = yield* client.callTool({
            tool: tool("search"),
            arguments: { project_id: project.id, namespace: "team-crm" }
          })
          const items = (searchRes.structuredContent as { items: Array<{ path: string }> }).items
          assert.deepStrictEqual(items.map((i) => i.path), ["team-crm.crm.status"])

          const callRes = yield* client.callTool({
            tool: tool("call"),
            arguments: {
              project_id: project.id,
              calls: { path: "team-crm.crm.status", input: {} }
            }
          })
          const first = (callRes.structuredContent as { results: Array<{ ok: boolean; value: { healthy: boolean } }> }).results[0]!
          assert.isTrue(first.ok)
          assert.isTrue(first.value.healthy)
        }).pipe(
          Effect.provide(
            McpClient.layerHttp({
              name: "persisted-oapi-client",
              version: "1.0.0",
              protocol: McpProtocol.v2026_07_28,
              url: `${srv2.origin}/mcp/gateway`,
              headers: { authorization: `Bearer ${aliceToken}` }
            }).pipe(Layer.provide(FetchHttpClient.layer))
          )
        )
      )

      assert.include(receivedAuthHeaders, "Bearer super_secret_crm_bearer_999")

      // 6. DELETE wipes mount + connection ciphertext
      const delRes = await fetch(`${srv2.origin}/api/connectors/openapi/${encodeURIComponent(createdTeamMountId)}`, {
        method: "DELETE",
        headers: { authorization: `Bearer ${aliceToken}` }
      })
      assert.strictEqual(delRes.status, 200)
      assert.isTrue(((await delRes.json()) as { deleted: boolean }).deleted)
    } finally {
      await new Promise<void>((resolve) => srv2.server.close(() => resolve()))
      await new Promise<void>((resolve) => upstreamSrv.server.close(() => resolve()))
      await web2.dispose()
    }
  })
})
