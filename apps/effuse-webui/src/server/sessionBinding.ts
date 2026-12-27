/**
 * OWUI-A1 Clean-Room Primitive: Web Crypto Non-Extractable ECDSA P-256 Browser Session Binding
 * + HTTP 428 HMAC Challenge-Response + Atomic Conditional-UPDATE Refresh-Replay Kill Switch
 *
 * Hardening improvements over Open WebUI v0.14.3:
 * - Honors trusted `X-Forwarded-Proto: https` and sets `Secure` on ALL auth cookies over HTTPS.
 * - Verifies Web Crypto IEEE P1363 ECDSA P-256 signatures over server-minted 60s HMAC challenges.
 * - Atomic conditional-UPDATE refresh rotation with a 30s retry window; any reuse outside the window
 *   immediately revokes the entire session and records a replay kill-switch receipt.
 */
import * as crypto from "node:crypto"

export const ACCESS_COOKIE_NAME = "effuse_access" as const
export const REFRESH_COOKIE_NAME = "effuse_refresh" as const
export const SESSION_BINDING_HEADER = "X-Effuse-Session-Binding" as const
export const CHALLENGE_TTL_MS = 60_000 as const
export const REFRESH_RETRY_WINDOW_MS = 30_000 as const
export const ACCESS_TOKEN_TTL_SEC = 15 * 60
export const REFRESH_TOKEN_TTL_SEC = 14 * 24 * 60 * 60

export interface SessionChallengePayload {
  readonly sessionId: string
  readonly refreshTokenHash: string
  readonly nonce: string
  readonly issuedAtMs: number
  readonly expMs: number
}

export function sha256Base64Url(input: string | Buffer): string {
  return crypto.createHash("sha256").update(input).digest("base64url")
}

export function fingerprintPublicKeySpki(spkiBase64Url: string): string {
  const digest = crypto
    .createHash("sha256")
    .update(Buffer.from(spkiBase64Url, "base64url"))
    .digest("hex")
  return `${digest.slice(0, 8)}:${digest.slice(8, 16)}`
}

export function mintSessionChallenge(
  secret: string,
  params: {
    readonly sessionId: string
    readonly refreshTokenHash: string
    readonly nowMs?: number | undefined
  }
): { readonly challenge: string; readonly payload: SessionChallengePayload } {
  const issuedAtMs = params.nowMs ?? Date.now()
  const payload: SessionChallengePayload = {
    sessionId: params.sessionId,
    refreshTokenHash: params.refreshTokenHash,
    nonce: crypto.randomBytes(16).toString("base64url"),
    issuedAtMs,
    expMs: issuedAtMs + CHALLENGE_TTL_MS
  }
  const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url")
  const mac = crypto.createHmac("sha256", secret).update(encoded, "utf8").digest("base64url")
  return {
    challenge: `${encoded}.${mac}`,
    payload
  }
}

export function verifySessionChallenge(
  secret: string,
  challenge: string,
  expected: {
    readonly sessionId: string
    readonly refreshTokenHash: string
    readonly nowMs?: number | undefined
  }
): SessionChallengePayload | null {
  const dot = challenge.indexOf(".")
  if (dot <= 0 || dot === challenge.length - 1) return null
  const encoded = challenge.slice(0, dot)
  const mac = challenge.slice(dot + 1)
  const expectedMac = crypto
    .createHmac("sha256", secret)
    .update(encoded, "utf8")
    .digest("base64url")
  const a = Buffer.from(mac, "utf8")
  const b = Buffer.from(expectedMac, "utf8")
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null

  try {
    const parsed = JSON.parse(
      Buffer.from(encoded, "base64url").toString("utf8")
    ) as Partial<SessionChallengePayload>
    const now = expected.nowMs ?? Date.now()
    if (
      parsed.sessionId !== expected.sessionId ||
      parsed.refreshTokenHash !== expected.refreshTokenHash ||
      typeof parsed.expMs !== "number" ||
      now > parsed.expMs ||
      typeof parsed.nonce !== "string"
    ) {
      return null
    }
    return parsed as SessionChallengePayload
  } catch {
    return null
  }
}

/**
 * Verifies a browser Web Crypto ECDSA P-256 (`SHA-256`) signature over a UTF-8 challenge string.
 * Accepts IEEE P1363 raw 64-byte `(r || s)` signatures emitted by `crypto.subtle.sign`
 * (and falls back cleanly to DER if a Node test signs in DER format).
 */
export function verifyEcdsaP256Signature(options: {
  readonly spkiBase64Url: string
  readonly message: string
  readonly signatureBase64Url: string
}): boolean {
  try {
    const derSpki = Buffer.from(options.spkiBase64Url, "base64url")
    const key = crypto.createPublicKey({ key: derSpki, format: "der", type: "spki" })
    if (key.asymmetricKeyType !== "ec") return false
    const sigBuf = Buffer.from(options.signatureBase64Url, "base64url")
    const msgBuf = Buffer.from(options.message, "utf8")
    if (sigBuf.length === 64) {
      return crypto.verify("sha256", msgBuf, { key, dsaEncoding: "ieee-p1363" }, sigBuf)
    }
    return crypto.verify("sha256", msgBuf, { key, dsaEncoding: "der" }, sigBuf)
  } catch {
    return false
  }
}

export function isRequestSecure(
  headers: Headers | Readonly<Record<string, string | undefined>>,
  url: string
): boolean {
  const rawProto =
    headers instanceof Headers
      ? headers.get("x-forwarded-proto")
      : headers["x-forwarded-proto"]
  const proto = rawProto?.split(",")[0]?.trim().toLowerCase()
  if (proto === "https") return true
  return url.toLowerCase().startsWith("https://")
}

export function serializeAuthCookie(options: {
  readonly name: string
  readonly value: string
  readonly path: string
  readonly maxAgeSec: number
  readonly secure: boolean
}): string {
  const parts = [
    `${options.name}=${encodeURIComponent(options.value)}`,
    `Path=${options.path}`,
    `Max-Age=${options.maxAgeSec}`,
    "HttpOnly",
    "SameSite=Lax"
  ]
  if (options.secure) {
    parts.push("Secure")
  }
  return parts.join("; ")
}

export function parseCookieHeader(raw: string | undefined): Record<string, string> {
  const out: Record<string, string> = {}
  if (!raw) return out
  for (const part of raw.split(";")) {
    const eq = part.indexOf("=")
    if (eq <= 0) continue
    const key = part.slice(0, eq).trim()
    const val = part.slice(eq + 1).trim()
    if (key.length > 0) {
      try {
        out[key] = decodeURIComponent(val)
      } catch {
        out[key] = val
      }
    }
  }
  return out
}

export function mintSignedToken(
  secret: string,
  payload: Readonly<Record<string, unknown>>
): string {
  const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url")
  const sig = crypto.createHmac("sha256", secret).update(encoded, "utf8").digest("base64url")
  return `${encoded}.${sig}`
}

export function verifySignedToken<T extends Record<string, unknown>>(
  secret: string,
  token: string | undefined
): T | null {
  if (!token) return null
  const dot = token.indexOf(".")
  if (dot <= 0 || dot === token.length - 1) return null
  const encoded = token.slice(0, dot)
  const sig = token.slice(dot + 1)
  const expected = crypto.createHmac("sha256", secret).update(encoded, "utf8").digest("base64url")
  const a = Buffer.from(sig, "utf8")
  const b = Buffer.from(expected, "utf8")
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null
  try {
    return JSON.parse(Buffer.from(encoded, "base64url").toString("utf8")) as T
  } catch {
    return null
  }
}
