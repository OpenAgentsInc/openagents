/**
 * Canonical OpenAgents Cloud authentication & hardened credential persistence (`#15120`).
 *
 * Promoted from `apps/psionic-code/src/auth/` into `packages/agent/src/auth/` so CLI/TUI,
 * Desktop, Loopback `--serve` Web, and Mobile share one daemon-owned auth substrate.
 *
 * Security invariants:
 * 1. Sliding Grant Horizon (`obtainedAtMs` + `grantExpiresAtMs`, fallback `30d`, `grantExpiringSoon` `<= 7d`).
 * 2. Strict HTTPS Inference-Host Allowlist (`openagents.com`, `staging.openagents.com`, plus
 *    explicit `OPENAGENTS_API_ORIGIN` / `OPENAGENTS_ORIGIN` loopback dev opt-in).
 * 3. Atomic `O_EXCL 0600` persistence (`0700` dir -> `O_CREAT | O_EXCL | O_WRONLY 0600` temp ->
 *    `fsync` -> `.fill(0)` intermediate `Buffer` -> `rename`) + macOS Keychain mirror (`security -i`).
 */
import { execFile, spawnSync } from "node:child_process"
import { createHash, randomBytes, timingSafeEqual } from "node:crypto"
import fs from "node:fs"
import http from "node:http"
import os from "node:os"
import path from "node:path"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import {
  ALLOWED_HTTPS_OPENAGENTS_HOSTS,
  ALLOWED_OPENAGENTS_ORIGINS_SUMMARY,
  DEFAULT_OPENAGENTS_ORIGIN,
  STAGING_OPENAGENTS_ORIGIN,
  isAllowedOpenAgentsOrigin,
  isLoopbackDevOrigin,
  resetOpenAgentsOriginWarningsForTest,
  resolveOpenAgentsOrigin,
  validateOpenAgentsInferenceOrigin,
  type ValidatedOpenAgentsOriginResult
} from "./openagentsOrigin.ts"

export {
  ALLOWED_HTTPS_OPENAGENTS_HOSTS,
  ALLOWED_OPENAGENTS_ORIGINS_SUMMARY,
  DEFAULT_OPENAGENTS_ORIGIN,
  STAGING_OPENAGENTS_ORIGIN,
  isAllowedOpenAgentsOrigin,
  isLoopbackDevOrigin,
  resetOpenAgentsOriginWarningsForTest,
  resolveOpenAgentsOrigin,
  validateOpenAgentsInferenceOrigin,
  type ValidatedOpenAgentsOriginResult
}

export const WORKOS_AUTHORIZE_ORIGIN = "https://api.workos.com" as const
const DEFAULT_OAUTH_TIMEOUT_MS = 5 * 60 * 1000
export const REFRESH_LEAD_MS = 90 * 1000

export const DEFAULT_GRANT_HORIZON_MS = 30 * 86_400_000
export const GRANT_EXPIRING_SOON_WINDOW_MS = 7 * 86_400_000
export const PSIONIC_AUTH_KEYCHAIN_SERVICE = "com.openagents.psionic-code.auth" as const

export type AuthFetchResolver = (
  env: Readonly<Record<string, string | undefined>>
) => typeof fetch

let registeredDefaultFetchResolver: AuthFetchResolver | undefined

export function registerDefaultOpenAgentsAuthFetchResolver(
  resolver: AuthFetchResolver | undefined
): void {
  registeredDefaultFetchResolver = resolver
}

export function resolveDefaultAuthFetch(
  env: Readonly<Record<string, string | undefined>>
): typeof fetch {
  if (registeredDefaultFetchResolver) {
    return registeredDefaultFetchResolver(env)
  }
  return globalThis.fetch
}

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
  obtainedAtMs: Schema.optionalKey(Schema.Number),
  grantExpiresAtMs: Schema.optionalKey(Schema.Number),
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

export const WorkosConfigResponse = Schema.Struct({
  enabled: Schema.optionalKey(Schema.Boolean),
  client_id: Schema.optionalKey(Schema.String)
})

export const AuthTokenResponse = Schema.Struct({
  ok: Schema.optionalKey(Schema.Boolean),
  access_token: Schema.optionalKey(Schema.String),
  refresh_token: Schema.optionalKey(Schema.String),
  account: Schema.optionalKey(Schema.String),
  expires_in: Schema.optionalKey(Schema.Number),
  grant_expires_in: Schema.optionalKey(Schema.Number),
  refresh_expires_in: Schema.optionalKey(Schema.Number),
  grant_expires_at_ms: Schema.optionalKey(Schema.Number),
  origin: Schema.optionalKey(Schema.String),
  api_origin: Schema.optionalKey(Schema.String),
  api_base_url: Schema.optionalKey(Schema.String),
  inference_origin: Schema.optionalKey(Schema.String),
  base_url: Schema.optionalKey(Schema.String),
  usd_credits_micros: Schema.optionalKey(Schema.Number),
  starter_credit_eligible: Schema.optionalKey(Schema.Boolean),
  needs_third_party_link: Schema.optionalKey(Schema.Boolean),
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

export const AuthMeResponse = Schema.Struct({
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
        authMethod: Schema.optionalKey(Schema.NullOr(Schema.String)),
        authProvider: Schema.optionalKey(Schema.NullOr(Schema.String))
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

export const WorkosConfigJson = Schema.fromJsonString(WorkosConfigResponse)
export const AuthTokenJson = Schema.fromJsonString(AuthTokenResponse)
export const AuthMeJson = Schema.fromJsonString(AuthMeResponse)

export const OAUTH_DONE_HTML = `<!doctype html>
<html>
<head><meta charset="utf-8"><title>Psionic Code — Logged in</title></head>
<body style="background:#000;color:#f4f4f6;font-family:'Psionic Sans',sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0">
  <div style="text-align:center;max-width:420px;padding:32px;border:1px solid #2c2c34;border-radius:12px;background:#0b0b0d">
    <h1 style="font-size:18px;margin:0 0 8px">Psionic Code logged in</h1>
    <p style="color:#a1a1aa;font-size:14px;margin:0">You can close this tab and return to your terminal.</p>
  </div>
</body>
</html>`

export interface KeychainCommandResult {
  readonly exitCode: number
  readonly stderr: string
}

export type KeychainStdinRunner = (
  command: string,
  args: ReadonlyArray<string>,
  stdinBuf: Buffer
) => KeychainCommandResult

export interface SaveStoredAuthOptions {
  readonly nowMs?: number | undefined
  readonly keychainMirror?: boolean | KeychainStdinRunner | undefined
  readonly platform?: NodeJS.Platform | undefined
}

function base64Url(buf: Buffer): string {
  return buf.toString("base64").replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "")
}

export function constantTimeEqualString(a: string, b: string): boolean {
  const ab = Buffer.from(a, "utf8")
  const bb = Buffer.from(b, "utf8")
  return ab.length > 0 && ab.length === bb.length && timingSafeEqual(ab, bb)
}

function readDefaultEnv(): Readonly<Record<string, string | undefined>> {
  return typeof process === "object" ? process.env : {}
}

export function resolveOpenAgentsGrantHorizon(
  auth: OpenAgentsStoredAuth | undefined,
  nowMs: number = Date.now()
): {
  readonly grantExpiresAtMs: number | null
  readonly grantExpiringSoon: boolean
} {
  if (!auth) {
    return { grantExpiresAtMs: null, grantExpiringSoon: false }
  }
  let grantExpiresAtMs: number | null = null
  if (typeof auth.grantExpiresAtMs === "number" && Number.isFinite(auth.grantExpiresAtMs)) {
    grantExpiresAtMs = auth.grantExpiresAtMs
  } else if (typeof auth.obtainedAtMs === "number" && Number.isFinite(auth.obtainedAtMs)) {
    grantExpiresAtMs = auth.obtainedAtMs + DEFAULT_GRANT_HORIZON_MS
  } else if (
    auth.authKind === "workos" &&
    typeof auth.expiresAtMs === "number" &&
    Number.isFinite(auth.expiresAtMs)
  ) {
    grantExpiresAtMs = auth.expiresAtMs + DEFAULT_GRANT_HORIZON_MS
  }
  const grantExpiringSoon =
    grantExpiresAtMs !== null && grantExpiresAtMs - nowMs <= GRANT_EXPIRING_SOON_WINDOW_MS
  return { grantExpiresAtMs, grantExpiringSoon }
}

export function isLoopbackOpenAgentsOrigin(origin: string): boolean {
  const clean = origin.trim().toLowerCase()
  return (
    clean.startsWith("http://127.0.0.1:") ||
    clean.startsWith("http://localhost:") ||
    clean.startsWith("http://[::1]:")
  )
}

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

function quoteSecurityToken(value: string): string {
  const escaped = value.replaceAll("\\", "\\\\").replaceAll('"', '\\"')
  return `"${escaped}"`
}

function defaultKeychainStdinRunner(
  command: string,
  args: ReadonlyArray<string>,
  stdinBuf: Buffer
): KeychainCommandResult {
  const out = spawnSync(command, [...args], {
    input: stdinBuf,
    timeout: 1_500,
    stdio: ["pipe", "ignore", "pipe"]
  })
  const stderr = Buffer.isBuffer(out.stderr)
    ? out.stderr.toString("utf8")
    : typeof out.stderr === "string"
      ? out.stderr
      : ""
  return {
    exitCode: typeof out.status === "number" ? out.status : 1,
    stderr
  }
}

/**
 * Mirrors a credential JSON/string into macOS Keychain via `security -i` stdin
 * (`add-generic-password -U -X <hex>`) so secrets never appear in `ps` argv,
 * zeroing both raw and stdin buffers before returning.
 */
export function mirrorSecretToMacOsKeychain(
  input: {
    readonly service: string
    readonly account: string
    readonly secret: string
  },
  options?: {
    readonly runner?: KeychainStdinRunner | undefined
    readonly platform?: NodeJS.Platform | undefined
  }
): boolean {
  const platform = options?.platform ?? process.platform
  if (platform !== "darwin" && !options?.runner) {
    return false
  }
  const runner = options?.runner ?? defaultKeychainStdinRunner
  const rawBuf = Buffer.from(input.secret, "utf8")
  let secretArg = '-w ""'
  if (rawBuf.byteLength > 0) {
    secretArg = `-X ${rawBuf.toString("hex")}`
  }
  rawBuf.fill(0)
  const line = `add-generic-password -U -a ${quoteSecurityToken(input.account)} -s ${quoteSecurityToken(input.service)} ${secretArg}\n`
  const stdinBuf = Buffer.from(line, "utf8")
  try {
    const res = runner("/usr/bin/security", ["-i"], stdinBuf)
    return res.exitCode === 0
  } finally {
    stdinBuf.fill(0)
  }
}

/**
 * Atomic `O_EXCL 0600` file writer inside a `0700` parent directory.
 * Writes UTF-8 bytes from a temporary `Buffer`, calls `fsyncSync`, closes `fd`,
 * zeroes the temporary `Buffer`, and atomically `renameSync`s into place.
 */
export function atomicWriteSecretFileSync(filePath: string, serialized: string): void {
  const dir = path.dirname(filePath)
  const parentDir = path.dirname(dir)
  for (const checkDir of [parentDir, dir]) {
    try {
      const preStat = fs.lstatSync(checkDir)
      if (preStat.isSymbolicLink() || !preStat.isDirectory()) {
        throw new OpenAgentsAuthError({
          message: `Refusing to write credentials inside symlink or non-directory "${checkDir}".`
        })
      }
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") {
        throw err
      }
    }
  }
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  const dirStat = fs.lstatSync(dir)
  if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
    throw new OpenAgentsAuthError({
      message: `Refusing to write credentials inside symlinked directory "${dir}".`
    })
  }
  if (process.platform !== "win32") {
    fs.chmodSync(dir, 0o700)
  }
  const suffix = randomBytes(6).toString("hex")
  const tmpPath = `${filePath}.tmp.${process.pid}.${Date.now()}.${suffix}`
  const fd = fs.openSync(
    tmpPath,
    fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY,
    0o600
  )
  const buf = Buffer.from(serialized, "utf8")
  let wroteOk = false
  try {
    let offset = 0
    while (offset < buf.byteLength) {
      const written = fs.writeSync(fd, buf, offset, buf.byteLength - offset)
      if (written <= 0) {
        throw new OpenAgentsAuthError({ message: "Short write while persisting credentials." })
      }
      offset += written
    }
    fs.fsyncSync(fd)
    wroteOk = true
  } finally {
    try {
      fs.closeSync(fd)
    } catch (closeErr) {
      void closeErr
    }
    buf.fill(0)
    if (!wroteOk) {
      try {
        fs.rmSync(tmpPath, { force: true })
      } catch (rmErr) {
        void rmErr
      }
    }
  }
  fs.renameSync(tmpPath, filePath)
}

function shouldMirrorDefaultHomeToKeychain(
  homeDir: string,
  options?: SaveStoredAuthOptions
): boolean {
  if (typeof options?.keychainMirror === "function") return true
  if (typeof options?.keychainMirror === "boolean") return options.keychainMirror
  const env = readDefaultEnv()
  if (env["VITEST"] || env["PSIONIC_DISABLE_KEYCHAIN"] === "1") return false
  const plat = options?.platform ?? process.platform
  if (plat !== "darwin") return false
  return path.resolve(homeDir) === path.resolve(os.homedir())
}

export function readStoredOpenAgentsAuth(
  homeDir: string = os.homedir()
): OpenAgentsStoredAuth | undefined {
  const filePath = resolveAuthFilePath(homeDir)
  try {
    const raw = fs.readFileSync(filePath, "utf8")
    const decoded = Schema.decodeUnknownOption(OpenAgentsStoredAuth)(JSON.parse(raw))
    if (Option.isSome(decoded)) return decoded.value
  } catch (err) {
    void err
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
  } catch (err) {
    void err
    return undefined
  }

  return undefined
}

export function saveStoredOpenAgentsAuth(
  auth: OpenAgentsStoredAuth,
  homeDir: string = os.homedir(),
  options?: SaveStoredAuthOptions
): void {
  const nowMs = options?.nowMs ?? Date.now()
  const obtainedAtMs =
    auth.obtainedAtMs ?? (auth.authKind === "workos" ? nowMs : undefined)
  const grantExpiresAtMs =
    auth.grantExpiresAtMs ??
    (auth.authKind === "workos" && obtainedAtMs !== undefined
      ? obtainedAtMs + DEFAULT_GRANT_HORIZON_MS
      : undefined)

  const normalized: OpenAgentsStoredAuth = {
    ...auth,
    ...(obtainedAtMs !== undefined ? { obtainedAtMs } : {}),
    ...(grantExpiresAtMs !== undefined ? { grantExpiresAtMs } : {})
  }
  const filePath = resolveAuthFilePath(homeDir)
  const serialized = `${JSON.stringify(normalized, null, 2)}\n`
  atomicWriteSecretFileSync(filePath, serialized)

  if (shouldMirrorDefaultHomeToKeychain(homeDir, options)) {
    const customRunner =
      typeof options?.keychainMirror === "function" ? options.keychainMirror : undefined
    mirrorSecretToMacOsKeychain(
      {
        service: PSIONIC_AUTH_KEYCHAIN_SERVICE,
        account: normalized.accountId || normalized.email || "default",
        secret: serialized
      },
      {
        ...(customRunner ? { runner: customRunner } : {}),
        ...(options?.platform ? { platform: options.platform } : {})
      }
    )
  }
}

export function clearStoredOpenAgentsAuth(homeDir: string = os.homedir()): void {
  const filePath = resolveAuthFilePath(homeDir)
  try {
    fs.rmSync(filePath, { force: true })
  } catch (err) {
    void err
  }
}

export function openUrlInBrowser(
  url: string,
  env?: Readonly<Record<string, string | undefined>> | undefined
): boolean {
  const effectiveEnv = env ?? readDefaultEnv()
  if (effectiveEnv["SSH_CONNECTION"] || effectiveEnv["SSH_TTY"]) return false
  try {
    if (process.platform === "darwin") {
      execFile("open", [url], () => {})
      return true
    }
    if (process.platform === "linux") {
      execFile("xdg-open", [url], () => {})
      return true
    }
  } catch (err) {
    void err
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

export function extractAuthApiError(text: string, fallback: string): string {
  const decoded = Schema.decodeOption(AuthTokenJson)(text)
  if (Option.isSome(decoded)) {
    const candidate = decoded.value.error ?? decoded.value.detail ?? decoded.value.message
    if (candidate && candidate.trim().length > 0) return candidate.trim()
  }
  return fallback
}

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

function describeNetworkFailure(error: unknown, timeoutMs: number): string {
  const detail = describeFetchError(error)
  const isAbort =
    error instanceof Error &&
    (error.name === "AbortError" ||
      error.name === "TimeoutError" ||
      /abort|timed?\s*out/i.test(error.message))
  if (isAbort) {
    return `request timed out after ${timeoutMs}ms${detail.length > 0 ? ` (${detail})` : ""}`
  }
  return `network error${detail.length > 0 ? ` (${detail})` : ""}. Check your connection or proxy settings (HTTPS_PROXY).`
}

export interface AuthFetchTextResult {
  readonly status: number
  readonly text: string
  readonly error?: string | undefined
}

export async function fetchAuthText(
  url: string,
  init: RequestInit,
  fetchImpl: typeof fetch,
  timeoutMs = 15_000
): Promise<AuthFetchTextResult> {
  try {
    const res = await fetchImpl(url, { ...init, signal: AbortSignal.timeout(timeoutMs) })
    const text = await res.text().catch(() => "")
    return { status: res.status, text }
  } catch (error) {
    return { status: 0, text: "", error: describeNetworkFailure(error, timeoutMs) }
  }
}

export function httpAuthFailureMessage(prefix: string, res: AuthFetchTextResult): string {
  if (res.status === 0) {
    return `${prefix}: ${res.error ?? "network error (no response). Check your connection or proxy settings (HTTPS_PROXY)."}`
  }
  return `${prefix} (HTTP ${res.status}).`
}

export type DecodeTokenPayloadOutcome =
  | {
      readonly ok: true
      readonly auth: OpenAgentsStoredAuth
      readonly raw: typeof AuthTokenResponse.Type
    }
  | {
      readonly ok: false
      readonly code: "malformed_payload" | "untrusted_inference_host"
      readonly message: string
    }

export function decodeAndValidateAuthTokenPayload(
  text: string,
  expectedOrigin: string,
  fallbackEmail: string,
  options?: {
    readonly env?: Readonly<Record<string, string | undefined>> | undefined
    readonly nowMs?: number | undefined
  }
): DecodeTokenPayloadOutcome {
  const decoded = Schema.decodeOption(AuthTokenJson)(text)
  if (Option.isNone(decoded)) {
    return {
      ok: false,
      code: "malformed_payload",
      message: "Authentication server returned a malformed token payload."
    }
  }
  const payload = decoded.value
  const accessToken = payload.access_token?.trim()
  if (!accessToken) {
    return {
      ok: false,
      code: "malformed_payload",
      message: "Authentication response did not include an access_token."
    }
  }

  let effectiveOrigin = expectedOrigin.trim().replace(/\/+$/, "")
  const serverOriginCandidates = [
    payload.origin,
    payload.api_origin,
    payload.inference_origin,
    payload.api_base_url,
    payload.base_url
  ].filter((v): v is string => typeof v === "string" && v.trim().length > 0)

  for (const candidate of serverOriginCandidates) {
    const check = validateOpenAgentsInferenceOrigin(candidate, options?.env)
    if (!check.ok) {
      return {
        ok: false,
        code: "untrusted_inference_host",
        message: check.message
      }
    }
    effectiveOrigin = check.origin
  }

  const effectiveCheck = validateOpenAgentsInferenceOrigin(effectiveOrigin, options?.env)
  if (!effectiveCheck.ok) {
    return {
      ok: false,
      code: "untrusted_inference_host",
      message: effectiveCheck.message
    }
  }
  effectiveOrigin = effectiveCheck.origin

  const nowMs = options?.nowMs ?? Date.now()
  const email = payload.user?.email?.trim() || fallbackEmail
  const label =
    payload.user?.label?.trim() || email || payload.account?.trim() || "OpenAgents User"
  const expiresIn = payload.expires_in ?? 3600
  const grantHorizonSec = payload.grant_expires_in ?? payload.refresh_expires_in
  const grantExpiresAtMs =
    typeof payload.grant_expires_at_ms === "number" && Number.isFinite(payload.grant_expires_at_ms)
      ? payload.grant_expires_at_ms
      : typeof grantHorizonSec === "number" && Number.isFinite(grantHorizonSec) && grantHorizonSec > 0
        ? nowMs + grantHorizonSec * 1000
        : nowMs + DEFAULT_GRANT_HORIZON_MS

  const base: OpenAgentsStoredAuth = {
    origin: effectiveOrigin,
    accountId: payload.account?.trim() ?? "",
    email,
    label,
    accessToken,
    expiresAtMs: nowMs + expiresIn * 1000,
    obtainedAtMs: nowMs,
    grantExpiresAtMs,
    authKind: "workos"
  }
  const auth =
    payload.refresh_token && payload.refresh_token.trim().length > 0
      ? { ...base, refreshToken: payload.refresh_token.trim() }
      : base
  return { ok: true, auth, raw: payload }
}

/**
 * Load a valid OpenAgents auth session (env override or stored `~/.openagents/psionic-code/auth.json`),
 * automatically rotating expiring WorkOS `oa_at_*` tokens via `POST /api/auth/refresh` and failing
 * closed if any stored or server-returned origin violates the strict HTTPS allowlist.
 */
export async function loadValidOpenAgentsAuth(
  options: {
    readonly env?: Readonly<Record<string, string | undefined>> | undefined
    readonly homeDir?: string | undefined
    readonly fetchImpl?: typeof fetch | undefined
    readonly forceRefresh?: boolean | undefined
    readonly nowMs?: number | undefined
  } = {}
): Promise<OpenAgentsStoredAuth | undefined> {
  const env = options.env ?? readDefaultEnv()
  const homeDir = options.homeDir ?? os.homedir()
  const fetchImpl = options.fetchImpl ?? resolveDefaultAuthFetch(env)
  const origin = resolveOpenAgentsOrigin(env)
  const nowMs = options.nowMs ?? Date.now()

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
  if (!validateOpenAgentsInferenceOrigin(stored.origin, env).ok) {
    return undefined
  }

  const shouldRefresh =
    stored.authKind === "workos" &&
    Boolean(stored.refreshToken) &&
    (options.forceRefresh === true ||
      (stored.expiresAtMs !== undefined && stored.expiresAtMs <= nowMs + REFRESH_LEAD_MS))

  if (shouldRefresh && stored.refreshToken) {
    const res = await fetchAuthText(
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
      const outcome = decodeAndValidateAuthTokenPayload(res.text, stored.origin, stored.email, {
        env,
        nowMs
      })
      if (!outcome.ok) {
        if (outcome.code === "untrusted_inference_host") {
          return undefined
        }
      } else {
        const refreshed = outcome.auth
        const merged: OpenAgentsStoredAuth = {
          ...refreshed,
          accountId: refreshed.accountId || stored.accountId,
          email: refreshed.email || stored.email,
          label: refreshed.label || stored.label,
          refreshToken: refreshed.refreshToken ?? stored.refreshToken
        }
        saveStoredOpenAgentsAuth(merged, homeDir, { nowMs })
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

export async function fetchOpenAgentsWhoami(
  options: {
    readonly env?: Readonly<Record<string, string | undefined>> | undefined
    readonly homeDir?: string | undefined
    readonly fetchImpl?: typeof fetch | undefined
  } = {}
): Promise<OpenAgentsWhoamiResult> {
  const env = options.env ?? readDefaultEnv()
  const fetchImpl = options.fetchImpl ?? resolveDefaultAuthFetch(env)
  const envOrigin = resolveOpenAgentsOrigin(env)
  const hasExplicitEnvOrigin = Boolean(
    env["OPENAGENTS_API_ORIGIN"]?.trim() || env["OPENAGENTS_ORIGIN"]?.trim()
  )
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
    fetchAuthText(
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
  if (!validateOpenAgentsInferenceOrigin(activeOrigin, env).ok) {
    const resolved = resolveCanonicalOpenAgentsOrigin(envOrigin)
    return {
      loggedIn: false,
      origin: resolved.canonicalOrigin,
      ...(resolved.originOverride !== undefined ? { originOverride: resolved.originOverride } : {})
    }
  }
  let res = await fetchMe(activeOrigin, auth.accessToken)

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

export function generatePkcePair(): {
  readonly verifier: string
  readonly challenge: string
  readonly nonce: string
} {
  const verifier = base64Url(randomBytes(32))
  const challenge = base64Url(createHash("sha256").update(verifier).digest())
  const nonce = base64Url(randomBytes(24))
  return { verifier, challenge, nonce }
}

const bindLoopbackCallbackServerEffect = (
  onCallback: (url: URL) => void
): Effect.Effect<
  { readonly server: http.Server; readonly port: number },
  OpenAgentsAuthError
> =>
  Effect.callback<{ readonly server: http.Server; readonly port: number }, OpenAgentsAuthError>(
    (resume) => {
      let port = 0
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
        onCallback(reqUrl)
      })

      server.once("error", (err) => {
        resume(
          Effect.fail(
            new OpenAgentsAuthError({
              message: `Failed to bind local OAuth callback server: ${err.message}`
            })
          )
        )
      })
      server.listen(0, "127.0.0.1", () => {
        const addr = server.address()
        if (!addr || typeof addr === "string") {
          server.close()
          resume(
            Effect.fail(
              new OpenAgentsAuthError({
                message: "Could not determine local OAuth callback port."
              })
            )
          )
          return
        }
        port = addr.port
        resume(Effect.succeed({ server, port }))
      })
    }
  )

export const loginWithBrowserOAuth = (
  options: BrowserLoginOptions = {}
): Effect.Effect<OpenAgentsStoredAuth, OpenAgentsAuthError> =>
  Effect.gen(function* () {
    const env = options.env ?? readDefaultEnv()
    const homeDir = options.homeDir ?? os.homedir()
    const fetchImpl = options.fetchImpl ?? resolveDefaultAuthFetch(env)
    const origin = resolveOpenAgentsOrigin(env)
    const provider = normalizeOAuthProvider(options.provider)

    const cfgRes = yield* Effect.tryPromise({
      try: () =>
        fetchAuthText(
          `${origin}/api/auth/workos/config`,
          { method: "GET", headers: { accept: "application/json" } },
          fetchImpl
        ),
      catch: (err) =>
        new OpenAgentsAuthError({
          message: err instanceof Error ? err.message : String(err)
        })
    })
    const cfg = Schema.decodeOption(WorkosConfigJson)(cfgRes.text)
    if (
      cfgRes.status < 200 ||
      cfgRes.status >= 300 ||
      Option.isNone(cfg) ||
      cfg.value.enabled !== true ||
      !cfg.value.client_id
    ) {
      return yield* new OpenAgentsAuthError({
        status: cfgRes.status,
        message:
          cfgRes.status === 0
            ? `OpenAgents WorkOS login is unavailable at ${origin}: ${cfgRes.error ?? "network error (no response). Check your connection or proxy settings (HTTPS_PROXY)."}`
            : `OpenAgents WorkOS login is unavailable at ${origin}.`
      })
    }

    const clientId = cfg.value.client_id
    const { verifier, challenge, nonce } = generatePkcePair()

    let callbackResolver: ((url: URL) => void) | undefined
    let bufferedCallback: URL | undefined
    const bound = yield* bindLoopbackCallbackServerEffect((url) => {
      if (callbackResolver) {
        callbackResolver(url)
      } else {
        bufferedCallback = url
      }
    })

    const state = `oa_loopback:${bound.port}:${nonce}`
    const redirectUri = `${origin}/api/auth/workos/callback`
    const authorizeUrl = new URL(`${WORKOS_AUTHORIZE_ORIGIN}/user_management/authorize`)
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
    const callbackUrl = yield* Effect.callback<URL>((resume) => {
      if (bufferedCallback) {
        resume(Effect.succeed(bufferedCallback))
        return
      }
      callbackResolver = (url) => {
        resume(Effect.succeed(url))
      }
    }).pipe(
      Effect.timeoutOrElse({
        duration: Duration.millis(timeoutMs),
        orElse: () => Effect.succeed(null as URL | null)
      }),
      Effect.ensuring(
        Effect.sync(() => {
          bound.server.close()
        })
      )
    )

    if (!callbackUrl) {
      return yield* new OpenAgentsAuthError({
        message: "Login timed out or was cancelled before browser approval."
      })
    }

    const errParam = callbackUrl.searchParams.get("error")
    if (errParam) {
      return yield* new OpenAgentsAuthError({
        message: callbackUrl.searchParams.get("error_description") ?? `Login denied: ${errParam}`
      })
    }

    const gotState = callbackUrl.searchParams.get("state") ?? ""
    if (!constantTimeEqualString(gotState, state)) {
      return yield* new OpenAgentsAuthError({
        message: "Login state mismatch — please try again."
      })
    }

    const code = callbackUrl.searchParams.get("code")?.trim() ?? ""
    if (code.length === 0) {
      return yield* new OpenAgentsAuthError({
        message: "Callback did not include an authorization code."
      })
    }

    const exRes = yield* Effect.tryPromise({
      try: () =>
        fetchAuthText(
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
        ),
      catch: (err) =>
        new OpenAgentsAuthError({
          message: err instanceof Error ? err.message : String(err)
        })
    })

    if (exRes.status < 200 || exRes.status >= 300) {
      return yield* new OpenAgentsAuthError({
        status: exRes.status,
        message: extractAuthApiError(
          exRes.text,
          httpAuthFailureMessage("Login exchange failed", exRes)
        )
      })
    }

    const decoded = decodeAndValidateAuthTokenPayload(exRes.text, origin, hint ?? "", { env })
    if (!decoded.ok) {
      return yield* new OpenAgentsAuthError({
        status: exRes.status,
        message: decoded.message
      })
    }

    saveStoredOpenAgentsAuth(decoded.auth, homeDir)
    return decoded.auth
  })

export const startMagicEmailLogin = (
  email: string,
  options: {
    readonly env?: Readonly<Record<string, string | undefined>> | undefined
    readonly fetchImpl?: typeof fetch | undefined
  } = {}
): Effect.Effect<void, OpenAgentsAuthError> =>
  Effect.tryPromise({
    try: async () => {
      const env = options.env ?? readDefaultEnv()
      const origin = resolveOpenAgentsOrigin(env)
      const fetchImpl = options.fetchImpl ?? resolveDefaultAuthFetch(env)
      const res = await fetchAuthText(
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
          message: extractAuthApiError(
            res.text,
            httpAuthFailureMessage("Could not send login code", res)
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
      const env = options.env ?? readDefaultEnv()
      const origin = resolveOpenAgentsOrigin(env)
      const homeDir = options.homeDir ?? os.homedir()
      const fetchImpl = options.fetchImpl ?? resolveDefaultAuthFetch(env)
      const res = await fetchAuthText(
        `${origin}/api/auth/workos/magic/verify`,
        {
          method: "POST",
          headers: { "content-type": "application/json", accept: "application/json" },
          body: JSON.stringify({ email: email.trim(), code: code.trim() })
        },
        fetchImpl
      )
      if (res.status < 200 || res.status >= 300) {
        throw new OpenAgentsAuthError({
          status: res.status,
          message: extractAuthApiError(
            res.text,
            httpAuthFailureMessage("Invalid or expired login code", res)
          )
        })
      }
      const decoded = decodeAndValidateAuthTokenPayload(res.text, origin, email.trim(), { env })
      if (!decoded.ok) {
        throw new OpenAgentsAuthError({
          status: res.status,
          message: decoded.message
        })
      }
      saveStoredOpenAgentsAuth(decoded.auth, homeDir)
      return decoded.auth
    },
    catch: (error) =>
      error instanceof OpenAgentsAuthError
        ? error
        : new OpenAgentsAuthError({
            message: error instanceof Error ? error.message : String(error)
          })
  })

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
      const env = options.env ?? readDefaultEnv()
      const origin = resolveOpenAgentsOrigin(env)
      const originCheck = validateOpenAgentsInferenceOrigin(origin, env)
      if (!originCheck.ok) {
        throw new OpenAgentsAuthError({ message: originCheck.message })
      }
      const homeDir = options.homeDir ?? os.homedir()
      const fetchImpl = options.fetchImpl ?? resolveDefaultAuthFetch(env)
      const res = await fetchAuthText(
        `${originCheck.origin}/api/auth/me`,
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
        origin: originCheck.origin,
        accountId: me?.principal?.accountId ?? me?.account ?? me?.accountId ?? "api-key",
        email: me?.principal?.email ?? me?.user?.email ?? me?.email ?? "",
        label: me?.principal?.label ?? me?.user?.label ?? me?.label ?? "OpenAgents API Key",
        accessToken: trimmed,
        obtainedAtMs: Date.now(),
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

export async function logoutOpenAgents(
  options: {
    readonly env?: Readonly<Record<string, string | undefined>> | undefined
    readonly homeDir?: string | undefined
    readonly fetchImpl?: typeof fetch | undefined
  } = {}
): Promise<boolean> {
  const env = options.env ?? readDefaultEnv()
  const homeDir = options.homeDir ?? os.homedir()
  const fetchImpl = options.fetchImpl ?? resolveDefaultAuthFetch(env)
  const stored = readStoredOpenAgentsAuth(homeDir)
  if (!stored) return false

  if (validateOpenAgentsInferenceOrigin(stored.origin, env).ok) {
    await fetchAuthText(
      `${stored.origin}/api/auth/revoke`,
      {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({ token: stored.refreshToken ?? stored.accessToken })
      },
      fetchImpl,
      5000
    ).catch((err) => {
      void err
      return undefined
    })
  }

  clearStoredOpenAgentsAuth(homeDir)
  return true
}


