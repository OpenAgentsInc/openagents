import {
  createHash,
  createPrivateKey,
  createPublicKey,
  createSign,
  createVerify,
  generateKeyPairSync,
  sign,
  verify,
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
const HEX_64_RE = /^[0-9a-f]{64}$/i
const MLDSA65_PKCS8_SEED_PREFIX = Buffer.from("3034020100300b060960864801650304031204228020", "hex")

export type SyncJwtAlg = "RS256" | "EdDSA"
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

export interface Ed25519PublicJwk {
  readonly kty: "OKP"
  readonly crv: "Ed25519"
  readonly use: "sig"
  readonly alg: "EdDSA"
  readonly kid: string
  readonly x: string
}

export type SyncPublicJwk = RsaPublicJwk | Ed25519PublicJwk

export interface JwksDocument {
  readonly keys: ReadonlyArray<SyncPublicJwk>
}

export interface SyncJwtHeader {
  readonly alg: SyncJwtAlg
  readonly typ: "JWT"
  readonly kid: string
  readonly pqAlg?: "ML-DSA-65" | undefined
  readonly pqKid?: string | undefined
  readonly pqSig?: string | undefined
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
  readonly jwks: JwksDocument | ReadonlyArray<SyncPublicJwk>
  readonly allowedAlgs?: ReadonlyArray<SyncJwtAlg> | undefined
  readonly pqPublicKeys?: Readonly<Record<string, string | KeyObject>> | undefined
  readonly requirePqProof?: boolean | undefined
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
  readonly alg?: SyncJwtAlg | undefined
  readonly privateKeyPem?: string | undefined
  readonly kid?: string | undefined
  readonly extraPublicKeys?: ReadonlyArray<SyncPublicJwk> | undefined
  readonly mldsa65SeedHex?: string | undefined
  readonly requirePqProof?: boolean | undefined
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
  readonly alg: SyncJwtAlg
  readonly issuer: string
  readonly audience: string
  readonly kid: string
  readonly pqKid: string | null
  readonly pqPublicKeySpkiBase64Url: string | null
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
      readonly allowedAlgs?: ReadonlyArray<SyncJwtAlg> | undefined
      readonly requirePqProof?: boolean | undefined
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
 * Parses `OA_SYNC_JWT_ALG` (`RS256` | `EdDSA`), defaulting safely to `RS256` for
 * zero-downtime Convex compatibility and failing closed on unknown algorithms.
 */
export const parseSyncJwtAlg = (raw?: string | undefined): SyncJwtAlg => {
  const trimmed = (raw ?? "").trim()
  if (trimmed.length === 0 || trimmed === "RS256") return "RS256"
  if (trimmed === "EdDSA") return "EdDSA"
  throw new SyncTokenError(
    `Unsupported OA_SYNC_JWT_ALG '${trimmed}' (expected 'RS256' or 'EdDSA').`,
    500,
    "unsupported_alg"
  )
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
 * Computes a deterministic RFC 7638 / RFC 8037 OKP Ed25519 JWK thumbprint-based key ID.
 */
export const computeEd25519Kid = (x: string): string => {
  const canonical = JSON.stringify({ crv: "Ed25519", kty: "OKP", x })
  const thumbprint = createHash("sha256").update(canonical).digest("base64url")
  return `oa-ed25519-${thumbprint.slice(0, 16)}`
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

/**
 * Extracts a strictly public RFC 8037 OKP/Ed25519 JWK from an Ed25519 `KeyObject` (never exposes `d`).
 */
export const extractEd25519PublicJwk = (
  key: KeyObject,
  explicitKid?: string | undefined
): Ed25519PublicJwk => {
  const publicKey = key.type === "public" ? key : createPublicKey(key)
  const exported = publicKey.export({ format: "jwk" })
  const kty = exported["kty"]
  const crv = exported["crv"]
  const x = exported["x"]
  if (
    kty !== "OKP" ||
    crv !== "Ed25519" ||
    typeof x !== "string" ||
    x.length === 0 ||
    !BASE64URL_SEGMENT_RE.test(x)
  ) {
    throw new SyncTokenError(
      "Expected Ed25519 public key material for EdDSA JWKS",
      500,
      "invalid_signing_key"
    )
  }
  const kid =
    typeof explicitKid === "string" && explicitKid.trim().length > 0
      ? explicitKid.trim()
      : computeEd25519Kid(x)
  return {
    kty: "OKP",
    crv: "Ed25519",
    use: "sig",
    alg: "EdDSA",
    kid,
    x
  }
}

/**
 * Derives an ML-DSA-65 (FIPS 204) keypair deterministically from a 32-byte hex seed
 * (`OA_SYNC_JWT_MLDSA65_SEED_HEX`) for optional sidecar hybrid PQ proof headers.
 */
export const loadMldsa65KeyPairFromSeedHex = (
  seedHex: string
): {
  readonly privateKey: KeyObject
  readonly publicKey: KeyObject
  readonly spkiBase64Url: string
  readonly pqKid: string
} => {
  const clean = seedHex.trim().toLowerCase()
  if (!HEX_64_RE.test(clean)) {
    throw new SyncTokenError(
      "OA_SYNC_JWT_MLDSA65_SEED_HEX must be exactly 64 hex characters (32-byte FIPS 204 seed).",
      500,
      "invalid_signing_key"
    )
  }
  try {
    const pkcs8Der = Buffer.concat([MLDSA65_PKCS8_SEED_PREFIX, Buffer.from(clean, "hex")])
    const privateKey = createPrivateKey({ key: pkcs8Der, format: "der", type: "pkcs8" })
    pkcs8Der.fill(0)
    const publicKey = createPublicKey(privateKey)
    const spkiDer = publicKey.export({ format: "der", type: "spki" })
    const spkiBase64Url = spkiDer.toString("base64url")
    const pqKid = `oa-mldsa65-${createHash("sha256").update(spkiDer).digest("base64url").slice(0, 16)}`
    return { privateKey, publicKey, spkiBase64Url, pqKid }
  } catch (err) {
    throw new SyncTokenError(
      `Invalid OA_SYNC_JWT_MLDSA65_SEED_HEX: ${err instanceof Error ? err.message : String(err)}`,
      500,
      "invalid_signing_key"
    )
  }
}

const makePqProofBindingInput = (
  alg: SyncJwtAlg,
  kid: string,
  pqKid: string,
  payloadB64: string
): string => `oa-sync-jwt-pq-v1:${alg}:${kid}:${pqKid}.${payloadB64}`

const sanitizePublicJwk = (raw: unknown): SyncPublicJwk => {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new SyncTokenError("Each extra JWKS entry must be a JSON object", 500, "invalid_jwks")
  }
  const rec = raw as Record<string, unknown>
  const kty = rec["kty"]
  const kid = rec["kid"]
  const use = rec["use"]
  const alg = rec["alg"]
  if (typeof kid !== "string" || kid.trim().length === 0) {
    throw new SyncTokenError("Extra JWKS entry must provide a non-empty kid", 500, "invalid_jwks")
  }
  if (use !== undefined && use !== "sig") {
    throw new SyncTokenError(`Unsupported extra JWK use: ${String(use)}`, 500, "invalid_jwks")
  }
  if (kty === "RSA") {
    const n = rec["n"]
    const e = rec["e"]
    if (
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
    if (alg !== undefined && alg !== "RS256") {
      throw new SyncTokenError(`Unsupported extra RSA JWK alg: ${String(alg)}`, 500, "invalid_jwks")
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
  if (kty === "OKP") {
    const crv = rec["crv"]
    const x = rec["x"]
    if (crv !== "Ed25519" || typeof x !== "string" || !BASE64URL_SEGMENT_RE.test(x)) {
      throw new SyncTokenError(
        "Extra OKP JWKS entry must provide valid Ed25519 fields (kty='OKP', crv='Ed25519', kid, x)",
        500,
        "invalid_jwks"
      )
    }
    if (alg !== undefined && alg !== "EdDSA") {
      throw new SyncTokenError(
        `Unsupported extra Ed25519 JWK alg: ${String(alg)}`,
        500,
        "invalid_jwks"
      )
    }
    // Strictly project ONLY public OKP/Ed25519 JWK properties (strips private `d`).
    return {
      kty: "OKP",
      crv: "Ed25519",
      use: "sig",
      alg: "EdDSA",
      kid: kid.trim(),
      x
    }
  }
  throw new SyncTokenError(
    `Unsupported extra JWKS key type '${String(kty ?? "missing")}' (expected 'RSA' or 'OKP').`,
    500,
    "invalid_jwks"
  )
}

/**
 * Parses `OA_SYNC_JWT_EXTRA_PUBLIC_JWKS_JSON` (accepts either a `{ keys: [...] }`
 * JWKS object or a raw `[...]` array of RSA RS256 and/or OKP Ed25519 public JWKs)
 * for zero-downtime key rotation across RSA and EdDSA keys.
 */
export const parseExtraPublicJwks = (raw: string | undefined): ReadonlyArray<SyncPublicJwk> => {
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
  return entries.map(sanitizePublicJwk)
}

const loadSigningPrivateKey = (pem: string, expectedAlg: SyncJwtAlg): KeyObject => {
  try {
    const key = createPrivateKey(normalizePem(pem))
    const expectedKeyType = expectedAlg === "EdDSA" ? "ed25519" : "rsa"
    if (key.asymmetricKeyType !== expectedKeyType) {
      throw new SyncTokenError(
        `OA_SYNC_JWT_PRIVATE_KEY_PEM must be a ${expectedKeyType} private key for ${expectedAlg} (got ${String(key.asymmetricKeyType ?? "unknown")})`,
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
 * Cryptographically verifies an Option A1 `RS256` or `EdDSA` (Ed25519) sync JWT against a JWKS
 * document or list of public JWKs, enforcing strict algorithm-to-key-type binding (refusing
 * `alg: none` and `RS256` <-> `EdDSA` cross-algorithm confusion), verifying optional ML-DSA-65
 * sidecar hybrid PQ proof headers, and validating issuer, audience, timestamps, and claims.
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
  const algRaw = hdr["alg"]
  if (algRaw !== "RS256" && algRaw !== "EdDSA") {
    return {
      ok: false,
      code: "unsupported_alg",
      message: `Unsupported JWT algorithm: ${String(algRaw ?? "missing")}`
    }
  }
  const alg: SyncJwtAlg = algRaw
  if (options.allowedAlgs && !options.allowedAlgs.includes(alg)) {
    return {
      ok: false,
      code: "unsupported_alg",
      message: `JWT algorithm '${alg}' is not permitted by verifier policy`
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
  const keysByKid = keys.filter((k) => k.kid === kid)
  if (keysByKid.length === 0) {
    return { ok: false, code: "unknown_kid", message: `No matching key for kid '${kid}'` }
  }
  const matchedKey = keysByKid.find((k) =>
    alg === "RS256"
      ? k.kty === "RSA" && k.alg === "RS256"
      : k.kty === "OKP" && k.crv === "Ed25519" && k.alg === "EdDSA"
  )
  if (!matchedKey) {
    return {
      ok: false,
      code: "unsupported_alg",
      message: `Cross-algorithm confusion refused: key '${kid}' does not match JWT alg '${alg}'`
    }
  }

  let publicKey: KeyObject
  try {
    publicKey =
      matchedKey.kty === "RSA"
        ? createPublicKey({
            key: { kty: "RSA", n: matchedKey.n, e: matchedKey.e },
            format: "jwk"
          })
        : createPublicKey({
            key: { kty: "OKP", crv: "Ed25519", x: matchedKey.x },
            format: "jwk"
          })
  } catch {
    return {
      ok: false,
      code: "invalid_signature",
      message: `Failed to construct ${alg} verification key`
    }
  }

  const signingInput = `${headerB64}.${payloadB64}`
  const sigBuf = Buffer.from(sigB64, "base64url")
  if (sigBuf.length === 0) {
    return { ok: false, code: "invalid_signature", message: "Empty JWT signature" }
  }
  let sigValid = false
  if (alg === "RS256") {
    const verifier = createVerify("RSA-SHA256")
    verifier.update(signingInput)
    verifier.end()
    sigValid = verifier.verify(publicKey, sigBuf)
  } else {
    sigValid =
      sigBuf.length === 64 && verify(null, Buffer.from(signingInput, "utf8"), publicKey, sigBuf)
  }
  if (!sigValid) {
    return { ok: false, code: "invalid_signature", message: `Invalid ${alg} JWT signature` }
  }

  // Optional ML-DSA-65 (FIPS 204) sidecar hybrid PQ proof header verification
  const rawPqAlg = hdr["pqAlg"]
  const rawPqKid = hdr["pqKid"]
  const rawPqSig = hdr["pqSig"]
  const hasAnyPqHeader = rawPqAlg !== undefined || rawPqKid !== undefined || rawPqSig !== undefined
  let verifiedPqHeader: { readonly pqAlg: "ML-DSA-65"; readonly pqKid: string; readonly pqSig: string } | null =
    null
  if (hasAnyPqHeader) {
    if (
      rawPqAlg !== "ML-DSA-65" ||
      typeof rawPqKid !== "string" ||
      rawPqKid.trim().length === 0 ||
      typeof rawPqSig !== "string" ||
      !BASE64URL_SEGMENT_RE.test(rawPqSig)
    ) {
      return {
        ok: false,
        code: "invalid_signature",
        message: "Malformed ML-DSA-65 hybrid PQ proof header"
      }
    }
    if (options.pqPublicKeys) {
      const pqKeyEntry = options.pqPublicKeys[rawPqKid]
      if (!pqKeyEntry) {
        return {
          ok: false,
          code: "unknown_kid",
          message: `No matching ML-DSA-65 public key for pqKid '${rawPqKid}'`
        }
      }
      let pqPubKey: KeyObject
      try {
        pqPubKey =
          typeof pqKeyEntry === "string"
            ? createPublicKey({
                key: Buffer.from(pqKeyEntry, "base64url"),
                format: "der",
                type: "spki"
              })
            : pqKeyEntry
        if (pqPubKey.asymmetricKeyType !== "ml-dsa-65") {
          return {
            ok: false,
            code: "invalid_signature",
            message: "Configured PQ verification key is not an ML-DSA-65 key"
          }
        }
      } catch {
        return {
          ok: false,
          code: "invalid_signature",
          message: "Failed to construct ML-DSA-65 verification key"
        }
      }
      const bindingInput = makePqProofBindingInput(alg, kid, rawPqKid, payloadB64)
      const pqSigBuf = Buffer.from(rawPqSig, "base64url")
      let pqValid = false
      try {
        pqValid = verify(null, Buffer.from(bindingInput, "utf8"), pqPubKey, pqSigBuf)
      } catch {
        pqValid = false
      }
      if (!pqValid) {
        return {
          ok: false,
          code: "invalid_signature",
          message: "Invalid ML-DSA-65 hybrid PQ sidecar signature"
        }
      }
    }
    verifiedPqHeader = { pqAlg: "ML-DSA-65", pqKid: rawPqKid, pqSig: rawPqSig }
  } else if (options.requirePqProof === true) {
    return {
      ok: false,
      code: "invalid_signature",
      message: "Sync JWT is missing required ML-DSA-65 hybrid PQ sidecar proof header"
    }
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
    header: {
      alg,
      typ: "JWT",
      kid,
      ...(verifiedPqHeader
        ? {
            pqAlg: verifiedPqHeader.pqAlg,
            pqKid: verifiedPqHeader.pqKid,
            pqSig: verifiedPqHeader.pqSig
          }
        : {})
    },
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

    const alg = parseSyncJwtAlg(config.alg)
    const pemRaw = (config.privateKeyPem ?? "").trim()
    const ephemeral = pemRaw.length === 0
    if (ephemeral && isProductionEnvironment(config.env ?? process.env)) {
      throw new SyncTokenError(
        `OA_SYNC_JWT_PRIVATE_KEY_PEM is required in production (ephemeral ${alg} key generation is disabled).`,
        500,
        "invalid_signing_key"
      )
    }
    const privateKey: KeyObject = ephemeral
      ? alg === "EdDSA"
        ? generateKeyPairSync("ed25519").privateKey
        : generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey
      : loadSigningPrivateKey(pemRaw, alg)

    const primaryJwk: SyncPublicJwk =
      alg === "EdDSA"
        ? extractEd25519PublicJwk(privateKey, config.kid)
        : extractRsaPublicJwk(privateKey, config.kid)
    const extraKeys: Array<SyncPublicJwk> = []
    const seenKids = new Set<string>([primaryJwk.kid])
    for (const rawKey of config.extraPublicKeys ?? []) {
      const sanitized = sanitizePublicJwk(rawKey)
      if (!seenKids.has(sanitized.kid)) {
        seenKids.add(sanitized.kid)
        extraKeys.push(sanitized)
      }
    }
    const allPublicKeys: ReadonlyArray<SyncPublicJwk> = [primaryJwk, ...extraKeys]

    const mldsa65SeedRaw = (config.mldsa65SeedHex ?? "").trim()
    const mldsa65Keys =
      mldsa65SeedRaw.length > 0 ? loadMldsa65KeyPairFromSeedHex(mldsa65SeedRaw) : null
    const pqPublicKeysMap: Readonly<Record<string, KeyObject>> | undefined = mldsa65Keys
      ? { [mldsa65Keys.pqKid]: mldsa65Keys.publicKey }
      : undefined
    const defaultRequirePqProof = config.requirePqProof === true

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
      alg,
      issuer,
      audience,
      kid: primaryJwk.kid,
      pqKid: mldsa65Keys?.pqKid ?? null,
      pqPublicKeySpkiBase64Url: mldsa65Keys?.spkiBase64Url ?? null,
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
          const payloadB64 = b64urlEncodeJson(claims)
          let pqHeaderFields:
            | { readonly pqAlg: "ML-DSA-65"; readonly pqKid: string; readonly pqSig: string }
            | undefined = undefined
          if (mldsa65Keys) {
            const bindingInput = makePqProofBindingInput(
              alg,
              primaryJwk.kid,
              mldsa65Keys.pqKid,
              payloadB64
            )
            const pqSig = sign(
              null,
              Buffer.from(bindingInput, "utf8"),
              mldsa65Keys.privateKey
            ).toString("base64url")
            pqHeaderFields = {
              pqAlg: "ML-DSA-65",
              pqKid: mldsa65Keys.pqKid,
              pqSig
            }
          }
          const header: SyncJwtHeader = {
            alg,
            typ: "JWT",
            kid: primaryJwk.kid,
            ...(pqHeaderFields ?? {})
          }

          const signingInput = `${b64urlEncodeJson(header)}.${payloadB64}`
          let signature: string
          if (alg === "EdDSA") {
            signature = sign(null, Buffer.from(signingInput, "utf8"), privateKey).toString(
              "base64url"
            )
          } else {
            const signer = createSign("RSA-SHA256")
            signer.update(signingInput)
            signer.end()
            signature = signer.sign(privateKey).toString("base64url")
          }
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
            allowedAlgs: opts?.allowedAlgs,
            pqPublicKeys: pqPublicKeysMap,
            requirePqProof: opts?.requirePqProof ?? defaultRequirePqProof,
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
    const alg = parseSyncJwtAlg(env["OA_SYNC_JWT_ALG"])
    const privateKeyPem = (env["OA_SYNC_JWT_PRIVATE_KEY_PEM"] ?? "").trim() || undefined
    if (!privateKeyPem && isProductionEnvironment(env)) {
      throw new SyncTokenError(
        `OA_SYNC_JWT_PRIVATE_KEY_PEM is required in production (ephemeral ${alg} key generation is disabled).`,
        500,
        "invalid_signing_key"
      )
    }
    const kid = (env["OA_SYNC_JWT_KID"] ?? "").trim() || undefined
    const mldsa65SeedHex = (env["OA_SYNC_JWT_MLDSA65_SEED_HEX"] ?? "").trim() || undefined
    const requirePqProofRaw = (env["OA_SYNC_JWT_REQUIRE_PQ_PROOF"] ?? "").trim().toLowerCase()
    const requirePqProof = requirePqProofRaw === "1" || requirePqProofRaw === "true"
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
      alg,
      privateKeyPem,
      kid,
      extraPublicKeys,
      mldsa65SeedHex,
      requirePqProof,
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
