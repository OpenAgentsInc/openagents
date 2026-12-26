import { Effect, Layer } from "effect"
import { HttpRouter, HttpServer, HttpServerResponse } from "effect/http"
import { describe, expect, it } from "vitest"
import {
  DEFAULT_PRERELEASE_LAUNCH_AT_ISO,
  formatPrereleaseCountdown,
  isApiConsoleApiPath,
  isApiConsoleLegalPath,
  isApiConsolePagePath,
  isApiConsolePublicEnabled,
  isPrereleaseApiPath,
  isPrereleaseApprovedPrincipal,
  isPrereleaseBypassPath,
  isPrereleaseModeEnabled,
  renderPrereleaseSplashHtml,
  resolvePrereleaseLaunchAtMs
} from "../server/prereleaseGate.ts"
import { Auth, signSessionToken, type AuthPrincipal } from "../server/Auth.ts"
import { makeChatAuthGuard } from "../server/chatAuthGuard.ts"

const makePrincipal = (overrides: Partial<AuthPrincipal> = {}): AuthPrincipal => ({
  accountId: "acct_user_1",
  kind: "person",
  label: "User",
  email: "someone@example.com",
  authMethod: "session_cookie",
  ...overrides
})

describe("Prerelease Gate & Coming Soon Splash", () => {
  it("resolves OA_PRERELEASE_MODE env overrides and defaultEnabled cleanly", () => {
    expect(isPrereleaseModeEnabled({}, false)).toBe(false)
    expect(isPrereleaseModeEnabled({}, true)).toBe(true)
    expect(isPrereleaseModeEnabled({ OA_PRERELEASE_MODE: "1" }, false)).toBe(true)
    expect(isPrereleaseModeEnabled({ OA_PRERELEASE_MODE: "0" }, true)).toBe(false)
    expect(isPrereleaseModeEnabled({ OA_PRERELEASE_MODE: "false" }, true)).toBe(false)
  })

  it("approves chris@openagents.com automatically and supports extra allowlisted emails/accounts", () => {
    expect(isPrereleaseApprovedPrincipal(null, {})).toBe(false)
    expect(
      isPrereleaseApprovedPrincipal(makePrincipal({ email: "stranger@example.com" }), {})
    ).toBe(false)
    expect(
      isPrereleaseApprovedPrincipal(makePrincipal({ email: "chris@openagents.com" }), {})
    ).toBe(true)
    expect(
      isPrereleaseApprovedPrincipal(
        makePrincipal({ email: "beta@example.com" }),
        { OA_PRERELEASE_ALLOWED_EMAILS: "alpha@example.com, beta@example.com" }
      )
    ).toBe(true)
    expect(
      isPrereleaseApprovedPrincipal(
        makePrincipal({ accountId: "npub_beta_1", email: undefined }),
        { OA_PRERELEASE_ALLOWED_ACCOUNTS: "npub_beta_1" }
      )
    ).toBe(true)
    expect(
      isPrereleaseApprovedPrincipal(
        makePrincipal({
          accountId: "agent_deadbeef01",
          email: undefined,
          authMethod: "bearer",
          meshApiKeyId: "mkey_live_1234"
        }),
        {}
      )
    ).toBe(true)
  })

  it("bypasses auth, JWKS/OIDC discovery, static assets, and webhooks while gating /status, blog, docs, marketing, and app routes", () => {
    expect(isPrereleaseBypassPath("/login")).toBe(true)
    expect(isPrereleaseBypassPath("/api/auth/workos/start")).toBe(true)
    expect(isPrereleaseBypassPath("/.well-known/jwks.json")).toBe(true)
    expect(isPrereleaseBypassPath("/.well-known/openid-configuration")).toBe(true)
    expect(isPrereleaseBypassPath("/.well-known/oauth-authorization-server")).toBe(true)
    expect(isPrereleaseBypassPath("/assets/index.js")).toBe(true)
    expect(isPrereleaseBypassPath("/fonts/PsionicSans-Variable.woff2")).toBe(true)
    expect(isPrereleaseBypassPath("/update/api/latest/desktop/openagents/latest-mac.yml")).toBe(true)
    expect(isPrereleaseBypassPath("/AGENTS.md")).toBe(true)
    expect(isPrereleaseBypassPath("/skill.md")).toBe(true)
    expect(isPrereleaseBypassPath("/agents/register.md")).toBe(true)
    expect(isPrereleaseBypassPath("/llms.txt")).toBe(true)
    expect(isPrereleaseBypassPath("/auth.md")).toBe(true)
    expect(isPrereleaseBypassPath("/api/v1/models")).toBe(true)
    expect(isPrereleaseBypassPath("/api/auth/agent/register")).toBe(true)

    expect(isPrereleaseBypassPath("/status")).toBe(false)
    expect(isPrereleaseBypassPath("/api/status/snapshot")).toBe(false)
    expect(isPrereleaseBypassPath("/api/status/stream")).toBe(false)
    expect(isPrereleaseBypassPath("/")).toBe(false)
    expect(isPrereleaseBypassPath("/blog")).toBe(false)
    expect(isPrereleaseBypassPath("/blog/introducing-psionic-qwen-4-abliterated")).toBe(false)
    expect(isPrereleaseBypassPath("/docs/quickstart")).toBe(false)
    expect(isPrereleaseBypassPath("/models")).toBe(false)
    expect(isPrereleaseBypassPath("/swarm")).toBe(false)
    expect(isPrereleaseBypassPath("/chat")).toBe(false)
    expect(isPrereleaseBypassPath("/dashboard")).toBe(false)
    expect(isPrereleaseApiPath("/api/status/snapshot")).toBe(true)
    expect(isPrereleaseApiPath("/api/v1/chat/completions")).toBe(true)
    expect(isPrereleaseApiPath("/openapi.json")).toBe(true)
  })

  it("formats countdown to Dec 14 2:00 PM CT and renders Opening Soon splash without brand label or status/blog links", () => {
    expect(resolvePrereleaseLaunchAtMs({})).toBe(Date.parse(DEFAULT_PRERELEASE_LAUNCH_AT_ISO))
    expect(formatPrereleaseCountdown(97_855_000)).toBe("01:03:10:55")
    expect(formatPrereleaseCountdown(3_665_000)).toBe("00:01:01:05")
    expect(formatPrereleaseCountdown(-5000)).toBe("00:00:00:00")

    const loggedOutHtml = renderPrereleaseSplashHtml({
      launchAtMs: Date.parse("2026-12-14T20:00:00Z"),
      nowMs: Date.parse("2026-12-13T16:49:05Z")
    })
    expect(loggedOutHtml).toContain("Opening soon")
    expect(loggedOutHtml).not.toContain("Coming soon")
    expect(loggedOutHtml).not.toContain('<div class="brand">OpenAgents</div>')
    expect(loggedOutHtml).toContain("01:03:10:55")
    expect(loggedOutHtml).toContain('data-target-ms="1797278400000"')
    expect(loggedOutHtml).toContain("overscroll-behavior: none;")
    expect(loggedOutHtml).toContain("position: fixed;")
    expect(loggedOutHtml).not.toContain('href="/login"')
    expect(loggedOutHtml).not.toContain("Log in")
    expect(loggedOutHtml).not.toContain("OpenAgents is in private preview.")
    expect(loggedOutHtml).not.toContain('href="/status"')
    expect(loggedOutHtml).not.toContain("/blog")
    expect(loggedOutHtml).not.toContain("/docs")

    const unapprovedHtml = renderPrereleaseSplashHtml({ signedInEmail: "guest@example.com" })
    expect(unapprovedHtml).toContain("Private preview")
    expect(unapprovedHtml).toContain("guest@example.com")
    expect(unapprovedHtml).toContain("Log out")
    expect(unapprovedHtml).not.toContain('href="/status"')
    expect(unapprovedHtml).not.toContain('href="/console"')

    const consoleRestrictedHtml = renderPrereleaseSplashHtml({
      signedInEmail: "guest@example.com",
      consoleHref: "/console"
    })
    expect(consoleRestrictedHtml).toContain('href="/console"')
    expect(consoleRestrictedHtml).toContain("API Console")
  })

  it("classifies API Console Launch allowlists cleanly while keeping project chat and non-console APIs gated", () => {
    expect(isApiConsolePublicEnabled({}, false)).toBe(false)
    expect(isApiConsolePublicEnabled({}, true)).toBe(true)
    expect(isApiConsolePublicEnabled({ OA_API_CONSOLE_LAUNCH: "1" }, false)).toBe(true)
    expect(isApiConsolePublicEnabled({ OA_API_CONSOLE_LAUNCH: "0" }, true)).toBe(false)

    expect(isApiConsoleLegalPath("/terms")).toBe(true)
    expect(isApiConsoleLegalPath("/privacy")).toBe(true)
    expect(isApiConsoleLegalPath("/models")).toBe(true)
    expect(isApiConsoleLegalPath("/models/pq4a")).toBe(true)
    expect(isApiConsoleLegalPath("/models/zealot")).toBe(true)
    expect(isApiConsoleLegalPath("/docs/models/psionic-qwen-4")).toBe(true)
    expect(isApiConsoleLegalPath("/docs/models/psionic-zealot")).toBe(true)
    expect(isApiConsoleLegalPath("/blog/introducing-psionic-qwen-4-abliterated")).toBe(true)
    expect(isApiConsoleLegalPath("/blog/frozen-exact-core-tassadar-zeratul-coalesce-3d")).toBe(true)
    expect(isApiConsoleLegalPath("/api/mesh/pirateface/by-sha256")).toBe(true)
    expect(isApiConsoleLegalPath("/chat")).toBe(false)

    for (const allowed of [
      "/console",
      "/playground",
      "/settings",
      "/settings/api-keys",
      "/settings/usage",
      "/settings/billing",
      "/settings/rate-limits",
      "/settings/members",
      "/settings/workspaces",
      "/settings/privacy",
      "/settings/accounts",
      "/docs",
      "/docs/api",
      "/pricing",
      "/models",
      "/models/pq4a",
      "/status"
    ]) {
      expect(isApiConsolePagePath(allowed), `${allowed} should be allowed in API console launch`).toBe(true)
    }

    for (const gated of [
      "/",
      "/chat",
      "/chat/123",
      "/c/123",
      "/dashboard",
      "/projects",
      "/projects/proj_1",
      "/inbox",
      "/teams",
      "/environments",
      "/settings/connectors",
      "/settings/notifications",
      "/settings/diagnostics",
      "/mesh",
      "/mesh/forge",
      "/blog",
      "/sarah",
      "/download"
    ]) {
      expect(isApiConsolePagePath(gated), `${gated} must stay gated`).toBe(false)
    }

    for (const allowedApi of [
      "/api/billing/profile",
      "/api/billing/history",
      "/api/billing/portal",
      "/api/credits/checkout",
      "/api/credits/redeem",
      "/api/mesh/api-keys",
      "/api/mesh/api-keys/mkey_1",
      "/api/v1/chat/completions",
      "/api/v1/completions",
      "/api/v1/messages",
      "/api/v1/responses",
      "/api/v1/checkpoints",
      "/api/v1/account/balance",
      "/api/v1/account/auto-recharge",
      "/api/v1/usage/summary",
      "/api/v1/usage/team-savings",
      "/api/v1/invoke",
      "/mcp",
      "/mcp/sse",
      "/api/teams",
      "/api/teams/team_1",
      "/api/teams/team_1/members",
      "/api/teams/team_1/members/acct_2",
      "/api/teams/invitations/inv_1",
      "/api/teams/invitations/inv_1/accept",
      "/api/projects",
      "/api/projects/p1",
      "/v1/messages",
      "/openapi.json"
    ]) {
      expect(isApiConsoleApiPath(allowedApi), `${allowedApi} should be allowed`).toBe(true)
    }

    for (const gatedApi of [
      "/api/conversations",
      "/api/v1/conversations",
      "/api/v1/sync",
      "/api/v1/account/stream",
      "/api/environments",
      "/api/teams/team_1/docs",
      "/api/teams/team_1/slack",
      "/api/teams/team_1/operators",
      "/api/teams/team_1/alignment/runs",
      "/api/mesh/forge/jobs",
      "/api/workbench/files"
    ]) {
      expect(isApiConsoleApiPath(gatedApi), `${gatedApi} must stay gated`).toBe(false)
    }
  })

  it("enforces API Console Launch HTTP guard end-to-end (countdown on /, auth-required console, gated chat)", async () => {
    const secret = "test-session-secret-0123456789abcdef"
    const regularCookie = `oa_session=${signSessionToken(
      {
        accountId: "wos_regular_user",
        kind: "person",
        label: "Regular User",
        email: "dev@example.com",
        workosUserId: "user_regular"
      },
      secret
    )}`
    const adminCookie = `oa_session=${signSessionToken(
      {
        accountId: "wos_admin_user",
        kind: "person",
        label: "Christopher David",
        email: "chris@openagents.com",
        workosUserId: "user_admin"
      },
      secret
    )}`

    const EchoRoutes = HttpRouter.addAll(
      Effect.succeed([
        HttpRouter.route("*", "/*", (req) =>
          Effect.succeed(HttpServerResponse.text(`OK:${req.method}:${new URL(req.url, "http://localhost").pathname}`))
        )
      ])
    )

    const AuthLayer = Layer.succeed(
      Auth,
      Auth.make({
        mode: "required",
        sessionSecret: secret,
        apiTokens: new Map(),
        defaultDevAccount: "dev_local"
      })
    )

    const { handler, dispose } = HttpRouter.toWebHandler(
      Layer.mergeAll(
        makeChatAuthGuard({ prereleaseDefault: true, apiConsoleDefault: true }),
        EchoRoutes
      ).pipe(Layer.provide(Layer.mergeAll(AuthLayer, HttpServer.layerServices)))
    )

    try {
      // 1. Unauthenticated `/` shows countdown splash (200)
      const rootAnon = await handler(new Request("http://localhost/"))
      expect(rootAnon.status).toBe(200)
      expect(await rootAnon.text()).toContain("Opening soon")

      // 2. Unauthenticated API Console pages redirect 302 -> /login?next=...
      for (const path of ["/console", "/playground?model=psionic-qwen4", "/settings/api-keys", "/settings/billing"]) {
        const res = await handler(new Request(`http://localhost${path}`))
        expect(res.status, `anon ${path}`).toBe(302)
        expect(res.headers.get("location")).toBe(`/login?next=${encodeURIComponent(path)}`)
      }

      // 3. Unauthenticated legal & public PQ4A model card pages stay readable without login
      for (const pubPath of [
        "/terms",
        "/models",
        "/models/pq4a",
        "/docs/models/psionic-qwen-4",
        "/blog/introducing-psionic-qwen-4-abliterated",
        "/api/mesh/pirateface/by-sha256?sha256=50236401a20723a7291ce830ea0a22357ec8625dd26fcc4dd7a0a45b0184a62a"
      ]) {
        const pubRes = await handler(new Request(`http://localhost${pubPath}`))
        expect(pubRes.status, `anon public ${pubPath}`).toBe(200)
      }

      // 4. Unauthenticated project chat routes redirect to `/` countdown
      for (const path of ["/chat", "/projects", "/dashboard"]) {
        const res = await handler(new Request(`http://localhost${path}`))
        expect(res.status, `anon ${path}`).toBe(302)
        expect(res.headers.get("location")).toBe("/")
      }

      // 5. Unauthenticated API Console APIs fail closed with 401; chat APIs return 403 prerelease_restricted
      const billingAnon = await handler(new Request("http://localhost/api/billing/profile"))
      expect(billingAnon.status).toBe(401)
      const chatApiAnon = await handler(new Request("http://localhost/api/v1/conversations"))
      expect(chatApiAnon.status).toBe(403)

      // 6. Regular signed-in user: `/` stays countdown (200), API Console pages & APIs work (200)
      const rootUser = await handler(new Request("http://localhost/", { headers: { cookie: regularCookie } }))
      expect(rootUser.status).toBe(200)
      expect(await rootUser.text()).toContain("Opening soon")

      for (const path of [
        "/console",
        "/playground",
        "/settings",
        "/settings/api-keys",
        "/settings/usage",
        "/settings/billing",
        "/settings/rate-limits",
        "/settings/members",
        "/settings/workspaces",
        "/settings/privacy",
        "/settings/accounts",
        "/docs/api",
        "/models/pq4a"
      ]) {
        const res = await handler(new Request(`http://localhost${path}`, { headers: { cookie: regularCookie } }))
        expect(res.status, `regular user ${path}`).toBe(200)
      }

      const inviteRedirect = await handler(
        new Request("http://localhost/teams?tab=invitations&invite=inv_123", {
          headers: { cookie: regularCookie }
        })
      )
      expect(inviteRedirect.status).toBe(302)
      expect(inviteRedirect.headers.get("location")).toBe("/settings/workspaces?tab=invitations&invite=inv_123")

      for (const apiPath of [
        "/api/billing/profile",
        "/api/mesh/api-keys",
        "/api/v1/usage/summary",
        "/api/teams",
        "/api/teams/team_1/members"
      ]) {
        const res = await handler(
          new Request(`http://localhost${apiPath}`, { headers: { cookie: regularCookie } })
        )
        expect(res.status, `regular user ${apiPath}`).toBe(200)
      }

      // 7. Regular signed-in user is STILL blocked from project chat pages & APIs (403)
      for (const gatedPath of ["/chat", "/projects", "/dashboard", "/settings/connectors"]) {
        const res = await handler(
          new Request(`http://localhost${gatedPath}`, { headers: { cookie: regularCookie } })
        )
        expect(res.status, `regular user blocked on ${gatedPath}`).toBe(403)
        const html = await res.text()
        expect(html).toContain("Private preview")
        expect(html).toContain('href="/console"')
      }

      for (const gatedApi of ["/api/v1/conversations", "/api/environments", "/api/teams/t1/docs"]) {
        const res = await handler(
          new Request(`http://localhost${gatedApi}`, { headers: { cookie: regularCookie } })
        )
        expect(res.status, `regular user blocked on ${gatedApi}`).toBe(403)
      }

      // 8. Admin (`chris@openagents.com`) retains full access to everything
      const adminRoot = await handler(new Request("http://localhost/", { headers: { cookie: adminCookie } }))
      expect(adminRoot.status).toBe(200)
      expect(await adminRoot.text()).toBe("OK:GET:/")
      const adminChat = await handler(
        new Request("http://localhost/chat/00000000-0000-4000-8000-000000000001", {
          headers: { cookie: adminCookie }
        })
      )
      expect(adminChat.status).toBe(200)
      const adminProjects = await handler(
        new Request("http://localhost/projects", { headers: { cookie: adminCookie } })
      )
      expect(adminProjects.status).toBe(302)
      expect(adminProjects.headers.get("location")).toMatch(/^\/chat\//)
      const adminConsole = await handler(
        new Request("http://localhost/console", { headers: { cookie: adminCookie } })
      )
      expect(adminConsole.status).toBe(200)
    } finally {
      await dispose()
    }
  })
})
