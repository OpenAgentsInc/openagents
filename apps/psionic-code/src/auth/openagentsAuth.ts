/**
 * Layer 4/8 — OpenAgents Cloud authentication for Psionic Code.
 *
 * Supports three live production login flows against `https://openagents.com`:
 * 1. Browser PKCE OAuth (`loginWithBrowserOAuth`) — WorkOS AuthKit (`provider=authkit`,
 *    Google, or Apple) with RFC 8252 `127.0.0.1` loopback callback (`oa_loopback:<port>:<nonce>`)
 *    -> `POST /api/auth/workos/exchange` -> `oa_at_*` + `oa_rt_*` tokens.
 * 2. Headless Email Magic Code (`startMagicEmailLogin` + `verifyMagicEmailLogin`) —
 *    `POST /api/auth/workos/magic/start` + `POST /api/auth/workos/magic/verify`.
 * 3. Direct API key (`loginWithApiKey`) — `oa_live_*` / `oa_at_*` validated via `GET /api/auth/me`.
 *
 * Tokens are stored at `~/.openagents/psionic-code/auth.json` with `0600` permissions and
 * auto-rotated via `POST /api/auth/refresh` when expiring within 90 seconds.
 */
import { execFile } from "node:child_process"
import { createHash, randomBytes, timingSafeEqual } from "node:crypto"
import fs from "node:fs"
import http from "node:http"
import os from "node:os"
import path from "node:path"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import {
  ALLOWED_OPENAGENTS_ORIGINS_SUMMARY,
  DEFAULT_OPENAGENTS_ORIGIN,
  resetOpenAgentsOriginWarningsForTest,
  resolveOpenAgentsOrigin
} from "./openagentsOrigin.ts"
import { resolveNetworkFetch } from "../runtime/network.ts"

export {
  ALLOWED_OPENAGENTS_ORIGINS_SUMMARY,
  DEFAULT_OPENAGENTS_ORIGIN,
  resetOpenAgentsOriginWarningsForTest,
  resolveOpenAgentsOrigin
}
const WORKOS_ORIGIN = "https://api.workos.com" as const
const DEFAULT_OAUTH_TIMEOUT_MS = 5 * 60 * 1000
const REFRESH_LEAD_MS = 90 * 1000

export const OpenAgentsAuthKind = Schema.Literals(["workos", "api-key"])
export type OpenAgentsAuthKind = typeof OpenAgentsAuthKind.Type

export const OpenAgentsStoredAuth = Schema.Struct({
  origin: Schema.NonEmptyString,
  accountId: Schema.String,
  email: Schema.String,
  label: Schema.String,
  accessToken: Schema.NonEmptyString,
  refreshToken: Schema.optionalKey(Schema.String),
  expiresAtMs: Schema.optionalKey(Schema.Number),
  authKind: OpenAgentsAuthKind
})
export type OpenAgentsStoredAuth = typeof OpenAgentsStoredAuth.Type

declare const OpenAgentsAuthErrorBrand: unique symbol

export class OpenAgentsAuthError extends Schema.TaggedError<
  OpenAgentsAuthError,
  { readonly [OpenAgentsAuthErrorBrand]: typeof OpenAgentsAuthErrorBrand }
>()("OpenAgentsAuthError", {
  message: Schema.String,
  status: Schema.optionalKey(Schema.Number)
}) {}

const WorkosConfigResponse = Schema.Struct({
  enabled: Schema.optionalKey(Schema.Boolean),
  client_id: Schema.optionalKey(Schema.String)
})

const AuthTokenResponse = Schema.Struct({
  ok: Schema.optionalKey(Schema.Boolean),
  access_token: Schema.optionalKey(Schema.String),
  refresh_token: Schema.optionalKey(Schema.String),
  account: Schema.optionalKey(Schema.String),
  expires_in: Schema.optionalKey(Schema.Number),
  usd_credits_micros: Schema.optionalKey(Schema.Number),
  error: Schema.optionalKey(Schema.String),
  detail: Schema.optionalKey(Schema.String),
  message: Schema.optionalKey(Schema.String),
  user: Schema.optionalKey(
    Schema.Struct({
      id: Schema.optionalKey(Schema.String),
      email: Schema.optionalKey(Schema.String),
      label: Schema.optionalKey(Schema.String)
    })
  )
})

const AuthMeResponse = Schema.Struct({
  authenticated: Schema.optionalKey(Schema.NullOr(Schema.Boolean)),
  signedIn: Schema.optionalKey(Schema.NullOr(Schema.Boolean)),
  isAdmin: Schema.optionalKey(Schema.NullOr(Schema.Boolean)),
  account: Schema.optionalKey(Schema.NullOr(Schema.String)),
  accountId: Schema.optionalKey(Schema.NullOr(Schema.String)),
  email: Schema.optionalKey(Schema.NullOr(Schema.String)),
  label: Schema.optionalKey(Schema.NullOr(Schema.String)),
  usd_credits_micros: Schema.optionalKey(Schema.NullOr(Schema.Number)),
  principal: Schema.optionalKey(
    Schema.NullOr(
      Schema.Struct({
        accountId: Schema.optionalKey(Schema.NullOr(Schema.String)),
        email: Schema.optionalKey(Schema.NullOr(Schema.String)),
        label: Schema.optionalKey(Schema.NullOr(Schema.String)),
        kind: Schema.optionalKey(Schema.NullOr(Schema.String)),
        authMethod: Schema.optionalKey(Schema.NullOr(Schema.String))
      })
    )
  ),
  credits: Schema.optionalKey(
    Schema.NullOr(
      Schema.Struct({
        balanceUsdMicros: Schema.optionalKey(Schema.NullOr(Schema.Number))
      })
    )
  ),
  github: Schema.optionalKey(
    Schema.NullOr(
      Schema.Struct({
        connected: Schema.optionalKey(Schema.NullOr(Schema.Boolean)),
        login: Schema.optionalKey(Schema.NullOr(Schema.String))
      })
    )
  ),
  user: Schema.optionalKey(
    Schema.NullOr(
      Schema.Struct({
        id: Schema.optionalKey(Schema.NullOr(Schema.String)),
        email: Schema.optionalKey(Schema.NullOr(Schema.String)),
        label: Schema.optionalKey(Schema.NullOr(Schema.String))
      })
    )
  )
})

const WorkosConfigJson = Schema.fromJsonString(WorkosConfigResponse)
const AuthTokenJson = Schema.fromJsonString(AuthTokenResponse)
const AuthMeJson = Schema.fromJsonString(AuthMeResponse)

const OAUTH_DONE_HTML = `<!doctype html>
<html>
<head><meta charset="utf-8"><title>Psionic Code — Logged in</title></head>
<body style="background:#000;color:#f4f4f6;font-family:'Psionic Sans',sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0">
  <div style="text-align:center;max-width:420px;padding:32px;border:1px solid #2c2c34;border-radius:12px;background:#0b0b0d">
    <h1 style="font-size:18px;margin:0 0 8px">Psionic Code logged in</h1>
    <p style="color:#a1a1aa;font-size:14px;margin:0">You can close this tab and return to your terminal.</p>
  </div>
</body>
</html>`

function base64Url(buf: Buffer): string {
  return buf.toString("base64").replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "")
}

function constantTimeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a, "utf8")
  const bb = Buffer.from(b, "utf8")
  return ab.length > 0 && ab.length === bb.length && timingSafeEqual(ab, bb)
}

export function isLoopbackOpenAgentsOrigin(origin: string): boolean {
  const clean = origin.trim().toLowerCase()
  return (
    clean.startsWith("http://127.0.0.1:") ||
    clean.startsWith("http://localhost:") ||
    clean.startsWith("http://[::1]:")
  )
}

/**
 * Resolve the canonical account origin + optional transport override for display/metadata.
 * Loopback forwarder overrides (`http://127.0.0.1:*` / `http://localhost:*`) are never
 * presented as the account origin; canonical `https://openagents.com` is shown instead
 * with an explicit override annotation.
 */
export function resolveCanonicalOpenAgentsOrigin(origin: string): {
  readonly canonicalOrigin: string
  readonly originOverride?: string | undefined
} {
  const trimmed = origin.trim().replace(/\/+$/, "")
  if (isLoopbackOpenAgentsOrigin(trimmed)) {
    return { canonicalOrigin: DEFAULT_OPENAGENTS_ORIGIN, originOverride: trimmed }
  }
  return { canonicalOrigin: trimmed || DEFAULT_OPENAGENTS_ORIGIN }
}

export function formatOpenAgentsOriginForDisplay(
  origin: string,
  originOverride?: string | undefined
): string {
  const resolved = resolveCanonicalOpenAgentsOrigin(origin)
  const effectiveOverride = originOverride?.trim() || resolved.originOverride
  if (effectiveOverride && effectiveOverride !== resolved.canonicalOrigin) {
    return `${resolved.canonicalOrigin} (via override ${effectiveOverride})`
  }
  return resolved.canonicalOrigin
}
export function resolveAuthFilePath(homeDir: string = os.homedir()): string {
  return path.join(homeDir, ".openagents", "psionic-code", "auth.json")
}

export function readStoredOpenAgentsAuth(
  homeDir: string = os.homedir()
): OpenAgentsStoredAuth | undefined {
  const filePath = resolveAuthFilePath(homeDir)
  try {
    const raw = fs.readFileSync(filePath, "utf8")
    const decoded = Schema.decodeUnknownOption(OpenAgentsStoredAuth)(JSON.parse(raw))
    if (Option.isSome(decoded)) return decoded.value
  } catch {
    // Fall through to check shared `openagents login --workos` token file
  }

  const cliTokenPath = path.join(homeDir, ".openagents", "cli", "tokens", "default")
  try {
    const raw = fs.readFileSync(cliTokenPath, "utf8")
    const decoded = Schema.decodeUnknownOption(AuthTokenResponse)(JSON.parse(raw))
    if (Option.isSome(decoded) && decoded.value.access_token) {
      const accessToken = decoded.value.access_token.trim()
      if (accessToken.length > 0) {
        const base: OpenAgentsStoredAuth = {
          origin: DEFAULT_OPENAGENTS_ORIGIN,
          accountId: decoded.value.account ?? "",
          email: "",
          label: decoded.value.account ?? "OpenAgents CLI",
          accessToken,
          authKind: "workos"
        }
        if (decoded.value.refresh_token) {
          return { ...base, refreshToken: decoded.value.refresh_token }
        }
        return base
      }
    }
  } catch {
    return undefined
  }

  return undefined
}

export function saveStoredOpenAgentsAuth(
  auth: OpenAgentsStoredAuth,
  homeDir: string = os.homedir()
): void {
  const filePath = resolveAuthFilePath(homeDir)
  const dir = path.dirname(filePath)
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  const tmpPath = `${filePath}.tmp.${process.pid}.${Date.now()}`
  fs.writeFileSync(tmpPath, `${JSON.stringify(auth, null, 2)}\n`, { mode: 0o600 })
  fs.chmodSync(tmpPath, 0o600)
  fs.renameSync(tmpPath, filePath)
}

export function clearStoredOpenAgentsAuth(homeDir: string = os.homedir()): void {
  const filePath = resolveAuthFilePath(homeDir)
  try {
    fs.rmSync(filePath, { force: true })
  } catch {
    // ignore missing file
  }
}

export function openUrlInBrowser(
  url: string,
  env: Readonly<Record<string, string | undefined>> = process.env
): boolean {
  if (env["SSH_CONNECTION"] || env["SSH_TTY"]) return false
  try {
    if (process.platform === "darwin") {
      execFile("open", [url], () => {})
      return true
    }
    if (process.platform === "linux") {
      execFile("xdg-open", [url], () => {})
      return true
    }
  } catch {
    return false
  }
  return false
}

export function normalizeOAuthProvider(input?: string): string {
  const lower = (input ?? "authkit").trim().toLowerCase()
  if (lower === "google" || lower === "googleoauth") return "GoogleOAuth"
  if (lower === "apple" || lower === "appleoauth") return "AppleOAuth"
  return "authkit"
}

function extractApiError(text: string, fallback: string): string {
  const decoded = Schema.decodeOption(AuthTokenJson)(text)
  if (Option.isSome(decoded)) {
    const candidate = decoded.value.error ?? decoded.value.detail ?? decoded.value.message
    if (candidate && candidate.trim().length > 0) return candidate.trim()
  }
  return fallback
}

/**
 * Best-effort description of a thrown fetch error (DNS/TLS/proxy/timeout failures).
 * Never includes request headers, tokens, or bodies — only error name/message and
 * cause name/message/code, which is what proxied/sandboxed environments surface.
 */
function describeFetchError(error: unknown): string {
  const parts: string[] = []
  const push = (value: unknown): void => {
    const text = typeof value === "string" ? value.trim() : ""
    if (text.length > 0 && !parts.includes(text)) parts.push(text)
  }
  if (error instanceof Error) {
    push(error.name)
    push(error.message)
    const cause = (error as { cause?: unknown }).cause
    if (cause instanceof Error) {
      push(cause.name)
      push(cause.message)
      const causeCode = (cause as { code?: unknown }).code
      if (typeof causeCode === "string" || typeof causeCode === "number") push(String(causeCode))
    } else if (cause !== undefined && cause !== null) {
      push(String(cause))
    }
  } else {
    push(String(error))
  }
  return parts.join(": ")
}

/**
 * Human-readable network failure detail for user-facing messages when `fetch` itself
 * threw (no HTTP response). Distinguishes abort/timeout from generic network errors
 * and hints at proxy configuration for proxied/sandboxed environments.
 */
function describeNetworkFailure(error: unknown, timeoutMs: number): string {
  const detail = describeFetchError(error)
  const isAbort =
    error instanceof Error &&
    (error.name === "AbortError" ||
      error.name === "TimeoutError" ||
      /abort/i.test(error.message))
  if (isAbort) {
    return `request timed out after ${timeoutMs}ms${detail.length > 0 ? ` (${detail})` : ""}`
  }
  return `network error${detail.length > 0 ? ` (${detail})` : ""}. Check your connection or proxy settings (HTTPS_PROXY).`
}

interface FetchTextResult {
  readonly status: number
  readonly text: string
  /** Populated only when `fetch` threw (status 0): safe, header/token/body-free error detail. */
  readonly error?: string | undefined
}

async function fetchText(
  url: string,
  init: RequestInit,
  fetchImpl: typeof fetch,
  timeoutMs = 15_000
): Promise<FetchTextResult> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const res = await fetchImpl(url, { ...init, signal: controller.signal })
    const text = await res.text().catch(() => "")
    return { status: res.status, text }
  } catch (error) {
    return { status: 0, text: "", error: describeNetworkFailure(error, timeoutMs) }
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Fallback message for non-2xx responses: keeps the historical `HTTP <status>` form for
 * real statuses, but surfaces the underlying network detail instead of bare "HTTP 0".
 */
function httpFailureMessage(prefix: string, res: FetchTextResult): string {
  if (res.status === 0) {
    return `${prefix}: ${res.error ?? "network error (no response). Check your connection or proxy settings (HTTPS_PROXY)."}`
  }
  return `${prefix} (HTTP ${res.status}).`
}

function decodeAuthTokenPayload(
  text: string,
  origin: string,
  fallbackEmail: string
): OpenAgentsStoredAuth | undefined {
  const decoded = Schema.decodeOption(AuthTokenJson)(text)
  if (Option.isNone(decoded)) return undefined
  const payload = decoded.value
  const accessToken = payload.access_token?.trim()
  if (!accessToken) return undefined
  const email = payload.user?.email?.trim() || fallbackEmail
  const label = payload.user?.label?.trim() || email || payload.account?.trim() || "OpenAgents User"
  const expiresIn = payload.expires_in ?? 3600
  const base: OpenAgentsStoredAuth = {
    origin,
    accountId: payload.account?.trim() ?? "",
    email,
    label,
    accessToken,
    expiresAtMs: Date.now() + expiresIn * 1000,
    authKind: "workos"
  }
  if (payload.refresh_token && payload.refresh_token.trim().length > 0) {
    return { ...base, refreshToken: payload.refresh_token.trim() }
  }
  return base
}

/**
 * Load a valid OpenAgents auth session (env override or stored `~/.openagents/psionic-code/auth.json`),
 * automatically rotating expiring WorkOS `oa_at_*` tokens via `POST /api/auth/refresh`.
 */
export async function loadValidOpenAgentsAuth(
  options: {
    readonly env?: Readonly<Record<string, string | undefined>> | undefined
    readonly homeDir?: string | undefined
    readonly fetchImpl?: typeof fetch | undefined
    readonly forceRefresh?: boolean | undefined
  } = {}
): Promise<OpenAgentsStoredAuth | undefined> {
  const env = options.env ?? process.env
  const homeDir = options.homeDir ?? os.homedir()
  const fetchImpl = options.fetchImpl ?? resolveNetworkFetch(env)
  const origin = resolveOpenAgentsOrigin(env)

  const envToken = env["OPENAGENTS_TOKEN"]?.trim() || env["OPENAGENTS_API_KEY"]?.trim()
  if (envToken) {
    return {
      origin,
      accountId: "env",
      email: "",
      label: "Environment Token",
      accessToken: envToken,
      authKind: "api-key"
    }
  }

  const stored = readStoredOpenAgentsAuth(homeDir)
  if (!stored) return undefined

  const shouldRefresh =
    stored.authKind === "workos" &&
    Boolean(stored.refreshToken) &&
    (options.forceRefresh === true ||
      (stored.expiresAtMs !== undefined && stored.expiresAtMs <= Date.now() + REFRESH_LEAD_MS))

  if (shouldRefresh && stored.refreshToken) {
    const res = await fetchText(
      `${stored.origin}/api/auth/refresh`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json"
        },
        body: JSON.stringify({ refresh_token: stored.refreshToken })
      },
      fetchImpl
    )
    if (res.status >= 400 && res.status < 500) {
      clearStoredOpenAgentsAuth(homeDir)
      return undefined
    }
    if (res.status >= 200 && res.status < 300) {
      const refreshed = decodeAuthTokenPayload(res.text, stored.origin, stored.email)
      if (refreshed) {
        const merged: OpenAgentsStoredAuth = {
          ...refreshed,
          accountId: refreshed.accountId || stored.accountId,
          email: refreshed.email || stored.email,
          label: refreshed.label || stored.label,
          refreshToken: refreshed.refreshToken ?? stored.refreshToken
        }
        saveStoredOpenAgentsAuth(merged, homeDir)
        return merged
      }
    }
  }

  return stored
}

export interface OpenAgentsWhoamiResult {
  readonly loggedIn: boolean
  readonly origin: string
  readonly originOverride?: string | undefined
  readonly accountId?: string | undefined
  readonly email?: string | undefined
  readonly label?: string | undefined
  readonly authKind?: OpenAgentsAuthKind | undefined
  readonly usdCredits?: number | undefined
  readonly usdCreditsMicros?: number | undefined
  readonly isAdmin?: boolean | undefined
  readonly githubLogin?: string | undefined
}

export function formatOpenAgentsWhoamiLines(whoami: OpenAgentsWhoamiResult): Array<string> {
  const displayOrigin = formatOpenAgentsOriginForDisplay(whoami.origin, whoami.originOverride)
  const primaryAccount = whoami.email || whoami.label || whoami.accountId || "signed-in"
  const label = whoami.label?.trim()
  const githubLogin = whoami.githubLogin?.trim()
  return [
    `Origin:  ${displayOrigin}`,
    `Account: ${primaryAccount}`,
    ...(label && label !== primaryAccount ? [`Name:    ${label}`] : []),
    ...(whoami.accountId ? [`ID:      ${whoami.accountId}`] : []),
    ...(githubLogin ? [`GitHub:  ${githubLogin}`] : []),
    ...(whoami.isAdmin ? [`Role:    admin`] : []),
    ...(whoami.usdCredits !== undefined ? [`Credits: $${whoami.usdCredits.toFixed(2)}`] : [])
  ]
}

/**
 * Inspect current OpenAgents Cloud login state and USD credit balance via `GET /api/auth/me`.
 */
export async function fetchOpenAgentsWhoami(
  options: {
    readonly env?: Readonly<Record<string, string | undefined>> | undefined
    readonly homeDir?: string | undefined
    readonly fetchImpl?: typeof fetch | undefined
  } = {}
): Promise<OpenAgentsWhoamiResult> {
  const env = options.env ?? process.env
  const fetchImpl = options.fetchImpl ?? resolveNetworkFetch(env)
  const envOrigin = resolveOpenAgentsOrigin(env)
  const hasExplicitEnvOrigin = Boolean(env["OPENAGENTS_API_ORIGIN"]?.trim())
  let auth = await loadValidOpenAgentsAuth(options)
  if (!auth) {
    const resolved = resolveCanonicalOpenAgentsOrigin(envOrigin)
    return {
      loggedIn: false,
      origin: resolved.canonicalOrigin,
      ...(resolved.originOverride !== undefined ? { originOverride: resolved.originOverride } : {})
    }
  }

  const fetchMe = (targetOrigin: string, accessToken: string) =>
    fetchText(
      `${targetOrigin}/api/auth/me`,
      {
        method: "GET",
        headers: {
          accept: "application/json",
          authorization: `Bearer ${accessToken}`
        }
      },
      fetchImpl,
      8000
    )

  let activeOrigin = hasExplicitEnvOrigin ? envOrigin : auth.origin
  let res = await fetchMe(activeOrigin, auth.accessToken)

  // If stored auth points at a dead loopback forwarder and no explicit env override is active,
  // fall back to canonical origin (e.g. direct/HTTPS_PROXY transport).
  if (
    res.status === 0 &&
    !hasExplicitEnvOrigin &&
    isLoopbackOpenAgentsOrigin(activeOrigin) &&
    envOrigin !== activeOrigin
  ) {
    const fallbackRes = await fetchMe(envOrigin, auth.accessToken)
    if (fallbackRes.status > 0) {
      activeOrigin = envOrigin
      res = fallbackRes
    }
  }

  // If the stored WorkOS access token was rejected (e.g. revoked or clock skew before expiry),
  // force one refresh and retry `/api/auth/me` so credits/GitHub/role are not silently dropped.
  if (res.status === 401 && auth.authKind === "workos" && auth.refreshToken) {
    const refreshed = await loadValidOpenAgentsAuth({ ...options, forceRefresh: true })
    if (refreshed) {
      auth = refreshed
      res = await fetchMe(activeOrigin, auth.accessToken)
    }
  }

  const resolvedAuthOrigin = resolveCanonicalOpenAgentsOrigin(activeOrigin)

  if (res.status >= 200 && res.status < 300) {
    const decoded = Schema.decodeOption(AuthMeJson)(res.text)
    if (Option.isSome(decoded)) {
      const me = decoded.value
      const email =
        me.principal?.email ?? me.user?.email ?? me.email ?? (auth.email || undefined) ?? ""
      const label =
        me.principal?.label ?? me.user?.label ?? me.label ?? (auth.label || undefined) ?? ""
      const accountId =
        me.principal?.accountId ?? me.account ?? me.accountId ?? (auth.accountId || undefined) ?? ""
      const rawMicros = me.credits?.balanceUsdMicros ?? me.usd_credits_micros
      const usdCreditsMicros = typeof rawMicros === "number" ? rawMicros : undefined
      const usdCredits = usdCreditsMicros !== undefined ? usdCreditsMicros / 1_000_000 : undefined
      const rawGithubLogin = me.github?.login?.trim()
      const githubLogin =
        me.github?.connected !== false && rawGithubLogin && rawGithubLogin.length > 0
          ? rawGithubLogin
          : undefined
      return {
        loggedIn: me.authenticated !== false && me.signedIn !== false,
        origin: resolvedAuthOrigin.canonicalOrigin,
        ...(resolvedAuthOrigin.originOverride !== undefined
          ? { originOverride: resolvedAuthOrigin.originOverride }
          : {}),
        accountId,
        email,
        label,
        authKind: auth.authKind,
        ...(usdCredits !== undefined ? { usdCredits } : {}),
        ...(usdCreditsMicros !== undefined ? { usdCreditsMicros } : {}),
        ...(typeof me.isAdmin === "boolean" ? { isAdmin: me.isAdmin } : {}),
        ...(githubLogin !== undefined ? { githubLogin } : {})
      }
    }
  }

  return {
    loggedIn: true,
    origin: resolvedAuthOrigin.canonicalOrigin,
    ...(resolvedAuthOrigin.originOverride !== undefined
      ? { originOverride: resolvedAuthOrigin.originOverride }
      : {}),
    accountId: auth.accountId,
    email: auth.email,
    label: auth.label,
    authKind: auth.authKind
  }
}

export interface BrowserLoginOptions {
  readonly provider?: string | undefined
  readonly emailHint?: string | undefined
  readonly openBrowser?: boolean | undefined
  readonly timeoutMs?: number | undefined
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  readonly homeDir?: string | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly onUrlReady?: ((url: string, openedBrowser: boolean) => void) | undefined
}

/**
 * Interactive WorkOS PKCE browser login with `127.0.0.1` loopback callback.
 * Opens AuthKit in the browser (and always reports the URL so SSH / copy-paste works too).
 */
export const loginWithBrowserOAuth = (
  options: BrowserLoginOptions = {}
): Effect.Effect<OpenAgentsStoredAuth, OpenAgentsAuthError> =>
  Effect.tryPromise({
    try: async (): Promise<OpenAgentsStoredAuth> => {
      const env = options.env ?? process.env
      const homeDir = options.homeDir ?? os.homedir()
      const fetchImpl = options.fetchImpl ?? resolveNetworkFetch(env)
      const origin = resolveOpenAgentsOrigin(env)
      const provider = normalizeOAuthProvider(options.provider)

      const cfgRes = await fetchText(
        `${origin}/api/auth/workos/config`,
        { method: "GET", headers: { accept: "application/json" } },
        fetchImpl
      )
      const cfg = Schema.decodeOption(WorkosConfigJson)(cfgRes.text)
      if (
        cfgRes.status < 200 ||
        cfgRes.status >= 300 ||
        Option.isNone(cfg) ||
        cfg.value.enabled !== true ||
        !cfg.value.client_id
      ) {
        throw new OpenAgentsAuthError({
          status: cfgRes.status,
          message:
            cfgRes.status === 0
              ? `OpenAgents WorkOS login is unavailable at ${origin}: ${cfgRes.error ?? "network error (no response). Check your connection or proxy settings (HTTPS_PROXY)."}`
              : `OpenAgents WorkOS login is unavailable at ${origin}.`
        })
      }

      const clientId = cfg.value.client_id
      const verifier = base64Url(randomBytes(32))
      const challenge = base64Url(createHash("sha256").update(verifier).digest())
      const nonce = base64Url(randomBytes(24))

      let port = 0
      let resolveCallback!: (url: URL | null) => void
      const callbackPromise = new Promise<URL | null>((resolve) => {
        resolveCallback = resolve
      })

      const server = http.createServer((req, res) => {
        const reqUrl = new URL(req.url ?? "/", `http://127.0.0.1:${port}`)
        if (reqUrl.pathname === "/favicon.ico") {
          res.writeHead(204, { "cache-control": "no-store" })
          res.end()
          return
        }
        const isCallbackPath =
          reqUrl.pathname === "/auth/callback" || reqUrl.pathname === "/callback"
        const hasCodeOrError =
          Boolean(reqUrl.searchParams.get("code")?.trim()) ||
          Boolean(reqUrl.searchParams.get("error")?.trim())
        if (!isCallbackPath || !hasCodeOrError) {
          res.writeHead(400, { "content-type": "text/plain; charset=utf-8" })
          res.end("Ignored non-callback request.")
          return
        }
        res.writeHead(200, {
          "content-type": "text/html; charset=utf-8",
          "cache-control": "no-store"
        })
        res.end(OAUTH_DONE_HTML)
        resolveCallback(reqUrl)
      })

      await new Promise<void>((resolve, reject) => {
        server.once("error", reject)
        server.listen(0, "127.0.0.1", () => {
          server.removeListener("error", reject)
          resolve()
        })
      })
      const addr = server.address()
      if (!addr || typeof addr === "string") {
        server.close()
        throw new OpenAgentsAuthError({ message: "Could not determine local OAuth callback port." })
      }
      port = addr.port

      const state = `oa_loopback:${port}:${nonce}`
      const redirectUri = `${origin}/api/auth/workos/callback`
      const authorizeUrl = new URL(`${WORKOS_ORIGIN}/user_management/authorize`)
      authorizeUrl.searchParams.set("client_id", clientId)
      authorizeUrl.searchParams.set("redirect_uri", redirectUri)
      authorizeUrl.searchParams.set("response_type", "code")
      authorizeUrl.searchParams.set("code_challenge", challenge)
      authorizeUrl.searchParams.set("code_challenge_method", "S256")
      authorizeUrl.searchParams.set("state", state)
      authorizeUrl.searchParams.set("provider", provider)
      const hint = options.emailHint?.trim()
      if (hint) authorizeUrl.searchParams.set("login_hint", hint)

      const urlString = authorizeUrl.toString()
      const opened = options.openBrowser !== false ? openUrlInBrowser(urlString, env) : false
      options.onUrlReady?.(urlString, opened)

      const timeoutMs = options.timeoutMs ?? DEFAULT_OAUTH_TIMEOUT_MS
      const timeoutHandle = setTimeout(() => resolveCallback(null), timeoutMs)

      let callbackUrl: URL | null
      try {
        callbackUrl = await callbackPromise
      } finally {
        clearTimeout(timeoutHandle)
        server.close()
      }

      if (!callbackUrl) {
        throw new OpenAgentsAuthError({
          message: "Login timed out or was cancelled before browser approval."
        })
      }

      const errParam = callbackUrl.searchParams.get("error")
      if (errParam) {
        throw new OpenAgentsAuthError({
          message: callbackUrl.searchParams.get("error_description") ?? `Login denied: ${errParam}`
        })
      }

      const gotState = callbackUrl.searchParams.get("state") ?? ""
      if (!constantTimeEqual(gotState, state)) {
        throw new OpenAgentsAuthError({
          message: "Login state mismatch — please try again."
        })
      }

      const code = callbackUrl.searchParams.get("code")?.trim() ?? ""
      if (code.length === 0) {
        throw new OpenAgentsAuthError({
          message: "Callback did not include an authorization code."
        })
      }

      const exRes = await fetchText(
        `${origin}/api/auth/workos/exchange`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            accept: "application/json"
          },
          body: JSON.stringify({
            client: "app",
            code,
            code_verifier: verifier,
            redirect_uri: redirectUri
          })
        },
        fetchImpl
      )

      const session =
        exRes.status >= 200 && exRes.status < 300
          ? decodeAuthTokenPayload(exRes.text, origin, hint ?? "")
          : undefined

      if (!session) {
        throw new OpenAgentsAuthError({
          status: exRes.status,
          message: extractApiError(
            exRes.text,
            httpFailureMessage("Login exchange failed", exRes)
          )
        })
      }

      saveStoredOpenAgentsAuth(session, homeDir)
      return session
    },
    catch: (error) =>
      error instanceof OpenAgentsAuthError
        ? error
        : new OpenAgentsAuthError({
            message: error instanceof Error ? error.message : String(error)
          })
  })

/**
 * Step 1 of headless email login: sends a 6-digit WorkOS Magic Auth code to `email`.
 */
export const startMagicEmailLogin = (
  email: string,
  options: {
    readonly env?: Readonly<Record<string, string | undefined>> | undefined
    readonly fetchImpl?: typeof fetch | undefined
  } = {}
): Effect.Effect<void, OpenAgentsAuthError> =>
  Effect.tryPromise({
    try: async () => {
      const env = options.env ?? process.env
      const origin = resolveOpenAgentsOrigin(env)
      const fetchImpl = options.fetchImpl ?? resolveNetworkFetch(env)
      const res = await fetchText(
        `${origin}/api/auth/workos/magic/start`,
        {
          method: "POST",
          headers: { "content-type": "application/json", accept: "application/json" },
          body: JSON.stringify({ email: email.trim() })
        },
        fetchImpl
      )
      if (res.status < 200 || res.status >= 300) {
        throw new OpenAgentsAuthError({
          status: res.status,
          message: extractApiError(
            res.text,
            httpFailureMessage("Could not send login code", res)
          )
        })
      }
    },
    catch: (error) =>
      error instanceof OpenAgentsAuthError
        ? error
        : new OpenAgentsAuthError({
            message: error instanceof Error ? error.message : String(error)
          })
  })

/**
 * Step 2 of headless email login: verifies the 6-digit code and persists `oa_at_*` + `oa_rt_*`.
 */
export const verifyMagicEmailLogin = (
  email: string,
  code: string,
  options: {
    readonly env?: Readonly<Record<string, string | undefined>> | undefined
    readonly homeDir?: string | undefined
    readonly fetchImpl?: typeof fetch | undefined
  } = {}
): Effect.Effect<OpenAgentsStoredAuth, OpenAgentsAuthError> =>
  Effect.tryPromise({
    try: async () => {
      const env = options.env ?? process.env
      const origin = resolveOpenAgentsOrigin(env)
      const homeDir = options.homeDir ?? os.homedir()
      const fetchImpl = options.fetchImpl ?? resolveNetworkFetch(env)
      const res = await fetchText(
        `${origin}/api/auth/workos/magic/verify`,
        {
          method: "POST",
          headers: { "content-type": "application/json", accept: "application/json" },
          body: JSON.stringify({ email: email.trim(), code: code.trim() })
        },
        fetchImpl
      )
      const session =
        res.status >= 200 && res.status < 300
          ? decodeAuthTokenPayload(res.text, origin, email.trim())
          : undefined
      if (!session) {
        throw new OpenAgentsAuthError({
          status: res.status,
          message: extractApiError(
            res.text,
            httpFailureMessage("Invalid or expired login code", res)
          )
        })
      }
      saveStoredOpenAgentsAuth(session, homeDir)
      return session
    },
    catch: (error) =>
      error instanceof OpenAgentsAuthError
        ? error
        : new OpenAgentsAuthError({
            message: error instanceof Error ? error.message : String(error)
          })
  })

/**
 * Save and verify an explicit OpenAgents API key (`oa_live_*` or `oa_at_*`).
 */
export const loginWithApiKey = (
  apiKey: string,
  options: {
    readonly env?: Readonly<Record<string, string | undefined>> | undefined
    readonly homeDir?: string | undefined
    readonly fetchImpl?: typeof fetch | undefined
  } = {}
): Effect.Effect<OpenAgentsStoredAuth, OpenAgentsAuthError> =>
  Effect.tryPromise({
    try: async () => {
      const trimmed = apiKey.trim()
      if (trimmed.length === 0) {
        throw new OpenAgentsAuthError({ message: "API key cannot be empty." })
      }
      const env = options.env ?? process.env
      const origin = resolveOpenAgentsOrigin(env)
      const homeDir = options.homeDir ?? os.homedir()
      const fetchImpl = options.fetchImpl ?? resolveNetworkFetch(env)
      const res = await fetchText(
        `${origin}/api/auth/me`,
        {
          method: "GET",
          headers: { accept: "application/json", authorization: `Bearer ${trimmed}` }
        },
        fetchImpl
      )
      if (res.status === 401 || res.status === 403) {
        throw new OpenAgentsAuthError({
          status: res.status,
          message: "OpenAgents rejected that API key (HTTP 401)."
        })
      }
      if (res.status < 200 || res.status >= 300) {
        throw new OpenAgentsAuthError({
          status: res.status,
          message:
            res.status === 0
              ? `Could not validate API key: ${res.error ?? "network error (no response). Check your connection or proxy settings (HTTPS_PROXY)."}`
              : `Could not validate API key (HTTP ${res.status}).`
        })
      }
      const decoded = Schema.decodeOption(AuthMeJson)(res.text)
      const me = Option.isSome(decoded) ? decoded.value : undefined
      const auth: OpenAgentsStoredAuth = {
        origin,
        accountId: me?.account ?? me?.accountId ?? "api-key",
        email: me?.user?.email ?? me?.email ?? "",
        label: me?.user?.label ?? me?.label ?? "OpenAgents API Key",
        accessToken: trimmed,
        authKind: "api-key"
      }
      saveStoredOpenAgentsAuth(auth, homeDir)
      return auth
    },
    catch: (error) =>
      error instanceof OpenAgentsAuthError
        ? error
        : new OpenAgentsAuthError({
            message: error instanceof Error ? error.message : String(error)
          })
  })

/**
 * Best-effort revoke current OpenAgents session and remove `~/.openagents/psionic-code/auth.json`.
 */
export async function logoutOpenAgents(
  options: {
    readonly env?: Readonly<Record<string, string | undefined>> | undefined
    readonly homeDir?: string | undefined
    readonly fetchImpl?: typeof fetch | undefined
  } = {}
): Promise<boolean> {
  const env = options.env ?? process.env
  const homeDir = options.homeDir ?? os.homedir()
  const fetchImpl = options.fetchImpl ?? resolveNetworkFetch(env)
  const stored = readStoredOpenAgentsAuth(homeDir)
  if (!stored) return false

  await fetchText(
    `${stored.origin}/api/auth/revoke`,
    {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ token: stored.refreshToken ?? stored.accessToken })
    },
    fetchImpl,
    5000
  ).catch(() => {})

  clearStoredOpenAgentsAuth(homeDir)
  return true
}

export interface OpenAgentsCreditStatusResult {
  readonly loggedIn: boolean
  readonly origin: string
  readonly balanceUsd: number
  readonly balanceFormatted: string
  readonly starterClaimed: boolean
  readonly eligibleToClaim: boolean
  readonly starterClaimsRemaining: number
  readonly starterClaimsCap: number
  readonly starterCapReached: boolean
  readonly githubConnected: boolean
  readonly githubLogin: string | null
  readonly githubAlreadyClaimedByOther: boolean
  readonly githubAccountTooNew: boolean
  readonly githubAccountAgeDays: number | null
  readonly error?: string | undefined
}

export interface OpenAgentsClaimCreditsResult {
  readonly ok: boolean
  readonly loggedIn: boolean
  readonly origin: string
  readonly claimed: boolean
  readonly alreadyClaimedBySelf: boolean
  readonly code?: string | undefined
  readonly error?: string | undefined
  readonly balanceUsd?: number | undefined
  readonly balanceFormatted?: string | undefined
}

function parseCreditStatusObject(
  origin: string,
  raw: unknown
): OpenAgentsCreditStatusResult | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null
  const rec = raw as Record<string, unknown>
  const src =
    rec["status"] && typeof rec["status"] === "object" && !Array.isArray(rec["status"])
      ? (rec["status"] as Record<string, unknown>)
      : rec
  if (typeof src["balanceUsdMicros"] !== "number") return null
  const balanceUsd = Math.max(0, src["balanceUsdMicros"]) / 1_000_000
  return {
    loggedIn: true,
    origin,
    balanceUsd,
    balanceFormatted:
      typeof src["balanceFormatted"] === "string" && src["balanceFormatted"].trim().length > 0
        ? src["balanceFormatted"].trim()
        : `$${balanceUsd.toFixed(2)}`,
    starterClaimed: src["starterClaimed"] === true,
    eligibleToClaim: src["eligibleToClaim"] === true,
    starterClaimsRemaining:
      typeof src["starterClaimsRemaining"] === "number"
        ? Math.max(0, Math.trunc(src["starterClaimsRemaining"]))
        : 0,
    starterClaimsCap:
      typeof src["starterClaimsCap"] === "number" && src["starterClaimsCap"] > 0
        ? Math.trunc(src["starterClaimsCap"])
        : 50,
    starterCapReached: src["starterCapReached"] === true,
    githubConnected: src["githubConnected"] === true,
    githubLogin: typeof src["githubLogin"] === "string" ? src["githubLogin"] : null,
    githubAlreadyClaimedByOther: src["githubAlreadyClaimedByOther"] === true,
    githubAccountTooNew: src["githubAccountTooNew"] === true,
    githubAccountAgeDays:
      typeof src["githubAccountAgeDays"] === "number" ? src["githubAccountAgeDays"] : null
  }
}

/**
 * Fetch current USD credit balance & `$10` GitHub starter grant eligibility (`GET /api/credits/status`).
 */
export async function fetchOpenAgentsCreditStatus(
  options: {
    readonly env?: Readonly<Record<string, string | undefined>> | undefined
    readonly homeDir?: string | undefined
    readonly fetchImpl?: typeof fetch | undefined
  } = {}
): Promise<OpenAgentsCreditStatusResult> {
  const env = options.env ?? process.env
  const fetchImpl = options.fetchImpl ?? resolveNetworkFetch(env)
  const origin = resolveOpenAgentsOrigin(env)
  const auth = await loadValidOpenAgentsAuth(options)
  if (!auth) {
    return {
      loggedIn: false,
      origin,
      balanceUsd: 0,
      balanceFormatted: "$0.00",
      starterClaimed: false,
      eligibleToClaim: false,
      starterClaimsRemaining: 0,
      starterClaimsCap: 50,
      starterCapReached: false,
      githubConnected: false,
      githubLogin: null,
      githubAlreadyClaimedByOther: false,
      githubAccountTooNew: false,
      githubAccountAgeDays: null
    }
  }
  const res = await fetchText(
    `${auth.origin}/api/credits/status`,
    {
      method: "GET",
      headers: {
        accept: "application/json",
        authorization: `Bearer ${auth.accessToken}`
      }
    },
    fetchImpl,
    8000
  )
  let parsedJson: unknown = null
  try {
    parsedJson = JSON.parse(res.text)
  } catch {
    parsedJson = null
  }
  const parsed = parseCreditStatusObject(auth.origin, parsedJson)
  if (res.status >= 200 && res.status < 300 && parsed) {
    return parsed
  }
  return {
    loggedIn: true,
    origin: auth.origin,
    balanceUsd: 0,
    balanceFormatted: "$0.00",
    starterClaimed: false,
    eligibleToClaim: false,
    starterClaimsRemaining: 0,
    starterClaimsCap: 50,
    starterCapReached: false,
    githubConnected: false,
    githubLogin: null,
    githubAlreadyClaimedByOther: false,
    githubAccountTooNew: false,
    githubAccountAgeDays: null,
    error:
      res.status === 0
        ? `${res.error ?? "network error (no response). Check your connection or proxy settings (HTTPS_PROXY)."} from ${auth.origin}/api/credits/status`
        : `HTTP ${res.status} from ${auth.origin}/api/credits/status`
  }
}

/**
 * Claim the `$10.00` generic USD credit grant (`POST /api/credits/claim`).
 */
export async function claimOpenAgentsCredits(
  options: {
    readonly env?: Readonly<Record<string, string | undefined>> | undefined
    readonly homeDir?: string | undefined
    readonly fetchImpl?: typeof fetch | undefined
  } = {}
): Promise<OpenAgentsClaimCreditsResult> {
  const env = options.env ?? process.env
  const fetchImpl = options.fetchImpl ?? resolveNetworkFetch(env)
  const origin = resolveOpenAgentsOrigin(env)
  const auth = await loadValidOpenAgentsAuth(options)
  if (!auth) {
    return {
      ok: false,
      loggedIn: false,
      origin,
      claimed: false,
      alreadyClaimedBySelf: false,
      code: "unauthenticated",
      error: `Not logged in to ${origin}. Run /login first.`
    }
  }
  const res = await fetchText(
    `${auth.origin}/api/credits/claim`,
    {
      method: "POST",
      headers: {
        accept: "application/json",
        authorization: `Bearer ${auth.accessToken}`
      }
    },
    fetchImpl,
    8000
  )
  let rec: Record<string, unknown> = {}
  try {
    const parsed = JSON.parse(res.text)
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      rec = parsed as Record<string, unknown>
    }
  } catch {
    // non-JSON error
  }
  const statusParsed = parseCreditStatusObject(auth.origin, rec)
  if (res.status >= 200 && res.status < 300 && rec["ok"] === true) {
    return {
      ok: true,
      loggedIn: true,
      origin: auth.origin,
      claimed: rec["claimed"] === true,
      alreadyClaimedBySelf: rec["alreadyClaimedBySelf"] === true,
      balanceUsd: statusParsed?.balanceUsd,
      balanceFormatted: statusParsed?.balanceFormatted
    }
  }
  return {
    ok: false,
    loggedIn: true,
    origin: auth.origin,
    claimed: false,
    alreadyClaimedBySelf: false,
    code: typeof rec["code"] === "string" ? rec["code"] : `http_${res.status}`,
    error:
      typeof rec["error"] === "string"
        ? rec["error"]
        : res.status === 0
          ? `Claim failed: ${res.error ?? "network error (no response). Check your connection or proxy settings (HTTPS_PROXY)."}`
          : `Claim failed (HTTP ${res.status}).`,
    balanceUsd: statusParsed?.balanceUsd,
    balanceFormatted: statusParsed?.balanceFormatted
  }
}

export async function fetchOpenAgentsUsdBalance(
  auth: OpenAgentsStoredAuth,
  fetchImpl: typeof fetch
): Promise<
  | { readonly ok: true; readonly creditsUsd?: number | undefined }
  | { readonly ok: false; readonly status: number; readonly error: string }
> {
  try {
    const res = await fetchImpl(`${auth.origin.replace(/\/+$/, "")}/api/auth/me`, {
      method: "GET",
      headers: {
        authorization: `Bearer ${auth.accessToken}`,
        accept: "application/json"
      },
      signal: AbortSignal.timeout(5_000)
    })
    if (res.status === 401 || res.status === 403) {
      return {
        ok: false,
        status: res.status,
        error:
          "OpenAgents Cloud session expired. Run /login (or `psi login`) to refresh credentials."
      }
    }
    if (!res.ok) {
      return { ok: true, creditsUsd: undefined }
    }
    const raw = (await res.json()) as {
      readonly usd_credits_micros?: unknown
      readonly credits?: { readonly balanceUsdMicros?: unknown } | undefined
      readonly authenticated?: unknown
    }
    if (raw.authenticated === false) {
      return {
        ok: false,
        status: 401,
        error: "OpenAgents Cloud credentials are no longer authenticated. Run /login."
      }
    }
    const rawMicros = raw.usd_credits_micros ?? raw.credits?.balanceUsdMicros
    const micros =
      typeof rawMicros === "number" && Number.isFinite(rawMicros) ? rawMicros : undefined
    return {
      ok: true,
      creditsUsd: micros !== undefined ? Math.max(0, micros / 1_000_000) : undefined
    }
  } catch {
    return { ok: true, creditsUsd: undefined }
  }
}

export function createCachedOpenAgentsAuthAndBalanceController(options: {
  readonly getCloudAuth: () => OpenAgentsStoredAuth | undefined
  readonly resolveFetch: () => typeof fetch
  readonly isLiveNetworkFetch: () => boolean
  readonly nowMs: () => number
  readonly balanceCacheTtlMs: number
}) {
  let cachedBalance:
    | { readonly creditsUsd: number | undefined; readonly fetchedAtMs: number; readonly accountKey: string }
    | undefined
  let latestRefreshedAuth: OpenAgentsStoredAuth | undefined

  const accountKeyFor = (auth: OpenAgentsStoredAuth): string =>
    `${auth.origin}::${auth.accountId || auth.accessToken.slice(0, 12)}`

  const resolveFreshCloudAuth = async (): Promise<OpenAgentsStoredAuth | undefined> => {
    const base = options.getCloudAuth()
    if (!base) return undefined
    const candidate =
      latestRefreshedAuth && latestRefreshedAuth.accountId === base.accountId
        ? latestRefreshedAuth
        : base
    if (!options.isLiveNetworkFetch() || candidate.authKind !== "workos") {
      return candidate
    }
    if (
      candidate.expiresAtMs !== undefined &&
      Number.isFinite(candidate.expiresAtMs) &&
      candidate.expiresAtMs - options.nowMs() > 90_000
    ) {
      return candidate
    }
    try {
      const refreshed = await loadValidOpenAgentsAuth()
      if (refreshed) {
        latestRefreshedAuth = refreshed
        return refreshed
      }
    } catch {
      // fall back to current candidate
    }
    return candidate
  }

  const getUsdBalance = (auth: OpenAgentsStoredAuth) =>
    Effect.promise(async () => {
      const key = accountKeyFor(auth)
      const now = options.nowMs()
      if (
        cachedBalance &&
        cachedBalance.accountKey === key &&
        now - cachedBalance.fetchedAtMs < options.balanceCacheTtlMs
      ) {
        return { ok: true as const, creditsUsd: cachedBalance.creditsUsd }
      }
      let res = await fetchOpenAgentsUsdBalance(auth, options.resolveFetch())
      if (!res.ok && options.isLiveNetworkFetch() && auth.authKind === "workos") {
        try {
          const refreshed = await loadValidOpenAgentsAuth()
          if (refreshed && refreshed.accessToken !== auth.accessToken) {
            latestRefreshedAuth = refreshed
            res = await fetchOpenAgentsUsdBalance(refreshed, options.resolveFetch())
          }
        } catch {
          // keep original auth failure
        }
      }
      if (res.ok) {
        cachedBalance = { creditsUsd: res.creditsUsd, fetchedAtMs: now, accountKey: key }
      }
      return res
    })

  const markZeroBalance = (auth: OpenAgentsStoredAuth): void => {
    cachedBalance = {
      creditsUsd: 0,
      fetchedAtMs: options.nowMs(),
      accountKey: accountKeyFor(auth)
    }
  }

  return { resolveFreshCloudAuth, getUsdBalance, markZeroBalance }
}
