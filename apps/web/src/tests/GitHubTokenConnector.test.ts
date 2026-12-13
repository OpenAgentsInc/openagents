import { createHash } from "node:crypto"
import http from "node:http"
import type { AddressInfo } from "node:net"
import { GITHUB_TOOL_NAMES } from "@openagentsinc/agent/tools/githubTools.ts"
import { Effect, Layer, Redacted } from "effect"
import { HttpRouter, HttpServer } from "effect/http"
import { afterEach, describe, expect, it } from "vitest"
import { ApiRoutes } from "../server/apiRoutes.ts"
import { Auth, SESSION_COOKIE_NAME, signSessionToken } from "../server/Auth.ts"
import { EnvironmentStore } from "../server/EnvironmentStore.ts"
import { GitHubConnectionStore } from "../server/GitHubConnectionStore.ts"
import { GH_STATE_COOKIE_NAME } from "../server/http/apiRouteHelpers.ts"
import { WorkerBackend } from "../server/SandboxBridge.ts"
import { SessionEventStore } from "../server/SessionEventStore.ts"
import { SessionHub } from "../server/SessionHub.ts"
import { makeLocalGitHubCallbackBridgeHandler } from "../server/routes/githubAuthRoutes.ts"
import { WorkOSService } from "../server/WorkOSContract.ts"
import { WorkspaceService } from "../server/WorkspaceService.ts"

const prevGitHubApiBaseUrl = process.env["GITHUB_API_BASE_URL"]

afterEach(() => {
  if (prevGitHubApiBaseUrl === undefined) {
    delete process.env["GITHUB_API_BASE_URL"]
  } else {
    process.env["GITHUB_API_BASE_URL"] = prevGitHubApiBaseUrl
  }
})

describe("GitHub Personal Access Token Connector Routes (/api/integrations/github/token)", () => {
  it("verifies PAT against GitHub /user, stores encrypted without leaking secret bytes, and toggles toolsEnabled on save/delete", async () => {
    const validToken = "ghp_validConnectorSecret1234567890"
    const ghServer = http.createServer((req, res) => {
      const auth = String(req.headers["authorization"] ?? "")
      if (req.url === "/user" && auth === `Bearer ${validToken}`) {
        res.writeHead(200, {
          "content-type": "application/json",
          "x-oauth-scopes": "repo, read:user"
        })
        res.end(
          JSON.stringify({
            login: "octocat",
            name: "The Octocat",
            email: "octocat@github.com"
          })
        )
        return
      }
      if (req.url?.startsWith("/user/repos") && auth === `Bearer ${validToken}`) {
        res.writeHead(200, { "content-type": "application/json" })
        res.end(
          JSON.stringify([
            {
              full_name: "OpenAgentsInc/openagents",
              private: false,
              stargazers_count: 1400,
              default_branch: "main",
              description: "OpenAgents unified workspace"
            }
          ])
        )
        return
      }
      res.writeHead(401, { "content-type": "application/json" })
      res.end(JSON.stringify({ message: "Bad credentials" }))
    })

    await new Promise<void>((resolve) => ghServer.listen(0, "127.0.0.1", () => resolve()))
    const port = (ghServer.address() as AddressInfo).port
    process.env["GITHUB_API_BASE_URL"] = `http://127.0.0.1:${port}`

    const ghStore = GitHubConnectionStore.makeMemory({
      encryptionKey: Buffer.alloc(32, 0x42).toString("base64")
    })

    const appLayer = Layer.mergeAll(ApiRoutes, HttpServer.layerServices).pipe(
      Layer.provide(
        SessionHub.layer.pipe(
          Layer.provideMerge(
            Layer.mergeAll(
              Layer.succeed(
                Auth,
                Auth.make({
                  mode: "dev",
                  sessionSecret: "test_secret_32_bytes_minimum_padding!!",
                  apiTokens: new Map(),
                  defaultDevAccount: "acct_local_dev"
                })
              ),
              Layer.succeed(GitHubConnectionStore, ghStore),
              SessionEventStore.layerMemory,
              EnvironmentStore.layerMemory,
              Layer.succeed(
                WorkerBackend,
                WorkerBackend.makeRemote({
                  baseUrl: "https://sandbox.test",
                  token: "sbx_tok",
                  fetchImpl: async () => new Response("{}", { status: 200 })
                })
              ),
              WorkspaceService.layerFromEnv
            )
          )
        )
      ),
      Layer.provide(HttpServer.layerServices)
    )

    const { handler, dispose } = HttpRouter.toWebHandler(appLayer)
    try {
      // 1. Initially disconnected -> toolsEnabled: false
      const getInitial = await handler(
        new Request("http://localhost/api/integrations/github/token")
      )
      expect(getInitial.status).toBe(200)
      const initialJson = (await getInitial.json()) as Record<string, unknown>
      expect(initialJson).toMatchObject({
        ok: true,
        connected: false,
        login: null,
        toolsEnabled: false,
        toolNames: []
      })

      // 2. Invalid token -> rejected with 401 and NOT stored
      const postBad = await handler(
        new Request("http://localhost/api/integrations/github/token", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ token: "ghp_invalidToken0000000000" })
        })
      )
      expect(postBad.status).toBe(401)
      const badJson = (await postBad.json()) as Record<string, unknown>
      expect(String(badJson["error"] ?? "")).toContain("Invalid or expired GitHub token")

      // 3. Valid token -> verified, encrypted in store, toolsEnabled: true
      const postGood = await handler(
        new Request("http://localhost/api/integrations/github/token", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ token: validToken })
        })
      )
      expect(postGood.status).toBe(200)
      const goodRaw = await postGood.text()
      expect(goodRaw).not.toContain(validToken)
      const goodJson = JSON.parse(goodRaw) as Record<string, unknown>
      expect(goodJson).toMatchObject({
        ok: true,
        connected: true,
        source: "token",
        login: "octocat",
        scopes: ["repo", "read:user"],
        toolsEnabled: true,
        toolNames: [...GITHUB_TOOL_NAMES]
      })

      // Verify store holds encrypted token and decrypts cleanly for turn auth
      const stored = await Effect.runPromise(ghStore.get("acct_local_dev"))
      expect(stored).not.toBeNull()
      expect(Redacted.value(stored!.token)).toBe(validToken)
      expect(stored!.login).toBe("octocat")

      // 4. GET status reflects connected state with zero secret bytes
      const getConnected = await handler(
        new Request("http://localhost/api/integrations/github/token")
      )
      const connectedText = await getConnected.text()
      expect(connectedText).not.toContain(validToken)
      expect(JSON.parse(connectedText)).toMatchObject({
        ok: true,
        connected: true,
        source: "token",
        login: "octocat",
        toolsEnabled: true
      })

      // 4b. POST /api/integrations/github/tools/execute executes github_list_repos server-side
      const execConnected = await handler(
        new Request("http://localhost/api/integrations/github/tools/execute", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            toolName: "github_list_repos",
            arguments: { limit: 5 }
          })
        })
      )
      expect(execConnected.status).toBe(200)
      const execJson = (await execConnected.json()) as Record<string, unknown>
      expect(execJson["ok"]).toBe(true)
      expect(String(execJson["output"] ?? "")).toContain("OpenAgentsInc/openagents")
      expect(String(execJson["output"] ?? "")).not.toContain(validToken)

      // 5. DELETE removes token and disables GitHub tools
      const delRes = await handler(
        new Request("http://localhost/api/integrations/github/token", { method: "DELETE" })
      )
      expect(delRes.status).toBe(200)
      expect(await delRes.json()).toMatchObject({
        ok: true,
        connected: false,
        toolsEnabled: false,
        toolNames: []
      })
      expect(await Effect.runPromise(ghStore.get("acct_local_dev"))).toBeNull()

      // 6. Executing a GitHub tool when disconnected fails closed with 403
      const execDisconnected = await handler(
        new Request("http://localhost/api/integrations/github/tools/execute", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            toolName: "github_list_repos",
            arguments: {}
          })
        })
      )
      expect(execDisconnected.status).toBe(403)
    } finally {
      await dispose()
      await new Promise<void>((resolve) => ghServer.close(() => resolve()))
    }
  })

  it("completes zero-dependency WorkOS Pipes PKCE GitHub OAuth flow end-to-end and enables github_* tools", async () => {
    const sessionSecret = "test_secret_32_bytes_minimum_padding!!"
    const oauthToken = "gho_workosPipesOAuthToken987654321"
    let savedChallenge: string | null = null
    let pipesConnected = false

    const mockFetch: typeof fetch = async (input, init) => {
      const url = new URL(
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url
      )
      const method = (init?.method ?? "GET").toUpperCase()
      const rawBody = typeof init?.body === "string" ? JSON.parse(init.body) : {}

      if (url.origin === "https://workos.test") {
        if (url.pathname === "/data-integrations/github/authorize" && method === "POST") {
          expect(rawBody["user_id"]).toBe("user_workos_alice")
          expect(rawBody["return_to"]).toBe("http://localhost:5179/api/auth/workos/callback")
          expect(rawBody["code_challenge_method"]).toBe("S256")
          savedChallenge = String(rawBody["code_challenge"])
          return new Response(
            JSON.stringify({
              url: "https://api.workos.com/data-integrations/authorize-redirect?state=st_pipes_1",
              state: "st_pipes_1"
            }),
            { status: 200, headers: { "content-type": "application/json" } }
          )
        }
        if (url.pathname === "/data-integrations/finish" && method === "POST") {
          expect(rawBody["connect_code"]).toBe("cc_pipes_ok")
          const verifier = String(rawBody["code_verifier"] ?? "")
          const computed = createHash("sha256").update(verifier).digest("base64url")
          expect(computed).toBe(savedChallenge)
          pipesConnected = true
          return new Response(JSON.stringify({ ok: true }), {
            status: 200,
            headers: { "content-type": "application/json" }
          })
        }
        if (url.pathname === "/data-integrations/github/token" && method === "POST") {
          if (!pipesConnected) {
            return new Response(JSON.stringify({ active: false, error: "not_installed" }), {
              status: 200,
              headers: { "content-type": "application/json" }
            })
          }
          return new Response(
            JSON.stringify({
              active: true,
              access_token: {
                object: "access_token",
                access_token: oauthToken,
                scopes: ["repo", "read:user", "user:email"],
                missing_scopes: []
              }
            }),
            { status: 200, headers: { "content-type": "application/json" } }
          )
        }
        if (
          url.pathname === "/user_management/users/user_workos_alice/connected_accounts/github" &&
          method === "DELETE"
        ) {
          pipesConnected = false
          return new Response("", { status: 204 })
        }
      }

      if (url.origin === "https://gh-api.test" && url.pathname === "/user") {
        const authHeader = new Headers(init?.headers).get("authorization")
        if (authHeader === `Bearer ${oauthToken}`) {
          return new Response(
            JSON.stringify({
              id: 583231,
              login: "octocat",
              name: "The Octocat",
              email: "octocat@github.com"
            }),
            { status: 200, headers: { "content-type": "application/json" } }
          )
        }
        return new Response(JSON.stringify({ message: "Bad credentials" }), { status: 401 })
      }

      return new Response("Not found", { status: 404 })
    }

    const workos = WorkOSService.makeFromEnv(
      {
        WORKOS_API_KEY: "sk_test_fake",
        WORKOS_CLIENT_ID: "client_test_fake",
        WORKOS_API_ORIGIN: "https://workos.test",
        GITHUB_API_BASE_URL: "https://gh-api.test"
      },
      { fetchImpl: mockFetch }
    )
    const ghStore = GitHubConnectionStore.makeMemory({
      encryptionKey: Buffer.alloc(32, 0x42).toString("base64")
    })

    const appLayer = Layer.mergeAll(ApiRoutes, HttpServer.layerServices).pipe(
      Layer.provide(
        SessionHub.layer.pipe(
          Layer.provideMerge(
            Layer.mergeAll(
              Layer.succeed(
                Auth,
                Auth.make({
                  mode: "required",
                  sessionSecret,
                  apiTokens: new Map(),
                  defaultDevAccount: "acct_local_dev"
                })
              ),
              Layer.succeed(WorkOSService, workos),
              Layer.succeed(GitHubConnectionStore, ghStore),
              SessionEventStore.layerMemory,
              EnvironmentStore.layerMemory,
              Layer.succeed(
                WorkerBackend,
                WorkerBackend.makeRemote({
                  baseUrl: "https://sandbox.test",
                  token: "sbx_tok",
                  fetchImpl: async () => new Response("{}", { status: 200 })
                })
              ),
              WorkspaceService.layerFromEnv
            )
          )
        )
      ),
      Layer.provide(HttpServer.layerServices)
    )

    const sessionCookieVal = signSessionToken(
      {
        accountId: "acct_alice",
        kind: "person",
        workosUserId: "user_workos_alice",
        email: "alice@example.com",
        label: "Alice"
      },
      sessionSecret
    )
    const baseCookie = `${SESSION_COOKIE_NAME}=${sessionCookieVal}`

    const { handler, dispose } = HttpRouter.toWebHandler(appLayer)
    try {
      // 1. Start OAuth from Settings -> Connectors
      const connectRes = await handler(
        new Request(
          "http://localhost:5179/api/auth/github/connect?return_to=%2Fsettings%2Fconnectors",
          { headers: { cookie: baseCookie } }
        )
      )
      expect(connectRes.status).toBe(302)
      expect(connectRes.headers.get("location")).toBe(
        "https://api.workos.com/data-integrations/authorize-redirect?state=st_pipes_1"
      )
      const setCookie = connectRes.headers.get("set-cookie") ?? ""
      const pkceMatch = setCookie.match(/oa_gh_pkce=([^;]+)/)
      expect(pkceMatch).not.toBeNull()

      // 2. Callback from WorkOS Pipes finalizes connection via PKCE and redirects back to /settings/connectors
      const callbackRes = await handler(
        new Request(
          "http://localhost:5179/api/auth/workos/callback?connect_code=cc_pipes_ok&state=st_pipes_1",
          {
            headers: {
              cookie: `${baseCookie}; oa_gh_pkce=${pkceMatch![1]}`
            }
          }
        )
      )
      expect(callbackRes.status).toBe(302)
      expect(callbackRes.headers.get("location")).toBe("/settings/connectors")

      // 3. Status & credentials reflect connected @octocat and enable all 10 github_* tools
      const statusRes = await handler(
        new Request("http://localhost:5179/api/integrations/github/token", {
          headers: { cookie: baseCookie }
        })
      )
      expect(statusRes.status).toBe(200)
      expect(await statusRes.json()).toMatchObject({
        ok: true,
        connected: true,
        source: "oauth",
        login: "octocat",
        toolsEnabled: true,
        toolNames: [...GITHUB_TOOL_NAMES]
      })

      const meRes = await handler(
        new Request("http://localhost:5179/api/auth/me", {
          headers: { cookie: baseCookie }
        })
      )
      expect(meRes.status).toBe(200)
      const meJson = (await meRes.json()) as { github?: Record<string, unknown> }
      expect(meJson.github).toMatchObject({
        connected: true,
        login: "octocat"
      })

      const vended = await Effect.runPromise(
        workos.getGitHubCredentials({ userId: "user_workos_alice" })
      )
      expect(vended).not.toBeNull()
      expect(Redacted.value(vended!.token)).toBe(oauthToken)
      expect(vended!.login).toBe("octocat")

      // 4. Disconnect deletes WorkOS Pipes connected account and disables tools
      const discRes = await handler(
        new Request("http://localhost:5179/api/auth/github/disconnect", {
          method: "POST",
          headers: {
            cookie: baseCookie,
            "content-type": "application/json"
          },
          body: "{}"
        })
      )
      expect(discRes.status).toBe(200)

      const afterStatus = await handler(
        new Request("http://localhost:5179/api/integrations/github/token", {
          headers: { cookie: baseCookie }
        })
      )
      expect(await afterStatus.json()).toMatchObject({
        ok: true,
        connected: false,
        toolsEnabled: false,
        toolNames: []
      })
    } finally {
      await dispose()
    }
  })

  it("prefers direct GitHub OAuth on loopback origins when ghStore OAuth is configured and forwards :4301 callbacks back to :5179", async () => {
    const sessionSecret = "test_secret_32_bytes_minimum_padding!!"
    const localOauthToken = "gho_localDirectOAuthToken_999888777"
    let syncedToWorkos = false

    const mockFetch: typeof fetch = async (input, init) => {
      const url = new URL(
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url
      )
      const method = (init?.method ?? "GET").toUpperCase()
      const rawBody = typeof init?.body === "string" ? JSON.parse(init.body) : {}

      if (url.href === "https://github.com/login/oauth/access_token" && method === "POST") {
        expect(rawBody["client_id"]).toBe("Ov23li4imIdgVaij3d5x")
        expect(rawBody["code"]).toBe("gh_local_code_123")
        return new Response(
          JSON.stringify({
            access_token: localOauthToken,
            scope: "repo,read:user,user:email",
            token_type: "bearer"
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      }
      if (url.href === "https://api.github.com/user") {
        return new Response(
          JSON.stringify({
            id: 14167547,
            login: "AtlantisPleb",
            name: "Chris",
            email: "chris@openagents.com"
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      }
      if (
        url.origin === "https://workos.test" &&
        url.pathname === "/user_management/users/user_workos_chris/connected_accounts/github" &&
        method === "POST"
      ) {
        expect(rawBody["access_token"]).toBe(localOauthToken)
        syncedToWorkos = true
        return new Response(JSON.stringify({ id: "ca_1", state: "connected" }), {
          status: 200,
          headers: { "content-type": "application/json" }
        })
      }
      if (
        url.origin === "https://workos.test" &&
        url.pathname === "/data-integrations/github/authorize" &&
        method === "POST"
      ) {
        return new Response(
          JSON.stringify({
            url: "https://api.workos.com/data-integrations/prod-redirect",
            state: "st_prod"
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      }
      return new Response(JSON.stringify({ active: false, error: "not_installed" }), {
        status: 200,
        headers: { "content-type": "application/json" }
      })
    }

    const workos = WorkOSService.makeFromEnv(
      {
        WORKOS_API_KEY: "sk_test_staging",
        WORKOS_CLIENT_ID: "client_test_staging",
        WORKOS_API_ORIGIN: "https://workos.test"
      },
      { fetchImpl: mockFetch }
    )
    const ghStore = GitHubConnectionStore.makeMemory({
      clientId: "Ov23li4imIdgVaij3d5x",
      clientSecret: "local_secret_test",
      encryptionKey: Buffer.alloc(32, 0x33).toString("base64"),
      fetchImpl: mockFetch
    })

    const bridgePortServer = http.createServer(
      makeLocalGitHubCallbackBridgeHandler(() => sessionSecret, 4301)
    )
    await new Promise<void>((resolve) =>
      bridgePortServer.listen(0, "127.0.0.1", () => resolve())
    )
    const bridgePort = (bridgePortServer.address() as AddressInfo).port

    const appLayer = Layer.mergeAll(ApiRoutes, HttpServer.layerServices).pipe(
      Layer.provide(
        SessionHub.layer.pipe(
          Layer.provideMerge(
            Layer.mergeAll(
              Layer.succeed(
                Auth,
                Auth.make({
                  mode: "required",
                  sessionSecret,
                  apiTokens: new Map(),
                  defaultDevAccount: "acct_local_dev"
                })
              ),
              Layer.succeed(WorkOSService, workos),
              Layer.succeed(GitHubConnectionStore, ghStore),
              SessionEventStore.layerMemory,
              EnvironmentStore.layerMemory,
              Layer.succeed(
                WorkerBackend,
                WorkerBackend.makeRemote({
                  baseUrl: "https://sandbox.test",
                  token: "sbx_tok",
                  fetchImpl: async () => new Response("{}", { status: 200 })
                })
              ),
              WorkspaceService.layerFromEnv
            )
          )
        )
      ),
      Layer.provide(HttpServer.layerServices)
    )

    const sessionCookieVal = signSessionToken(
      {
        accountId: "acct_chris",
        kind: "person",
        workosUserId: "user_workos_chris",
        email: "chris@openagents.com",
        label: "Chris"
      },
      sessionSecret
    )
    const baseCookie = `${SESSION_COOKIE_NAME}=${sessionCookieVal}`

    const { handler, dispose } = HttpRouter.toWebHandler(appLayer)
    try {
      // 1. On loopback localhost:5179, prefers direct GitHub OAuth (omitting redirect_uri!)
      const connectRes = await handler(
        new Request(
          "http://localhost:5179/api/auth/github/connect?return_to=%2Fsettings%2Fconnectors",
          { headers: { cookie: baseCookie } }
        )
      )
      expect(connectRes.status).toBe(302)
      const ghAuthUrl = new URL(connectRes.headers.get("location") ?? "")
      expect(ghAuthUrl.origin).toBe("https://github.com")
      expect(ghAuthUrl.pathname).toBe("/login/oauth/authorize")
      expect(ghAuthUrl.searchParams.get("client_id")).toBe("Ov23li4imIdgVaij3d5x")
      expect(ghAuthUrl.searchParams.get("redirect_uri")).toBeNull()
      const state = ghAuthUrl.searchParams.get("state") ?? ""
      expect(state.length).toBeGreaterThan(20)
      const ghStateCookie = (connectRes.headers.get("set-cookie") ?? "").match(
        new RegExp(`${GH_STATE_COOKIE_NAME}=([^;]+)`)
      )?.[1]
      expect(ghStateCookie).toBe(state)

      // 2. Non-loopback production origin still prefers WorkOS Pipes PKCE
      const prodConnectRes = await handler(
        new Request(
          "https://openagents.com/api/auth/github/connect?return_to=%2Fsettings%2Fconnectors",
          { headers: { cookie: baseCookie } }
        )
      )
      expect(prodConnectRes.status).toBe(302)
      expect(prodConnectRes.headers.get("location")).toBe(
        "https://api.workos.com/data-integrations/prod-redirect"
      )

      // 3. GitHub redirects to 127.0.0.1:4301/auth/github/callback -> bridge forwards 302 to http://localhost:5179/auth/github/callback
      const bridgeRes = await fetch(
        `http://127.0.0.1:${bridgePort}/auth/github/callback?code=gh_local_code_123&state=${encodeURIComponent(state)}`,
        { redirect: "manual" }
      )
      expect(bridgeRes.status).toBe(302)
      const forwardedLocation = bridgeRes.headers.get("location") ?? ""
      expect(forwardedLocation).toBe(
        `http://localhost:5179/auth/github/callback?code=gh_local_code_123&state=${encodeURIComponent(state)}`
      )

      // 4. Forwarded callback on localhost:5179 exchanges code, saves encrypted token + syncs WorkOS Pipes, and redirects to /settings/connectors
      const cbRes = await handler(
        new Request(forwardedLocation, {
          headers: { cookie: `${baseCookie}; ${GH_STATE_COOKIE_NAME}=${ghStateCookie}` }
        })
      )
      expect(cbRes.status).toBe(302)
      expect(cbRes.headers.get("location")).toBe("/settings/connectors")
      expect(syncedToWorkos).toBe(true)

      const stored = await Effect.runPromise(ghStore.get("acct_chris"))
      expect(stored).not.toBeNull()
      expect(Redacted.value(stored!.token)).toBe(localOauthToken)
      expect(stored!.login).toBe("AtlantisPleb")
    } finally {
      await dispose()
      await new Promise<void>((resolve) => bridgePortServer.close(() => resolve()))
    }
  })
})
