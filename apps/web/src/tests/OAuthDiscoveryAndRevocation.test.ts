import { assert, describe, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { HttpRouter, HttpServer } from "effect/http"
import { McpHttpRoutes } from "../mcp/HttpRoutes.ts"
import { signMcpAccessToken } from "../mcp/OAuthServer.ts"
import { AgentReadyRoutes } from "../server/AgentReadyRoutes.ts"
import { ApiRoutes } from "../server/apiRoutes.ts"
import {
  Auth,
  signNativeAccessToken,
  signNativeRefreshToken
} from "../server/Auth.ts"
import { DesktopHostHub } from "../server/DesktopHostHub.ts"
import { EnvironmentStore } from "../server/EnvironmentStore.ts"
import { WorkerBackend } from "../server/SandboxBridge.ts"
import { SessionEventStore } from "../server/SessionEventStore.ts"
import { SessionHub } from "../server/SessionHub.ts"
import { SyncTokenService } from "../server/SyncTokenService.ts"
import { WorkOSService, type WorkOSServiceApi } from "../server/WorkOSContract.ts"
import { WorkspaceService } from "../server/WorkspaceService.ts"

const TEST_SECRET = "oauth-discovery-revoke-secret-32-bytes!!"

const makeIntegratedAuthApp = (workos?: WorkOSServiceApi) => {
  const syncTokens = SyncTokenService.makeEphemeral()
  const auth = Auth.make({
    mode: "required",
    sessionSecret: TEST_SECRET,
    apiTokens: new Map(),
    defaultDevAccount: "acct_dev"
  })
  const mockWorkOS: WorkOSServiceApi =
    workos ?? {
      ...WorkOSService.makeDisabled(),
      enabled: true,
      clientId: "client_test_oauth",
      authenticateWithCode: ({ code }) =>
        Effect.succeed({
          id: `user_exchange_${code}`,
          email: "alice@openagents.com",
          firstName: "Alice",
          lastName: "Engineer",
          profilePictureUrl: null,
          organizationId: null
        }),
      verifyMagicAuth: ({ email }) =>
        Effect.succeed({
          id: "user_magic_1",
          email,
          firstName: "Alice",
          lastName: "Engineer",
          profilePictureUrl: null,
          organizationId: null
        })
    }

  const baseServices = Layer.mergeAll(
    Layer.succeed(Auth, auth),
    Layer.succeed(SyncTokenService, syncTokens),
    SessionEventStore.layerMemory,
    EnvironmentStore.layerMemory,
    DesktopHostHub.layerMemory,
    Layer.succeed(WorkOSService, mockWorkOS),
    WorkerBackend.layerUnattached(),
    WorkspaceService.layerFromEnv
  )

  const coreServices = SessionHub.layer.pipe(Layer.provideMerge(baseServices))

  const appLayer = Layer.mergeAll(AgentReadyRoutes, ApiRoutes, McpHttpRoutes).pipe(
    Layer.provide(coreServices),
    Layer.provide(HttpServer.layerServices)
  )

  return { ...HttpRouter.toWebHandler(appLayer), syncTokens }
}

describe("Issue #14231: OAuth 2.1 Discovery, RFC 7009 Revocation & RFC 9728 Alignment", () => {
  it("publishes honest OAuth AS metadata, OpenAPI securitySchemes, and /auth.md without broken PKCE authorize claims", async () => {
    const { handler, dispose } = makeIntegratedAuthApp()
    try {
      const asRes = await handler(
        new Request("https://openagents.com/.well-known/oauth-authorization-server")
      )
      assert.strictEqual(asRes.status, 200)
      const meta = (await asRes.json()) as Record<string, unknown>

      assert.strictEqual(meta["issuer"], "https://openagents.com")
      assert.strictEqual(meta["token_endpoint"], "https://openagents.com/api/auth/workos/exchange")
      assert.strictEqual(meta["revocation_endpoint"], "https://openagents.com/api/auth/revoke")
      assert.isUndefined(meta["authorization_endpoint"])
      assert.isUndefined(meta["response_types_supported"])
      assert.isUndefined(meta["code_challenge_methods_supported"])
      assert.isUndefined(meta["client_id_metadata_document_supported"])
      assert.isUndefined(meta["authorization_response_iss_parameter_supported"])
      assert.deepStrictEqual(meta["grant_types_supported"], [
        "refresh_token",
        "urn:ietf:params:oauth:grant-type:jwt-bearer",
        "urn:ietf:params:oauth:grant-type:device_code"
      ])

      const oidcRes = await handler(
        new Request("https://openagents.com/.well-known/openid-configuration")
      )
      assert.strictEqual(oidcRes.status, 200)
      const oidc = (await oidcRes.json()) as Record<string, unknown>
      assert.isUndefined(oidc["authorization_endpoint"])
      assert.strictEqual(oidc["revocation_endpoint"], "https://openagents.com/api/auth/revoke")

      // /openapi.json must NOT advertise broken OAuth2 authorizationCode -> /api/auth/login
      const openapiRes = await handler(new Request("https://openagents.com/openapi.json"))
      assert.strictEqual(openapiRes.status, 200)
      const openapi = (await openapiRes.json()) as {
        components: { securitySchemes: Record<string, unknown> }
      }
      assert.isDefined(openapi.components.securitySchemes["BearerAuth"])
      assert.isUndefined(openapi.components.securitySchemes["OAuth2"])

      // /auth.md documents /api/auth/revoke for tokens and /api/auth/logout for browser cookies
      const authMdRes = await handler(new Request("https://openagents.com/auth.md"))
      assert.strictEqual(authMdRes.status, 200)
      const authMd = await authMdRes.text()
      assert.include(authMd, "/api/auth/revoke")
      assert.include(authMd, "/api/auth/logout")
      assert.include(authMd, "/.well-known/oauth-protected-resource/api/v1")
      assert.include(authMd, "service_auth")
      assert.include(authMd, "id-jag")
      assert.include(authMd, "/api/auth/refresh")
    } finally {
      await dispose()
    }
  })

  it("enforces RFC 7009 on POST /api/auth/revoke (400 on missing token, revokes access/refresh/MCP tokens, 200 on unknown token)", async () => {
    const { handler, dispose } = makeIntegratedAuthApp()
    try {
      // 1. Missing/empty token -> 400 application/problem+json with code "invalid_request"
      for (const badReq of [
        new Request("https://openagents.com/api/auth/revoke", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({})
        }),
        new Request("https://openagents.com/api/auth/revoke", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ token: "   " })
        }),
        new Request("https://openagents.com/api/auth/revoke", {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          body: "token="
        }),
        new Request("https://openagents.com/api/auth/revoke", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: "{not-json"
        })
      ]) {
        const res = await handler(badReq)
        assert.strictEqual(res.status, 400)
        assert.include(res.headers.get("content-type") ?? "", "application/problem+json")
        const body = (await res.json()) as Record<string, unknown>
        assert.strictEqual(body["status"], 400)
        assert.strictEqual(body["code"], "invalid_request")
        assert.isString(body["detail"])
      }

      // 2. Unrecognized non-empty token -> 200 {"ok": true} per RFC 7009 §2.2
      const unknownRes = await handler(
        new Request("https://openagents.com/api/auth/revoke", {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          body: "token=not_a_real_token_xyz"
        })
      )
      assert.strictEqual(unknownRes.status, 200)
      assert.deepStrictEqual(await unknownRes.json(), { ok: true })

      // 3. Exchange issues a shared session family; revoking refresh_token via form-urlencoded kills BOTH refresh AND bearer access!
      const exchangeRes = await handler(
        new Request("https://openagents.com/api/auth/workos/exchange", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ code: "ok_family_1" })
        })
      )
      assert.strictEqual(exchangeRes.status, 200)
      const issued = (await exchangeRes.json()) as {
        access_token: string
        refresh_token: string
      }

      // Active before revocation
      const convBefore = await handler(
        new Request("https://openagents.com/api/v1/conversations", {
          headers: { authorization: `Bearer ${issued.access_token}` }
        })
      )
      assert.strictEqual(convBefore.status, 200)

      // Revoke via RFC 7009 application/x-www-form-urlencoded
      const revokeFormRes = await handler(
        new Request("https://openagents.com/api/auth/revoke", {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          body: `token=${encodeURIComponent(issued.refresh_token)}&token_type_hint=refresh_token`
        })
      )
      assert.strictEqual(revokeFormRes.status, 200)
      assert.deepStrictEqual(await revokeFormRes.json(), { ok: true })

      // Subsequent refresh immediately returns 401
      const refreshAfter = await handler(
        new Request("https://openagents.com/api/auth/refresh", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ refresh_token: issued.refresh_token })
        })
      )
      assert.strictEqual(refreshAfter.status, 401)

      // Subsequent bearer API call with the paired access_token immediately returns 401
      const convAfter = await handler(
        new Request("https://openagents.com/api/v1/conversations", {
          headers: { authorization: `Bearer ${issued.access_token}` }
        })
      )
      assert.strictEqual(convAfter.status, 401)

      // 4. Revoking via JSON body with an access_token also kills paired refresh_token
      const sharedPrincipal = {
        accountId: "wos_user_json_revoke",
        kind: "person" as const,
        label: "Bob",
        sessionId: "ses_json_revoke_family_1",
        workosUserId: "user_json_revoke",
        email: "bob@openagents.com"
      }
      const at = signNativeAccessToken(sharedPrincipal, TEST_SECRET)
      const rt = signNativeRefreshToken(sharedPrincipal, TEST_SECRET)

      const revokeJsonRes = await handler(
        new Request("https://openagents.com/api/auth/revoke", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ token: at, token_type_hint: "access_token" })
        })
      )
      assert.strictEqual(revokeJsonRes.status, 200)

      const rtAfter = await handler(
        new Request("https://openagents.com/api/auth/refresh", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ refresh_token: rt })
        })
      )
      assert.strictEqual(rtAfter.status, 401)

      // 5. Revoking a scoped oa_mcp1 token immediately rejects subsequent POST /mcp calls with 401
      const mcpTok = signMcpAccessToken(
        {
          accountId: "wos_user_mcp_revoke",
          sessionId: "ses_mcp_revoke_1",
          aud: "https://openagents.com/mcp",
          scopes: ["mcp:read"]
        },
        TEST_SECRET
      )
      const mcpBefore = await handler(
        new Request("https://openagents.com/mcp", {
          method: "POST",
          headers: {
            authorization: `Bearer ${mcpTok}`,
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
            "mcp-protocol-version": "2026-07-28"
          },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping", params: {} })
        })
      )
      assert.notStrictEqual(mcpBefore.status, 401)

      const revokeMcpRes = await handler(
        new Request("https://openagents.com/api/auth/revoke", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ token: mcpTok })
        })
      )
      assert.strictEqual(revokeMcpRes.status, 200)

      const mcpAfter = await handler(
        new Request("https://openagents.com/mcp", {
          method: "POST",
          headers: {
            authorization: `Bearer ${mcpTok}`,
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
            "mcp-protocol-version": "2026-07-28"
          },
          body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "ping", params: {} })
        })
      )
      assert.strictEqual(mcpAfter.status, 401)
    } finally {
      await dispose()
    }
  })

  it("aligns RFC 9728 resource_metadata between /api/v1/* and /mcp", async () => {
    const { handler, dispose } = makeIntegratedAuthApp()
    try {
      // Unauthenticated /api/v1/conversations challenges with /.well-known/oauth-protected-resource/api/v1
      const apiRes = await handler(new Request("https://openagents.com/api/v1/conversations"))
      assert.strictEqual(apiRes.status, 401)
      const apiWww = apiRes.headers.get("www-authenticate") ?? ""
      const apiMatch = /resource_metadata="([^"]+)"/.exec(apiWww)
      assert.isNotNull(apiMatch)
      assert.strictEqual(
        apiMatch![1],
        "https://openagents.com/.well-known/oauth-protected-resource/api/v1"
      )

      // Fetching that PRM returns resource: "https://openagents.com/api/v1"
      const apiPrmRes = await handler(new Request(apiMatch![1]!))
      assert.strictEqual(apiPrmRes.status, 200)
      const apiPrm = (await apiPrmRes.json()) as { resource: string }
      assert.strictEqual(apiPrm.resource, "https://openagents.com/api/v1")

      // Unauthenticated /mcp challenges with /.well-known/oauth-protected-resource/mcp
      const mcpRes = await handler(
        new Request("https://openagents.com/mcp", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} })
        })
      )
      assert.strictEqual(mcpRes.status, 401)
      const mcpWww = mcpRes.headers.get("www-authenticate") ?? ""
      const mcpMatch = /resource_metadata="([^"]+)"/.exec(mcpWww)
      assert.isNotNull(mcpMatch)
      assert.strictEqual(
        mcpMatch![1],
        "https://openagents.com/.well-known/oauth-protected-resource/mcp"
      )

      const mcpPrmRes = await handler(new Request(mcpMatch![1]!))
      assert.strictEqual(mcpPrmRes.status, 200)
      const mcpPrm = (await mcpPrmRes.json()) as { resource: string }
      assert.strictEqual(mcpPrm.resource, "https://openagents.com/mcp")
    } finally {
      await dispose()
    }
  })
})
