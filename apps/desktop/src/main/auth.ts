// Firm reason: 6 (Electron unified WorkOS Account Auth + Convex Sync Token Manager replacing Swift/C host auth implementations).
import { safeStorage, shell } from "electron"
import { createHash, randomBytes, timingSafeEqual } from "node:crypto"
import fs from "node:fs"
import http from "node:http"
import type { AddressInfo } from "node:net"
import path from "node:path"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import { openagentsConfigDir } from "./state.ts"
import {
  createDesktopStore,
  getSharedDesktopStore,
  type DesktopSecretCipher,
  type DesktopStore
} from "./storage.ts"

export const WORKOS_ACCESS_TOKEN_SECRET_NAME = "workos.access_token"
export const WORKOS_REFRESH_TOKEN_SECRET_NAME = "workos.refresh_token"

const scopedAuthStores = new Map<string, DesktopStore>()

function resolveScopedAuthStore(authFilePath: string): DesktopStore {
  const dbPath = path.join(path.dirname(path.resolve(authFilePath)), "desktop-auth-secrets.db")
  let existing = scopedAuthStores.get(dbPath)
  if (!existing || !fs.existsSync(dbPath)) {
    if (existing) {
      try {
        existing.close()
      } catch (err) {
        recordNonFatalError("desktop/auth", err, "close-stale-auth-store")
      }
    }
    existing = createDesktopStore(dbPath)
    scopedAuthStores.set(dbPath, existing)
  }
  return existing
}

export interface DesktopAuthSession {
  readonly origin: string
  readonly accountId: string
  readonly email: string
  readonly label: string
  readonly workosUserId?: string | undefined
  readonly accessToken: string
  readonly refreshToken: string
  readonly expiresAtMs: number
}

interface DesktopSyncGrant {
  readonly token: string
  readonly expiresAtMs: number
  readonly accountId: string
  readonly convexUrl: string
}

const WORKOS_ORIGIN = "https://api.workos.com"
const DEFAULT_CONVEX_URL = "https://convex.openagents.com"
const OAUTH_TIMEOUT_MS = 5 * 60 * 1000

function base64Url(buf: Buffer): string {
  return buf.toString("base64").replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "")
}

function constantTimeStringEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a, "utf8")
  const bb = Buffer.from(b, "utf8")
  return ab.length > 0 && ab.length === bb.length && timingSafeEqual(ab, bb)
}

function resolveApiOrigin(): string {
  const envOrigin = (process.env["OPENAGENTS_API_ORIGIN"] ?? "").trim().replace(/\/+$/, "")
  if (
    envOrigin === "https://staging.openagents.com" ||
    envOrigin.startsWith("http://127.0.0.1:") ||
    envOrigin.startsWith("http://localhost:")
  ) {
    return envOrigin
  }
  return "https://openagents.com"
}

function extractErrorMessage(json: Record<string, unknown> | null, fallback: string): string {
  if (json) {
    if (typeof json["error"] === "string" && json["error"].trim().length > 0) return json["error"].trim()
    if (typeof json["message"] === "string" && json["message"].trim().length > 0) return json["message"].trim()
  }
  return fallback
}

import { buildThemedHtmlDocument } from "@openagentsinc/ui/tokens"

const OAUTH_HTML_DONE = buildThemedHtmlDocument({
  title: "Logged in to OpenAgents",
  bodyPadding: "0",
  extraCss:
    "body{min-height:100vh;display:flex;align-items:center;justify-content:center}.oa-auth-done{text-align:center;max-width:360px;padding:32px}.oa-auth-done h1{font-size:18px;font-weight:500;margin:0 0 8px}.oa-auth-done p{font-size:13px;color:var(--color-text-secondary);margin:0}",
  bodyHtml:
    '<div class="oa-auth-done"><h1>Logged in to OpenAgents</h1><p>You can close this tab and return to OpenAgents Desktop.</p></div>'
})

export interface DesktopAuthManagerOptions {
  readonly apiOrigin?: string | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly authFilePath?: string | undefined
  readonly store?: DesktopStore | undefined
  readonly cipher?: DesktopSecretCipher | undefined
  readonly nowMs?: (() => number) | undefined
  readonly onSessionChange?: ((session: DesktopAuthSession | null) => void) | undefined
}

export class DesktopAuthManager {
  readonly apiOrigin: string
  private readonly fetchImpl: typeof fetch
  private readonly customAuthFilePath: string | null
  private readonly store: DesktopStore
  private readonly cipher: DesktopSecretCipher | undefined
  private readonly nowMs: () => number
  private readonly sessionListeners = new Set<(session: DesktopAuthSession | null) => void>()
  private session: DesktopAuthSession | null
  private sessionGen = 0
  private inFlightRefresh: Promise<{ readonly session: DesktopAuthSession | null; readonly offline: boolean }> | null = null
  private cachedSyncGrant: DesktopSyncGrant | null = null
  private pendingMagicToken = ""
  private pendingMagicEmail = ""
  private pendingOAuthResolve: ((callbackUrl: URL | null) => void) | null = null
  private activeOAuthServer: http.Server | null = null

  constructor(apiOriginOrOptions?: string | DesktopAuthManagerOptions) {
    const opts: DesktopAuthManagerOptions =
      typeof apiOriginOrOptions === "string" ? { apiOrigin: apiOriginOrOptions } : (apiOriginOrOptions ?? {})
    this.apiOrigin = (opts.apiOrigin ?? resolveApiOrigin()).replace(/\/+$/, "")
    this.fetchImpl = opts.fetchImpl ?? fetch
    this.customAuthFilePath = opts.authFilePath?.trim() ? opts.authFilePath.trim() : null
    this.store =
      opts.store ??
      (this.customAuthFilePath
        ? resolveScopedAuthStore(this.customAuthFilePath)
        : getSharedDesktopStore())
    this.cipher = opts.cipher ?? safeStorage
    this.nowMs = opts.nowMs ?? (() => Date.now())
    if (opts.onSessionChange) {
      this.sessionListeners.add(opts.onSessionChange)
    }
    this.session = this.loadStoredSession()
  }

  onSessionChange(listener: (session: DesktopAuthSession | null) => void): () => void {
    this.sessionListeners.add(listener)
    return () => {
      this.sessionListeners.delete(listener)
    }
  }

  private notifySessionListeners(session: DesktopAuthSession | null): void {
    for (const listener of this.sessionListeners) {
      try {
        listener(session)
      } catch (err) {
        recordNonFatalError("desktop/auth", err, "session-listener")
      }
    }
  }

  get currentSession(): DesktopAuthSession | null {
    return this.session
  }

  get isAuthenticated(): boolean {
    return Boolean(this.session && this.session.accountId.length > 0 && this.session.accessToken.length > 0)
  }

  private authFilePath(): string {
    return this.customAuthFilePath ?? path.join(openagentsConfigDir(), "desktop-auth.json")
  }

  private writeSessionMetadataFile(session: {
    readonly origin: string
    readonly accountId: string
    readonly email: string
    readonly label: string
    readonly workosUserId?: string | undefined
    readonly expiresAtMs: number
  }): void {
    const filePath = this.authFilePath()
    const metadataPayload = JSON.stringify(
      {
        origin: session.origin,
        accountId: session.accountId,
        email: session.email,
        label: session.label,
        ...(session.workosUserId !== undefined ? { workosUserId: session.workosUserId } : {}),
        expiresAtMs: session.expiresAtMs
      },
      null,
      2
    )
    try {
      fs.mkdirSync(path.dirname(filePath), { recursive: true })
      const tmp = `${filePath}.${process.pid}.tmp`
      fs.writeFileSync(tmp, metadataPayload, { encoding: "utf8", mode: 0o600 })
      fs.renameSync(tmp, filePath)
      if (process.platform !== "win32") {
        fs.chmodSync(filePath, 0o600)
      }
    } catch {
      try {
        fs.writeFileSync(filePath, metadataPayload, { encoding: "utf8", mode: 0o600 })
      } catch (err) {
        recordNonFatalError("desktop/auth", err, "write-auth-metadata")
      }
    }
  }

  private saveTokensToSecretStore(accessToken: string, refreshToken: string): void {
    this.store.setSecret(WORKOS_ACCESS_TOKEN_SECRET_NAME, accessToken, this.cipher)
    if (refreshToken.length > 0) {
      this.store.setSecret(WORKOS_REFRESH_TOKEN_SECRET_NAME, refreshToken, this.cipher)
    } else {
      this.store.deleteSecret(WORKOS_REFRESH_TOKEN_SECRET_NAME)
    }
  }

  private loadStoredSession(): DesktopAuthSession | null {
    try {
      const parsed = JSON.parse(fs.readFileSync(this.authFilePath(), "utf8")) as Record<string, unknown>
      if (parsed["origin"] !== this.apiOrigin) return null
      const accountId = typeof parsed["accountId"] === "string" ? parsed["accountId"] : ""
      if (!accountId) return null

      const email = typeof parsed["email"] === "string" ? parsed["email"] : ""
      const label = typeof parsed["label"] === "string" ? parsed["label"] : ""
      const workosUserId =
        typeof parsed["workosUserId"] === "string" ? parsed["workosUserId"] : undefined
      const expiresAtMs = typeof parsed["expiresAtMs"] === "number" ? parsed["expiresAtMs"] : 0

      const legacyAccess =
        typeof parsed["accessToken"] === "string" && parsed["accessToken"].length > 0
          ? parsed["accessToken"]
          : ""
      const legacyRefresh =
        typeof parsed["refreshToken"] === "string" && parsed["refreshToken"].length > 0
          ? parsed["refreshToken"]
          : ""
      const hadPlaintextTokenFields = "accessToken" in parsed || "refreshToken" in parsed

      let accessToken = ""
      let refreshToken = ""

      if (legacyAccess) {
        // One-time seamless migration: encrypt/persist legacy tokens into DesktopStore and scrub JSON on disk.
        this.saveTokensToSecretStore(legacyAccess, legacyRefresh)
        this.writeSessionMetadataFile({
          origin: this.apiOrigin,
          accountId,
          email,
          label,
          workosUserId,
          expiresAtMs
        })
        accessToken = legacyAccess
        refreshToken =
          legacyRefresh || (this.store.getSecret(WORKOS_REFRESH_TOKEN_SECRET_NAME, this.cipher) ?? "")
      } else {
        if (hadPlaintextTokenFields) {
          this.writeSessionMetadataFile({
            origin: this.apiOrigin,
            accountId,
            email,
            label,
            workosUserId,
            expiresAtMs
          })
        }
        accessToken = this.store.getSecret(WORKOS_ACCESS_TOKEN_SECRET_NAME, this.cipher) ?? ""
        refreshToken = this.store.getSecret(WORKOS_REFRESH_TOKEN_SECRET_NAME, this.cipher) ?? ""
      }

      if (!accessToken) return null
      return {
        origin: this.apiOrigin,
        accountId,
        email,
        label,
        workosUserId,
        accessToken,
        refreshToken,
        expiresAtMs
      }
    } catch {
      return null
    }
  }

  private persistSession(next: DesktopAuthSession): void {
    this.sessionGen += 1
    this.session = next
    this.cachedSyncGrant = null
    this.saveTokensToSecretStore(next.accessToken, next.refreshToken)
    this.writeSessionMetadataFile(next)
    this.notifySessionListeners(next)
  }

  clearSession(): void {
    this.sessionGen += 1
    this.session = null
    this.cachedSyncGrant = null
    this.pendingMagicToken = ""
    this.pendingMagicEmail = ""
    this.store.deleteSecret(WORKOS_ACCESS_TOKEN_SECRET_NAME)
    this.store.deleteSecret(WORKOS_REFRESH_TOKEN_SECRET_NAME)
    try {
      fs.rmSync(this.authFilePath(), { force: true })
    } catch (err) {
      recordNonFatalError("desktop/auth", err, "remove-auth-file")
    }
    this.notifySessionListeners(null)
  }

  private async httpJson(
    method: string,
    routePath: string,
    body?: Record<string, unknown>,
    bearerToken?: string,
    timeoutMs = 25_000
  ): Promise<{ readonly status: number; readonly json: Record<string, unknown> | null }> {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    try {
      const headers: Record<string, string> = { accept: "application/json" }
      if (bearerToken && bearerToken.length > 0) {
        headers["authorization"] = `Bearer ${bearerToken}`
      }
      if (body) {
        headers["content-type"] = "application/json"
      }
      const res = await this.fetchImpl(`${this.apiOrigin}${routePath}`, {
        method,
        headers,
        ...(body ? { body: JSON.stringify(body) } : {}),
        cache: "no-store",
        signal: controller.signal
      })
      const text = await res.text()
      let json: Record<string, unknown> | null = null
      try {
        const parsed = JSON.parse(text) as unknown
        if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
          json = parsed as Record<string, unknown>
        }
      } catch {
        json = null
      }
      return { status: res.status, json }
    } catch {
      return { status: 0, json: null }
    } finally {
      clearTimeout(timer)
    }
  }

  private decodeSession(
    obj: Record<string, unknown>,
    fallbackEmail: string
  ): DesktopAuthSession | null {
    const accessToken = typeof obj["access_token"] === "string" ? obj["access_token"] : ""
    const accountId = typeof obj["account"] === "string" ? obj["account"] : ""
    if (!accessToken || !accountId) return null
    const refreshToken = typeof obj["refresh_token"] === "string" ? obj["refresh_token"] : ""
    const expiresIn = typeof obj["expires_in"] === "number" ? obj["expires_in"] : 3600
    const userObj =
      typeof obj["user"] === "object" && obj["user"] !== null
        ? (obj["user"] as Record<string, unknown>)
        : null
    const email = typeof userObj?.["email"] === "string" ? userObj["email"] : fallbackEmail
    const label = typeof userObj?.["label"] === "string" && userObj["label"].length > 0 ? userObj["label"] : email
    const workosUserId = typeof userObj?.["id"] === "string" ? userObj["id"] : undefined
    return {
      origin: this.apiOrigin,
      accountId,
      email,
      label,
      workosUserId,
      accessToken,
      refreshToken,
      expiresAtMs: this.nowMs() + expiresIn * 1000
    }
  }

  private async refreshTokensWithStatus(
    current: DesktopAuthSession
  ): Promise<{ readonly session: DesktopAuthSession | null; readonly offline: boolean }> {
    if (!current.refreshToken) return { session: null, offline: false }
    if (this.inFlightRefresh) {
      return this.inFlightRefresh
    }
    const startGen = this.sessionGen
    const task = (async (): Promise<{ readonly session: DesktopAuthSession | null; readonly offline: boolean }> => {
      const res = await this.httpJson("POST", "/api/auth/refresh", {
        refresh_token: current.refreshToken
      })
      if (res.status === 0) return { session: null, offline: true }
      if (res.status >= 400 && res.status < 500) {
        // Definitive rejection (revoked, rotated by another process, invalid grant):
        // clear the session immediately so listeners and the renderer transition to signed-out.
        if (this.sessionGen === startGen && this.session !== null) {
          this.clearSession()
        }
        return { session: null, offline: false }
      }
      if (res.status < 200 || res.status >= 300 || !res.json) return { session: null, offline: false }
      const nextAccess = typeof res.json["access_token"] === "string" ? res.json["access_token"] : ""
      if (!nextAccess) return { session: null, offline: false }
      const nextRefresh =
        typeof res.json["refresh_token"] === "string" && res.json["refresh_token"].length > 0
          ? res.json["refresh_token"]
          : current.refreshToken
      const expiresIn = typeof res.json["expires_in"] === "number" ? res.json["expires_in"] : 3600
      if (this.sessionGen !== startGen) {
        // Session was cleared or replaced (e.g. logout or re-login) while refresh was in flight.
        return { session: this.session, offline: false }
      }
      const updated: DesktopAuthSession = {
        origin: this.apiOrigin,
        accountId:
          typeof res.json["account"] === "string" && res.json["account"].length > 0
            ? res.json["account"]
            : current.accountId,
        email: current.email,
        label: current.label,
        workosUserId: current.workosUserId,
        accessToken: nextAccess,
        refreshToken: nextRefresh,
        expiresAtMs: this.nowMs() + expiresIn * 1000
      }
      this.persistSession(updated)
      return { session: updated, offline: false }
    })().finally(() => {
      if (this.inFlightRefresh === task) {
        this.inFlightRefresh = null
      }
    })
    this.inFlightRefresh = task
    return task
  }

  async getFreshAuthHeader(opts?: { readonly force?: boolean | undefined }): Promise<string | null> {
    const current = this.session
    if (!current) return null
    const now = this.nowMs()
    const shouldRefresh = opts?.force === true || current.expiresAtMs <= now + 90_000
    if (!shouldRefresh) {
      return current.accessToken.length > 0 ? `Bearer ${current.accessToken}` : null
    }
    if (!current.refreshToken) {
      if (opts?.force === true && this.session === current) {
        this.clearSession()
      }
      return null
    }
    const { session: refreshed, offline } = await this.refreshTokensWithStatus(current)
    if (refreshed && refreshed.accessToken.length > 0) {
      return `Bearer ${refreshed.accessToken}`
    }
    if (offline && opts?.force !== true && current.expiresAtMs > now && current.accessToken.length > 0) {
      return `Bearer ${current.accessToken}`
    }
    return null
  }

  async verifyOrRefreshSessionWithStatus(): Promise<{
    readonly session: DesktopAuthSession | null
    readonly offline: boolean
  }> {
    let candidate = this.session
    if (!candidate) return { session: null, offline: false }
    if (candidate.expiresAtMs <= this.nowMs() + 90_000) {
      const refreshed = await this.refreshTokensWithStatus(candidate)
      if (refreshed.offline) {
        // Preserve stored session while offline so local Inkling 2 Mini remains usable.
        return { session: null, offline: true }
      }
      if (!this.session) {
        return { session: null, offline: false }
      }
      if (refreshed.session) candidate = refreshed.session
    }

    for (let attempt = 0; attempt < 2; attempt++) {
      const res = await this.httpJson("GET", "/api/auth/account", undefined, candidate.accessToken)
      if (res.status === 0) {
        // Network unreachable / offline: preserve cached session instead of wiping it.
        return { session: null, offline: true }
      }
      if (
        res.status >= 200 &&
        res.status < 300 &&
        res.json &&
        res.json["logged_in"] === true &&
        typeof res.json["account"] === "string" &&
        res.json["account"].length > 0
      ) {
        const email = typeof res.json["email"] === "string" ? res.json["email"] : candidate.email
        const rawLabel = typeof res.json["label"] === "string" ? res.json["label"] : candidate.label
        const workosUserId =
          typeof res.json["workos_user_id"] === "string"
            ? res.json["workos_user_id"]
            : candidate.workosUserId
        const verified: DesktopAuthSession = {
          origin: this.apiOrigin,
          accountId: res.json["account"],
          email,
          label: rawLabel.length > 0 ? rawLabel : email,
          workosUserId,
          accessToken: candidate.accessToken,
          refreshToken: candidate.refreshToken,
          expiresAtMs: candidate.expiresAtMs
        }
        this.persistSession(verified)
        return { session: verified, offline: false }
      }
      if (attempt === 0) {
        const refreshed = await this.refreshTokensWithStatus(candidate)
        if (refreshed.offline) {
          return { session: null, offline: true }
        }
        if (!this.session) {
          return { session: null, offline: false }
        }
        if (refreshed.session) {
          candidate = refreshed.session
          continue
        }
      }
      break
    }

    if (this.session !== null) {
      this.clearSession()
    }
    return { session: null, offline: false }
  }

  async verifyOrRefreshSession(): Promise<DesktopAuthSession | null> {
    const res = await this.verifyOrRefreshSessionWithStatus()
    return res.session
  }

  async startMagicAuth(email: string): Promise<Record<string, unknown>> {
    const clean = email.trim().toLowerCase()
    if (!clean) return { ok: false, message: "Enter a valid email address." }
    const res = await this.httpJson("POST", "/api/auth/workos/magic/start", { email: clean })
    if (res.status < 200 || res.status >= 300 || !res.json || res.json["ok"] !== true) {
      const message =
        res.status === 0
          ? "Could not reach openagents.com — check your connection."
          : extractErrorMessage(res.json, "Could not send log-in code — try again.")
      return { ok: false, message }
    }
    this.pendingMagicToken = typeof res.json["pending"] === "string" ? res.json["pending"] : ""
    this.pendingMagicEmail = clean
    return { ok: true }
  }

  async verifyMagicAuth(
    email: string,
    code: string
  ): Promise<{ readonly ack: Record<string, unknown>; readonly session: DesktopAuthSession | null }> {
    const cleanEmail = email.trim().toLowerCase() || this.pendingMagicEmail
    const digits = code.replace(/\D+/g, "")
    if (!cleanEmail || digits.length < 4) {
      return {
        ack: { ok: false, message: "Enter the 6-digit verification code from your email." },
        session: null
      }
    }
    const body: Record<string, unknown> = { email: cleanEmail, code: digits }
    if (this.pendingMagicToken) body["pending"] = this.pendingMagicToken
    const res = await this.httpJson("POST", "/api/auth/workos/magic/verify", body)
    const sess =
      res.status >= 200 && res.status < 300 && res.json
        ? this.decodeSession(res.json, cleanEmail)
        : null
    if (!sess) {
      const message =
        res.status === 0
          ? "Could not reach openagents.com — check your connection."
          : extractErrorMessage(res.json, "Invalid verification code — check and try again.")
      return { ack: { ok: false, message }, session: null }
    }
    this.pendingMagicToken = ""
    this.pendingMagicEmail = ""
    this.persistSession(sess)
    return {
      ack: { ok: true, accountId: sess.accountId, email: sess.email, label: sess.label },
      session: sess
    }
  }

  private onGitHubCallback: (() => void) | null = null

  setGitHubCallbackHandler(handler: () => void): void {
    this.onGitHubCallback = handler
  }

  /** Receives `openagents://auth/callback?...` and `openagents://github/callback?...` deep links. */
  handleDeepLink(rawUrl: string): void {
    try {
      const parsed = new URL(rawUrl)
      if (parsed.protocol === "openagents:" && parsed.host === "auth" && this.pendingOAuthResolve) {
        const resolve = this.pendingOAuthResolve
        this.pendingOAuthResolve = null
        resolve(parsed)
        return
      }
      if (parsed.protocol === "openagents:" && parsed.host === "github") {
        this.onGitHubCallback?.()
      }
    } catch (err) {
      recordNonFatalError("desktop/auth", err, "parse-deep-link")
    }
  }

  /** Releases any in-flight OAuth loopback callback server and pending promises (#14507). */
  dispose(): void {
    this.cleanupOAuth()
    this.sessionListeners.clear()
  }

  private cleanupOAuth(): void {
    if (this.activeOAuthServer) {
      try {
        this.activeOAuthServer.close()
      } catch (err) {
        recordNonFatalError("desktop/auth", err, "close-active-oauth-server")
      }
      this.activeOAuthServer = null
    }
    if (this.pendingOAuthResolve) {
      const resolve = this.pendingOAuthResolve
      this.pendingOAuthResolve = null
      resolve(null)
    }
  }

  async startOAuth(
    provider: string,
    emailHint?: string
  ): Promise<{ readonly ack: Record<string, unknown>; readonly session: DesktopAuthSession | null }> {
    this.cleanupOAuth()

    const cfgRes = await this.httpJson("GET", "/api/auth/workos/config")
    const clientId =
      cfgRes.status >= 200 &&
      cfgRes.status < 300 &&
      cfgRes.json &&
      cfgRes.json["enabled"] === true &&
      typeof cfgRes.json["client_id"] === "string"
        ? cfgRes.json["client_id"]
        : ""
    if (!clientId) {
      return {
        ack: { ok: false, message: "Login is not available right now." },
        session: null
      }
    }

    const verifier = base64Url(randomBytes(32))
    const challenge = base64Url(createHash("sha256").update(verifier).digest())
    const nonce = base64Url(randomBytes(24))

    let callbackUrl: URL | null = null
    let port = 0
    const server = http.createServer((req, res) => {
      const reqUrl = new URL(req.url ?? "/", `http://127.0.0.1:${port}`)
      if (reqUrl.pathname === "/favicon.ico") {
        res.writeHead(204, { "cache-control": "no-store" })
        res.end()
        return
      }
      const isGet = !req.method || req.method.toUpperCase() === "GET"
      const isCallbackPath = reqUrl.pathname === "/auth/callback" || reqUrl.pathname === "/callback"
      const hasCodeOrError =
        Boolean(reqUrl.searchParams.get("code")?.trim()) ||
        Boolean(reqUrl.searchParams.get("error")?.trim())
      if (!isGet || !isCallbackPath || !hasCodeOrError) {
        res.writeHead(400, {
          "content-type": "text/plain; charset=utf-8",
          "cache-control": "no-store"
        })
        res.end("Ignored non-callback request.")
        return
      }
      res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" })
      res.end(OAUTH_HTML_DONE)
      if (this.pendingOAuthResolve) {
        const resolve = this.pendingOAuthResolve
        this.pendingOAuthResolve = null
        resolve(reqUrl)
      }
    })
    this.activeOAuthServer = server

    try {
      await new Promise<void>((resolve, reject) => {
        server.once("error", reject)
        server.listen(0, "127.0.0.1", () => {
          server.removeListener("error", reject)
          resolve()
        })
      })
      port = (server.address() as AddressInfo).port
    } catch {
      this.cleanupOAuth()
      return {
        ack: { ok: false, message: "Could not start local OAuth callback server." },
        session: null
      }
    }

    const state = `oa_loopback:${port}:${nonce}`
    const redirectUri = `${this.apiOrigin}/api/auth/workos/callback`
    const authorizeUrl = new URL(`${WORKOS_ORIGIN}/user_management/authorize`)
    authorizeUrl.searchParams.set("client_id", clientId)
    authorizeUrl.searchParams.set("redirect_uri", redirectUri)
    authorizeUrl.searchParams.set("response_type", "code")
    authorizeUrl.searchParams.set("code_challenge", challenge)
    authorizeUrl.searchParams.set("code_challenge_method", "S256")
    authorizeUrl.searchParams.set("state", state)
    authorizeUrl.searchParams.set("provider", provider)
    const hint = emailHint?.trim() ?? ""
    if (hint.length > 0) authorizeUrl.searchParams.set("login_hint", hint)

    callbackUrl = await new Promise<URL | null>((resolve) => {
      const timeout = setTimeout(() => {
        if (this.pendingOAuthResolve) {
          this.pendingOAuthResolve = null
          resolve(null)
        }
      }, OAUTH_TIMEOUT_MS)

      this.pendingOAuthResolve = (url) => {
        clearTimeout(timeout)
        resolve(url)
      }

      void shell.openExternal(authorizeUrl.toString()).catch(() => {
        clearTimeout(timeout)
        this.pendingOAuthResolve = null
        resolve(null)
      })
    })

    try {
      server.close()
    } catch (err) {
      recordNonFatalError("desktop/auth", err, "close-oauth-server")
    }
    if (this.activeOAuthServer === server) {
      this.activeOAuthServer = null
    }

    if (!callbackUrl) {
      return { ack: { ok: false, cancelled: true }, session: null }
    }

    const errParam = callbackUrl.searchParams.get("error")
    if (errParam) {
      return {
        ack: {
          ok: false,
          message: callbackUrl.searchParams.get("error_description") ?? "Login was denied."
        },
        session: null
      }
    }

    const gotState = callbackUrl.searchParams.get("state") ?? ""
    if (!constantTimeStringEqual(gotState, state)) {
      return { ack: { ok: false, message: "Login state mismatch — try again." }, session: null }
    }

    const code = callbackUrl.searchParams.get("code") ?? ""
    if (!code) {
      return {
        ack: { ok: false, message: "Login did not return an authorization code." },
        session: null
      }
    }

    const exRes = await this.httpJson("POST", "/api/auth/workos/exchange", {
      client: "app",
      code,
      code_verifier: verifier,
      redirect_uri: redirectUri
    })
    const sess =
      exRes.status >= 200 && exRes.status < 300 && exRes.json
        ? this.decodeSession(exRes.json, hint)
        : null
    if (!sess) {
      const message =
        exRes.status === 0
          ? "Could not reach openagents.com — try again."
          : extractErrorMessage(exRes.json, "Log-in incomplete — try again.")
      return { ack: { ok: false, message }, session: null }
    }

    this.persistSession(sess)
    return {
      ack: { ok: true, accountId: sess.accountId, email: sess.email, label: sess.label },
      session: sess
    }
  }

  async getSyncToken(forceRefresh: boolean): Promise<Record<string, unknown>> {
    if (!forceRefresh && this.cachedSyncGrant && this.cachedSyncGrant.expiresAtMs > this.nowMs() + 60_000) {
      return { ok: true, ...this.cachedSyncGrant }
    }

    let sess = this.session
    if (!sess) return { ok: false, message: "Not logged in." }
    if (sess.expiresAtMs <= this.nowMs() + 90_000) {
      const refreshed = await this.refreshTokensWithStatus(sess)
      if (!this.session) return { ok: false, message: "Session expired." }
      if (refreshed.session) sess = refreshed.session
    }

    for (let attempt = 0; attempt < 2; attempt++) {
      const res = await this.httpJson("POST", "/api/auth/sync-token", undefined, sess.accessToken)
      if (res.status >= 200 && res.status < 300 && res.json) {
        const token = typeof res.json["token"] === "string" ? res.json["token"] : ""
        const expiresAtMs = typeof res.json["expiresAtMs"] === "number" ? res.json["expiresAtMs"] : 0
        const accountId = typeof res.json["accountId"] === "string" ? res.json["accountId"] : ""
        if (token && accountId) {
          const convexUrl =
            typeof res.json["convexUrl"] === "string" && res.json["convexUrl"].length > 0
              ? res.json["convexUrl"]
              : DEFAULT_CONVEX_URL
          this.cachedSyncGrant = { token, expiresAtMs, accountId, convexUrl }
          return { ok: true, ...this.cachedSyncGrant }
        }
      }
      if (res.status === 401 || res.status === 403) {
        if (attempt === 0) {
          const refreshed = await this.refreshTokensWithStatus(sess)
          if (refreshed.offline) break
          if (refreshed.session) {
            sess = refreshed.session
            continue
          }
          if (!sess.refreshToken && this.session === sess) {
            this.clearSession()
          }
        } else if (this.session === sess) {
          this.clearSession()
        }
      }
      break
    }

    return { ok: false, message: "Could not mint Convex sync token." }
  }

  private async authorizedJson(
    method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE",
    urlPath: string,
    body?: Record<string, unknown>,
    timeoutMs = 25_000
  ): Promise<{ readonly status: number; readonly json: Record<string, unknown> | null }> {
    let sess = this.session
    if (!sess) return { status: 401, json: { ok: false, error: "Not logged in." } }
    if (sess.expiresAtMs <= this.nowMs() + 90_000) {
      const refreshed = await this.refreshTokensWithStatus(sess)
      if (!this.session) return { status: 401, json: { ok: false, error: "Session expired." } }
      if (refreshed.session) sess = refreshed.session
    }
    for (let attempt = 0; attempt < 2; attempt++) {
      const res = await this.httpJson(method, urlPath, body, sess.accessToken, timeoutMs)
      if (res.status === 401 || res.status === 403) {
        if (attempt === 0) {
          const refreshed = await this.refreshTokensWithStatus(sess)
          if (refreshed.offline) return res
          if (refreshed.session) {
            sess = refreshed.session
            continue
          }
          if (res.status === 401 && !sess.refreshToken && this.session === sess) {
            this.clearSession()
          }
        } else if (res.status === 401 && this.session === sess) {
          this.clearSession()
        }
      }
      return res
    }
    return { status: 401, json: { ok: false, error: "Session expired." } }
  }

  async getCreditsStatus(teamId?: string | null): Promise<Record<string, unknown>> {
    const cleanTeam = typeof teamId === "string" && teamId.trim().length > 0 ? teamId.trim() : ""
    const path =
      cleanTeam.length > 0
        ? `/api/credits/status?teamId=${encodeURIComponent(cleanTeam)}`
        : "/api/credits/status"
    const res = await this.authorizedJson("GET", path)
    if (res.status >= 200 && res.status < 300 && res.json) {
      return { ok: true, ...res.json }
    }
    return {
      ok: false,
      error:
        typeof res.json?.["error"] === "string"
          ? res.json["error"]
          : "Could not load credits status."
    }
  }

  async startGitHubConnect(): Promise<Record<string, unknown>> {
    const res = await this.authorizedJson("POST", "/api/auth/github/connect", {
      returnTo: "/settings/accounts",
      nativeRedirectUri: "openagents://github/callback"
    })
    const url =
      typeof res.json?.["authorizeUrl"] === "string"
        ? res.json["authorizeUrl"]
        : typeof res.json?.["url"] === "string"
          ? res.json["url"]
          : ""
    if (res.status >= 200 && res.status < 300 && url.startsWith("https://")) {
      void shell.openExternal(url).catch((err) => {
        recordNonFatalError("desktop/auth", err, "open-external-authorize-url")
      })
      return { ok: true, authorizeUrl: url }
    }
    return {
      ok: false,
      message:
        typeof res.json?.["error"] === "string"
          ? res.json["error"]
          : "Could not start GitHub connection."
    }
  }

  async cloudApiRequest(
    rawMethod: string,
    rawPath: string,
    body?: Record<string, unknown>
  ): Promise<Record<string, unknown>> {
    const method = rawMethod.trim().toUpperCase()
    if (
      method !== "GET" &&
      method !== "POST" &&
      method !== "PATCH" &&
      method !== "PUT" &&
      method !== "DELETE"
    ) {
      return { ok: false, status: 400, error: "Unsupported HTTP method." }
    }
    const cleanPath = rawPath.trim()
    const allowedPrefix =
      cleanPath === "/api/teams" ||
      cleanPath.startsWith("/api/teams/") ||
      cleanPath.startsWith("/api/teams?") ||
      cleanPath === "/api/projects" ||
      cleanPath.startsWith("/api/projects/") ||
      cleanPath.startsWith("/api/projects?") ||
      cleanPath === "/api/environments" ||
      cleanPath.startsWith("/api/environments/") ||
      cleanPath.startsWith("/api/environments?") ||
      cleanPath === "/api/desktop/hosts" ||
      cleanPath.startsWith("/api/desktop/hosts/") ||
      cleanPath.startsWith("/api/desktop/hosts?") ||
      cleanPath === "/api/desktop/token" ||
      cleanPath === "/api/desktop/pair" ||
      cleanPath.startsWith("/api/desktop/pair/") ||
      cleanPath.startsWith("/api/desktop/pair?") ||
      cleanPath === "/api/sessions" ||
      cleanPath.startsWith("/api/sessions/") ||
      cleanPath.startsWith("/api/sessions?") ||
      cleanPath === "/api/v1/conversations" ||
      cleanPath.startsWith("/api/v1/conversations/") ||
      cleanPath.startsWith("/api/v1/conversations?") ||
      cleanPath === "/api/mesh" ||
      cleanPath.startsWith("/api/mesh/") ||
      cleanPath.startsWith("/api/mesh?") ||
      cleanPath === "/api/xp/swarm" ||
      cleanPath.startsWith("/api/xp/swarm/") ||
      cleanPath.startsWith("/api/xp/swarm?") ||
      cleanPath === "/api/credits" ||
      cleanPath.startsWith("/api/credits/") ||
      cleanPath.startsWith("/api/credits?") ||
      cleanPath === "/api/v1/credits/ledger" ||
      cleanPath.startsWith("/api/v1/credits/ledger?") ||
      cleanPath === "/api/v1/chat/completions"
    if (
      !allowedPrefix ||
      cleanPath.includes("..") ||
      cleanPath.includes("//") ||
      /[\s\r\n]/.test(cleanPath)
    ) {
      return { ok: false, status: 400, error: "Disallowed API path." }
    }
    const timeoutMs = cleanPath === "/api/v1/chat/completions" ? 90_000 : 25_000
    const res = await this.authorizedJson(method, cleanPath, body, timeoutMs)
    if (res.status >= 200 && res.status < 300) {
      return { ok: true, status: res.status, data: res.json ?? {} }
    }
    const errMsg =
      typeof res.json?.["error"] === "string" && res.json["error"].trim().length > 0
        ? res.json["error"].trim()
        : typeof res.json?.["message"] === "string" && res.json["message"].trim().length > 0
          ? res.json["message"].trim()
          : res.status === 0
            ? "Could not reach openagents.com."
            : `Request failed (HTTP ${res.status}).`
    return { ok: false, status: res.status, data: res.json, error: errMsg }
  }

  async logout(): Promise<void> {
    const token = this.session?.accessToken
    if (token) {
      await this.httpJson("POST", "/api/auth/logout", undefined, token)
    }
    this.cleanupOAuth()
    this.clearSession()
  }
}
