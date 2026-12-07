import {
  createHash,
  createPrivateKey,
  createPublicKey,
  createSign,
  createVerify,
  generateKeyPairSync,
  type KeyObject
} from "node:crypto"
import { Context, Effect, Layer } from "effect"
import { type AuthPrincipal, isProductionEnvironment, resolvePrincipalSessionId } from "./Auth.ts"

export const DEFAULT_SYNC_JWT_ISSUER = "https://openagents.com"
export const DEFAULT_SYNC_JWT_AUDIENCE = "openagents-sync"
export const MIN_SYNC_JWT_TTL_SECONDS = 60
export const DEFAULT_SYNC_JWT_TTL_SECONDS = 600
export const MAX_SYNC_JWT_TTL_SECONDS = 1800
export const DEFAULT_MAX_REVOKED_SESSIONS = 10_000
export const DEFAULT_REVOCATION_RETENTION_MS = 14 * 24 * 60 * 60 * 1000
const DEFAULT_CONVEX_REVOKE_MUTATION_PATH = "accounts:revokeSessionInternal"
const DEFAULT_CONVEX_PROFILE_MUTATION_PATH = "accounts:upsertProfile"
const CONVEX_REVOKE_TIMEOUT_MS = 2_000
const CONVEX_PROFILE_SYNC_TIMEOUT_MS = 2_000
const DEFAULT_PROFILE_SYNC_TTL_MS = 15 * 60_000
const DEFAULT_MAX_SYNCED_PROFILES = 10_000

const BASE64URL_SEGMENT_RE = /^[A-Za-z0-9_-]+$/

export type SyncTrustLevel = "L1" | "L2"

export type SyncTokenErrorCode =
  | "invalid_signing_key"
  | "invalid_jwks"
  | "session_revoked"
  | "malformed_token"
  | "unsupported_alg"
  | "unknown_kid"
  | "invalid_signature"
  | "token_expired"
  | "token_not_yet_valid"
  | "invalid_issuer"
  | "invalid_audience"
  | "invalid_claims"

export class SyncTokenError {
  readonly _tag = "SyncTokenError"
  readonly status: number
  readonly code: SyncTokenErrorCode
  readonly message: string
  constructor(message: string, status = 401, code: SyncTokenErrorCode = "invalid_claims") {
    this.message = message
    this.status = status
    this.code = code
  }
}

export interface RsaPublicJwk {
  readonly kty: "RSA"
  readonly use: "sig"
  readonly alg: "RS256"
  readonly kid: string
  readonly n: string
  readonly e: string
}

export interface JwksDocument {
  readonly keys: ReadonlyArray<RsaPublicJwk>
}

export interface SyncJwtHeader {
  readonly alg: "RS256"
  readonly typ: "JWT"
  readonly kid: string
}

export interface SyncJwtClaims {
  readonly iss: string
  readonly aud: string
  readonly sub: string
  readonly sid: string
  readonly trust: SyncTrustLevel
  readonly orgId?: string | undefined
  readonly email?: string | undefined
  readonly name?: string | undefined
  readonly iat: number
  readonly exp: number
}

export interface MintedSyncToken {
  readonly token: string
  readonly expiresAtMs: number
  readonly issuer: string
  readonly audience: string
  readonly accountId: string
  readonly sid: string
  readonly convexUrl: string | null
  readonly kid: string
  readonly trust: SyncTrustLevel
}

export interface VerifiedSyncToken {
  readonly header: SyncJwtHeader
  readonly claims: SyncJwtClaims
}

export type VerifySyncTokenResult =
  | { readonly ok: true; readonly header: SyncJwtHeader; readonly claims: SyncJwtClaims }
  | { readonly ok: false; readonly code: SyncTokenErrorCode; readonly message: string }

export interface VerifySyncTokenOptions {
  readonly jwks: JwksDocument | ReadonlyArray<RsaPublicJwk>
  readonly issuer?: string | undefined
  readonly audience?: string | undefined
  readonly nowMs?: number | undefined
  readonly clockSkewSeconds?: number | undefined
}

export interface MintSyncTokenOptions {
  readonly trust?: SyncTrustLevel | undefined
  readonly ttlSeconds?: number | undefined
  readonly nowMs?: number | undefined
  readonly name?: string | undefined
}

export interface RevokeSessionResult {
  readonly accountId: string
  readonly sid: string
  readonly revokedAtMs: number
  readonly revokedLocally: boolean
  readonly notifiedConvex: boolean
}

export interface SyncTokenServiceConfig {
  readonly privateKeyPem?: string | undefined
  readonly kid?: string | undefined
  readonly extraPublicKeys?: ReadonlyArray<RsaPublicJwk> | undefined
  readonly issuer?: string | undefined
  readonly audience?: string | undefined
  readonly ttlSeconds?: number | undefined
  readonly convexUrl?: string | undefined
  readonly convexHttpUrl?: string | undefined
  readonly convexInternalSecret?: string | undefined
  readonly convexDeployKey?: string | undefined
  readonly convexRevokeMutationPath?: string | undefined
  readonly profileSyncTtlMs?: number | undefined
  readonly maxRevokedSessions?: number | undefined
  readonly revocationRetentionMs?: number | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
}

export interface SyncTokenServiceApi {
  readonly issuer: string
  readonly audience: string
  readonly kid: string
  readonly ttlSeconds: number
  readonly convexUrl: string | null
  readonly ephemeral: boolean
  readonly getJwks: () => JwksDocument
  readonly mintSyncToken: (
    principal: Pick<
      AuthPrincipal,
      "accountId" | "authMethod" | "label" | "sessionId" | "email" | "organizationId"
    >,
    opts?: MintSyncTokenOptions
  ) => Effect.Effect<MintedSyncToken, SyncTokenError>
  readonly verifySyncToken: (
    jwt: string,
    opts?: {
      readonly nowMs?: number | undefined
      readonly clockSkewSeconds?: number | undefined
      readonly checkRevoked?: boolean | undefined
    }
  ) => Effect.Effect<VerifiedSyncToken, SyncTokenError>
  readonly revokeSession: (
    accountId: string,
    sid: string
  ) => Effect.Effect<RevokeSessionResult>
  readonly syncAccountProfile: (
    principal: Pick<
      AuthPrincipal,
      "accountId" | "authMethod" | "label" | "sessionId" | "email" | "organizationId"
    >,
    minted: Pick<MintedSyncToken, "token" | "accountId" | "convexUrl" | "sid" | "trust">,
    opts?: { readonly nowMs?: number | undefined }
  ) => Effect.Effect<boolean>
  readonly isSessionRevoked: (sid: string, nowMs?: number) => boolean
}

interface RevokedSessionEntry {
  readonly accountId: string
  readonly sid: string
  readonly revokedAtMs: number
  readonly expiresAtMs: number
}

const b64urlEncodeJson = (value: unknown): string =>
  Buffer.from(JSON.stringify(value), "utf8").toString("base64url")

const decodeB64urlJson = (segment: string): unknown => {
  if (!BASE64URL_SEGMENT_RE.test(segment)) {
    throw new Error("Invalid base64url segment")
  }
  return JSON.parse(Buffer.from(segment, "base64url").toString("utf8"))
}

export const clampSyncJwtTtlSeconds = (raw?: number | undefined): number => {
  if (typeof raw !== "number" || !Number.isFinite(raw)) {
    return DEFAULT_SYNC_JWT_TTL_SECONDS
  }
  const floored = Math.floor(raw)
  if (floored < MIN_SYNC_JWT_TTL_SECONDS) return MIN_SYNC_JWT_TTL_SECONDS
  if (floored > MAX_SYNC_JWT_TTL_SECONDS) return MAX_SYNC_JWT_TTL_SECONDS
  return floored
}

const normalizePem = (raw: string): string => {
  let trimmed = raw.trim()
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    trimmed = trimmed.slice(1, -1).trim()
  }
  const unescaped = trimmed
    .replace(/\\r\\n/g, "\n")
    .replace(/\\n/g, "\n")
    .replace(/\r\n/g, "\n")
  if (unescaped.includes("-----BEGIN ")) {
    return unescaped
  }
  try {
    const decoded = Buffer.from(unescaped, "base64").toString("utf8").trim()
    if (decoded.includes("-----BEGIN ")) {
      return decoded.replace(/\r\n/g, "\n")
    }
  } catch {
    // fall through to let createPrivateKey surface the error
  }
  return unescaped
}

/**
 * Computes a deterministic RFC 7638 RSA JWK thumbprint-based key ID so multiple
 * serverless instances sharing the same PEM always publish the exact same `kid`.
 */
export const computeRsaKid = (n: string, e: string): string => {
  const canonical = JSON.stringify({ e, kty: "RSA", n })
  const thumbprint = createHash("sha256").update(canonical).digest("base64url")
  return `oa-rs256-${thumbprint.slice(0, 16)}`
}

/**
 * Extracts a strictly public RS256 JWK from an RSA `KeyObject` (never exposes private fields).
 */
export const extractRsaPublicJwk = (
  key: KeyObject,
  explicitKid?: string | undefined
): RsaPublicJwk => {
  const publicKey = key.type === "public" ? key : createPublicKey(key)
  const exported = publicKey.export({ format: "jwk" })
  const kty = exported["kty"]
  const n = exported["n"]
  const e = exported["e"]
  if (kty !== "RSA" || typeof n !== "string" || n.length === 0 || typeof e !== "string" || e.length === 0) {
    throw new SyncTokenError("Expected RSA public key material for RS256 JWKS", 500, "invalid_signing_key")
  }
  const kid =
    typeof explicitKid === "string" && explicitKid.trim().length > 0
      ? explicitKid.trim()
      : computeRsaKid(n, e)
  return {
    kty: "RSA",
    use: "sig",
    alg: "RS256",
    kid,
    n,
    e
  }
}

const sanitizeRsaPublicJwk = (raw: unknown): RsaPublicJwk => {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new SyncTokenError("Each extra JWKS entry must be a JSON object", 500, "invalid_jwks")
  }
  const rec = raw as Record<string, unknown>
  const kty = rec["kty"]
  const kid = rec["kid"]
  const n = rec["n"]
  const e = rec["e"]
  const use = rec["use"]
  const alg = rec["alg"]
  if (
    kty !== "RSA" ||
    typeof kid !== "string" ||
    kid.trim().length === 0 ||
    typeof n !== "string" ||
    !BASE64URL_SEGMENT_RE.test(n) ||
    typeof e !== "string" ||
    !BASE64URL_SEGMENT_RE.test(e)
  ) {
    throw new SyncTokenError(
      "Extra JWKS entry must provide valid RSA fields (kty='RSA', kid, n, e)",
      500,
      "invalid_jwks"
    )
  }
  if (use !== undefined && use !== "sig") {
    throw new SyncTokenError(`Unsupported extra JWK use: ${String(use)}`, 500, "invalid_jwks")
  }
  if (alg !== undefined && alg !== "RS256") {
    throw new SyncTokenError(`Unsupported extra JWK alg: ${String(alg)}`, 500, "invalid_jwks")
  }
  // Strictly project ONLY public RSA JWK properties (strips any accidental private fields).
  return {
    kty: "RSA",
    use: "sig",
    alg: "RS256",
    kid: kid.trim(),
    n,
    e
  }
}

/**
 * Parses `OA_SYNC_JWT_EXTRA_PUBLIC_JWKS_JSON` (accepts either a `{ keys: [...] }`
 * JWKS object or a raw `[...]` array of RSA public JWKs) for zero-downtime key rotation.
 */
export const parseExtraPublicJwks = (raw: string | undefined): ReadonlyArray<RsaPublicJwk> => {
  const trimmed = (raw ?? "").trim()
  if (trimmed.length === 0) return []
  let parsed: unknown
  try {
    parsed = JSON.parse(trimmed)
  } catch {
    throw new SyncTokenError(
      "OA_SYNC_JWT_EXTRA_PUBLIC_JWKS_JSON must be valid JSON",
      500,
      "invalid_jwks"
    )
  }
  const entries = Array.isArray(parsed)
    ? parsed
    : typeof parsed === "object" &&
        parsed !== null &&
        Array.isArray((parsed as Record<string, unknown>)["keys"])
      ? ((parsed as Record<string, unknown>)["keys"] as ReadonlyArray<unknown>)
      : null
  if (entries === null) {
    throw new SyncTokenError(
      "OA_SYNC_JWT_EXTRA_PUBLIC_JWKS_JSON must be a JSON array or { keys: [...] }",
      500,
      "invalid_jwks"
    )
  }
  return entries.map(sanitizeRsaPublicJwk)
}

const loadRsaPrivateKey = (pem: string): KeyObject => {
  try {
    const key = createPrivateKey(normalizePem(pem))
    if (key.asymmetricKeyType !== "rsa") {
      throw new SyncTokenError(
        `OA_SYNC_JWT_PRIVATE_KEY_PEM must be an RSA private key (got ${String(key.asymmetricKeyType ?? "unknown")})`,
        500,
        "invalid_signing_key"
      )
    }
    return key
  } catch (err) {
    if (err instanceof SyncTokenError) throw err
    throw new SyncTokenError(
      `Invalid OA_SYNC_JWT_PRIVATE_KEY_PEM: ${err instanceof Error ? err.message : String(err)}`,
      500,
      "invalid_signing_key"
    )
  }
}

const normalizeUrlOrNull = (raw: string | undefined): string | null => {
  const trimmed = (raw ?? "").trim().replace(/\/+$/, "")
  return trimmed.length > 0 ? trimmed : null
}

const deriveConvexHttpUrl = (convexUrl: string, explicitHttpUrl?: string | undefined): string => {
  const explicit = (explicitHttpUrl ?? "").trim().replace(/\/+$/, "")
  if (explicit.length > 0) return explicit
  const base = convexUrl.trim().replace(/\/+$/, "")
  if (base.length === 0) return ""
  try {
    const u = new URL(base)
    if (u.hostname.endsWith(".convex.cloud")) {
      u.hostname = `${u.hostname.slice(0, -".convex.cloud".length)}.convex.site`
      return u.origin
    }
    if (u.hostname.startsWith("convex.")) {
      u.hostname = `convex-http.${u.hostname.slice("convex.".length)}`
      return u.origin
    }
    if (u.hostname.startsWith("convex-staging.")) {
      u.hostname = `convex-http-staging.${u.hostname.slice("convex-staging.".length)}`
      return u.origin
    }
    if ((u.hostname === "127.0.0.1" || u.hostname === "localhost") && u.port === "3210") {
      u.port = "3211"
      return u.origin
    }
    return base
  } catch {
    return base
  }
}

/**
 * Cryptographically verifies an Option A1 `RS256` sync JWT against a JWKS document
 * or list of RSA public JWKs, validating header algorithm, `kid`, RSA-SHA256 signature,
 * issuer, audience, timestamps, and required claims (`sub`, `sid`, `trust`, `iat`, `exp`).
 */
export const verifySyncToken = (
  jwt: string,
  options: VerifySyncTokenOptions
): VerifySyncTokenResult => {
  if (typeof jwt !== "string") {
    return { ok: false, code: "malformed_token", message: "Token must be a string" }
  }
  const parts = jwt.split(".")
  if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) {
    return { ok: false, code: "malformed_token", message: "JWT must have 3 dot-separated segments" }
  }
  const [headerB64, payloadB64, sigB64] = parts as [string, string, string]
  if (!BASE64URL_SEGMENT_RE.test(sigB64)) {
    return { ok: false, code: "malformed_token", message: "JWT signature is not valid base64url" }
  }

  let rawHeader: unknown
  try {
    rawHeader = decodeB64urlJson(headerB64)
  } catch {
    return { ok: false, code: "malformed_token", message: "JWT header is not valid JSON" }
  }
  if (typeof rawHeader !== "object" || rawHeader === null || Array.isArray(rawHeader)) {
    return { ok: false, code: "malformed_token", message: "JWT header must be an object" }
  }
  const hdr = rawHeader as Record<string, unknown>
  if (hdr["alg"] !== "RS256") {
    return {
      ok: false,
      code: "unsupported_alg",
      message: `Unsupported JWT algorithm: ${String(hdr["alg"] ?? "missing")}`
    }
  }
  if (hdr["typ"] !== "JWT") {
    return { ok: false, code: "malformed_token", message: "JWT header typ must be 'JWT'" }
  }
  const kid = hdr["kid"]
  if (typeof kid !== "string" || kid.trim().length === 0) {
    return { ok: false, code: "malformed_token", message: "JWT header kid is required" }
  }

  const keys = Array.isArray(options.jwks) ? options.jwks : (options.jwks as JwksDocument).keys
  const matchedKey = keys.find((k) => k.kid === kid && k.kty === "RSA" && k.alg === "RS256")
  if (!matchedKey) {
    return { ok: false, code: "unknown_kid", message: `No matching RS256 key for kid '${kid}'` }
  }

  let publicKey: KeyObject
  try {
    publicKey = createPublicKey({
      key: { kty: "RSA", n: matchedKey.n, e: matchedKey.e },
      format: "jwk"
    })
  } catch {
    return { ok: false, code: "invalid_signature", message: "Failed to construct RSA verification key" }
  }

  const signingInput = `${headerB64}.${payloadB64}`
  const sigBuf = Buffer.from(sigB64, "base64url")
  if (sigBuf.length === 0) {
    return { ok: false, code: "invalid_signature", message: "Empty JWT signature" }
  }
  const verifier = createVerify("RSA-SHA256")
  verifier.update(signingInput)
  verifier.end()
  const sigValid = verifier.verify(publicKey, sigBuf)
  if (!sigValid) {
    return { ok: false, code: "invalid_signature", message: "Invalid RS256 JWT signature" }
  }

  let rawPayload: unknown
  try {
    rawPayload = decodeB64urlJson(payloadB64)
  } catch {
    return { ok: false, code: "malformed_token", message: "JWT payload is not valid JSON" }
  }
  if (typeof rawPayload !== "object" || rawPayload === null || Array.isArray(rawPayload)) {
    return { ok: false, code: "invalid_claims", message: "JWT payload must be an object" }
  }
  const p = rawPayload as Record<string, unknown>

  const iss = p["iss"]
  const aud = p["aud"]
  const sub = p["sub"]
  const sid = p["sid"]
  const trust = p["trust"]
  const iat = p["iat"]
  const exp = p["exp"]
  const orgId = p["orgId"]
  const email = p["email"]
  const name = p["name"]

  if (typeof iss !== "string" || iss.length === 0) {
    return { ok: false, code: "invalid_issuer", message: "JWT missing iss claim" }
  }
  if (options.issuer !== undefined && iss !== options.issuer) {
    return {
      ok: false,
      code: "invalid_issuer",
      message: `Unexpected JWT issuer '${iss}' (expected '${options.issuer}')`
    }
  }
  if (typeof aud !== "string" || aud.length === 0) {
    return { ok: false, code: "invalid_audience", message: "JWT missing aud claim" }
  }
  if (options.audience !== undefined && aud !== options.audience) {
    return {
      ok: false,
      code: "invalid_audience",
      message: `Unexpected JWT audience '${aud}' (expected '${options.audience}')`
    }
  }
  if (typeof sub !== "string" || sub.length === 0) {
    return { ok: false, code: "invalid_claims", message: "JWT missing sub claim" }
  }
  if (typeof sid !== "string" || sid.length === 0) {
    return { ok: false, code: "invalid_claims", message: "JWT missing sid claim" }
  }
  if (trust !== "L1" && trust !== "L2") {
    return { ok: false, code: "invalid_claims", message: "JWT trust claim must be 'L1' or 'L2'" }
  }
  if (typeof iat !== "number" || !Number.isFinite(iat) || typeof exp !== "number" || !Number.isFinite(exp)) {
    return { ok: false, code: "invalid_claims", message: "JWT iat/exp claims must be finite numbers" }
  }
  if (orgId !== undefined && typeof orgId !== "string") {
    return { ok: false, code: "invalid_claims", message: "JWT orgId claim must be a string" }
  }
  if (email !== undefined && typeof email !== "string") {
    return { ok: false, code: "invalid_claims", message: "JWT email claim must be a string" }
  }
  if (name !== undefined && typeof name !== "string") {
    return { ok: false, code: "invalid_claims", message: "JWT name claim must be a string" }
  }

  const nowSec = Math.floor((options.nowMs ?? Date.now()) / 1000)
  const skew = Math.max(0, Math.floor(options.clockSkewSeconds ?? 0))
  if (exp <= nowSec - skew) {
    return { ok: false, code: "token_expired", message: "Sync JWT has expired" }
  }
  if (iat > nowSec + skew) {
    return { ok: false, code: "token_not_yet_valid", message: "Sync JWT iat is in the future" }
  }

  const claims: SyncJwtClaims = {
    iss,
    aud,
    sub,
    sid,
    trust,
    ...(orgId !== undefined ? { orgId } : {}),
    ...(email !== undefined ? { email } : {}),
    ...(name !== undefined ? { name } : {}),
    iat,
    exp
  }
  return {
    ok: true,
    header: { alg: "RS256", typ: "JWT", kid },
    claims
  }
}

export class SyncTokenService extends Context.Service<SyncTokenService, SyncTokenServiceApi>()(
  "openagents/SyncTokenService"
) {
  static readonly make = (config: SyncTokenServiceConfig = {}): SyncTokenServiceApi => {
    const issuer = (config.issuer ?? "").trim() || DEFAULT_SYNC_JWT_ISSUER
    const audience = (config.audience ?? "").trim() || DEFAULT_SYNC_JWT_AUDIENCE
    const defaultTtlSeconds = clampSyncJwtTtlSeconds(config.ttlSeconds)
    const convexUrl = normalizeUrlOrNull(config.convexUrl)
    const convexHttpUrl = convexUrl ? deriveConvexHttpUrl(convexUrl, config.convexHttpUrl) : ""
    const convexInternalSecret = (config.convexInternalSecret ?? "").trim()
    const convexDeployKey = (config.convexDeployKey ?? "").trim()
    const convexRevokeMutationPath =
      (config.convexRevokeMutationPath ?? "").trim() || DEFAULT_CONVEX_REVOKE_MUTATION_PATH
    const profileSyncTtlMs =
      typeof config.profileSyncTtlMs === "number" &&
      Number.isFinite(config.profileSyncTtlMs) &&
      config.profileSyncTtlMs >= 0
        ? Math.floor(config.profileSyncTtlMs)
        : DEFAULT_PROFILE_SYNC_TTL_MS
    const maxRevokedSessions =
      typeof config.maxRevokedSessions === "number" &&
      Number.isFinite(config.maxRevokedSessions) &&
      config.maxRevokedSessions >= 1
        ? Math.floor(config.maxRevokedSessions)
        : DEFAULT_MAX_REVOKED_SESSIONS
    const revocationRetentionMs =
      typeof config.revocationRetentionMs === "number" &&
      Number.isFinite(config.revocationRetentionMs) &&
      config.revocationRetentionMs > 0
        ? Math.floor(config.revocationRetentionMs)
        : DEFAULT_REVOCATION_RETENTION_MS
    const fetchFn = config.fetchImpl ?? globalThis.fetch

    const pemRaw = (config.privateKeyPem ?? "").trim()
    const ephemeral = pemRaw.length === 0
    if (ephemeral && isProductionEnvironment(config.env ?? process.env)) {
      throw new SyncTokenError(
        "OA_SYNC_JWT_PRIVATE_KEY_PEM is required in production (ephemeral RSA key generation is disabled).",
        500,
        "invalid_signing_key"
      )
    }
    const privateKey: KeyObject = ephemeral
      ? generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey
      : loadRsaPrivateKey(pemRaw)

    const primaryJwk = extractRsaPublicJwk(privateKey, config.kid)
    const extraKeys: Array<RsaPublicJwk> = []
    const seenKids = new Set<string>([primaryJwk.kid])
    for (const rawKey of config.extraPublicKeys ?? []) {
      const sanitized = sanitizeRsaPublicJwk(rawKey)
      if (!seenKids.has(sanitized.kid)) {
        seenKids.add(sanitized.kid)
        extraKeys.push(sanitized)
      }
    }
    const allPublicKeys: ReadonlyArray<RsaPublicJwk> = [primaryJwk, ...extraKeys]

    const revokedSessions = new Map<string, RevokedSessionEntry>()
    const syncedProfiles = new Map<
      string,
      { readonly fingerprint: string; readonly syncedAtMs: number }
    >()

    const pruneExpiredRevocations = (nowMs: number) => {
      for (const [key, entry] of revokedSessions) {
        if (entry.expiresAtMs <= nowMs) {
          revokedSessions.delete(key)
        }
      }
    }

    const isSessionRevoked = (sid: string, nowMs = Date.now()): boolean => {
      const cleanSid = sid.trim()
      if (cleanSid.length === 0) return false
      const entry = revokedSessions.get(cleanSid)
      if (!entry) return false
      if (entry.expiresAtMs <= nowMs) {
        revokedSessions.delete(cleanSid)
        return false
      }
      return true
    }

    const recordLocalRevocation = (accountId: string, sid: string, nowMs: number): void => {
      if (revokedSessions.has(sid)) {
        revokedSessions.delete(sid)
      }
      if (revokedSessions.size >= maxRevokedSessions) {
        pruneExpiredRevocations(nowMs)
      }
      while (revokedSessions.size >= maxRevokedSessions) {
        const oldestKey = revokedSessions.keys().next().value
        if (oldestKey === undefined) break
        revokedSessions.delete(oldestKey)
      }
      revokedSessions.set(sid, {
        accountId,
        sid,
        revokedAtMs: nowMs,
        expiresAtMs: nowMs + revocationRetentionMs
      })
    }

    const notifyConvexRevocation = async (
      accountId: string,
      sid: string,
      revokedAtMs: number
    ): Promise<boolean> => {
      if (!convexUrl || typeof fetchFn !== "function") return false
      if (convexInternalSecret.length === 0 && convexDeployKey.length === 0) return false

      const postWithTimeout = async (
        url: string,
        headers: Record<string, string>,
        body: unknown
      ): Promise<Response> => {
        const controller = new AbortController()
        const timer = setTimeout(() => controller.abort(), CONVEX_REVOKE_TIMEOUT_MS)
        try {
          return await fetchFn(url, {
            method: "POST",
            headers,
            body: JSON.stringify(body),
            signal: controller.signal
          })
        } finally {
          clearTimeout(timer)
        }
      }

      // 1. Prefer dedicated Convex HTTP action `/internal/revoke-session` when internal secret is configured
      if (convexInternalSecret.length > 0 && convexHttpUrl.length > 0) {
        const res = await postWithTimeout(
          `${convexHttpUrl}/internal/revoke-session`,
          {
            "content-type": "application/json",
            authorization: `Bearer ${convexInternalSecret}`,
            "x-oa-convex-secret": convexInternalSecret
          },
          { accountId, sid, revokedAtMs }
        )
        if (res.ok) return true
        // Fall through to admin mutation API if HTTP route isn't deployed yet and deploy key exists
        if (convexDeployKey.length === 0) {
          throw new Error(`Convex /internal/revoke-session returned HTTP ${res.status}`)
        }
      }

      // 2. Fallback: Convex admin mutation API (`POST ${convexUrl}/api/mutation`)
      if (convexDeployKey.length > 0) {
        const res = await postWithTimeout(
          `${convexUrl}/api/mutation`,
          {
            "content-type": "application/json",
            authorization: `Convex ${convexDeployKey}`
          },
          {
            path: convexRevokeMutationPath,
            args: { accountId, sid },
            format: "json"
          }
        )
        if (res.ok) return true
        throw new Error(`Convex mutation ${convexRevokeMutationPath} returned HTTP ${res.status}`)
      }

      return false
    }

    const syncAccountProfileToConvex = async (
      principal: Pick<
        AuthPrincipal,
        "accountId" | "authMethod" | "label" | "sessionId" | "email" | "organizationId"
      >,
      minted: Pick<MintedSyncToken, "token" | "accountId" | "convexUrl" | "sid" | "trust">,
      nowMs: number
    ): Promise<boolean> => {
      if (principal.authMethod === "dev_local") return false
      const accountId = (minted.accountId || principal.accountId || "").trim()
      if (!accountId.startsWith("acct_") && !accountId.startsWith("wos_")) return false

      const targetConvexUrl = normalizeUrlOrNull(minted.convexUrl ?? convexUrl ?? undefined)
      if (!targetConvexUrl || typeof fetchFn !== "function") return false

      let authHeader = ""
      if (!ephemeral && minted.token.trim().length > 0) {
        authHeader = `Bearer ${minted.token.trim()}`
      } else if (convexDeployKey.length > 0) {
        const cleanIssuer = issuer.replace(/\/+$/, "") || DEFAULT_SYNC_JWT_ISSUER
        const identity = {
          subject: accountId,
          issuer: cleanIssuer,
          tokenIdentifier: `${cleanIssuer}|${accountId}`,
          sid: minted.sid || "",
          trust: minted.trust || "L1",
          ...(typeof principal.email === "string" && principal.email.trim().length > 0
            ? { email: principal.email.trim() }
            : {}),
          ...(typeof principal.organizationId === "string" &&
          principal.organizationId.trim().length > 0
            ? { orgId: principal.organizationId.trim() }
            : {})
        }
        const encoded = Buffer.from(JSON.stringify(identity), "utf8").toString("base64")
        authHeader = `Convex ${convexDeployKey}:${encoded}`
      } else {
        return false
      }

      const email =
        typeof principal.email === "string" && principal.email.trim().length > 0
          ? principal.email.trim()
          : undefined
      const displayName =
        typeof principal.label === "string" && principal.label.trim().length > 0
          ? principal.label.trim()
          : undefined
      const workosOrgId =
        typeof principal.organizationId === "string" && principal.organizationId.trim().length > 0
          ? principal.organizationId.trim()
          : undefined

      const args: Record<string, string> = {
        ...(email !== undefined ? { email } : {}),
        ...(displayName !== undefined ? { displayName } : {}),
        ...(workosOrgId !== undefined ? { workosOrgId } : {})
      }
      const fingerprint = JSON.stringify(args)
      const cached = syncedProfiles.get(accountId)
      if (
        cached !== undefined &&
        cached.fingerprint === fingerprint &&
        nowMs - cached.syncedAtMs < profileSyncTtlMs
      ) {
        return true
      }

      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), CONVEX_PROFILE_SYNC_TIMEOUT_MS)
      try {
        const res = await fetchFn(`${targetConvexUrl}/api/mutation`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            accept: "application/json",
            authorization: authHeader
          },
          body: JSON.stringify({
            path: DEFAULT_CONVEX_PROFILE_MUTATION_PATH,
            args,
            format: "json"
          }),
          signal: controller.signal
        })
        if (!res.ok) return false
        const text = await res.text().catch(() => "")
        if (text.length > 0) {
          try {
            const parsed = JSON.parse(text) as { status?: unknown }
            if (parsed.status === "error") return false
          } catch {
            // non-JSON ok response treated as success
          }
        }
        if (syncedProfiles.has(accountId)) {
          syncedProfiles.delete(accountId)
        }
        while (syncedProfiles.size >= DEFAULT_MAX_SYNCED_PROFILES) {
          const oldest = syncedProfiles.keys().next().value
          if (oldest === undefined) break
          syncedProfiles.delete(oldest)
        }
        syncedProfiles.set(accountId, { fingerprint, syncedAtMs: nowMs })
        return true
      } finally {
        clearTimeout(timer)
      }
    }

    const getJwks = (): JwksDocument => ({
      keys: allPublicKeys.map((k) => ({ ...k }))
    })

    return SyncTokenService.of({
      issuer,
      audience,
      kid: primaryJwk.kid,
      ttlSeconds: defaultTtlSeconds,
      convexUrl,
      ephemeral,
      getJwks,
      isSessionRevoked,

      mintSyncToken: (principal, opts) =>
        Effect.gen(function*() {
          const nowMs = opts?.nowMs ?? Date.now()
          const sid = resolvePrincipalSessionId(principal)
          if (isSessionRevoked(sid, nowMs)) {
            return yield* Effect.fail(
              new SyncTokenError("Session has been revoked", 401, "session_revoked")
            )
          }
          const ttlSeconds =
            opts?.ttlSeconds !== undefined
              ? clampSyncJwtTtlSeconds(opts.ttlSeconds)
              : defaultTtlSeconds
          const trust: SyncTrustLevel = opts?.trust === "L2" ? "L2" : "L1"
          const iat = Math.floor(nowMs / 1000)
          const exp = iat + ttlSeconds
          const orgId =
            typeof principal.organizationId === "string" && principal.organizationId.trim().length > 0
              ? principal.organizationId.trim()
              : undefined
          const email =
            typeof principal.email === "string" && principal.email.trim().length > 0
              ? principal.email.trim()
              : undefined
          const rawName = opts?.name ?? principal.label
          const name =
            typeof rawName === "string" && rawName.trim().length > 0 ? rawName.trim() : undefined

          const header: SyncJwtHeader = {
            alg: "RS256",
            typ: "JWT",
            kid: primaryJwk.kid
          }
          const claims: SyncJwtClaims = {
            iss: issuer,
            aud: audience,
            sub: principal.accountId,
            sid,
            trust,
            ...(orgId ? { orgId } : {}),
            ...(email ? { email } : {}),
            ...(name ? { name } : {}),
            iat,
            exp
          }

          const signingInput = `${b64urlEncodeJson(header)}.${b64urlEncodeJson(claims)}`
          const signer = createSign("RSA-SHA256")
          signer.update(signingInput)
          signer.end()
          const signature = signer.sign(privateKey).toString("base64url")
          const token = `${signingInput}.${signature}`

          return {
            token,
            expiresAtMs: exp * 1000,
            issuer,
            audience,
            accountId: principal.accountId,
            sid,
            convexUrl,
            kid: primaryJwk.kid,
            trust
          }
        }),

      verifySyncToken: (jwt, opts) =>
        Effect.gen(function*() {
          const result = verifySyncToken(jwt, {
            jwks: allPublicKeys,
            issuer,
            audience,
            nowMs: opts?.nowMs,
            clockSkewSeconds: opts?.clockSkewSeconds
          })
          if (!result.ok) {
            return yield* Effect.fail(new SyncTokenError(result.message, 401, result.code))
          }
          const shouldCheckRevoked = opts?.checkRevoked ?? true
          if (shouldCheckRevoked && isSessionRevoked(result.claims.sid, opts?.nowMs)) {
            return yield* Effect.fail(
              new SyncTokenError("Session has been revoked", 401, "session_revoked")
            )
          }
          return {
            header: result.header,
            claims: result.claims
          }
        }),

      revokeSession: (accountId, sid) =>
        Effect.gen(function*() {
          const cleanSid = sid.trim()
          const nowMs = Date.now()
          if (cleanSid.length === 0) {
            return {
              accountId,
              sid: cleanSid,
              revokedAtMs: nowMs,
              revokedLocally: false,
              notifiedConvex: false
            }
          }
          recordLocalRevocation(accountId, cleanSid, nowMs)
          const notifiedConvex = yield* Effect.tryPromise({
            try: () => notifyConvexRevocation(accountId, cleanSid, nowMs),
            catch: (err) => err
          }).pipe(
            Effect.catch((err) =>
              Effect.logWarning(
                `sync_token.revoke_convex_failed account=${accountId} sid=${cleanSid} msg=${err instanceof Error ? err.message : String(err)}`
              ).pipe(Effect.as(false))
            )
          )
          return {
            accountId,
            sid: cleanSid,
            revokedAtMs: nowMs,
            revokedLocally: true,
            notifiedConvex
          }
        }),

      syncAccountProfile: (principal, minted, opts) =>
        Effect.tryPromise({
          try: () => syncAccountProfileToConvex(principal, minted, opts?.nowMs ?? Date.now()),
          catch: (err) => err
        }).pipe(
          Effect.catch((err) =>
            Effect.logWarning(
              `sync_token.profile_sync_failed account=${principal.accountId} msg=${err instanceof Error ? err.message : String(err)}`
            ).pipe(Effect.as(false))
          )
        )
    })
  }

  static readonly makeEphemeral = (
    config: Omit<SyncTokenServiceConfig, "privateKeyPem"> = {}
  ): SyncTokenServiceApi => SyncTokenService.make({ ...config, privateKeyPem: undefined })

  static readonly layer = (config: SyncTokenServiceConfig = {}) =>
    Layer.sync(SyncTokenService, () => SyncTokenService.make(config))

  static readonly resolveConfigFromEnv = (
    env: Readonly<Record<string, string | undefined>> = process.env
  ): SyncTokenServiceConfig => {
    const privateKeyPem = (env["OA_SYNC_JWT_PRIVATE_KEY_PEM"] ?? "").trim() || undefined
    if (!privateKeyPem && isProductionEnvironment(env)) {
      throw new SyncTokenError(
        "OA_SYNC_JWT_PRIVATE_KEY_PEM is required in production (ephemeral RSA key generation is disabled).",
        500,
        "invalid_signing_key"
      )
    }
    const kid = (env["OA_SYNC_JWT_KID"] ?? "").trim() || undefined
    const issuer = (env["OA_SYNC_JWT_ISSUER"] ?? "").trim() || undefined
    const audience = (env["OA_SYNC_JWT_AUDIENCE"] ?? "").trim() || undefined
    const ttlRaw = (env["OA_SYNC_JWT_TTL_SECONDS"] ?? "").trim()
    const parsedTtl = ttlRaw.length > 0 ? Number(ttlRaw) : undefined
    const ttlSeconds =
      parsedTtl !== undefined && Number.isFinite(parsedTtl) ? parsedTtl : undefined
    const extraPublicKeys = parseExtraPublicJwks(
      env["OA_SYNC_JWT_EXTRA_PUBLIC_JWKS_JSON"]
    )
    const convexUrl =
      (env["CONVEX_URL"] ?? env["VITE_CONVEX_URL"] ?? "").trim() || undefined
    const convexHttpUrl =
      (
        env["OA_CONVEX_HTTP_URL"] ??
        env["CONVEX_SITE_URL"] ??
        env["VITE_CONVEX_SITE_URL"] ??
        ""
      ).trim() || undefined
    const convexInternalSecret =
      (env["OA_CONVEX_INTERNAL_SECRET"] ?? "").trim() || undefined
    const convexDeployKey = (env["CONVEX_DEPLOY_KEY"] ?? "").trim() || undefined
    const convexRevokeMutationPath =
      (env["OA_CONVEX_REVOKE_MUTATION_PATH"] ?? "").trim() || undefined

    return {
      privateKeyPem,
      kid,
      extraPublicKeys,
      issuer,
      audience,
      ttlSeconds,
      convexUrl,
      convexHttpUrl,
      convexInternalSecret,
      convexDeployKey,
      convexRevokeMutationPath,
      env
    }
  }

  static readonly layerFromEnv = Layer.sync(SyncTokenService, () =>
    SyncTokenService.make(SyncTokenService.resolveConfigFromEnv(process.env))
  )
}
