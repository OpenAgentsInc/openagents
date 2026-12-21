import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Cause from "effect/Cause"
import * as Effect from "effect/Effect"
import { afterEach, describe, expect, it } from "vitest"
import {
  clearStoredOpenAgentsAuth,
  loadValidOpenAgentsAuth,
  startMagicEmailLogin,
  loginWithApiKey,
  normalizeOAuthProvider,
  readStoredOpenAgentsAuth,
  saveStoredOpenAgentsAuth,
  verifyMagicEmailLogin
} from "../src/auth/openagentsAuth.ts"
import { resolveChatSelection } from "../src/chat/provider.ts"
import { clearActiveCliSettingsContext } from "../src/runtime/settingsCascade.ts"

const cleanupDirs: Array<string> = []

function makeTempHome(prefix = "psi-auth-home-"): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  cleanupDirs.push(dir)
  return dir
}

afterEach(() => {
  clearActiveCliSettingsContext()
  while (cleanupDirs.length > 0) {
    const dir = cleanupDirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe("Layer 4/8 — OpenAgents Cloud Auth & Cloud/Local Mode", () => {
  it("normalizes OAuth provider names cleanly", () => {
    expect(normalizeOAuthProvider(undefined)).toBe("authkit")
    expect(normalizeOAuthProvider("google")).toBe("GoogleOAuth")
    expect(normalizeOAuthProvider("apple")).toBe("AppleOAuth")
  })

  it("persists auth.json with 0600 mode and auto-rotates expiring WorkOS tokens", async () => {
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "psi-auth-test-"))
    try {
      saveStoredOpenAgentsAuth(
        {
          origin: "https://openagents.com",
          accountId: "wos_user_1",
          email: "dev@openagents.com",
          label: "Dev",
          accessToken: "oa_at_old",
          refreshToken: "oa_rt_old",
          expiresAtMs: Date.now() - 10_000,
          authKind: "workos"
        },
        tmpHome
      )

      const authFile = path.join(tmpHome, ".openagents", "psionic-code", "auth.json")
      expect(fs.statSync(authFile).mode & 0o777).toBe(0o600)

      const mockFetch: typeof fetch = async (input) => {
        expect(String(input)).toBe("https://openagents.com/api/auth/refresh")
        return new Response(
          JSON.stringify({
            access_token: "oa_at_fresh",
            refresh_token: "oa_rt_fresh",
            account: "wos_user_1",
            expires_in: 3600
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      }

      const fresh = await loadValidOpenAgentsAuth({
        env: {},
        homeDir: tmpHome,
        fetchImpl: mockFetch
      })
      expect(fresh?.accessToken).toBe("oa_at_fresh")
      expect(fresh?.refreshToken).toBe("oa_rt_fresh")
      expect(readStoredOpenAgentsAuth(tmpHome)?.accessToken).toBe("oa_at_fresh")

      clearStoredOpenAgentsAuth(tmpHome)
      expect(readStoredOpenAgentsAuth(tmpHome)).toBeUndefined()
    } finally {
      fs.rmSync(tmpHome, { recursive: true, force: true })
    }
  })

  it("completes Magic Email verification and API key login against mocked endpoints", async () => {
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "psi-magic-test-"))
    try {
      const magicFetch: typeof fetch = async () =>
        new Response(
          JSON.stringify({
            ok: true,
            account: "wos_42",
            access_token: "oa_at_magic",
            refresh_token: "oa_rt_magic",
            expires_in: 3600,
            user: { id: "42", email: "chris@openagents.com", label: "Chris" }
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        )

      const magicAuth = await Effect.runPromise(
        verifyMagicEmailLogin("chris@openagents.com", "123456", {
          env: {},
          homeDir: tmpHome,
          fetchImpl: magicFetch
        })
      )
      expect(magicAuth.accessToken).toBe("oa_at_magic")
      expect(magicAuth.email).toBe("chris@openagents.com")

      const keyFetch: typeof fetch = async () =>
        new Response(
          JSON.stringify({
            authenticated: true,
            account: "acct_key",
            user: { email: "key@openagents.com", label: "Key User" }
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        )

      const keyAuth = await Effect.runPromise(
        loginWithApiKey("oa_live_test_123", {
          env: {},
          homeDir: tmpHome,
          fetchImpl: keyFetch
        })
      )
      expect(keyAuth.accessToken).toBe("oa_live_test_123")
      expect(keyAuth.authKind).toBe("api-key")
    } finally {
      fs.rmSync(tmpHome, { recursive: true, force: true })
    }
  })

  it("surfaces underlying network cause detail (proxy/TLS failures) instead of bare HTTP 0", async () => {
    const failingFetch: typeof fetch = async () => {
      throw new Error("fetch failed", {
        cause: Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:443"), {
          code: "ECONNREFUSED"
        })
      })
    }

    const exit = await Effect.runPromiseExit(
      startMagicEmailLogin("chris@openagents.com", {
        env: {},
        fetchImpl: failingFetch
      })
    )
    expect(exit._tag).toBe("Failure")
    if (exit._tag !== "Failure") return
    const message = (Cause.squash(exit.cause) as { message?: string }).message ?? ""
    expect(message).toContain("ECONNREFUSED")
    expect(message).toContain("HTTPS_PROXY")
    expect(message).not.toContain("(HTTP 0)")
  })

  it("enforces --cloud and --local mode isolation cleanly", async () => {
    const mockFetch: typeof fetch = async (input) => {
      const url = String(input)
      if (url === "https://openagents.com/api/v1/models") {
        return new Response(
          JSON.stringify({
            data: [
              { id: "google/gemini-helium", label: "Gemini Helium" },
              { id: "openagents/pq4a", label: "PQ4A" }
            ]
          }),
          {
            status: 200,
            headers: { "content-type": "application/json" }
          }
        )
      }
      if (url === "http://127.0.0.1:8093/v1/models") {
        return new Response(JSON.stringify({ data: [{ id: "local/pq4a" }] }), {
          status: 200,
          headers: { "content-type": "application/json" }
        })
      }
      if (url === "http://127.0.0.1:8093/props") {
        return new Response(JSON.stringify({ model: "local/pq4a", n_ctx: 262144 }), {
          status: 200,
          headers: { "content-type": "application/json" }
        })
      }
      throw new Error("offline")
    }

    const emptyHome = makeTempHome("psi-auth-isolated-")
    const cloudOnly = await Effect.runPromise(
      resolveChatSelection({
        mode: "cloud",
        env: { OPENAGENTS_TOKEN: "oa_at_valid" },
        homeDir: emptyHome,
        fetchImpl: mockFetch
      })
    )
    expect(cloudOnly.endpoint.provider).toBe("openagents")
    expect(cloudOnly.catalog.every((m) => m.status === "cloud")).toBe(true)

    const localOnly = await Effect.runPromise(
      resolveChatSelection({
        mode: "local",
        env: { OPENAGENTS_TOKEN: "oa_at_valid" },
        homeDir: emptyHome,
        fetchImpl: mockFetch
      })
    )
    expect(localOnly.endpoint.provider).toBe("psionic-pq4a")
    expect(localOnly.endpoint.model).toBe("local/pq4a")
    expect(localOnly.catalog.every((m) => m.status !== "cloud")).toBe(true)
  })
})
