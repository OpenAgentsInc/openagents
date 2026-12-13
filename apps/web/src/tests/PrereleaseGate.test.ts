import { describe, expect, it } from "vitest"
import {
  isPrereleaseApiPath,
  isPrereleaseApprovedPrincipal,
  isPrereleaseBypassPath,
  isPrereleaseModeEnabled,
  renderPrereleaseSplashHtml
} from "../server/prereleaseGate.ts"
import type { AuthPrincipal } from "../server/Auth.ts"

const makePrincipal = (overrides: Partial<AuthPrincipal> = {}): AuthPrincipal => ({
  accountId: "acct_user_1",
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
        makePrincipal({ accountId: "npub_beta_1", email: null }),
        { OA_PRERELEASE_ALLOWED_ACCOUNTS: "npub_beta_1" }
      )
    ).toBe(true)
  })

  it("bypasses auth, static assets, webhooks, and /status while gating blog/docs/marketing/app routes", () => {
    expect(isPrereleaseBypassPath("/login")).toBe(true)
    expect(isPrereleaseBypassPath("/api/auth/workos/start")).toBe(true)
    expect(isPrereleaseBypassPath("/status")).toBe(true)
    expect(isPrereleaseBypassPath("/api/status/snapshot")).toBe(true)
    expect(isPrereleaseBypassPath("/api/status/stream")).toBe(true)
    expect(isPrereleaseBypassPath("/assets/index.js")).toBe(true)
    expect(isPrereleaseBypassPath("/fonts/inter.woff2")).toBe(true)

    expect(isPrereleaseBypassPath("/")).toBe(false)
    expect(isPrereleaseBypassPath("/blog")).toBe(false)
    expect(isPrereleaseBypassPath("/blog/introducing-psionic-qwen-4-abliterated")).toBe(false)
    expect(isPrereleaseBypassPath("/docs/quickstart")).toBe(false)
    expect(isPrereleaseBypassPath("/models")).toBe(false)
    expect(isPrereleaseBypassPath("/swarm")).toBe(false)
    expect(isPrereleaseBypassPath("/chat")).toBe(false)
    expect(isPrereleaseBypassPath("/dashboard")).toBe(false)
    expect(isPrereleaseApiPath("/api/v1/chat/completions")).toBe(true)
    expect(isPrereleaseApiPath("/openapi.json")).toBe(true)
  })

  it("renders Darklit v2 Coming Soon and Private Preview HTML without blog/marketing leaks", () => {
    const loggedOutHtml = renderPrereleaseSplashHtml()
    expect(loggedOutHtml).toContain("Coming soon")
    expect(loggedOutHtml).toContain('href="/login"')
    expect(loggedOutHtml).toContain('href="/status"')
    expect(loggedOutHtml).not.toContain("/blog")
    expect(loggedOutHtml).not.toContain("/docs")

    const unapprovedHtml = renderPrereleaseSplashHtml({ signedInEmail: "guest@example.com" })
    expect(unapprovedHtml).toContain("Private preview")
    expect(unapprovedHtml).toContain("guest@example.com")
    expect(unapprovedHtml).toContain("Log out")
  })
})
