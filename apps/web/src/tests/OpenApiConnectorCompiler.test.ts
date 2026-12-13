import http from "node:http"
import { describe, it } from "@effect/vitest"
import { Context, Effect, Layer } from "effect"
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
import { WorkerBackend } from "../server/SandboxBridge.ts"
import { SessionEventStore } from "../server/SessionEventStore.ts"
import { SessionHub } from "../server/SessionHub.ts"
import { TeamProjectStore } from "../server/TeamProjectStore.ts"
import { WorkspaceService } from "../server/WorkspaceService.ts"
import { ScopedConnectorService } from "../server/connectors/ScopedConnectorService.ts"
import {
  applyParameterDefaults,
  compileOpenApiSpec,
  filterOperationsForAccessMode
} from "../server/connectors/openapi/OpenApiCompiler.ts"
import { OpenApiConnectorRegistry } from "../server/connectors/openapi/OpenApiConnectorRegistry.ts"
import {
  executeOpenApiOperation,
  validateOutboundTargetUrl
} from "../server/connectors/openapi/OpenApiExecutor.ts"
import { planOperationNames } from "../server/connectors/openapi/OpenApiNames.ts"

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

describe("Pure Effect v4 OpenAPI → Tool Compiler & Declarative REST Connectors (#14676)", () => {
  it("compiles OpenAPI 3.0/3.1 and Swagger 2.0 specs with cycle-safe $defs bundling, collision-free naming, and parameter defaults", async () => {
    // 1. Collision-free naming refinement
    const names = planOperationNames([
      { operationId: undefined, tag: "items", method: "get", path: "/v1/items" },
      { operationId: undefined, tag: "items", method: "get", path: "/v1/items/{id}" },
      { operationId: undefined, tag: "items", method: "get", path: "/v2/items" }
    ])
    const uniqueNames = new Set(names.map((n) => n.name))
    assert.strictEqual(uniqueNames.size, 3)

    // 2. OpenAPI 3.0 with cyclic $ref, nullable: true, and bound parameter defaults
    const spec = await Effect.runPromise(
      compileOpenApiSpec(
        {
          openapi: "3.0.3",
          info: { title: "Tracker API", version: "1.0.0" },
          servers: [{ url: "https://api.tracker.example/{tenant}", variables: { tenant: { default: "acme" } } }],
          components: {
            schemas: {
              Node: {
                type: "object",
                properties: {
                  id: { type: "string" },
                  parent: { $ref: "#/components/schemas/Node" },
                  label: { type: "string", nullable: true }
                }
              },
              UnreachableSecret: { type: "string" }
            }
          },
          paths: {
            "/{cloudId}/nodes/{id}": {
              get: {
                operationId: "nodes.get",
                tags: ["nodes"],
                summary: "Get node",
                parameters: [
                  { name: "cloudId", in: "path", required: true, schema: { type: "string" } },
                  { name: "id", in: "path", required: true, schema: { type: "string" } }
                ],
                responses: {
                  "200": {
                    description: "OK",
                    content: { "application/json": { schema: { $ref: "#/components/schemas/Node" } } }
                  }
                }
              },
              delete: {
                operationId: "nodes.delete",
                tags: ["nodes"],
                summary: "Delete node",
                parameters: [
                  { name: "cloudId", in: "path", required: true, schema: { type: "string" } },
                  { name: "id", in: "path", required: true, schema: { type: "string" } }
                ],
                responses: { "204": { description: "Deleted" } }
              }
            }
          }
        },
        {
          parameterDefaults: { path: { cloudId: "cloud_999" } }
        }
      )
    )

    assert.strictEqual(spec.baseUrl, "https://api.tracker.example/acme")
    assert.strictEqual(spec.operations.length, 2)
    const getOp = spec.operations.find((o) => o.name === "nodes.get")!
    const delOp = spec.operations.find((o) => o.name === "nodes.delete")!
    assert.isTrue(getOp.readOnlyHint)
    assert.isFalse(delOp.readOnlyHint)
    assert.isTrue(delOp.destructiveHint)

    // Bound `cloudId` became optional with default in inputSchema, and injects via applyParameterDefaults
    const pathProp = (getOp.inputSchema["properties"] as Record<string, Record<string, unknown>>)["path"]!
    assert.deepStrictEqual(pathProp["required"], ["id"])
    const resolvedInput = applyParameterDefaults(getOp, { path: { id: "n1" } }, { path: { cloudId: "cloud_999" } })
    assert.deepStrictEqual(resolvedInput["path"], { id: "n1", cloudId: "cloud_999" })

    // Cycle-safe $defs bundler includes Node but excludes UnreachableSecret
    const outDefs = (getOp.outputSchema?.["$defs"] ?? {}) as Record<string, unknown>
    assert.isDefined(outDefs["Node"])
    assert.isUndefined(outDefs["UnreachableSecret"])

    // read_only accessMode strictly excludes DELETE
    const readOnlyOps = filterOperationsForAccessMode(spec.operations, "read_only")
    assert.deepStrictEqual(readOnlyOps.map((o) => o.name), ["nodes.get"])

    // 3. Swagger 2.0 normalization
    const sw2 = await Effect.runPromise(
      compileOpenApiSpec({
        swagger: "2.0",
        info: { title: "Legacy API", version: "2.0" },
        host: "legacy.example.com",
        basePath: "/v2",
        schemes: ["https"],
        paths: {
          "/tickets": {
            post: {
              operationId: "tickets.create",
              tags: ["tickets"],
              parameters: [
                { name: "payload", in: "body", required: true, schema: { type: "object", properties: { title: { type: "string" } } } }
              ],
              responses: { "201": { description: "Created" } }
            }
          }
        }
      })
    )
    assert.strictEqual(sw2.baseUrl, "https://legacy.example.com/v2")
    assert.strictEqual(sw2.operations[0]!.name, "tickets.create")
    assert.isDefined(sw2.operations[0]!.requestBody)
  })

  it("enforces SSRF/URL policy, read_only_mount refusal, path-traversal blocking, binary metadata handling, and 401 reconnect errors", async () => {
    // SSRF & private IP refusal
    for (const badUrl of [
      "http://api.example.com/v1/test",
      "https://169.254.169.254/latest/meta-data",
      "https://metadata.google.internal/computeMetadata/v1",
      "https://10.0.0.5/admin",
      "https://127.0.0.1:4312/secret"
    ]) {
      const res = await Effect.runPromise(validateOutboundTargetUrl(badUrl).pipe(Effect.result))
      assert.isTrue(res._tag === "Failure", `Expected ${badUrl} to be refused`)
    }

    // Allowed host enforcement
    const wrongHost = await Effect.runPromise(
      validateOutboundTargetUrl("https://evil.example.com/v1", {
        allowedHosts: ["api.notion.com"]
      }).pipe(Effect.result)
    )
    assert.isTrue(wrongHost._tag === "Failure")

    // Live local loopback stand-in API server
    const srv = await startNodeServer(async (req, res) => {
      if (req.url === "/v1/items/binary") {
        res.statusCode = 200
        res.setHeader("content-type", "application/pdf")
        res.end(Buffer.from([0x25, 0x50, 0x44, 0x46, 0x2d]))
        return
      }
      if (req.url === "/v1/items/unauth") {
        res.statusCode = 401
        res.setHeader("content-type", "application/json")
        res.end(JSON.stringify({ error: "token_expired" }))
        return
      }
      res.statusCode = 200
      res.setHeader("content-type", "application/json")
      res.end(JSON.stringify({ ok: true, method: req.method, url: req.url }))
    })

    try {
      const compiled = await Effect.runPromise(
        compileOpenApiSpec({
          openapi: "3.1.0",
          info: { title: "StandIn", version: "1.0.0" },
          servers: [{ url: `${srv.origin}/v1` }],
          paths: {
            "/items/{id}": {
              get: {
                operationId: "items.get",
                tags: ["items"],
                parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
                responses: { "200": { description: "OK" } }
              },
              post: {
                operationId: "items.update",
                tags: ["items"],
                parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
                responses: { "200": { description: "OK" } }
              }
            }
          }
        })
      )
      const getOp = compiled.operations.find((o) => o.name === "items.get")!
      const postOp = compiled.operations.find((o) => o.name === "items.update")!

      // read_only blocks POST fail-closed
      const roErr = await Effect.runPromise(
        executeOpenApiOperation({
          baseUrl: compiled.baseUrl,
          operation: postOp,
          input: { path: { id: "1" } },
          accessMode: "read_only",
          allowLoopback: true
        }).pipe(Effect.provide(FetchHttpClient.layer), Effect.result)
      )
      assert.isTrue(roErr._tag === "Failure" && roErr.failure.code === "read_only_mount")

      // path traversal rejected
      const travErr = await Effect.runPromise(
        executeOpenApiOperation({
          baseUrl: compiled.baseUrl,
          operation: getOp,
          input: { path: { id: "../admin" } },
          accessMode: "read_only",
          allowLoopback: true
        }).pipe(Effect.provide(FetchHttpClient.layer), Effect.result)
      )
      assert.isTrue(travErr._tag === "Failure" && travErr.failure.code === "invalid_input")

      // Binary returns metadata, not raw base64
      const binRes = await Effect.runPromise(
        executeOpenApiOperation({
          baseUrl: compiled.baseUrl,
          operation: getOp,
          input: { path: { id: "binary" } },
          accessMode: "read_only",
          allowLoopback: true
        }).pipe(Effect.provide(FetchHttpClient.layer))
      )
      assert.strictEqual(binRes.mediaKind, "binary")
      assert.deepStrictEqual(binRes.data, {
        binary: true,
        contentType: "application/pdf",
        byteLength: 5
      })

      // 401 maps to oauth_exchange_failed + recoveryAction='reconnect'
      const unauthErr = await Effect.runPromise(
        executeOpenApiOperation({
          baseUrl: compiled.baseUrl,
          operation: getOp,
          input: { path: { id: "unauth" } },
          accessMode: "read_only",
          provider: "notion",
          allowLoopback: true
        }).pipe(Effect.provide(FetchHttpClient.layer), Effect.result)
      )
      assert.isTrue(
        unauthErr._tag === "Failure" &&
          unauthErr.failure.code === "oauth_exchange_failed" &&
          unauthErr.failure.recoveryAction === "reconnect"
      )
    } finally {
      await new Promise<void>((resolve) => srv.server.close(() => resolve()))
    }
  })

  it("compiles built-in providers (slack, notion, jira, figma) and drives custom OpenAPI connectors end-to-end through live POST /mcp/gateway with approval_gated_write pause/resume", async () => {
    const registry = OpenApiConnectorRegistry.make()

    // Verify all 4 built-in provider specs compile cleanly
    for (const provider of ["slack", "notion", "jira", "figma"] as const) {
      const spec = await Effect.runPromise(registry.getBuiltinProviderSpec(provider))
      assert.isNotNull(spec, `Expected built-in spec for ${provider}`)
      assert.isAbove(spec!.operations.length, 0)
    }

    // Live REST API stand-in for a custom OpenAPI connector
    const notes: Array<{ id: string; text: string }> = [{ id: "n1", text: "hello" }]
    const apiSrv = await startNodeServer(async (req, res) => {
      if (req.headers["x-api-key"] !== "secret_demo_key") {
        res.statusCode = 401
        res.end(JSON.stringify({ error: "unauthorized" }))
        return
      }
      if (req.method === "GET" && req.url === "/v1/notes") {
        res.statusCode = 200
        res.setHeader("content-type", "application/json")
        res.end(JSON.stringify({ notes }))
        return
      }
      if (req.method === "POST" && req.url === "/v1/notes") {
        const body = JSON.parse(await readHttpBody(req)) as { text: string }
        const created = { id: `n${notes.length + 1}`, text: body.text }
        notes.push(created)
        res.statusCode = 201
        res.setHeader("content-type", "application/json")
        res.end(JSON.stringify({ note: created }))
        return
      }
      res.statusCode = 404
      res.end("{}")
    })

    const secret = "openapi-gateway-e2e-secret-0123456789!"
    const authInstance = Auth.make({
      mode: "required",
      sessionSecret: secret,
      apiTokens: new Map(),
      defaultDevAccount: "acct_oapi_dev"
    })
    const vaultCtx = await Effect.runPromise(
      Effect.scoped(Layer.build(McpCredentialVault.layerMemory("oapi-vault-secret-012345")))
    )
    const vault = Context.get(vaultCtx, McpCredentialVault)
    const scopedConnectors = ScopedConnectorService.makeMemory()

    // Register an approval_gated_write custom OpenAPI connector for Alice
    await Effect.runPromise(
      registry.registerCustomConnector("acct_alice", {
        alias: "acme-notes",
        displayName: "Acme Notes",
        accessMode: "approval_gated_write",
        allowLoopback: true,
        auth: { headers: { "x-api-key": "secret_demo_key" } },
        document: {
          openapi: "3.1.0",
          info: { title: "Acme Notes API", version: "1.0.0" },
          servers: [{ url: `${apiSrv.origin}/v1` }],
          paths: {
            "/notes": {
              get: {
                operationId: "notes.list",
                tags: ["notes"],
                summary: "List all notes",
                responses: { "200": { description: "List of notes", content: { "application/json": { schema: { type: "object" } } } } }
              },
              post: {
                operationId: "notes.create",
                tags: ["notes"],
                summary: "Create a new note",
                requestBody: {
                  required: true,
                  content: {
                    "application/json": {
                      schema: {
                        type: "object",
                        required: ["text"],
                        properties: { text: { type: "string" } }
                      }
                    }
                  }
                },
                responses: { "201": { description: "Created note", content: { "application/json": { schema: { type: "object" } } } } }
              }
            }
          }
        }
      })
    )

    // Register a read_only custom OpenAPI connector to verify write methods are excluded at discovery
    await Effect.runPromise(
      registry.registerCustomConnector("acct_alice", {
        alias: "readonly-notes",
        accessMode: "read_only",
        allowLoopback: true,
        auth: { headers: { "x-api-key": "secret_demo_key" } },
        document: {
          openapi: "3.1.0",
          info: { title: "RO Notes", version: "1.0.0" },
          servers: [{ url: `${apiSrv.origin}/v1` }],
          paths: {
            "/notes": {
              get: { operationId: "notes.list", tags: ["notes"], summary: "List notes", responses: { "200": { description: "OK" } } },
              post: { operationId: "notes.create", tags: ["notes"], summary: "Create note", responses: { "201": { description: "Created" } } }
            }
          }
        }
      })
    )

    const baseStores = Layer.mergeAll(
      Layer.succeed(Auth, authInstance),
      Layer.succeed(McpCredentialVault, vault),
      Layer.succeed(ScopedConnectorService, scopedConnectors),
      Layer.succeed(OpenApiConnectorRegistry, registry),
      GoalVerifier.layerFromEnv,
      SessionEventStore.layerMemory,
      MemoryLedgerStore.layerMemory,
      GitHubConnectionStore.layerFromEnv,
      WorkerBackend.layerUnattached(),
      DesktopHostHub.layerMemory,
      WorkspaceService.layerFromEnv,
      ProjectWorkspaceStore.layerMemory.pipe(Layer.provideMerge(TeamProjectStore.layerMemory)),
      McpGateway.layer.pipe(
        Layer.provideMerge(McpOAuthClient.layer),
        Layer.provideMerge(
          Layer.mergeAll(
            Layer.succeed(McpCredentialVault, vault),
            McpCacheStore.layerMemory(),
            FetchHttpClient.layer
          )
        )
      )
    )
    const withGitHub = GitHubPrService.layer.pipe(Layer.provideMerge(baseStores))
    const withHub = SessionHub.layer.pipe(Layer.provideMerge(withGitHub))
    const fullControlPlane = ProjectCoordinator.layer.pipe(Layer.provideMerge(withHub))

    const routesLayer = Layer.mergeAll(makeMcpHttpRoutes(), HttpServer.layerServices).pipe(
      Layer.provide(fullControlPlane),
      Layer.provide(HttpServer.layerServices)
    )
    const web = HttpRouter.toWebHandler(routesLayer)
    const mcpSrv = await startNodeServer(async (req, res) => {
      const rawBody = req.method !== "GET" && req.method !== "HEAD" ? await readHttpBody(req) : undefined
      const webReq = new Request(`${mcpSrv.origin}${req.url || "/"}`, {
        method: req.method ?? "GET",
        headers: req.headers as Record<string, string>,
        ...(rawBody !== undefined ? { body: rawBody } : {})
      })
      const webRes = await web.handler(webReq)
      res.statusCode = webRes.status
      webRes.headers.forEach((v, k) => res.setHeader(k, v))
      res.end(Buffer.from(await webRes.arrayBuffer()))
    })

    const aliceToken = signSessionToken(
      { accountId: "acct_alice", kind: "person", label: "Alice", email: "alice@openagents.com" },
      secret
    )

    try {
      await Effect.runPromise(
        Effect.gen(function*() {
          const client = yield* McpClient.McpClient
          const { tools } = yield* client.listToolsWithCacheHint()
          const tool = (name: string) => tools.find((t) => t.name === name)!

          // 1. read_only connector exposes ONLY notes.list (never notes.create!)
          const roSearch = yield* client.callTool({
            tool: tool("search"),
            arguments: { namespace: "readonly-notes" }
          })
          const roItems = (roSearch.structuredContent as { items: Array<{ path: string }> }).items
          assert.deepStrictEqual(roItems.map((i) => i.path), ["readonly-notes.notes.list"])

          // 2. approval_gated_write connector exposes both list and create, and pauses automatically on create inside execute()!
          const paused = yield* client.callTool({
            tool: tool("execute"),
            arguments: {
              code: `
                const initial = await tools["acme-notes"].notes.list({});
                const countBefore = initial.notes.length;
                const created = await tools["acme-notes"].notes.create({
                  body: { text: "count-was-" + countBefore }
                });
                return { countBefore, createdNote: created.note };
              `
            }
          })
          const pausedData = paused.structuredContent as {
            ok: boolean
            status: string
            requestId?: string
            invocation?: { path: string; kind: string }
            connectorActionCard?: { provider: string; action: string }
          }
          assert.isFalse(pausedData.ok)
          assert.strictEqual(pausedData.status, "approval-required")
          assert.strictEqual(pausedData.invocation?.path, "acme-notes.notes.create")
          assert.strictEqual(pausedData.connectorActionCard?.provider, "acme-notes")
          assert.strictEqual(pausedData.connectorActionCard?.action, "approve_write")
          // Note NOT created yet before approval!
          assert.strictEqual(notes.length, 1)

          // 3. Approve via resume() -> completes POST /v1/notes with preserved local variable!
          const resumed = yield* client.callTool({
            tool: tool("resume"),
            arguments: {
              request_id: pausedData.requestId!,
              decision: { action: "approve" }
            }
          })
          const resumedData = resumed.structuredContent as {
            ok: boolean
            status: string
            value?: { countBefore: number; createdNote: { id: string; text: string } }
          }
          assert.isTrue(resumedData.ok)
          assert.strictEqual(resumedData.status, "completed")
          assert.strictEqual(resumedData.value?.countBefore, 1)
          assert.deepStrictEqual(resumedData.value?.createdNote, { id: "n2", text: "count-was-1" })
          assert.strictEqual(notes.length, 2)
        }).pipe(
          Effect.provide(
            McpClient.layerHttp({
              name: "openapi-e2e-client",
              version: "1.0.0",
              protocol: McpProtocol.v2026_07_28,
              url: `${mcpSrv.origin}/mcp/gateway`,
              headers: { authorization: `Bearer ${aliceToken}` }
            }).pipe(Layer.provide(FetchHttpClient.layer))
          )
        )
      )
    } finally {
      await new Promise<void>((resolve) => mcpSrv.server.close(() => resolve()))
      await new Promise<void>((resolve) => apiSrv.server.close(() => resolve()))
      await web.dispose()
    }
  })
})
