import { describe, expect, it } from "vitest"
import {
  DEFAULT_PRERELEASE_LAUNCH_AT_ISO,
  formatPrereleaseCountdown,
  isPrereleaseApiPath,
  isPrereleaseApprovedPrincipal,
  isPrereleaseBypassPath,
  isPrereleaseModeEnabled,
  renderPrereleaseSplashHtml,
  resolvePrereleaseLaunchAtMs
} from "../server/prereleaseGate.ts"
import type { AuthPrincipal } from "../server/Auth.ts"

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
    expect(isPrereleaseBypassPath("/fonts/inter.woff2")).toBe(true)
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
  })
})
