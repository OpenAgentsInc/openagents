import { createHash } from "node:crypto"
import fs from "node:fs"
import http from "node:http"
import os from "node:os"
import path from "node:path"
import { describe, it } from "@effect/vitest"
import { Effect, Layer, Stream } from "effect"
import { FetchHttpClient, HttpRouter, HttpServer } from "effect/http"
import { assert } from "vitest"
import { McpCacheStore } from "../mcp/CacheStore.ts"
import { McpCredentialVault } from "../mcp/CredentialVault.ts"
import { McpGateway } from "../mcp/Gateway.ts"
import { McpGatewayRoutes } from "../mcp/GatewayRoutes.ts"
import { McpHttpRoutes } from "../mcp/HttpRoutes.ts"
import { McpOAuthClient } from "../mcp/OAuthClient.ts"
import { ALL_MCP_SCOPES, signMcpAccessToken } from "../mcp/OAuthServer.ts"
import { listenMcpSubscriptions } from "../mcp/Subscriptions.ts"
import { Auth, signSessionToken } from "../server/Auth.ts"
import { DesktopHostHub } from "../server/DesktopHostHub.ts"
import { WorkerBackend } from "../server/SandboxBridge.ts"
import { SessionEventStore } from "../server/SessionEventStore.ts"
import { SessionHub } from "../server/SessionHub.ts"
import { WorkspaceService } from "../server/WorkspaceService.ts"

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

describe("Phase 2: Effect MCP OAuth 2.1 Client, Encrypted Vault, Subscriptions & Project Gateway", () => {
  it("McpCredentialVault encrypts at rest, isolates by (account, project, issuer, resource), and persists ciphertext-only snapshots", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-mcp-vault-test-"))
    const vaultFile = path.join(tmpDir, "vault.json")
    const vaultSecret = "vault-unit-test-secret-0123456789"
    try {
      const vault1 = McpCredentialVault.make({ secret: vaultSecret, persistPath: vaultFile })
      const view = await Effect.runPromise(
        vault1.upsertConnector("acct_alice", "proj_alpha", {
          id: "github",
          name: "GitHub MCP",
          url: "https://mcp.github.example:443/mcp/",
          authMode: "bearer",
          bearerToken: "ghp_super_secret_plaintext_token_999",
          customHeaders: { "X-Api-Key": "custom_disk_header_secret_777" }
        })
      )
      assert.strictEqual(view.url, "https://mcp.github.example/mcp")
      assert.isTrue(view.hasBearerToken)
      // Public view must NEVER contain the plaintext secret
      assert.notInclude(JSON.stringify(view), "ghp_super_secret_plaintext_token_999")
      assert.notInclude(JSON.stringify(view), "custom_disk_header_secret_777")

      // Issuer-keyed OAuth token isolation (SEP-2352)
      await Effect.runPromise(
        vault1.putToken(
          {
            accountId: "acct_alice",
            projectId: "proj_alpha",
            asIssuer: "https://as-v1.example",
            resourceUri: "https://mcp.github.example/mcp"
          },
          {
            accessToken: "at_issuer_v1_secret",
            refreshToken: "rt_issuer_v1_secret",
            tokenType: "Bearer",
            scopes: ["mcp:read"]
          }
        )
      )

      // Disk snapshot MUST NOT contain any plaintext token or custom header secret
      const onDisk = fs.readFileSync(vaultFile, "utf8")
      assert.notInclude(onDisk, "ghp_super_secret_plaintext_token_999")
      assert.notInclude(onDisk, "custom_disk_header_secret_777")
      assert.notInclude(onDisk, "at_issuer_v1_secret")
      assert.notInclude(onDisk, "rt_issuer_v1_secret")
      assert.include(onDisk, "oa_vault2.")

      // Reload from disk in a fresh vault instance
      const vault2 = McpCredentialVault.make({ secret: vaultSecret, persistPath: vaultFile })
      const reloadedConn = await Effect.runPromise(
        vault2.getConnector("acct_alice", "proj_alpha", "github")
      )
      assert.deepStrictEqual(reloadedConn?.customHeaders, {
        "X-Api-Key": "custom_disk_header_secret_777"
      })
      const reloadedV1 = await Effect.runPromise(
        vault2.getToken({
          accountId: "acct_alice",
          projectId: "proj_alpha",
          asIssuer: "https://as-v1.example",
          resourceUri: "https://mcp.github.example/mcp"
        })
      )
      assert.strictEqual(reloadedV1?.accessToken, "at_issuer_v1_secret")

      // Different AS issuer returns null (AS migration never leaks old issuer token)
      const differentIssuer = await Effect.runPromise(
        vault2.getToken({
          accountId: "acct_alice",
          projectId: "proj_alpha",
          asIssuer: "https://as-v2.example",
          resourceUri: "https://mcp.github.example/mcp"
        })
      )
      assert.isNull(differentIssuer)

      // Different account sees zero connectors
      const bobConnectors = await Effect.runPromise(vault2.listConnectors("acct_bob", "proj_alpha"))
      assert.strictEqual(bobConnectors.length, 0)

      // Deleting connector purges its vaulted tokens
      const deleted = await Effect.runPromise(
        vault2.deleteConnector("acct_alice", "proj_alpha", "github")
      )
      assert.isTrue(deleted)
      const afterDelete = await Effect.runPromise(
        vault2.getToken({
          accountId: "acct_alice",
          projectId: "proj_alpha",
          asIssuer: "https://as-v1.example",
          resourceUri: "https://mcp.github.example/mcp"
        })
      )
      assert.isNull(afterDelete)
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it("McpOAuthClient + McpGateway complete full RFC 9728 / RFC 8414 / CIMD / DCR / PKCE S256 / RFC 8707 / RFC 9207 / Refresh / Step-Up / AS Migration flow against a live 2026-07-28 MCP server", async () => {
    const mcpSecret = "phase2-oauth-e2e-mcp-secret-0123456789!"
    const issuedCodes = new Map<
      string,
      {
        readonly codeChallenge: string
        readonly resource: string
        readonly clientId: string
        readonly scopes: ReadonlyArray<string>
        readonly issuer: string
      }
    >()
    const dcrPayloads: Array<Record<string, unknown>> = []
    let refreshCount = 0

    // 1. Mock Authorization Server #1 (supports CIMD + RFC 9207 iss + PKCE S256 + RFC 8707 resource + refresh)
    const as1 = await startNodeServer(async (req, res) => {
      const u = new URL(req.url || "/", "http://127.0.0.1")
      if (u.pathname === "/.well-known/oauth-authorization-server") {
        res.setHeader("content-type", "application/json")
        res.end(
          JSON.stringify({
            issuer: as1.origin,
            authorization_endpoint: `${as1.origin}/authorize`,
            token_endpoint: `${as1.origin}/token`,
            code_challenge_methods_supported: ["S256"],
            client_id_metadata_document_supported: true,
            authorization_response_iss_parameter_supported: true,
            scopes_supported: ["mcp:read", "mcp:write", "mcp:desktop"]
          })
        )
        return
      }
      if (u.pathname === "/token" && req.method === "POST") {
        const raw = await readHttpBody(req)
        const form = new URLSearchParams(raw)
        const grantType = form.get("grant_type")
        const resource = form.get("resource") ?? ""
        if (grantType === "authorization_code") {
          const code = form.get("code") ?? ""
          const verifier = form.get("code_verifier") ?? ""
          const record = issuedCodes.get(code)
          if (!record) {
            res.statusCode = 400
            res.end(JSON.stringify({ error: "invalid_grant" }))
            return
          }
          const expectedChallenge = createHash("sha256").update(verifier, "ascii").digest("base64url")
          if (expectedChallenge !== record.codeChallenge) {
            res.statusCode = 400
            res.end(JSON.stringify({ error: "invalid_grant", error_description: "PKCE mismatch" }))
            return
          }
          if (resource !== record.resource) {
            res.statusCode = 400
            res.end(JSON.stringify({ error: "invalid_target", error_description: "RFC 8707 resource mismatch" }))
            return
          }
          issuedCodes.delete(code)
          const accessToken = signMcpAccessToken(
            {
              accountId: "acct_oauth_alice",
              aud: resource,
              scopes: record.scopes,
              ttlSeconds: 3600
            },
            mcpSecret
          )
          res.setHeader("content-type", "application/json")
          res.end(
            JSON.stringify({
              access_token: accessToken,
              refresh_token: `rt_as1_${record.scopes.join(",")}`,
              token_type: "Bearer",
              expires_in: 3600,
              scope: record.scopes.join(" ")
            })
          )
          return
        }
        if (grantType === "refresh_token") {
          refreshCount += 1
          const rt = form.get("refresh_token") ?? ""
          if (!rt.startsWith("rt_as1_") || resource.length === 0) {
            res.statusCode = 400
            res.end(JSON.stringify({ error: "invalid_grant" }))
            return
          }
          const scopes = rt.slice("rt_as1_".length).split(",").filter(Boolean)
          const freshAccess = signMcpAccessToken(
            {
              accountId: "acct_oauth_alice",
              aud: resource,
              scopes,
              ttlSeconds: 3600
            },
            mcpSecret
          )
          res.setHeader("content-type", "application/json")
          res.end(
            JSON.stringify({
              access_token: freshAccess,
              refresh_token: rt,
              token_type: "Bearer",
              expires_in: 3600,
              scope: scopes.join(" ")
            })
          )
          return
        }
      }
      res.statusCode = 404
      res.end()
    })

    // 2. Mock Authorization Server #2 (no CIMD -> uses RFC 7591 DCR with application_type!)
    const as2 = await startNodeServer(async (req, res) => {
      const u = new URL(req.url || "/", "http://127.0.0.1")
      if (u.pathname === "/.well-known/oauth-authorization-server") {
        res.setHeader("content-type", "application/json")
        res.end(
          JSON.stringify({
            issuer: as2.origin,
            authorization_endpoint: `${as2.origin}/authorize`,
            token_endpoint: `${as2.origin}/token`,
            registration_endpoint: `${as2.origin}/register`,
            code_challenge_methods_supported: ["S256"],
            client_id_metadata_document_supported: false
          })
        )
        return
      }
      if (u.pathname === "/register" && req.method === "POST") {
        const body = JSON.parse(await readHttpBody(req)) as Record<string, unknown>
        dcrPayloads.push(body)
        res.statusCode = 201
        res.setHeader("content-type", "application/json")
        res.end(JSON.stringify({ client_id: "dcr_client_as2_999" }))
        return
      }
      res.statusCode = 404
      res.end()
    })

    // 3. Real OpenAgents MCP 2026-07-28 server with dynamic AS issuer switching (to test AS migration!)
    let activeAuthServerOrigin = as1.origin
    const prevAuthServerEnv = process.env["OA_MCP_AUTH_SERVER"]
    const authInstance = Auth.make({
      mode: "required",
      sessionSecret: mcpSecret,
      apiTokens: new Map(),
      defaultDevAccount: "acct_dev"
    })
    const remoteStores = Layer.mergeAll(
      Layer.succeed(Auth, authInstance),
      SessionEventStore.layerMemory,
      WorkerBackend.layerUnattached(),
      DesktopHostHub.layerMemory,
      WorkspaceService.layerFromEnv
    )
    const remoteControlPlane = SessionHub.layer.pipe(Layer.provideMerge(remoteStores))
    const remoteMcpLayer = Layer.mergeAll(McpHttpRoutes, HttpServer.layerServices).pipe(
      Layer.provide(remoteControlPlane),
      Layer.provide(HttpServer.layerServices)
    )
    const remoteWeb = HttpRouter.toWebHandler(remoteMcpLayer)
    const remoteMcp = await startNodeServer(async (req, res) => {
      process.env["OA_MCP_AUTH_SERVER"] = activeAuthServerOrigin
      const rawBody = req.method !== "GET" && req.method !== "HEAD" ? await readHttpBody(req) : undefined
      const webReq = new Request(`${remoteMcp.origin}${req.url || "/"}`, {
        method: req.method ?? "GET",
        headers: req.headers as Record<string, string>,
        ...(rawBody !== undefined ? { body: rawBody } : {})
      })
      const webRes = await remoteWeb.handler(webReq)
      res.statusCode = webRes.status
      webRes.headers.forEach((v, k) => res.setHeader(k, v))
      res.end(Buffer.from(await webRes.arrayBuffer()))
    })

    try {
      const vaultLayer = McpCredentialVault.layerMemory("test-gateway-vault-secret")
      const cacheLayer = McpCacheStore.layerMemory()
      const oauthLayer = McpOAuthClient.layer.pipe(
        Layer.provideMerge(Layer.mergeAll(vaultLayer, FetchHttpClient.layer))
      )
      const gatewayLayer = McpGateway.layer.pipe(
        Layer.provideMerge(Layer.mergeAll(oauthLayer, cacheLayer, vaultLayer, FetchHttpClient.layer))
      )

      const mcpResourceUrl = `${remoteMcp.origin}/mcp`
      const publicOrigin = "http://127.0.0.1:5173"

      await Effect.runPromise(
        Effect.gen(function*() {
          const vault = yield* McpCredentialVault
          const oauth = yield* McpOAuthClient
          const gateway = yield* McpGateway

          yield* vault.upsertConnector("acct_oauth_alice", "proj_mcp", {
            id: "oa-remote",
            name: "OpenAgents Remote",
            url: mcpResourceUrl,
            authMode: "oauth",
            scopes: ["mcp:read"]
          })

          // Step A: Unauthenticated listProjectTools hits 401 PRM -> returns CIMD + PKCE S256 authorizeUrl
          const unauthList = yield* gateway.listProjectTools({
            accountId: "acct_oauth_alice",
            projectId: "proj_mcp",
            publicOrigin
          })
          assert.strictEqual(unauthList.tools.length, 0)
          assert.strictEqual(unauthList.authRequired.length, 1)
          const challenge = unauthList.authRequired[0]!
          const authUrl = new URL(challenge.authorizeUrl)
          assert.strictEqual(authUrl.searchParams.get("client_id"), `${publicOrigin}/.well-known/oauth-client.json`)
          assert.strictEqual(authUrl.searchParams.get("code_challenge_method"), "S256")
          assert.strictEqual(authUrl.searchParams.get("resource"), mcpResourceUrl)

          // Register simulated consent code on AS1 with narrow `mcp:read` scope
          const code1 = "auth_code_read_only_1"
          issuedCodes.set(code1, {
            codeChallenge: authUrl.searchParams.get("code_challenge")!,
            resource: authUrl.searchParams.get("resource")!,
            clientId: authUrl.searchParams.get("client_id")!,
            scopes: ["mcp:read"],
            issuer: as1.origin
          })

          // Step B: RFC 9207 mix-up attack (wrong `iss` on callback) MUST fail with OAuthMixUpError!
          const mixupErr = yield* oauth
            .completeAuthorization({
              state: challenge.state,
              code: code1,
              iss: "https://evil-as.attacker.example"
            })
            .pipe(Effect.flip)
          assert.strictEqual(mixupErr._tag, "OAuthMixUpError")

          // Re-start OAuth (since state was single-use consumed) and complete with valid RFC 9207 `iss`
          const restarted = yield* oauth.startAuthorization({
            accountId: "acct_oauth_alice",
            projectId: "proj_mcp",
            connectorId: "oa-remote",
            resourceUrl: mcpResourceUrl,
            publicOrigin,
            extraScopes: ["mcp:read"]
          })
          const restartUrl = new URL(restarted.authorizeUrl)
          const code2 = "auth_code_read_only_2"
          issuedCodes.set(code2, {
            codeChallenge: restartUrl.searchParams.get("code_challenge")!,
            resource: restartUrl.searchParams.get("resource")!,
            clientId: restartUrl.searchParams.get("client_id")!,
            scopes: ["mcp:read"],
            issuer: as1.origin
          })
          const completed = yield* oauth.completeAuthorization({
            state: restarted.state,
            code: code2,
            iss: as1.origin
          })
          assert.strictEqual(completed.asIssuer, as1.origin)
          assert.deepStrictEqual(completed.scopes, ["mcp:read"])

          // Step C: Authenticated listProjectTools succeeds & caches via 2026-07-28 CacheableResult!
          const firstList = yield* gateway.listProjectTools({
            accountId: "acct_oauth_alice",
            projectId: "proj_mcp",
            publicOrigin
          })
          assert.strictEqual(firstList.tools.length, 105)
          assert.isFalse(firstList.fromCache)

          const cachedList = yield* gateway.listProjectTools({
            accountId: "acct_oauth_alice",
            projectId: "proj_mcp",
            publicOrigin,
            query: "desktop"
          })
          assert.isTrue(cachedList.fromCache)
          assert.isTrue(cachedList.tools.every((t) => t.name.includes("desktop")))

          // SEP-2640 Skills discovery + SHA-256 verified read through Gateway!
          const skillsRes = yield* gateway.listProjectSkills({
            accountId: "acct_oauth_alice",
            projectId: "proj_mcp",
            publicOrigin
          })
          assert.strictEqual(skillsRes.skills.length, 1)
          assert.strictEqual(skillsRes.skills[0]!.name, "control-plane")

          const skillRead = yield* gateway.readConnectorSkill({
            accountId: "acct_oauth_alice",
            projectId: "proj_mcp",
            connectorId: "oa-remote",
            skillUri: skillsRes.skills[0]!.uri,
            publicOrigin
          })
          assert.strictEqual(skillRead.status, "ok")

          // Step D: Step-Up 403 insufficient_scope when calling `desktop_exec` with only `mcp:read`!
          const stepUpOutcome = yield* gateway.callConnectorTool({
            accountId: "acct_oauth_alice",
            projectId: "proj_mcp",
            connectorId: "oa-remote",
            toolName: "desktop_exec",
            arguments: { command: "uname -a" },
            publicOrigin
          })
          assert.strictEqual(stepUpOutcome.status, "auth_required")
          if (stepUpOutcome.status === "auth_required") {
            assert.includeMembers([...stepUpOutcome.scopes], ["mcp:read", "mcp:desktop"])
          }

          // Step E: Single-flight RFC 8707 refresh_token recovery when access token expires
          yield* vault.putToken(
            {
              accountId: "acct_oauth_alice",
              projectId: "proj_mcp",
              asIssuer: as1.origin,
              resourceUri: mcpResourceUrl
            },
            {
              accessToken: "expired_bogus_token",
              refreshToken: "rt_as1_mcp:read,mcp:write",
              tokenType: "Bearer",
              scopes: ["mcp:read", "mcp:write"],
              expiresAtMs: Date.now() - 10_000,
              clientId: `${publicOrigin}/.well-known/oauth-client.json`
            }
          )
          const afterRefreshCall = yield* gateway.callConnectorTool({
            accountId: "acct_oauth_alice",
            projectId: "proj_mcp",
            connectorId: "oa-remote",
            toolName: "create_conversation",
            arguments: { title: "Post-Refresh OAuth Chat" },
            publicOrigin
          })
          assert.strictEqual(afterRefreshCall.status, "complete")
          assert.isAtLeast(refreshCount, 1)

          // Step F: AS Migration (AS1 -> AS2 without CIMD -> triggers RFC 7591 DCR with application_type!)
          activeAuthServerOrigin = as2.origin
          // Invalidate AS1 token signature by migrating server PRM and testing resolveAccessToken with forceDiscover
          const migrated = yield* oauth.resolveAccessToken({
            accountId: "acct_oauth_alice",
            projectId: "proj_mcp",
            connectorId: "oa-remote",
            resourceUrl: mcpResourceUrl,
            publicOrigin,
            forceDiscover: true
          })
          assert.strictEqual(migrated.status, "auth_required")
          if (migrated.status === "auth_required") {
            assert.strictEqual(migrated.issuer, as2.origin)
            const migratedUrl = new URL(migrated.authorizeUrl)
            assert.strictEqual(migratedUrl.searchParams.get("client_id"), "dcr_client_as2_999")
          }
          assert.strictEqual(dcrPayloads.length, 1)
          assert.strictEqual(dcrPayloads[0]!["application_type"], "native")
        }).pipe(Effect.provide(gatewayLayer))
      )
    } finally {
      if (prevAuthServerEnv === undefined) delete process.env["OA_MCP_AUTH_SERVER"]
      else process.env["OA_MCP_AUTH_SERVER"] = prevAuthServerEnv
      as1.server.close()
      as2.server.close()
      remoteMcp.server.close()
      await remoteWeb.dispose()
    }
  })

  it("listenMcpSubscriptions parses 2026-07-28 SSE change notifications and invalidates McpCacheStore", async () => {
    const cache = McpCacheStore.makeMemory()
    const sseServer = await startNodeServer((req, res) => {
      assert.strictEqual(req.headers["mcp-protocol-version"], "2026-07-28")
      assert.strictEqual(req.headers["mcp-method"], "subscriptions/listen")
      res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" })
      res.write(
        `data: ${JSON.stringify({ jsonrpc: "2.0", method: "notifications/tools/list_changed" })}\n\n`
      )
      res.write(
        `data: ${JSON.stringify({ jsonrpc: "2.0", method: "notifications/resources/updated", params: { uri: "openagents://hosts" } })}\n\n`
      )
      res.end()
    })

    try {
      const serverUrl = `${sseServer.origin}/mcp`
      await Effect.runPromise(
        cache.set(
          { serverUrl, principalKey: "acct_alice", method: "tools/list" },
          ["stale-tool"],
          { ttlMs: 60_000, cacheScope: "private" }
        )
      )
      await Effect.runPromise(
        cache.set(
          { serverUrl, principalKey: "acct_alice", method: "resources/read" },
          "stale-resource",
          { ttlMs: 60_000, cacheScope: "private" }
        )
      )

      const events = await Effect.runPromise(
        Stream.runCollect(listenMcpSubscriptions({ serverUrl, cacheStore: cache }))
      )
      assert.strictEqual(events.length, 2)
      assert.strictEqual(events[0]!._tag, "ToolsListChanged")
      assert.strictEqual(events[1]!._tag, "ResourceUpdated")

      // Both cache entries must have been invalidated immediately
      const afterTools = await Effect.runPromise(
        cache.get({ serverUrl, principalKey: "acct_alice", method: "tools/list" })
      )
      const afterResource = await Effect.runPromise(
        cache.get({ serverUrl, principalKey: "acct_alice", method: "resources/read" })
      )
      assert.isUndefined(afterTools)
      assert.isUndefined(afterResource)
    } finally {
      sseServer.server.close()
    }
  })

  it("McpGatewayRoutes serves project connector CRUD, tool/skill discovery, qualified call, and bridge-authenticated /api/internal/mcp/* proxy", async () => {
    const secret = "gateway-routes-test-secret-0123456789!"
    const bridgeToken = "test-sandbox-bridge-secret-xyz"
    const prevBridgeEnv = process.env["OA_SANDBOX_BRIDGE_TOKEN"]
    process.env["OA_SANDBOX_BRIDGE_TOKEN"] = bridgeToken

    const authInstance = Auth.make({
      mode: "required",
      sessionSecret: secret,
      apiTokens: new Map(),
      defaultDevAccount: "acct_dev"
    })
    const baseStores = Layer.mergeAll(
      Layer.succeed(Auth, authInstance),
      SessionEventStore.layerMemory,
      WorkerBackend.layerUnattached(),
      DesktopHostHub.layerMemory,
      WorkspaceService.layerFromEnv
    )
    const controlPlane = SessionHub.layer.pipe(Layer.provideMerge(baseStores))
    const vaultLayer = McpCredentialVault.layerMemory("routes-vault-secret")
    const cacheLayer = McpCacheStore.layerMemory()
    const oauthLayer = McpOAuthClient.layer.pipe(
      Layer.provideMerge(Layer.mergeAll(vaultLayer, FetchHttpClient.layer))
    )
    const gatewayLayer = McpGateway.layer.pipe(
      Layer.provideMerge(Layer.mergeAll(oauthLayer, cacheLayer, vaultLayer, FetchHttpClient.layer))
    )
    const fullLayer = Layer.mergeAll(McpHttpRoutes, McpGatewayRoutes, HttpServer.layerServices).pipe(
      Layer.provide(Layer.mergeAll(controlPlane, gatewayLayer, HttpServer.layerServices))
    )

    const web = HttpRouter.toWebHandler(fullLayer)
    const server = await startNodeServer(async (req, res) => {
      const rawBody = req.method !== "GET" && req.method !== "HEAD" ? await readHttpBody(req) : undefined
      const webReq = new Request(`${server.origin}${req.url || "/"}`, {
        method: req.method ?? "GET",
        headers: req.headers as Record<string, string>,
        ...(rawBody !== undefined ? { body: rawBody } : {})
      })
      const webRes = await web.handler(webReq)
      res.statusCode = webRes.status
      webRes.headers.forEach((v, k) => res.setHeader(k, v))
      res.end(Buffer.from(await webRes.arrayBuffer()))
    })

    try {
      const userBearer = signSessionToken(
        { accountId: "acct_routes_alice", kind: "person", label: "Alice", email: "alice@openagents.com" },
        secret
      )
      const remoteBearer = signMcpAccessToken(
        {
          accountId: "acct_routes_alice",
          aud: `${server.origin}/mcp`,
          scopes: ALL_MCP_SCOPES
        },
        secret
      )

      // 1. Register connector pointing to our live POST /mcp endpoint
      const upsertRes = await fetch(`${server.origin}/api/projects/proj_demo/mcp/connectors`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${userBearer}`,
          "content-type": "application/json"
        },
        body: JSON.stringify({
          id: "oa",
          name: "OpenAgents Control Plane",
          url: `${server.origin}/mcp`,
          authMode: "bearer",
          bearerToken: remoteBearer
        })
      })
      assert.strictEqual(upsertRes.status, 200)
      const upsertBody = (await upsertRes.json()) as { connector: { id: string; hasBearerToken: boolean } }
      assert.strictEqual(upsertBody.connector.id, "oa")
      assert.isTrue(upsertBody.connector.hasBearerToken)
      assert.notInclude(JSON.stringify(upsertBody), remoteBearer)

      // 2. Discover tools with deferred query filter via user route
      const toolsRes = await fetch(`${server.origin}/api/projects/proj_demo/mcp/tools?q=conversation`, {
        headers: { authorization: `Bearer ${userBearer}` }
      })
      assert.strictEqual(toolsRes.status, 200)
      const toolsBody = (await toolsRes.json()) as { tools: Array<{ qualifiedName: string }> }
      assert.isTrue(toolsBody.tools.some((t) => t.qualifiedName === "oa__create_conversation"))

      // 3. Call tool via bridge-authenticated `/api/internal/mcp/call` (zero third-party tokens sent!)
      const internalCallRes = await fetch(`${server.origin}/api/internal/mcp/call`, {
        method: "POST",
        headers: {
          "x-oa-sandbox-token": bridgeToken,
          "content-type": "application/json"
        },
        body: JSON.stringify({
          accountId: "acct_routes_alice",
          projectId: "proj_demo",
          qualifiedName: "oa__create_conversation",
          arguments: { title: "Created From Sandbox MCP Proxy" }
        })
      })
      assert.strictEqual(internalCallRes.status, 200)
      const callBody = (await internalCallRes.json()) as {
        status: string
        result: { structuredContent: { conversation: { title: string } } }
      }
      assert.strictEqual(callBody.status, "complete")
      assert.strictEqual(
        callBody.result.structuredContent.conversation.title,
        "Created From Sandbox MCP Proxy"
      )

      // 4. Delete connector cleanly
      const delRes = await fetch(`${server.origin}/api/projects/proj_demo/mcp/connectors/oa`, {
        method: "DELETE",
        headers: { authorization: `Bearer ${userBearer}` }
      })
      assert.strictEqual(delRes.status, 200)
    } finally {
      if (prevBridgeEnv === undefined) delete process.env["OA_SANDBOX_BRIDGE_TOKEN"]
      else process.env["OA_SANDBOX_BRIDGE_TOKEN"] = prevBridgeEnv
      server.server.close()
      await web.dispose()
    }
  })
})
