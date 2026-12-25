import fs from "node:fs"
import http from "node:http"
import https from "node:https"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import type { AddressInfo } from "node:net"
import * as Cause from "effect/Cause"
import * as Effect from "effect/Effect"
import { EphemeralSessionCa } from "@openagentsinc/agent/sandbox/lastHopTlsAndSsrf.ts"
import { afterEach, describe, expect, it } from "vitest"
import {
  clearStoredOpenAgentsAuth,
  fetchOpenAgentsWhoami,
  formatOpenAgentsOriginForDisplay,
  formatOpenAgentsWhoamiLines,
  loadValidOpenAgentsAuth,
  startMagicEmailLogin,
  loginWithApiKey,
  normalizeOAuthProvider,
  readStoredOpenAgentsAuth,
  resolveCanonicalOpenAgentsOrigin,
  saveStoredOpenAgentsAuth,
  verifyMagicEmailLogin
} from "../src/auth/openagentsAuth.ts"
import { runWhoamiCli } from "../src/modes/authCli.ts"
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
    expect(localOnly.endpoint.provider).toBe("psionic-local")
    expect(localOnly.endpoint.model).toBe("psionic/zeratul")
    expect(localOnly.endpoint.executionStrategy).toBe("zeratul-crafted")
    expect(localOnly.catalog.every((m) => m.status !== "cloud")).toBe(true)
  })

  it("honors authenticated HTTPS_PROXY / https_proxy / ALL_PROXY + NO_PROXY across auth and Cloud discovery (#14986)", async () => {
    const tmpHome = makeTempHome("psi-auth-proxy-")
    const ca = new EphemeralSessionCa("auth-proxy-test")
    const caPath = path.join(tmpHome, "ca.pem")
    fs.writeFileSync(caPath, ca.caCertPem, "utf8")

    const apiRequests: Array<string> = []
    const httpsServer = https.createServer(
      {
        SNICallback: (servername, cb) => {
          try {
            cb(null, ca.getLeafSecureContext(servername || "openagents.com"))
          } catch (err) {
            cb(err as Error)
          }
        }
      },
      (req, res) => {
        apiRequests.push(`${req.method} ${req.url}`)
        if (req.url === "/api/auth/workos/magic/start") {
          res.writeHead(200, { "content-type": "application/json" })
          res.end(JSON.stringify({ ok: true }))
          return
        }
        if (req.url === "/api/auth/workos/magic/verify") {
          res.writeHead(200, { "content-type": "application/json" })
          res.end(
            JSON.stringify({
              ok: true,
              account: "wos_proxied_1",
              access_token: "oa_at_proxied_tok",
              refresh_token: "oa_rt_proxied_tok",
              expires_in: 3600,
              user: { id: "u1", email: "proxy@openagents.com", label: "Proxy User" }
            })
          )
          return
        }
        if (req.url === "/api/auth/me") {
          res.writeHead(200, { "content-type": "application/json" })
          res.end(
            JSON.stringify({
              authenticated: true,
              account: "wos_proxied_1",
              email: "proxy@openagents.com",
              label: "Proxy User",
              usd_credits_micros: 12_500_000
            })
          )
          return
        }
        if (req.url === "/api/v1/models") {
          res.writeHead(200, { "content-type": "application/json" })
          res.end(JSON.stringify({ data: [{ id: "google/gemini-helium", label: "Gemini Helium" }] }))
          return
        }
        res.writeHead(404)
        res.end("not found")
      }
    )

    await new Promise<void>((resolve) => httpsServer.listen(0, "127.0.0.1", () => resolve()))
    const targetPort = (httpsServer.address() as AddressInfo).port

    const expectedAuth = `Basic ${Buffer.from("agent@box:p@ss:word/123", "utf8").toString("base64")}`
    const connectLog: Array<{ readonly target: string; readonly authOk: boolean }> = []
    const openSockets = new Set<net.Socket>()

    const proxyServer = http.createServer((_req, res) => {
      res.writeHead(405)
      res.end("CONNECT only")
    })
    proxyServer.on("connect", (req, clientSocket: net.Socket, head) => {
      openSockets.add(clientSocket)
      clientSocket.on("close", () => openSockets.delete(clientSocket))
      const authOk = req.headers["proxy-authorization"] === expectedAuth
      connectLog.push({ target: req.url ?? "", authOk })
      if (!authOk) {
        clientSocket.write(
          'HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm="sandbox"\r\n\r\n'
        )
        clientSocket.destroy()
        return
      }
      const upstream = net.connect(targetPort, "127.0.0.1", () => {
        clientSocket.write("HTTP/1.1 200 Connection Established\r\n\r\n")
        if (head && head.length > 0) upstream.write(head)
        upstream.pipe(clientSocket)
        clientSocket.pipe(upstream)
      })
      openSockets.add(upstream)
      upstream.on("close", () => openSockets.delete(upstream))
      upstream.on("error", () => clientSocket.destroy())
      clientSocket.on("error", () => upstream.destroy())
    })

    await new Promise<void>((resolve) => proxyServer.listen(0, "127.0.0.1", () => resolve()))
    const proxyPort = (proxyServer.address() as AddressInfo).port
    const authedProxyUrl = `http://${encodeURIComponent("agent@box")}:${encodeURIComponent("p@ss:word/123")}@127.0.0.1:${proxyPort}`

    try {
      // 1. Magic email start via uppercase HTTPS_PROXY (no OPENAGENTS_API_ORIGIN forwarder)
      await Effect.runPromise(
        startMagicEmailLogin("proxy@openagents.com", {
          env: { HTTPS_PROXY: authedProxyUrl, PSIONIC_CA_CERT: caPath }
        })
      )
      expect(apiRequests).toContain("POST /api/auth/workos/magic/start")

      // 2. Magic email verify via lowercase https_proxy
      const verified = await Effect.runPromise(
        verifyMagicEmailLogin("proxy@openagents.com", "654321", {
          env: { https_proxy: authedProxyUrl, PSIONIC_CA_CERT: caPath },
          homeDir: tmpHome
        })
      )
      expect(verified.accessToken).toBe("oa_at_proxied_tok")
      expect(verified.origin).toBe("https://openagents.com")

      // 3. Whoami via ALL_PROXY only (HTTPS_PROXY / HTTP_PROXY unset)
      const whoami = await fetchOpenAgentsWhoami({
        env: { ALL_PROXY: authedProxyUrl, PSIONIC_CA_CERT: caPath },
        homeDir: tmpHome
      })
      expect(whoami.loggedIn).toBe(true)
      expect(whoami.email).toBe("proxy@openagents.com")
      expect(whoami.usdCredits).toBe(12.5)

      // 4. Cloud model discovery via all_proxy (lowercase)
      const selection = await Effect.runPromise(
        resolveChatSelection({
          mode: "cloud",
          env: { all_proxy: authedProxyUrl, PSIONIC_CA_CERT: caPath },
          homeDir: tmpHome
        })
      )
      expect(selection.endpoint.provider).toBe("openagents")
      expect(selection.endpoint.baseUrl).toBe("https://openagents.com/api/v1")
      expect(apiRequests).toContain("GET /api/v1/models")

      // All 4 calls tunneled through the mock authenticated proxy
      expect(connectLog.length).toBeGreaterThanOrEqual(4)
      expect(connectLog.every((c) => c.target === "openagents.com:443" && c.authOk)).toBe(true)

      // 5. Wrong proxy credentials -> fails with 407 cause, never bare HTTP 0
      const badProxyUrl = `http://agent:wrongpass@127.0.0.1:${proxyPort}`
      const badExit = await Effect.runPromiseExit(
        startMagicEmailLogin("proxy@openagents.com", {
          env: { HTTPS_PROXY: badProxyUrl, PSIONIC_CA_CERT: caPath }
        })
      )
      expect(badExit._tag).toBe("Failure")
      if (badExit._tag === "Failure") {
        const msg = (Cause.squash(badExit.cause) as { message?: string }).message ?? ""
        expect(msg).toContain("407")
        expect(msg).toContain("HTTPS_PROXY")
        expect(msg).not.toContain("(HTTP 0)")
      }
    } finally {
      ca.dispose()
      for (const s of openSockets) s.destroy()
      await new Promise<void>((resolve) => proxyServer.close(() => resolve()))
      await new Promise<void>((resolve) => httpsServer.close(() => resolve()))
    }
  })

  it("displays canonical https://openagents.com origin instead of localhost forwarder override in login/whoami (#14988)", async () => {
    expect(resolveCanonicalOpenAgentsOrigin("https://openagents.com")).toEqual({
      canonicalOrigin: "https://openagents.com"
    })
    expect(resolveCanonicalOpenAgentsOrigin("https://staging.openagents.com")).toEqual({
      canonicalOrigin: "https://staging.openagents.com"
    })
    expect(resolveCanonicalOpenAgentsOrigin("http://127.0.0.1:18123")).toEqual({
      canonicalOrigin: "https://openagents.com",
      originOverride: "http://127.0.0.1:18123"
    })
    expect(formatOpenAgentsOriginForDisplay("https://openagents.com")).toBe("https://openagents.com")
    expect(formatOpenAgentsOriginForDisplay("http://127.0.0.1:18123")).toBe(
      "https://openagents.com (via override http://127.0.0.1:18123)"
    )
    expect(formatOpenAgentsOriginForDisplay("http://localhost:18123")).toBe(
      "https://openagents.com (via override http://localhost:18123)"
    )

    const tmpHome = makeTempHome("psi-origin-display-")
    const mockFetch: typeof fetch = async (input) => {
      expect(String(input)).toBe("http://127.0.0.1:18123/api/auth/me")
      return new Response(
        JSON.stringify({
          authenticated: true,
          account: "acct_fwd",
          email: "chris@openagents.com",
          label: "Chris",
          usd_credits_micros: 5_000_000
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      )
    }

    const stored = await Effect.runPromise(
      loginWithApiKey("oa_live_fwd_test", {
        env: { OPENAGENTS_API_ORIGIN: "http://127.0.0.1:18123" },
        homeDir: tmpHome,
        fetchImpl: mockFetch
      })
    )
    // Stored auth preserves transport origin for forwarder requests
    expect(stored.origin).toBe("http://127.0.0.1:18123")

    // Whoami reports canonical origin with explicit override metadata
    const whoami = await fetchOpenAgentsWhoami({
      env: { OPENAGENTS_API_ORIGIN: "http://127.0.0.1:18123" },
      homeDir: tmpHome,
      fetchImpl: mockFetch
    })
    expect(whoami.loggedIn).toBe(true)
    expect(whoami.origin).toBe("https://openagents.com")
    expect(whoami.originOverride).toBe("http://127.0.0.1:18123")
    expect(formatOpenAgentsOriginForDisplay(whoami.origin, whoami.originOverride)).toBe(
      "https://openagents.com (via override http://127.0.0.1:18123)"
    )
  })

  it("prints USD credits, GitHub login, admin role, and display label in text whoami and decodes nullable /api/auth/me fields (#15011)", async () => {
    const tmpHome = makeTempHome("psi-whoami-text-")
    saveStoredOpenAgentsAuth(
      {
        origin: "https://openagents.com",
        accountId: "wos_user_15011",
        email: "chris@openagents.com",
        label: "Christopher David",
        accessToken: "oa_at_stale",
        refreshToken: "oa_rt_15011",
        expiresAtMs: Date.now() + 3600_000,
        authKind: "workos"
      },
      tmpHome
    )

    let meCalls = 0
    let refreshCalls = 0
    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input)
      if (url === "https://openagents.com/api/auth/refresh") {
        refreshCalls += 1
        return new Response(
          JSON.stringify({
            access_token: "oa_at_refreshed",
            refresh_token: "oa_rt_15011_next",
            account: "wos_user_15011",
            expires_in: 3600,
            user: {
              id: "wos_user_15011",
              email: "chris@openagents.com",
              label: "Christopher David"
            }
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      }
      if (url === "https://openagents.com/api/auth/me") {
        meCalls += 1
        const authHeader = new Headers(init?.headers).get("authorization")
        // First call simulates server-side 401 before local expiresAtMs -> triggers refresh retry
        if (authHeader === "Bearer oa_at_stale") {
          return new Response(JSON.stringify({ error: "token_expired" }), { status: 401 })
        }
        return new Response(
          JSON.stringify({
            authenticated: true,
            signedIn: true,
            isAdmin: true,
            principal: {
              accountId: "wos_user_15011",
              email: "chris@openagents.com",
              label: "Christopher David",
              kind: null,
              authMethod: "workos"
            },
            credits: {
              balanceUsdMicros: 427_273_987
            },
            github: {
              connected: true,
              login: "AtlantisPleb"
            },
            user: null
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      }
      return new Response("not found", { status: 404 })
    }

    let textOut = ""
    const code = await runWhoamiCli({
      json: false,
      env: {},
      homeDir: tmpHome,
      fetchImpl: mockFetch,
      stdout: (chunk) => {
        textOut += chunk
      }
    })
    expect(code).toBe(0)
    expect(refreshCalls).toBe(1)
    expect(meCalls).toBe(2)
    expect(textOut).toContain("Origin:  https://openagents.com")
    expect(textOut).toContain("Account: chris@openagents.com")
    expect(textOut).toContain("Name:    Christopher David")
    expect(textOut).toContain("ID:      wos_user_15011")
    expect(textOut).toContain("GitHub:  AtlantisPleb")
    expect(textOut).toContain("Role:    admin")
    expect(textOut).toContain("Credits: $427.27")

    // Nullable github.login: null must not break schema decoding of credits/role
    const nullableFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          authenticated: true,
          signedIn: true,
          isAdmin: false,
          principal: {
            accountId: "wos_user_nullgh",
            email: "dev@openagents.com",
            label: "Dev User"
          },
          credits: { balanceUsdMicros: 10_000_000 },
          github: { connected: false, login: null }
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      )
    const nullableWhoami = await fetchOpenAgentsWhoami({
      env: {},
      homeDir: tmpHome,
      fetchImpl: nullableFetch
    })
    expect(nullableWhoami.usdCredits).toBe(10)
    expect(nullableWhoami.githubLogin).toBeUndefined()
    expect(nullableWhoami.isAdmin).toBe(false)
    const nullableLines = formatOpenAgentsWhoamiLines(nullableWhoami).join("\n")
    expect(nullableLines).toContain("Name:    Dev User")
    expect(nullableLines).toContain("Credits: $10.00")
    expect(nullableLines).not.toContain("Role:")
    expect(nullableLines).not.toContain("GitHub:")

    // Dead loopback auth.origin falls back to canonical https://openagents.com when env override is unset
    const tmpDeadLoopback = makeTempHome("psi-whoami-dead-loopback-")
    saveStoredOpenAgentsAuth(
      {
        origin: "http://127.0.0.1:19999",
        accountId: "wos_user_fwd",
        email: "fwd@openagents.com",
        label: "Fwd User",
        accessToken: "oa_at_fwd",
        authKind: "api-key"
      },
      tmpDeadLoopback
    )
    const seenUrls: Array<string> = []
    const fallbackFetch: typeof fetch = async (input) => {
      const url = String(input)
      seenUrls.push(url)
      if (url.startsWith("http://127.0.0.1:19999")) {
        throw new Error("connect ECONNREFUSED 127.0.0.1:19999")
      }
      return new Response(
        JSON.stringify({
          authenticated: true,
          isAdmin: true,
          principal: {
            accountId: "wos_user_fwd",
            email: "fwd@openagents.com",
            label: "Fwd User"
          },
          credits: { balanceUsdMicros: 25_000_000 },
          github: { connected: true, login: "FwdGH" }
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      )
    }
    const recovered = await fetchOpenAgentsWhoami({
      env: {},
      homeDir: tmpDeadLoopback,
      fetchImpl: fallbackFetch
    })
    expect(seenUrls).toEqual([
      "http://127.0.0.1:19999/api/auth/me",
      "https://openagents.com/api/auth/me"
    ])
    expect(recovered.origin).toBe("https://openagents.com")
    expect(recovered.originOverride).toBeUndefined()
    expect(recovered.usdCredits).toBe(25)
    expect(recovered.githubLogin).toBe("FwdGH")
    expect(recovered.isAdmin).toBe(true)
  })
})
