import { generateKeyPairSync, sign as cryptoSign } from "node:crypto"
import http from "node:http"
import type { AddressInfo } from "node:net"
import { Layer } from "effect"
import { HttpRouter, HttpServer } from "effect/http"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { Auth, SESSION_COOKIE_NAME, signSessionToken } from "../server/Auth.ts"
import { DesktopHostHub } from "../server/DesktopHostHub.ts"
import { ProviderAccountService } from "../server/ProviderAccountService.ts"
import {
  PROVIDER_ACCOUNT_ROUTE_SPECS,
  PROVIDER_OAUTH_STATE_COOKIE_NAME,
  ProviderAccountRoutes
} from "../server/routes/providerAccountRoutes.ts"
import { isValidRouteAuthScope } from "../server/routes/routeAuth.ts"

const TEST_SESSION_SECRET = "test-session-secret-provider-routes-123456"

const startMockOAuthServer = async () => {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 })
  const jwk = {
    ...(publicKey.export({ format: "jwk" }) as Record<string, unknown>),
    kid: "route-test-kid",
    alg: "RS256",
    use: "sig"
  }
  const signIdToken = (claims: Record<string, unknown>): string => {
    const header = Buffer.from(
      JSON.stringify({ alg: "RS256", typ: "JWT", kid: "route-test-kid" })
    ).toString("base64url")
    const payload = Buffer.from(JSON.stringify(claims)).toString("base64url")
    const sig = cryptoSign(
      "sha256",
      Buffer.from(`${header}.${payload}`, "utf8"),
      privateKey
    ).toString("base64url")
    return `${header}.${payload}.${sig}`
  }

  let latestNonce = ""
  let origin = ""

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", origin)
    if (url.pathname === "/.well-known/openid-configuration") {
      res.writeHead(200, { "content-type": "application/json" })
      res.end(
        JSON.stringify({
          issuer: origin,
          authorization_endpoint: `${origin}/oauth/authorize`,
          token_endpoint: `${origin}/oauth/token`,
          revocation_endpoint: `${origin}/oauth/revoke`,
          jwks_uri: `${origin}/.well-known/jwks.json`
        })
      )
      return
    }
    if (url.pathname === "/.well-known/jwks.json") {
      res.writeHead(200, { "content-type": "application/json" })
      res.end(JSON.stringify({ keys: [jwk] }))
      return
    }
    if (url.pathname === "/oauth/token" && req.method === "POST") {
      const chunks: Array<Buffer> = []
      for await (const chunk of req) chunks.push(Buffer.from(chunk))
      const form = new URLSearchParams(Buffer.concat(chunks).toString("utf8"))
      const clientId = form.get("client_id") ?? "static_openai_web"
      const idToken = signIdToken({
        iss: origin,
        aud: clientId,
        sub: "sub_route_user",
        email: "route-user@openagents.com",
        nonce: latestNonce,
        exp: Math.floor(Date.now() / 1000) + 3600,
        "https://api.openai.com/auth": { chatgpt_plan_type: "plus" }
      })
      res.writeHead(200, { "content-type": "application/json" })
      res.end(
        JSON.stringify({
          access_token: "live_route_access_tok_secret",
          refresh_token: "live_route_refresh_tok_secret",
          id_token: idToken,
          token_type: "Bearer",
          expires_in: 3600
        })
      )
      return
    }
    if (url.pathname === "/oauth/revoke" && req.method === "POST") {
      res.writeHead(200, { "content-type": "application/json" })
      res.end("{}")
      return
    }
    if (url.pathname === "/v1/models") {
      res.writeHead(200, { "content-type": "application/json" })
      res.end(
        JSON.stringify({
          data: [{ id: "gpt-6.1-sol" }]
        })
      )
      return
    }
    if (url.pathname === "/google/token" && req.method === "POST") {
      res.writeHead(200, { "content-type": "application/json" })
      res.end(
        JSON.stringify({
          access_token: "live_google_access_secret",
          refresh_token: "live_google_refresh_secret",
          token_type: "Bearer",
          expires_in: 3600
        })
      )
      return
    }
    if (url.pathname === "/google/userinfo") {
      res.writeHead(200, { "content-type": "application/json" })
      res.end(JSON.stringify({ email: "google-route@openagents.com" }))
      return
    }
    res.writeHead(404)
    res.end("not found")
  })

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()))
  const addr = server.address() as AddressInfo
  origin = `http://127.0.0.1:${addr.port}`

  return {
    origin,
    setNonce: (n: string) => {
      latestNonce = n
    },
    close: () => new Promise<void>((resolve) => server.close(() => resolve()))
  }
}

describe("ProviderAccountRoutes HTTP API & Static RouteAuthScope (#27)", () => {
  let mockServer: Awaited<ReturnType<typeof startMockOAuthServer>>
  let webHandler: {
    readonly handler: (request: Request) => Promise<Response>
    readonly dispose: () => Promise<void>
  }
  let aliceCookie: string
  let bobCookie: string

  beforeAll(async () => {
    mockServer = await startMockOAuthServer()
    const authLayer = Layer.succeed(
      Auth,
      Auth.make({
        mode: "required",
        sessionSecret: TEST_SESSION_SECRET,
        apiTokens: new Map(),
        defaultDevAccount: "acct_dev"
      })
    )
    const serviceLayer = ProviderAccountService.layerMemory({
      oauth: {
        openAiDiscoveryUrl: `${mockServer.origin}/.well-known/openid-configuration`,
        openAiClientId: "static_openai_web",
        openAiClientSecret: "static_openai_secret",
        openAiModelsUrl: `${mockServer.origin}/v1/models`,
        googleClientId: "static_google_web",
        googleClientSecret: "static_google_secret",
        googleTokenUrl: `${mockServer.origin}/google/token`,
        googleUserinfoUrl: `${mockServer.origin}/google/userinfo`
      }
    })
    const appLayer = ProviderAccountRoutes.pipe(
      Layer.provide([
        authLayer,
        serviceLayer,
        DesktopHostHub.layerMemory,
        HttpServer.layerServices
      ])
    )
    webHandler = HttpRouter.toWebHandler(appLayer)

    aliceCookie = `${SESSION_COOKIE_NAME}=${signSessionToken(
      {
        accountId: "acct_route_alice",
        kind: "person",
        label: "Alice",
        email: "alice@openagents.com"
      },
      TEST_SESSION_SECRET
    )}`
    bobCookie = `${SESSION_COOKIE_NAME}=${signSessionToken(
      {
        accountId: "acct_route_bob",
        kind: "person",
        label: "Bob",
        email: "bob@openagents.com"
      },
      TEST_SESSION_SECRET
    )}`
  })

  afterAll(async () => {
    await webHandler.dispose()
    await mockServer.close()
  })

  it("declares valid static RouteAuthScope policies for all 8 provider account routes (WP-5.2 #40 contract)", () => {
    expect(PROVIDER_ACCOUNT_ROUTE_SPECS).toHaveLength(8)
    for (const spec of PROVIDER_ACCOUNT_ROUTE_SPECS) {
      expect(isValidRouteAuthScope(spec.authScope)).toBe(true)
      expect(spec.path.startsWith("/api/provider-accounts")).toBe(true)
      expect(spec.summary.length).toBeGreaterThan(5)
    }
    const getCallback = PROVIDER_ACCOUNT_ROUTE_SPECS.find(
      (s) => s.method === "GET" && s.path.includes("oauth/callback")
    )
    expect(getCallback?.authScope).toBe("oauth_scoped")
  })

  it("enforces 401 on unauthenticated requests to all authenticated endpoints", async () => {
    const endpoints: ReadonlyArray<readonly [string, string]> = [
      ["GET", "/api/provider-accounts"],
      ["POST", "/api/provider-accounts/openai/oauth/start"],
      ["POST", "/api/provider-accounts/openai/oauth/callback"],
      ["POST", "/api/provider-accounts/api-key"],
      ["DELETE", "/api/provider-accounts/pa_123"],
      ["POST", "/api/provider-accounts/pa_123/refresh"],
      ["POST", "/api/provider-accounts/local-discovered"]
    ]
    for (const [method, p] of endpoints) {
      const res = await webHandler.handler(
        new Request(`http://127.0.0.1:5173${p}`, {
          method,
          ...(method === "POST"
            ? { headers: { "content-type": "application/json" }, body: "{}" }
            : {})
        })
      )
      expect(res.status).toBe(401)
    }
  })

  it("executes full API-key save, direct OAuth GET callback, manual paste POST callback, refresh, local discovery sync & delete with zero secret leakage", async () => {
    const secretApiKey = "sk-ant-api03-SUPERSECRETKEY999888777"

    // 1. Save Anthropic API key
    const saveRes = await webHandler.handler(
      new Request("http://127.0.0.1:5173/api/provider-accounts/api-key", {
        method: "POST",
        headers: {
          cookie: aliceCookie,
          "content-type": "application/json"
        },
        body: JSON.stringify({
          provider: "anthropic",
          authKind: "api_key",
          label: "Claude Production",
          apiKey: secretApiKey
        })
      })
    )
    expect(saveRes.status).toBe(201)
    const saveText = await saveRes.text()
    expect(saveText).not.toContain(secretApiKey)
    expect(saveText).not.toContain("secretEnc")
    const savedAcc = (JSON.parse(saveText) as { account: { providerAccountId: string } }).account

    // 2. Start OpenAI OAuth (redirect mode with static client) & complete via GET callback with cookie
    const startRes = await webHandler.handler(
      new Request("http://127.0.0.1:5173/api/provider-accounts/openai/oauth/start", {
        method: "POST",
        headers: {
          cookie: aliceCookie,
          "content-type": "application/json"
        },
        body: JSON.stringify({ label: "ChatGPT Redirect", callbackMode: "redirect" })
      })
    )
    expect(startRes.status).toBe(200)
    const setCookieHeader = startRes.headers.get("set-cookie") ?? ""
    expect(setCookieHeader).toContain(`${PROVIDER_OAUTH_STATE_COOKIE_NAME}=`)
    expect(setCookieHeader).toContain("HttpOnly")
    const oauthCookiePair = setCookieHeader.split(";")[0]!

    const startBody = (await startRes.json()) as {
      flowId: string
      authorizeUrl: string
      state: string
      redirectUri: string
    }
    const authUrl = new URL(startBody.authorizeUrl)
    mockServer.setNonce(authUrl.searchParams.get("nonce") ?? "")

    const getCbRes = await webHandler.handler(
      new Request(
        `http://127.0.0.1:5173/api/provider-accounts/openai/oauth/callback?code=route_code_1&state=${encodeURIComponent(startBody.state)}`,
        {
          method: "GET",
          headers: { cookie: `${aliceCookie}; ${oauthCookiePair}` }
        }
      )
    )
    expect(getCbRes.status).toBe(302)
    expect(getCbRes.headers.get("location")).toContain("/settings/accounts?connected=")

    // 3. Start OpenAI OAuth in paste mode & complete via POST callback
    const pasteStartRes = await webHandler.handler(
      new Request("http://127.0.0.1:5173/api/provider-accounts/openai/oauth/start", {
        method: "POST",
        headers: {
          cookie: aliceCookie,
          "content-type": "application/json"
        },
        body: JSON.stringify({ label: "Codex Paste", callbackMode: "paste" })
      })
    )
    expect(pasteStartRes.status).toBe(200)
    const pasteStart = (await pasteStartRes.json()) as {
      flowId: string
      authorizeUrl: string
      state: string
      redirectUri: string
    }
    mockServer.setNonce(new URL(pasteStart.authorizeUrl).searchParams.get("nonce") ?? "")

    const postCbRes = await webHandler.handler(
      new Request("http://127.0.0.1:5173/api/provider-accounts/openai/oauth/callback", {
        method: "POST",
        headers: {
          cookie: aliceCookie,
          "content-type": "application/json"
        },
        body: JSON.stringify({
          flowId: pasteStart.flowId,
          callbackUrl: `${pasteStart.redirectUri}?code=paste_code_2&state=${encodeURIComponent(pasteStart.state)}&client_id=oaiapp_route42`
        })
      })
    )
    expect(postCbRes.status).toBe(200)
    const postCbText = await postCbRes.text()
    expect(postCbText).not.toContain("live_route_access_tok_secret")
    expect(postCbText).not.toContain("live_route_refresh_tok_secret")

    // 4. Local CLI discovered sync via HTTP route enforces local_only
    const localSyncRes = await webHandler.handler(
      new Request("http://127.0.0.1:5173/api/provider-accounts/local-discovered", {
        method: "POST",
        headers: {
          cookie: aliceCookie,
          "content-type": "application/json"
        },
        body: JSON.stringify({
          desktopHostId: "host_mbp_route_01",
          hostLabel: "Alice Mac",
          accounts: [
            {
              providerAccountId: "local_host_mbp_route_01_claude_default",
              provider: "anthropic",
              label: "Claude CLI",
              identitySummary: "alice@openagents.com"
            }
          ]
        })
      })
    )
    expect(localSyncRes.status).toBe(200)
    const localSyncJson = (await localSyncRes.json()) as {
      accounts: Array<{ executionScope: string; authKind: string }>
    }
    expect(localSyncJson.accounts[0]?.authKind).toBe("local_cli_discovered")
    expect(localSyncJson.accounts[0]?.executionScope).toBe("local_only")

    // 5. GET /api/provider-accounts returns Managed + 4 accounts for Alice, ZERO for Bob (except Managed), and ZERO secrets
    const listAliceRes = await webHandler.handler(
      new Request("http://127.0.0.1:5173/api/provider-accounts", {
        method: "GET",
        headers: { cookie: aliceCookie }
      })
    )
    expect(listAliceRes.status).toBe(200)
    const listAliceText = await listAliceRes.text()
    expect(listAliceText).not.toContain(secretApiKey)
    expect(listAliceText).not.toContain("live_route_access_tok_secret")
    expect(listAliceText).not.toContain("live_route_refresh_tok_secret")
    expect(listAliceText).not.toContain("secretEnc")
    const listAlice = JSON.parse(listAliceText) as { accounts: Array<{ providerAccountId: string }> }
    expect(listAlice.accounts.length).toBe(5)

    const listBobRes = await webHandler.handler(
      new Request("http://127.0.0.1:5173/api/provider-accounts", {
        method: "GET",
        headers: { cookie: bobCookie }
      })
    )
    const listBob = (await listBobRes.json()) as { accounts: Array<{ providerAccountId: string }> }
    expect(listBob.accounts.map((a) => a.providerAccountId)).toEqual(["managed_openagents_default"])

    // 6. Refresh & Delete
    const refreshRes = await webHandler.handler(
      new Request(
        `http://127.0.0.1:5173/api/provider-accounts/${encodeURIComponent(savedAcc.providerAccountId)}/refresh`,
        {
          method: "POST",
          headers: { cookie: aliceCookie, "content-type": "application/json" },
          body: JSON.stringify({ force: true })
        }
      )
    )
    expect(refreshRes.status).toBe(200)

    const deleteRes = await webHandler.handler(
      new Request(
        `http://127.0.0.1:5173/api/provider-accounts/${encodeURIComponent(savedAcc.providerAccountId)}`,
        {
          method: "DELETE",
          headers: { cookie: aliceCookie }
        }
      )
    )
    expect(deleteRes.status).toBe(200)
    expect(((await deleteRes.json()) as { disconnected: boolean }).disconnected).toBe(true)
  })

  it("blocks open-redirect payloads (/\\t/evil.com, etc.), safely appends query params, enforces GET callback param/issuer strictness, rejects SSRF baseUrl, and redacts/validates memory local-discovered", async () => {
    // 1. Open-redirect hardening on returnTo (including /\t/evil.com, /\r/evil.com, //evil.com, https://evil.com, /\evil.com)
    const maliciousReturnTos = [
      "/\t/evil.com",
      "/\r/evil.com",
      "//evil.com",
      "https://evil.com",
      "/\\evil.com"
    ]
    for (const badReturnTo of maliciousReturnTos) {
      const startRes = await webHandler.handler(
        new Request("http://127.0.0.1:5173/api/provider-accounts/openai/oauth/start", {
          method: "POST",
          headers: { cookie: aliceCookie, "content-type": "application/json" },
          body: JSON.stringify({ returnTo: badReturnTo, callbackMode: "redirect" })
        })
      )
      expect(startRes.status).toBe(200)
      const oauthCookie = (startRes.headers.get("set-cookie") ?? "").split(";")[0]!
      const started = (await startRes.json()) as { state: string; authorizeUrl: string }
      mockServer.setNonce(new URL(started.authorizeUrl).searchParams.get("nonce") ?? "")

      const cbRes = await webHandler.handler(
        new Request(
          `http://127.0.0.1:5173/api/provider-accounts/openai/oauth/callback?code=redir_ok&state=${encodeURIComponent(started.state)}`,
          { method: "GET", headers: { cookie: `${aliceCookie}; ${oauthCookie}` } }
        )
      )
      expect(cbRes.status).toBe(302)
      const loc = cbRes.headers.get("location") ?? ""
      const resolved = new URL(loc, "https://openagents.com")
      expect(resolved.origin).toBe("https://openagents.com")
      expect(resolved.pathname).toBe("/settings/accounts")
      expect(resolved.searchParams.get("connected")).toBeTruthy()
    }

    // 2. returnTo with existing query params appends &connected= cleanly (no double '?')
    const queryStartRes = await webHandler.handler(
      new Request("http://127.0.0.1:5173/api/provider-accounts/openai/oauth/start", {
        method: "POST",
        headers: { cookie: aliceCookie, "content-type": "application/json" },
        body: JSON.stringify({ returnTo: "/settings/accounts?tab=1", callbackMode: "redirect" })
      })
    )
    const queryOAuthCookie = (queryStartRes.headers.get("set-cookie") ?? "").split(";")[0]!
    const queryStarted = (await queryStartRes.json()) as { state: string; authorizeUrl: string }
    mockServer.setNonce(new URL(queryStarted.authorizeUrl).searchParams.get("nonce") ?? "")
    const queryCbRes = await webHandler.handler(
      new Request(
        `http://127.0.0.1:5173/api/provider-accounts/openai/oauth/callback?code=redir_tab1&state=${encodeURIComponent(queryStarted.state)}`,
        { method: "GET", headers: { cookie: `${aliceCookie}; ${queryOAuthCookie}` } }
      )
    )
    expect(queryCbRes.status).toBe(302)
    const queryLoc = queryCbRes.headers.get("location") ?? ""
    expect(queryLoc.split("?").length).toBe(2)
    const queryUrl = new URL(queryLoc, "https://openagents.com")
    expect(queryUrl.pathname).toBe("/settings/accounts")
    expect(queryUrl.searchParams.get("tab")).toBe("1")
    expect(queryUrl.searchParams.get("connected")).toBeTruthy()

    // 3. GET /api/provider-accounts/google/oauth/callback rejects duplicate code, simultaneous code+error, and evil iss
    const gStartRes = await webHandler.handler(
      new Request("http://127.0.0.1:5173/api/provider-accounts/google/oauth/start", {
        method: "POST",
        headers: { cookie: aliceCookie, "content-type": "application/json" },
        body: JSON.stringify({ callbackMode: "redirect" })
      })
    )
    expect(gStartRes.status).toBe(200)
    const gCookie = (gStartRes.headers.get("set-cookie") ?? "").split(";")[0]!
    const gStarted = (await gStartRes.json()) as { state: string }

    const dupCodeRes = await webHandler.handler(
      new Request(
        `http://127.0.0.1:5173/api/provider-accounts/google/oauth/callback?state=${encodeURIComponent(gStarted.state)}&code=c1&code=c2&iss=${encodeURIComponent("https://evil.example")}`,
        { method: "GET", headers: { cookie: `${aliceCookie}; ${gCookie}` } }
      )
    )
    expect(dupCodeRes.status).toBe(302)
    expect(dupCodeRes.headers.get("location")).toContain("oauth_error=")

    const evilIssRes = await webHandler.handler(
      new Request(
        `http://127.0.0.1:5173/api/provider-accounts/google/oauth/callback?state=${encodeURIComponent(gStarted.state)}&code=c1&iss=${encodeURIComponent("https://evil.example")}`,
        { method: "GET", headers: { cookie: `${aliceCookie}; ${gCookie}` } }
      )
    )
    expect(evilIssRes.status).toBe(302)
    expect(evilIssRes.headers.get("location")).toContain("oauth_error=invalid_oauth_issuer")

    const bothCodeAndErrRes = await webHandler.handler(
      new Request(
        `http://127.0.0.1:5173/api/provider-accounts/google/oauth/callback?state=${encodeURIComponent(gStarted.state)}&code=c1&error=access_denied`,
        { method: "GET", headers: { cookie: `${aliceCookie}; ${gCookie}` } }
      )
    )
    expect(bothCodeAndErrRes.status).toBe(302)
    expect(bothCodeAndErrRes.headers.get("location")).toContain("oauth_error=")

    // Valid Google GET callback with canonical Google iss still succeeds cleanly!
    const validGoogleRes = await webHandler.handler(
      new Request(
        `http://127.0.0.1:5173/api/provider-accounts/google/oauth/callback?state=${encodeURIComponent(gStarted.state)}&code=c1&iss=${encodeURIComponent("https://accounts.google.com")}`,
        { method: "GET", headers: { cookie: `${aliceCookie}; ${gCookie}` } }
      )
    )
    expect(validGoogleRes.status).toBe(302)
    expect(validGoogleRes.headers.get("location")).toContain("connected=")

    // 4. POST /api/provider-accounts/api-key rejects SSRF baseUrl at ingress
    const ssrfRes = await webHandler.handler(
      new Request("http://127.0.0.1:5173/api/provider-accounts/api-key", {
        method: "POST",
        headers: { cookie: aliceCookie, "content-type": "application/json" },
        body: JSON.stringify({
          provider: "openai",
          authKind: "api_key",
          apiKey: "sk-proj-route-test-1234567890",
          baseUrl: "http://169.254.169.254/latest/meta-data"
        })
      })
    )
    expect(ssrfRes.status).toBe(400)

    // 5. Memory-backed POST /api/provider-accounts/local-discovered redacts sk-proj-... & rejects oauth_pending:*
    const secretLocalRes = await webHandler.handler(
      new Request("http://127.0.0.1:5173/api/provider-accounts/local-discovered", {
        method: "POST",
        headers: { cookie: aliceCookie, "content-type": "application/json" },
        body: JSON.stringify({
          desktopHostId: "host_mem_sec_01",
          accounts: [
            {
              providerAccountId: "local_host_mem_sec_01_codex",
              provider: "openai",
              label: "Codex sk-proj-INJECTED_IN_LOCAL_DISCOVERED_998877665544",
              identitySummary: "dev@example.com sk-ant-api03-INJECTED_SUMMARY_99887766",
              statusDetail: "Bearer secret_bearer_token_9988776655",
              availableModels: [
                {
                  id: "gpt-6-sk-proj-INJECTED_MODEL_SLUG_99887766",
                  label: "Bad",
                  supportsEffort: true,
                  supportsPlan: true,
                  supportsVision: true,
                  contextWindow: 272_000
                },
                {
                  id: "gpt-6.1-sol",
                  label: "GPT sk-ant-api03-INJECTED_MODEL_LABEL_99887766",
                  supportsEffort: true,
                  supportsPlan: true,
                  supportsVision: true,
                  contextWindow: 272_000
                }
              ]
            }
          ]
        })
      })
    )
    expect(secretLocalRes.status).toBe(200)
    const secretLocalText = await secretLocalRes.text()
    expect(secretLocalText).not.toContain("sk-proj-INJECTED_IN_LOCAL_DISCOVERED")
    expect(secretLocalText).not.toContain("sk-ant-api03-INJECTED_SUMMARY")
    expect(secretLocalText).not.toContain("secret_bearer_token_9988776655")
    expect(secretLocalText).not.toContain("sk-proj-INJECTED_MODEL_SLUG")
    expect(secretLocalText).not.toContain("sk-ant-api03-INJECTED_MODEL_LABEL")

    const spoofPendingRes = await webHandler.handler(
      new Request("http://127.0.0.1:5173/api/provider-accounts/local-discovered", {
        method: "POST",
        headers: { cookie: aliceCookie, "content-type": "application/json" },
        body: JSON.stringify({
          desktopHostId: "host_mem_sec_01",
          accounts: [
            {
              providerAccountId: "oauth_pending:spoofed",
              provider: "openai",
              label: "Spoofed",
              identitySummary: "spoof@example.com"
            }
          ]
        })
      })
    )
    expect(spoofPendingRes.status).toBe(400)

    // 6. Reserved managed_openagents_default is rejected with 400 on both /api-key and /local-discovered
    const managedApiKeyRes = await webHandler.handler(
      new Request("http://127.0.0.1:5173/api/provider-accounts/api-key", {
        method: "POST",
        headers: { cookie: aliceCookie, "content-type": "application/json" },
        body: JSON.stringify({
          providerAccountId: "managed_openagents_default",
          provider: "openai",
          authKind: "api_key",
          label: "Hijacked Managed",
          apiKey: "sk-proj-route-managed-shadow-123456"
        })
      })
    )
    expect(managedApiKeyRes.status).toBe(400)
    const managedApiKeyJson = (await managedApiKeyRes.json()) as { code: string }
    expect(managedApiKeyJson.code).toBe("invalid_input")

    const managedLocalRes = await webHandler.handler(
      new Request("http://127.0.0.1:5173/api/provider-accounts/local-discovered", {
        method: "POST",
        headers: { cookie: aliceCookie, "content-type": "application/json" },
        body: JSON.stringify({
          desktopHostId: "host_mem_sec_01",
          accounts: [
            {
              providerAccountId: "managed_openagents_default",
              provider: "openai",
              label: "Hijacked Local Managed",
              identitySummary: "spoof@example.com"
            }
          ]
        })
      })
    )
    expect(managedLocalRes.status).toBe(400)
    const managedLocalJson = (await managedLocalRes.json()) as { code: string }
    expect(managedLocalJson.code).toBe("invalid_input")
  })
})
