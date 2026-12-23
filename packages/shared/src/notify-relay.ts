/**
 * Zero-Storage, Mutual-Blindness E2EE Push Relay & Payload Truncation (`OPC-21`, `OPC-22`, `#15036`).
 *
 * - Seals `{ v: 2, p: "apns" | "fcm", t: deviceToken, e: apnsEnv, r: ref, x: expMs }`
 *   under `SEAL_KEY` (`AES-256-GCM`, `AAD = "psionic-notify-route-v2"`) into opaque
 *   30-day `/v2/notify/<sealed>` capability URLs (`0` DB, `0` KV, `0` payload logs),
 *   supporting zero-downtime `SEAL_KEY` + `SEAL_KEY_PREVIOUS` rotation.
 * - Encrypts push payloads end-to-end (`ECDH P-256` + `HKDF-SHA256` + `AES-256-GCM`)
 *   with a deterministic 7-step `2,600 B` UTF-8 payload truncator setting `truncated: true`
 *   so mobile never exposes blind 1-tap approval on clipped commands/diffs.
 * - Dispatches upstream via real RFC 7519 ES256 APNs HTTP/2 (`OA_APNS_*`) and
 *   FCM HTTP v1 (`OA_FCM_*`) clients, failing closed (`503`) when upstream provider
 *   credentials are unconfigured rather than faking delivery.
 * - Enforces `<= 30,000 ms` desktop focus suppression and `viewedAfter = 5,000 ms`
 *   silent background `clear` tombstones.
 */
import {
  isValidP256PublicKey,
  p256Ecdh,
  p256GenerateKeyPair
} from "./e2ee-v3-core.ts"
import {
  aes256GcmOpen,
  aes256GcmSeal,
  base64ToBytes,
  bytesToBase64,
  hkdfSha256,
  randomBytes
} from "./e2ee-v3-primitives.ts"
import { bytesToHex, concatBytes, sha256Hex, utf8ByteLength, utf8Encode } from "./sha256.ts"

const UTF8_DECODER = new TextDecoder("utf-8", { fatal: true })

// SubjectPublicKeyInfo (SPKI) ASN.1 DER prefix for uncompressed NIST P-256 (91 B total = 26 B + 65 B)
const P256_SPKI_PREFIX = new Uint8Array([
  0x30, 0x59, 0x30, 0x13, 0x06, 0x07, 0x2a, 0x86,
  0x48, 0xce, 0x3d, 0x02, 0x01, 0x06, 0x08, 0x2a,
  0x86, 0x48, 0xce, 0x3d, 0x03, 0x01, 0x07, 0x03,
  0x42, 0x00
])

// PKCS#8 PrivateKeyInfo ASN.1 DER prefix for NIST P-256 with embedded uncompressed public key (138 B total)
const P256_PKCS8_WITH_PUB_PREFIX = new Uint8Array([
  0x30, 0x81, 0x87, 0x02, 0x01, 0x00, 0x30, 0x13,
  0x06, 0x07, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02,
  0x01, 0x06, 0x08, 0x2a, 0x86, 0x48, 0xce, 0x3d,
  0x03, 0x01, 0x07, 0x04, 0x6d, 0x30, 0x6b, 0x02,
  0x01, 0x01, 0x04, 0x20
])
const P256_PKCS8_PUB_BRIDGE = new Uint8Array([0xa1, 0x44, 0x03, 0x42, 0x00])

// AlgorithmIdentifier OID sequence for id-ecPublicKey + prime256v1
const P256_ALG_ID_DER = new Uint8Array([
  0x30, 0x13, 0x06, 0x07, 0x2a, 0x86, 0x48, 0xce,
  0x3d, 0x02, 0x01, 0x06, 0x08, 0x2a, 0x86, 0x48,
  0xce, 0x3d, 0x03, 0x01, 0x07
])

function bytesToBase64Url(bytes: Uint8Array): string {
  return bytesToBase64(bytes).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/u, "")
}

function base64UrlToBytes(input: string): Uint8Array {
  const trimmed = input.trim()
  if (trimmed.length === 0) return new Uint8Array(0)
  if (!/^[A-Za-z0-9_-]+$/u.test(trimmed)) {
    throw new Error("Invalid base64url characters")
  }
  const rem = trimmed.length % 4
  if (rem === 1) {
    throw new Error("Invalid base64url length")
  }
  const padded = rem === 0 ? trimmed : `${trimmed}${"=".repeat(4 - rem)}`
  return base64ToBytes(padded.replaceAll("-", "+").replaceAll("_", "/"))
}

function hasPrefix(buf: Uint8Array, prefix: Uint8Array, offset = 0): boolean {
  if (buf.length < offset + prefix.length) return false
  for (let i = 0; i < prefix.length; i++) {
    if (buf[offset + i] !== prefix[i]) return false
  }
  return true
}

function encodeP256SpkiDer(pk65: Uint8Array): Uint8Array {
  if (pk65.length !== 65 || !isValidP256PublicKey(pk65)) {
    throw new Error("Invalid P-256 uncompressed public key")
  }
  return concatBytes(P256_SPKI_PREFIX, pk65)
}

function decodeP256SpkiDer(der: Uint8Array): Uint8Array {
  if (der.length !== P256_SPKI_PREFIX.length + 65 || !hasPrefix(der, P256_SPKI_PREFIX)) {
    throw new Error("Invalid P-256 SPKI DER public key")
  }
  const pk65 = der.subarray(P256_SPKI_PREFIX.length)
  if (!isValidP256PublicKey(pk65)) {
    throw new Error("Invalid P-256 public key point")
  }
  return pk65
}

function encodeP256Pkcs8Der(sk32: Uint8Array, pk65: Uint8Array): Uint8Array {
  if (sk32.length !== 32 || pk65.length !== 65) {
    throw new Error("Invalid P-256 key material lengths")
  }
  return concatBytes(P256_PKCS8_WITH_PUB_PREFIX, sk32, P256_PKCS8_PUB_BRIDGE, pk65)
}

function decodeP256Pkcs8Der(der: Uint8Array): Uint8Array {
  // Verify P-256 AlgorithmIdentifier appears in the PKCS#8 header, then extract the 32-byte ECPrivateKey scalar
  let algIdx = -1
  for (let i = 0; i <= Math.min(der.length - P256_ALG_ID_DER.length, 16); i++) {
    if (hasPrefix(der, P256_ALG_ID_DER, i)) {
      algIdx = i
      break
    }
  }
  if (algIdx < 0) {
    throw new Error("Invalid P-256 PKCS#8 DER private key (missing P-256 AlgorithmIdentifier)")
  }
  // Search after AlgorithmIdentifier for ECPrivateKey version=1 + OCTET STRING(32): `02 01 01 04 20`
  const marker = new Uint8Array([0x02, 0x01, 0x01, 0x04, 0x20])
  const searchStart = algIdx + P256_ALG_ID_DER.length
  const searchEnd = Math.min(der.length - marker.length - 32, searchStart + 16)
  for (let i = searchStart; i <= searchEnd; i++) {
    if (hasPrefix(der, marker, i)) {
      return der.subarray(i + marker.length, i + marker.length + 32)
    }
  }
  throw new Error("Invalid P-256 PKCS#8 DER private key (missing 32-byte scalar)")
}

export function validateDevicePushPublicKey(spkiBase64Url: string): boolean {
  try {
    const raw = base64UrlToBytes(spkiBase64Url)
    decodeP256SpkiDer(raw)
    return true
  } catch {
    return false
  }
}

export function parseNotifySealKey32(raw: string): Uint8Array {
  const trimmed = raw.trim()
  if (/^[0-9a-fA-F]{64}$/u.test(trimmed)) {
    const out = new Uint8Array(32)
    for (let i = 0; i < 32; i++) {
      out[i] = Number.parseInt(trimmed.slice(i * 2, i * 2 + 2), 16)
    }
    return out
  }
  const normalized = trimmed.replaceAll("-", "+").replaceAll("_", "/")
  const rem = normalized.length % 4
  const padded = rem === 0 ? normalized : `${normalized}${"=".repeat(4 - rem)}`
  const decoded = base64ToBytes(padded)
  if (decoded.byteLength !== 32) {
    throw new Error(`Notify SEAL_KEY must decode to 32 bytes (got ${decoded.byteLength})`)
  }
  return decoded
}

export const NOTIFY_ROUTE_VERSION_BYTE = 0x02
export const NOTIFY_ROUTE_AAD = utf8Encode("psionic-notify-route-v2")
export const PUSH_HKDF_INFO_V2 = utf8Encode("Psionic mobile notifications v2")
export const DEFAULT_NOTIFY_SEAL_TTL_MS = 30 * 24 * 60 * 60 * 1000
export const MAX_PUSH_PLAIN_UTF8_BYTES = 2_600
export const VIEWED_AFTER_CLEAR_GRACE_MS = 5_000
export const DESKTOP_FOCUS_SUPPRESS_MS = 30_000
export const APNS_MAX_COLLAPSE_ID_BYTES = 64
export const PROVIDER_TOKEN_CACHE_TTL_MS = 50 * 60 * 1000

export type PushPlatform = "apns" | "fcm"
export type PushPriority = "high" | "normal"
export type PushEnvelopeWireKind =
  | "wake"
  | "clear"
  | "approval"
  | "approval_required"
  | "question"
  | "turn_complete"
  | "turn_error"
  | "ready"
  | "error"

export interface SealedNotifyRouteClaims {
  readonly v: 2
  readonly p: PushPlatform
  readonly t: string
  readonly e: "sandbox" | "production"
  readonly r: string
  readonly x: number
}

export interface SealNotifyRouteInput {
  readonly platform: PushPlatform
  readonly deviceToken: string
  readonly apnsEnv?: "sandbox" | "production" | undefined
  readonly sealKey: Uint8Array
  readonly nowMs?: number | undefined
  readonly ttlMs?: number | undefined
}

export function sealNotifyRouteCapability(input: SealNotifyRouteInput): {
  readonly tokenBlob: string
  readonly path: string
  readonly ref: string
  readonly expiresAtMs: number
} {
  if (input.sealKey.byteLength !== 32) {
    throw new Error(`Notify SEAL_KEY must be 32 bytes (got ${input.sealKey.byteLength})`)
  }
  const token = input.deviceToken.trim()
  if (token.length < 8 || token.length > 4096) {
    throw new Error("Invalid device push token length")
  }
  const nowMs = input.nowMs ?? Date.now()
  const expiresAtMs = nowMs + (input.ttlMs ?? DEFAULT_NOTIFY_SEAL_TTL_MS)
  const ref = bytesToHex(randomBytes(16))
  const claims: SealedNotifyRouteClaims = {
    v: 2,
    p: input.platform,
    t: token,
    e: input.apnsEnv ?? "production",
    r: ref,
    x: expiresAtMs
  }
  const iv = randomBytes(12)
  const ctAndTag = aes256GcmSeal(
    input.sealKey,
    iv,
    NOTIFY_ROUTE_AAD,
    utf8Encode(JSON.stringify(claims))
  )
  const wire = concatBytes(new Uint8Array([NOTIFY_ROUTE_VERSION_BYTE]), iv, ctAndTag)
  const tokenBlob = bytesToBase64Url(wire)
  return {
    tokenBlob,
    path: `/v2/notify/${tokenBlob}`,
    ref,
    expiresAtMs
  }
}

export const sealPushDestination = sealNotifyRouteCapability

function tryOpenWithKey(raw: Uint8Array, key: Uint8Array): SealedNotifyRouteClaims | undefined {
  if (key.byteLength !== 32 || raw.byteLength < 1 + 12 + 16 + 2) return undefined
  if (raw[0] !== NOTIFY_ROUTE_VERSION_BYTE) return undefined
  const iv = raw.subarray(1, 13)
  const ctAndTag = raw.subarray(13)
  try {
    const plainBytes = aes256GcmOpen(key, iv, NOTIFY_ROUTE_AAD, ctAndTag)
    const plain = UTF8_DECODER.decode(plainBytes)
    const parsed = JSON.parse(plain) as Partial<SealedNotifyRouteClaims>
    if (
      parsed.v !== 2 ||
      (parsed.p !== "apns" && parsed.p !== "fcm") ||
      typeof parsed.t !== "string" ||
      (parsed.e !== "sandbox" && parsed.e !== "production") ||
      typeof parsed.r !== "string" ||
      typeof parsed.x !== "number"
    ) {
      return undefined
    }
    return parsed as SealedNotifyRouteClaims
  } catch {
    return undefined
  }
}

export function unsealNotifyRouteCapability(options: {
  readonly tokenBlob: string
  readonly sealKey: Uint8Array
  readonly sealKeyPrevious?: Uint8Array | undefined
  readonly nowMs?: number | undefined
}):
  | { readonly ok: true; readonly claims: SealedNotifyRouteClaims }
  | { readonly ok: false; readonly reason: "malformed" | "invalid_seal" | "expired" } {
  let raw: Uint8Array
  try {
    raw = base64UrlToBytes(options.tokenBlob)
  } catch {
    return { ok: false, reason: "malformed" }
  }
  if (raw.byteLength < 31 || raw[0] !== NOTIFY_ROUTE_VERSION_BYTE) {
    return { ok: false, reason: "malformed" }
  }
  const claims =
    tryOpenWithKey(raw, options.sealKey) ??
    (options.sealKeyPrevious ? tryOpenWithKey(raw, options.sealKeyPrevious) : undefined)
  if (!claims) {
    return { ok: false, reason: "invalid_seal" }
  }
  const nowMs = options.nowMs ?? Date.now()
  if (claims.x <= nowMs) {
    return { ok: false, reason: "expired" }
  }
  return { ok: true, claims }
}

export const openSealedPushDestination = unsealNotifyRouteCapability

export interface PushNotificationPayloadV2 {
  readonly v: 2
  readonly kind: "approval" | "question" | "ready" | "error" | "clear"
  readonly hostId: string
  readonly hostName: string
  readonly sessionId: string
  readonly approvalId?: string | undefined
  readonly approvalKind?: "permission" | "question" | "plan" | undefined
  readonly collapseId?: string | undefined
  readonly title?: string | undefined
  readonly summary?: string | undefined
  readonly toolName?: string | undefined
  readonly commandPreview?: string | undefined
  readonly diffPreview?: string | undefined
  readonly truncated: boolean
  readonly createdAtMs: number
}

function utf8Bytes(value: unknown): number {
  return utf8ByteLength(JSON.stringify(value))
}

function clipUtf8String(input: string, maxChars: number): string {
  if (input.length <= maxChars) return input
  return `${input.slice(0, Math.max(0, maxChars - 1))}…`
}

/**
 * 7-step deterministic byte-budget truncator (`<= 2,600 B` UTF-8).
 * Sets `truncated: true` whenever semantic approval/preview fields are shortened.
 */
export function truncatePushPayloadV2(
  raw: Omit<PushNotificationPayloadV2, "truncated"> & { readonly truncated?: boolean | undefined },
  maxBytes: number = MAX_PUSH_PLAIN_UTF8_BYTES
): PushNotificationPayloadV2 {
  let current: PushNotificationPayloadV2 = {
    ...raw,
    truncated: raw.truncated === true
  }
  if (utf8Bytes(current) <= maxBytes) return current

  const steps: ReadonlyArray<(p: PushNotificationPayloadV2) => PushNotificationPayloadV2> = [
    // Step 1: Drop diffPreview to 400 chars
    (p) => (p.diffPreview ? { ...p, diffPreview: clipUtf8String(p.diffPreview, 400), truncated: true } : p),
    // Step 2: Drop diffPreview completely
    (p) => {
      if (!p.diffPreview) return p
      const { diffPreview: _d, ...rest } = p
      return { ...rest, truncated: true }
    },
    // Step 3: Clip commandPreview to 512 chars
    (p) =>
      p.commandPreview
        ? { ...p, commandPreview: clipUtf8String(p.commandPreview, 512), truncated: true }
        : p,
    // Step 4: Clip commandPreview to 160 chars
    (p) =>
      p.commandPreview
        ? { ...p, commandPreview: clipUtf8String(p.commandPreview, 160), truncated: true }
        : p,
    // Step 5: Clip summary to 240 chars
    (p) => (p.summary ? { ...p, summary: clipUtf8String(p.summary, 240), truncated: true } : p),
    // Step 6: Drop commandPreview completely & clip summary to 96 chars
    (p) => {
      const { commandPreview: _c, ...rest } = p
      return {
        ...rest,
        ...(rest.summary ? { summary: clipUtf8String(rest.summary, 96) } : {}),
        truncated: true
      }
    },
    // Step 7: Minimal envelope (title <= 48 chars, hostName <= 32 chars, no summary)
    (p) => {
      const { summary: _s, commandPreview: _c, diffPreview: _d, ...rest } = p
      return {
        ...rest,
        hostName: clipUtf8String(rest.hostName, 32),
        ...(rest.title ? { title: clipUtf8String(rest.title, 48) } : {}),
        truncated: true
      }
    }
  ]

  for (const step of steps) {
    current = step(current)
    if (utf8Bytes(current) <= maxBytes) break
  }
  return current
}

export const truncatePushEnvelopeToBudget = truncatePushPayloadV2

export interface EncryptedPushEnvelopeV2 {
  readonly v: 2
  readonly epk: string
  readonly iv: string
  readonly box: string
  readonly silent?: boolean | undefined
  readonly kind?: PushEnvelopeWireKind | undefined
  readonly collapseId?: string | undefined
  readonly priority?: PushPriority | undefined
}

export function normalizeApnsCollapseId(collapseId: string | undefined): string | undefined {
  if (!collapseId) return undefined
  const trimmed = collapseId.trim()
  if (trimmed.length === 0) return undefined
  if (utf8ByteLength(trimmed) <= APNS_MAX_COLLAPSE_ID_BYTES) {
    return trimmed
  }
  return sha256Hex(trimmed)
}

export function generateDevicePushKeyPair(): {
  readonly publicKeySpkiBase64Url: string
  readonly privateKeyPkcs8Base64Url: string
} {
  const kp = p256GenerateKeyPair()
  const pubDer = encodeP256SpkiDer(kp.publicKey)
  const privDer = encodeP256Pkcs8Der(kp.secretKey, kp.publicKey)
  return {
    publicKeySpkiBase64Url: bytesToBase64Url(pubDer),
    privateKeyPkcs8Base64Url: bytesToBase64Url(privDer)
  }
}

export function encryptPushPayloadV2(options: {
  readonly recipientPublicKeySpkiBase64Url: string
  readonly payload: Omit<PushNotificationPayloadV2, "truncated"> & { readonly truncated?: boolean | undefined }
  readonly collapseId?: string | undefined
  readonly priority?: PushPriority | undefined
  readonly envelopeKind?: PushEnvelopeWireKind | undefined
}): { readonly envelope: EncryptedPushEnvelopeV2; readonly finalPayload: PushNotificationPayloadV2 } {
  const finalPayload = truncatePushPayloadV2(options.payload)
  const recipientPk65 = decodeP256SpkiDer(base64UrlToBytes(options.recipientPublicKeySpkiBase64Url))
  const ephemeral = p256GenerateKeyPair()
  const shared = p256Ecdh(ephemeral.secretKey, recipientPk65)
  const epkDer = encodeP256SpkiDer(ephemeral.publicKey)
  const aesKey = hkdfSha256(shared, epkDer, PUSH_HKDF_INFO_V2, 32)
  const iv = randomBytes(12)
  const ctAndTag = aes256GcmSeal(aesKey, iv, epkDer, utf8Encode(JSON.stringify(finalPayload)))
  const effectiveCollapseId = options.collapseId ?? finalPayload.collapseId
  return {
    finalPayload,
    envelope: {
      v: 2,
      epk: bytesToBase64Url(epkDer),
      iv: bytesToBase64Url(iv),
      box: bytesToBase64Url(ctAndTag),
      ...(finalPayload.kind === "clear" ? { silent: true } : {}),
      ...(options.envelopeKind !== undefined ? { kind: options.envelopeKind } : {}),
      ...(effectiveCollapseId !== undefined ? { collapseId: effectiveCollapseId } : {}),
      ...(options.priority !== undefined ? { priority: options.priority } : {})
    }
  }
}

export const encryptPushPayloadE2ee = encryptPushPayloadV2

export function decryptPushPayloadV2(options: {
  readonly recipientPrivateKeyPkcs8Base64Url: string
  readonly envelope: Pick<EncryptedPushEnvelopeV2, "epk" | "iv" | "box"> & {
    readonly v?: number | undefined
  }
}): PushNotificationPayloadV2 {
  if (options.envelope.v !== undefined && options.envelope.v !== 2) {
    throw new Error(`Unsupported push envelope version: ${String(options.envelope.v)}`)
  }
  const recipientSk32 = decodeP256Pkcs8Der(base64UrlToBytes(options.recipientPrivateKeyPkcs8Base64Url))
  const epkDer = base64UrlToBytes(options.envelope.epk)
  const senderPk65 = decodeP256SpkiDer(epkDer)
  const shared = p256Ecdh(recipientSk32, senderPk65)
  const aesKey = hkdfSha256(shared, epkDer, PUSH_HKDF_INFO_V2, 32)
  const iv = base64UrlToBytes(options.envelope.iv)
  const combined = base64UrlToBytes(options.envelope.box)
  if (combined.byteLength < 17) {
    throw new Error("Push ciphertext too short")
  }
  const plainBytes = aes256GcmOpen(aesKey, iv, epkDer, combined)
  return JSON.parse(UTF8_DECODER.decode(plainBytes)) as PushNotificationPayloadV2
}

export const decryptPushPayloadE2ee = decryptPushPayloadV2

export function shouldSendRemotePushNotification(options: {
  readonly lastDesktopInputAtMs?: number | undefined
  readonly nowMs: number
  readonly suppressWindowMs?: number | undefined
}): boolean {
  if (options.lastDesktopInputAtMs === undefined) return true
  const windowMs = options.suppressWindowMs ?? DESKTOP_FOCUS_SUPPRESS_MS
  return options.nowMs - options.lastDesktopInputAtMs > windowMs
}

export function shouldSuppressRemoteNotification(options: {
  readonly lastDesktopInputAtMs?: number | undefined
  readonly lastLocalActivityAtMs?: number | undefined
  readonly nowMs?: number | undefined
  readonly windowMs?: number | undefined
}): boolean {
  const lastMs = options.lastDesktopInputAtMs ?? options.lastLocalActivityAtMs
  if (lastMs === undefined) return false
  const nowMs = options.nowMs ?? Date.now()
  const windowMs = options.windowMs ?? DESKTOP_FOCUS_SUPPRESS_MS
  return nowMs - lastMs <= windowMs
}

export function shouldEmitViewedClearTombstone(options: {
  readonly turnIdleAtMs: number
  readonly viewedStartedAtMs: number
  readonly nowMs: number
}): boolean {
  if (options.viewedStartedAtMs < options.turnIdleAtMs) return false
  return options.nowMs - options.viewedStartedAtMs >= VIEWED_AFTER_CLEAR_GRACE_MS
}

export interface ApnsTokenProviderConfig {
  readonly keyId: string
  readonly teamId: string
  readonly privateKeyPem: string
  readonly bundleId?: string | undefined
  readonly productionOrigin?: string | undefined
  readonly sandboxOrigin?: string | undefined
  /** Test-only custom root CA for local `http2.createSecureServer` E2E verification. */
  readonly ca?: string | Uint8Array | undefined
  readonly requestTimeoutMs?: number | undefined
}

export interface FcmServiceAccountConfig {
  readonly projectId: string
  readonly clientEmail: string
  readonly privateKeyPem: string
  readonly tokenUri?: string | undefined
  readonly apiOrigin?: string | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly requestTimeoutMs?: number | undefined
}

export interface NotifyUpstreamDeliveryInput {
  readonly claims: SealedNotifyRouteClaims
  readonly envelope: EncryptedPushEnvelopeV2
  readonly apnsAlert: { readonly title: string; readonly body: string; readonly mutableContent: 1 } | null
  readonly nowMs: number
}

export type NotifyUpstreamDeliveryOutcome =
  | { readonly ok: true; readonly status: 200 | 202 }
  | {
      readonly ok: false
      readonly status: 400 | 410 | 429 | 502 | 503
      readonly error: string
    }

export interface NotifyUpstreamDispatcher {
  readonly deliver: (input: NotifyUpstreamDeliveryInput) => Promise<NotifyUpstreamDeliveryOutcome>
  readonly close?: (() => Promise<void>) | undefined
}

function normalizePem(raw: string): string {
  return raw.replaceAll("\\n", "\n").trim()
}

export async function signApnsProviderJwtEs256(options: {
  readonly keyId: string
  readonly teamId: string
  readonly privateKeyPem: string
  readonly issuedAtSec: number
}): Promise<string> {
  const nodeCrypto = await import("node:crypto")
  const header = bytesToBase64Url(utf8Encode(JSON.stringify({ alg: "ES256", kid: options.keyId })))
  const payload = bytesToBase64Url(
    utf8Encode(JSON.stringify({ iss: options.teamId, iat: options.issuedAtSec }))
  )
  const signingInput = `${header}.${payload}`
  const sig = nodeCrypto.sign("sha256", Buffer.from(signingInput, "utf8"), {
    key: normalizePem(options.privateKeyPem),
    dsaEncoding: "ieee-p1363"
  })
  return `${signingInput}.${bytesToBase64Url(new Uint8Array(sig))}`
}

export function createApnsHttp2Dispatcher(config: ApnsTokenProviderConfig): NotifyUpstreamDispatcher {
  const bundleId = config.bundleId?.trim() || "com.openagents.psioniccode"
  const prodOrigin = (config.productionOrigin?.trim() || "https://api.push.apple.com").replace(/\/+$/u, "")
  const sandboxOrigin = (
    config.sandboxOrigin?.trim() || "https://api.sandbox.push.apple.com"
  ).replace(/\/+$/u, "")
  const timeoutMs = Math.max(1_000, config.requestTimeoutMs ?? 10_000)

  let cachedJwt: { readonly token: string; readonly expiresAtMs: number } | undefined
  const sessions = new Map<string, import("node:http2").ClientHttp2Session>()

  const getJwt = async (nowMs: number): Promise<string> => {
    if (cachedJwt && cachedJwt.expiresAtMs > nowMs) {
      return cachedJwt.token
    }
    const token = await signApnsProviderJwtEs256({
      keyId: config.keyId.trim(),
      teamId: config.teamId.trim(),
      privateKeyPem: config.privateKeyPem,
      issuedAtSec: Math.floor(nowMs / 1000)
    })
    cachedJwt = { token, expiresAtMs: nowMs + PROVIDER_TOKEN_CACHE_TTL_MS }
    return token
  }

  const getSession = async (origin: string): Promise<import("node:http2").ClientHttp2Session> => {
    const existing = sessions.get(origin)
    if (existing && !existing.closed && !existing.destroyed) {
      return existing
    }
    sessions.delete(origin)
    const http2 = await import("node:http2")
    const session = http2.connect(
      origin,
      config.ca !== undefined ? { ca: Buffer.from(typeof config.ca === "string" ? utf8Encode(config.ca) : config.ca) } : {}
    )
    session.on("error", () => {
      sessions.delete(origin)
      try {
        session.destroy()
      } catch {
        // Ignore cleanup errors
      }
    })
    session.on("close", () => {
      if (sessions.get(origin) === session) {
        sessions.delete(origin)
      }
    })
    session.unref?.()
    sessions.set(origin, session)
    return session
  }

  return {
    async deliver({ claims, envelope, apnsAlert, nowMs }): Promise<NotifyUpstreamDeliveryOutcome> {
      const origin = claims.e === "sandbox" ? sandboxOrigin : prodOrigin
      const isSilent = apnsAlert === null || envelope.silent === true || envelope.kind === "clear"
      const collapseHeader = normalizeApnsCollapseId(envelope.collapseId)
      let jwt: string
      try {
        jwt = await getJwt(nowMs)
      } catch {
        return { ok: false, status: 502, error: "apns_jwt_sign_failed" }
      }

      const apnsPayload = isSilent
        ? {
            aps: { "content-available": 1 },
            psionic: envelope
          }
        : {
            aps: {
              alert: {
                title: apnsAlert.title,
                body: apnsAlert.body
              },
              "mutable-content": 1,
              sound: "default"
            },
            psionic: envelope
          }
      const bodyBytes = Buffer.from(JSON.stringify(apnsPayload), "utf8")
      const priority = isSilent ? "5" : envelope.priority === "normal" ? "5" : "10"
      const expirationSec = Math.floor(nowMs / 1000) + (isSilent ? 3600 : 86400)

      let session: import("node:http2").ClientHttp2Session
      try {
        session = await getSession(origin)
      } catch {
        return { ok: false, status: 502, error: "apns_connect_failed" }
      }

      return await new Promise<NotifyUpstreamDeliveryOutcome>((resolve) => {
        let settled = false
        const finish = (res: NotifyUpstreamDeliveryOutcome): void => {
          if (settled) return
          settled = true
          resolve(res)
        }

        const headers: Record<string, string | number> = {
          ":method": "POST",
          ":path": `/3/device/${encodeURIComponent(claims.t)}`,
          authorization: `bearer ${jwt}`,
          "apns-topic": bundleId,
          "apns-push-type": isSilent ? "background" : "alert",
          "apns-priority": priority,
          "apns-expiration": String(expirationSec),
          "content-type": "application/json",
          "content-length": bodyBytes.byteLength
        }
        if (collapseHeader) {
          headers["apns-collapse-id"] = collapseHeader
        }

        let reqStream: import("node:http2").ClientHttp2Stream
        try {
          reqStream = session.request(headers)
        } catch {
          sessions.delete(origin)
          finish({ ok: false, status: 502, error: "apns_request_failed" })
          return
        }

        let statusCode = 0
        const chunks: Array<Buffer> = []
        reqStream.setTimeout(timeoutMs, () => {
          reqStream.close()
          finish({ ok: false, status: 502, error: "apns_timeout" })
        })
        reqStream.on("response", (respHeaders) => {
          const rawStatus = respHeaders[":status"]
          statusCode = typeof rawStatus === "number" ? rawStatus : Number(rawStatus ?? 0)
        })
        reqStream.on("data", (chunk: Buffer | string) => {
          chunks.push(typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk)
        })
        reqStream.on("error", () => {
          finish({ ok: false, status: 502, error: "apns_stream_error" })
        })
        reqStream.on("end", () => {
          if (statusCode >= 200 && statusCode < 300) {
            finish({ ok: true, status: 202 })
            return
          }
          if (statusCode === 410 || statusCode === 400) {
            let reason = "apns_rejected"
            try {
              const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { reason?: string }
              if (typeof parsed.reason === "string" && /^[A-Za-z0-9_-]{1,64}$/u.test(parsed.reason)) {
                reason = parsed.reason
              }
            } catch {
              // Ignore body parse errors; never echo raw upstream payload
            }
            if (statusCode === 410 || reason === "BadDeviceToken" || reason === "Unregistered") {
              finish({ ok: false, status: 410, error: reason })
              return
            }
            finish({ ok: false, status: 400, error: reason })
            return
          }
          if (statusCode === 429) {
            finish({ ok: false, status: 429, error: "apns_rate_limited" })
            return
          }
          finish({ ok: false, status: 502, error: `apns_http_${statusCode || 0}` })
        })

        reqStream.end(bodyBytes)
      })
    },
    async close(): Promise<void> {
      const active = [...sessions.values()]
      sessions.clear()
      await Promise.all(
        active.map(
          (s) =>
            new Promise<void>((r) => {
              if (s.closed || s.destroyed) {
                r()
                return
              }
              s.close(() => r())
            })
        )
      )
    }
  }
}

export async function signFcmServiceAccountAssertionRs256(options: {
  readonly clientEmail: string
  readonly privateKeyPem: string
  readonly tokenUri: string
  readonly issuedAtSec: number
}): Promise<string> {
  const nodeCrypto = await import("node:crypto")
  const header = bytesToBase64Url(utf8Encode(JSON.stringify({ alg: "RS256", typ: "JWT" })))
  const claims = bytesToBase64Url(
    utf8Encode(
      JSON.stringify({
        iss: options.clientEmail,
        scope: "https://www.googleapis.com/auth/firebase.messaging",
        aud: options.tokenUri,
        iat: options.issuedAtSec,
        exp: options.issuedAtSec + 3600
      })
    )
  )
  const signingInput = `${header}.${claims}`
  const sig = nodeCrypto.sign(
    "RSA-SHA256",
    Buffer.from(signingInput, "utf8"),
    normalizePem(options.privateKeyPem)
  )
  return `${signingInput}.${bytesToBase64Url(new Uint8Array(sig))}`
}

export function createFcmHttpV1Dispatcher(config: FcmServiceAccountConfig): NotifyUpstreamDispatcher {
  const projectId = config.projectId.trim()
  const tokenUri = (config.tokenUri?.trim() || "https://oauth2.googleapis.com/token").replace(
    /\/+$/u,
    ""
  )
  const apiOrigin = (config.apiOrigin?.trim() || "https://fcm.googleapis.com").replace(/\/+$/u, "")
  const fetchFn = config.fetchImpl ?? fetch
  const timeoutMs = Math.max(1_000, config.requestTimeoutMs ?? 10_000)

  let cachedAccessToken: { readonly token: string; readonly expiresAtMs: number } | undefined

  const getAccessToken = async (nowMs: number): Promise<string> => {
    if (cachedAccessToken && cachedAccessToken.expiresAtMs > nowMs) {
      return cachedAccessToken.token
    }
    const assertion = await signFcmServiceAccountAssertionRs256({
      clientEmail: config.clientEmail.trim(),
      privateKeyPem: config.privateKeyPem,
      tokenUri,
      issuedAtSec: Math.floor(nowMs / 1000)
    })
    const res = await fetchFn(tokenUri, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
        assertion
      }).toString(),
      signal: AbortSignal.timeout(timeoutMs)
    })
    if (!res.ok) {
      throw new Error(`fcm_oauth_http_${res.status}`)
    }
    const parsed = (await res.json()) as { access_token?: string; expires_in?: number }
    if (typeof parsed.access_token !== "string" || parsed.access_token.length === 0) {
      throw new Error("fcm_oauth_missing_token")
    }
    const ttlMs = Math.max(60_000, ((parsed.expires_in ?? 3600) - 300) * 1000)
    cachedAccessToken = {
      token: parsed.access_token,
      expiresAtMs: nowMs + ttlMs
    }
    return parsed.access_token
  }

  return {
    async deliver({ claims, envelope, apnsAlert, nowMs }): Promise<NotifyUpstreamDeliveryOutcome> {
      let accessToken: string
      try {
        accessToken = await getAccessToken(nowMs)
      } catch {
        return { ok: false, status: 502, error: "fcm_oauth_failed" }
      }

      const isSilent = apnsAlert === null || envelope.silent === true || envelope.kind === "clear"
      const priority = isSilent ? "normal" : envelope.priority === "normal" ? "normal" : "high"
      const collapseKey = normalizeApnsCollapseId(envelope.collapseId)
      const dataMap: Record<string, string> = {
        v: "2",
        epk: envelope.epk,
        iv: envelope.iv,
        box: envelope.box,
        silent: isSilent ? "true" : "false"
      }
      if (envelope.kind) dataMap["kind"] = envelope.kind
      if (envelope.collapseId) dataMap["collapseId"] = envelope.collapseId
      if (envelope.priority) dataMap["priority"] = envelope.priority

      const endpoint = `${apiOrigin}/v1/projects/${encodeURIComponent(projectId)}/messages:send`
      try {
        const res = await fetchFn(endpoint, {
          method: "POST",
          headers: {
            authorization: `Bearer ${accessToken}`,
            "content-type": "application/json"
          },
          body: JSON.stringify({
            message: {
              token: claims.t,
              android: {
                priority,
                ...(collapseKey ? { collapseKey } : {})
              },
              data: dataMap
            }
          }),
          signal: AbortSignal.timeout(timeoutMs)
        })
        if (res.ok) {
          return { ok: true, status: 202 }
        }
        if (res.status === 404 || res.status === 410) {
          return { ok: false, status: 410, error: "UNREGISTERED" }
        }
        if (res.status === 400) {
          let isUnregistered = false
          try {
            const errJson = (await res.json()) as { error?: { status?: string; message?: string } }
            const msg = `${errJson.error?.status ?? ""} ${errJson.error?.message ?? ""}`
            if (msg.includes("UNREGISTERED") || msg.includes(" registration token ")) {
              isUnregistered = true
            }
          } catch {
            // Ignore body parse failure
          }
          return {
            ok: false,
            status: isUnregistered ? 410 : 400,
            error: isUnregistered ? "UNREGISTERED" : "fcm_bad_request"
          }
        }
        if (res.status === 429) {
          return { ok: false, status: 429, error: "fcm_rate_limited" }
        }
        return { ok: false, status: 502, error: `fcm_http_${res.status}` }
      } catch {
        return { ok: false, status: 502, error: "fcm_request_failed" }
      }
    }
  }
}

export interface StatelessNotifyRelayOptions {
  readonly sealKey: Uint8Array
  readonly sealKeyPrevious?: Uint8Array | undefined
  readonly now?: (() => number) | undefined
  readonly apnsDispatcher?: NotifyUpstreamDispatcher | undefined
  readonly fcmDispatcher?: NotifyUpstreamDispatcher | undefined
  /** If true (Cloud Run production mode without mock callback), returns 503 when upstream credentials are unprovisioned. */
  readonly requireConfiguredUpstream?: boolean | undefined
  readonly onDeliver?: (delivery: {
    readonly claims: SealedNotifyRouteClaims
    readonly envelope: EncryptedPushEnvelopeV2
    readonly apnsAlert: { readonly title: string; readonly body: string; readonly mutableContent: 1 } | null
  }) => Promise<void> | void
}

const ALLOWED_ENVELOPE_SHORT_KEYS = new Set([
  "v",
  "epk",
  "iv",
  "box",
  "silent",
  "kind",
  "collapseId",
  "priority"
])
const ALLOWED_ENVELOPE_ALIAS_KEYS = new Set([
  "ciphertext",
  "ephemeralPublicKey",
  "nonce",
  "kind",
  "collapseId",
  "priority"
])
const ALLOWED_WIRE_KINDS = new Set<PushEnvelopeWireKind>([
  "wake",
  "clear",
  "approval",
  "approval_required",
  "question",
  "turn_complete",
  "turn_error",
  "ready",
  "error"
])

function isSafeOpaqueCollapseId(value: string): boolean {
  if (value.length === 0 || value.length > 160) return false
  return /^[\x21-\x7E]+$/u.test(value)
}

function parseStrictEncryptedEnvelope(
  obj: Record<string, unknown>
):
  | { readonly ok: true; readonly envelope: EncryptedPushEnvelopeV2 }
  | { readonly ok: false; readonly error: string } {
  const keys = Object.keys(obj)
  if (keys.length === 0) {
    return { ok: false, error: "Empty push envelope" }
  }
  const usesAliasForm =
    "ciphertext" in obj || "ephemeralPublicKey" in obj || "nonce" in obj
  const allowedSet = usesAliasForm ? ALLOWED_ENVELOPE_ALIAS_KEYS : ALLOWED_ENVELOPE_SHORT_KEYS

  for (const key of keys) {
    if (!allowedSet.has(key)) {
      return {
        ok: false,
        error: `Forbidden plaintext field '${key}' on blind notify endpoint`
      }
    }
  }

  if (obj["kind"] !== undefined) {
    if (typeof obj["kind"] !== "string" || !ALLOWED_WIRE_KINDS.has(obj["kind"] as PushEnvelopeWireKind)) {
      return { ok: false, error: "Invalid push envelope kind" }
    }
  }
  if (obj["priority"] !== undefined && obj["priority"] !== "high" && obj["priority"] !== "normal") {
    return { ok: false, error: "Invalid push envelope priority" }
  }
  if (obj["collapseId"] !== undefined) {
    if (typeof obj["collapseId"] !== "string" || !isSafeOpaqueCollapseId(obj["collapseId"])) {
      return { ok: false, error: "Invalid push collapseId" }
    }
  }
  if (obj["silent"] !== undefined && typeof obj["silent"] !== "boolean") {
    return { ok: false, error: "Invalid push silent flag" }
  }

  const epk = usesAliasForm ? obj["ephemeralPublicKey"] : obj["epk"]
  const iv = usesAliasForm ? obj["nonce"] : obj["iv"]
  const box = usesAliasForm ? obj["ciphertext"] : obj["box"]
  if (
    (!usesAliasForm && obj["v"] !== 2) ||
    typeof epk !== "string" ||
    epk.length === 0 ||
    typeof iv !== "string" ||
    iv.length === 0 ||
    typeof box !== "string" ||
    box.length === 0
  ) {
    return { ok: false, error: "Malformed encrypted V2 push envelope" }
  }

  const kind = obj["kind"] as PushEnvelopeWireKind | undefined
  const silent =
    typeof obj["silent"] === "boolean" ? obj["silent"] : kind === "clear" ? true : undefined
  const collapseId = obj["collapseId"] as string | undefined
  const priority = obj["priority"] as PushPriority | undefined

  return {
    ok: true,
    envelope: {
      v: 2,
      epk,
      iv,
      box,
      ...(silent !== undefined ? { silent } : {}),
      ...(kind !== undefined ? { kind } : {}),
      ...(collapseId !== undefined ? { collapseId } : {}),
      ...(priority !== undefined ? { priority } : {})
    }
  }
}

const RELAY_CORS_HEADERS: Record<string, string> = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, OPTIONS",
  "access-control-allow-headers": "content-type",
  "cache-control": "no-store"
}

export async function handleStatelessNotifyRelayRequest(
  request: Request,
  options: StatelessNotifyRelayOptions
): Promise<Response> {
  const url = new URL(request.url, "http://127.0.0.1")
  const nowMs = options.now ? options.now() : Date.now()

  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: RELAY_CORS_HEADERS })
  }

  if ((request.method === "GET" || request.method === "HEAD") && (url.pathname === "/healthz" || url.pathname === "/health")) {
    return Response.json(
      {
        ok: true,
        service: "oa-notify-relay",
        storage: "none",
        apnsConfigured: Boolean(options.apnsDispatcher),
        fcmConfigured: Boolean(options.fcmDispatcher)
      },
      { status: 200, headers: RELAY_CORS_HEADERS }
    )
  }

  if (request.method === "POST" && url.pathname === "/v2/seal") {
    let body: Record<string, unknown>
    try {
      body = (await request.json()) as Record<string, unknown>
    } catch {
      return Response.json({ error: "Invalid JSON" }, { status: 400, headers: RELAY_CORS_HEADERS })
    }
    if (typeof body !== "object" || body === null || Array.isArray(body)) {
      return Response.json({ error: "Invalid seal request" }, { status: 400, headers: RELAY_CORS_HEADERS })
    }
    for (const k of Object.keys(body)) {
      if (k !== "platform" && k !== "deviceToken" && k !== "apnsEnv") {
        return Response.json(
          { error: `Unexpected seal field '${k}'` },
          { status: 400, headers: RELAY_CORS_HEADERS }
        )
      }
    }
    const platform = body["platform"]
    const deviceToken = body["deviceToken"]
    const apnsEnv = body["apnsEnv"]
    if (
      (platform !== "apns" && platform !== "fcm") ||
      typeof deviceToken !== "string" ||
      (apnsEnv !== undefined && apnsEnv !== "sandbox" && apnsEnv !== "production")
    ) {
      return Response.json({ error: "Invalid seal request" }, { status: 400, headers: RELAY_CORS_HEADERS })
    }
    try {
      const sealed = sealNotifyRouteCapability({
        platform,
        deviceToken,
        apnsEnv,
        sealKey: options.sealKey,
        nowMs
      })
      return Response.json(
        {
          ok: true,
          notifyPath: sealed.path,
          expiresAtMs: sealed.expiresAtMs
        },
        { status: 200, headers: RELAY_CORS_HEADERS }
      )
    } catch (err) {
      return Response.json(
        { error: err instanceof Error ? err.message : "Seal failed" },
        { status: 400, headers: RELAY_CORS_HEADERS }
      )
    }
  }

  if (request.method === "POST" && url.pathname.startsWith("/v2/notify/")) {
    const tokenBlob = url.pathname.slice("/v2/notify/".length).trim()
    const unsealed = unsealNotifyRouteCapability({
      tokenBlob,
      sealKey: options.sealKey,
      sealKeyPrevious: options.sealKeyPrevious,
      nowMs
    })
    if (!unsealed.ok) {
      const status = unsealed.reason === "expired" ? 410 : 401
      return Response.json({ error: unsealed.reason }, { status, headers: RELAY_CORS_HEADERS })
    }

    let rawBody: unknown
    try {
      rawBody = await request.json()
    } catch {
      return Response.json({ error: "Invalid JSON" }, { status: 400, headers: RELAY_CORS_HEADERS })
    }
    if (typeof rawBody !== "object" || rawBody === null || Array.isArray(rawBody)) {
      return Response.json(
        { error: "Expected encrypted envelope object" },
        { status: 400, headers: RELAY_CORS_HEADERS }
      )
    }
    const parsedEnv = parseStrictEncryptedEnvelope(rawBody as Record<string, unknown>)
    if (!parsedEnv.ok) {
      return Response.json({ error: parsedEnv.error }, { status: 400, headers: RELAY_CORS_HEADERS })
    }
    const envelope = parsedEnv.envelope
    const apnsAlert =
      envelope.silent === true || envelope.kind === "clear"
        ? null
        : {
            title: "Psionic Code",
            body: "New activity",
            mutableContent: 1 as const
          }

    if (options.onDeliver) {
      await options.onDeliver({ claims: unsealed.claims, envelope, apnsAlert })
    }

    const dispatcher =
      unsealed.claims.p === "apns" ? options.apnsDispatcher : options.fcmDispatcher
    if (dispatcher) {
      const result = await dispatcher.deliver({
        claims: unsealed.claims,
        envelope,
        apnsAlert,
        nowMs
      })
      if (!result.ok) {
        return Response.json(
          { ok: false, delivered: false, error: result.error },
          { status: result.status, headers: RELAY_CORS_HEADERS }
        )
      }
      return Response.json({ ok: true, delivered: true }, { status: 202, headers: RELAY_CORS_HEADERS })
    }

    if (options.requireConfiguredUpstream && !options.onDeliver) {
      return Response.json(
        {
          ok: false,
          delivered: false,
          error: "upstream_push_unconfigured",
          platform: unsealed.claims.p
        },
        { status: 503, headers: RELAY_CORS_HEADERS }
      )
    }

    return Response.json({ ok: true, delivered: true }, { status: 202, headers: RELAY_CORS_HEADERS })
  }

  return Response.json({ error: "Not found" }, { status: 404, headers: RELAY_CORS_HEADERS })
}

export const handleNotifyRelayRequest = handleStatelessNotifyRelayRequest

export function createStatelessNotifyRelayFromEnv(
  env: Readonly<Record<string, string | undefined>>,
  extra?: {
    readonly fetchImpl?: typeof fetch | undefined
    readonly apnsCa?: string | Uint8Array | undefined
    readonly now?: (() => number) | undefined
  }
): {
  readonly options: StatelessNotifyRelayOptions
  readonly handle: (request: Request) => Promise<Response>
  readonly close: () => Promise<void>
} {
  const rawSeal = (env["SEAL_KEY"] ?? env["OA_NOTIFY_SEAL_KEY"] ?? "").trim()
  if (!rawSeal) {
    throw new Error("Missing required SEAL_KEY (or OA_NOTIFY_SEAL_KEY) environment variable")
  }
  const sealKey = parseNotifySealKey32(rawSeal)
  const rawPrev = (env["SEAL_KEY_PREVIOUS"] ?? env["OA_NOTIFY_SEAL_KEY_PREVIOUS"] ?? "").trim()
  const sealKeyPrevious =
    rawPrev && rawPrev !== rawSeal ? parseNotifySealKey32(rawPrev) : undefined

  const apnsKeyId = env["OA_APNS_KEY_ID"]?.trim()
  const apnsTeamId = env["OA_APNS_TEAM_ID"]?.trim()
  const apnsPrivateKey = env["OA_APNS_PRIVATE_KEY_P8"]?.trim()
  const apnsDispatcher =
    apnsKeyId && apnsTeamId && apnsPrivateKey
      ? createApnsHttp2Dispatcher({
          keyId: apnsKeyId,
          teamId: apnsTeamId,
          privateKeyPem: apnsPrivateKey,
          bundleId: env["OA_APNS_TOPIC"]?.trim() || env["OA_APNS_BUNDLE_ID"]?.trim(),
          productionOrigin: env["OA_APNS_PRODUCTION_ORIGIN"]?.trim(),
          sandboxOrigin: env["OA_APNS_SANDBOX_ORIGIN"]?.trim(),
          ca: extra?.apnsCa
        })
      : undefined

  let fcmProjectId = env["OA_FCM_PROJECT_ID"]?.trim()
  let fcmClientEmail = env["OA_FCM_CLIENT_EMAIL"]?.trim()
  let fcmPrivateKey = env["OA_FCM_PRIVATE_KEY"]?.trim()
  let fcmTokenUri = env["OA_FCM_TOKEN_URI"]?.trim()
  const fcmSaJson = env["OA_FCM_SERVICE_ACCOUNT_JSON"]?.trim()
  if (fcmSaJson) {
    const parsedSa = JSON.parse(fcmSaJson) as {
      project_id?: string
      client_email?: string
      private_key?: string
      token_uri?: string
    }
    fcmProjectId = fcmProjectId || parsedSa.project_id?.trim()
    fcmClientEmail = fcmClientEmail || parsedSa.client_email?.trim()
    fcmPrivateKey = fcmPrivateKey || parsedSa.private_key?.trim()
    fcmTokenUri = fcmTokenUri || parsedSa.token_uri?.trim()
  }

  const fcmDispatcher =
    fcmProjectId && fcmClientEmail && fcmPrivateKey
      ? createFcmHttpV1Dispatcher({
          projectId: fcmProjectId,
          clientEmail: fcmClientEmail,
          privateKeyPem: fcmPrivateKey,
          tokenUri: fcmTokenUri,
          apiOrigin: env["OA_FCM_API_ORIGIN"]?.trim(),
          fetchImpl: extra?.fetchImpl
        })
      : undefined

  const relayOptions: StatelessNotifyRelayOptions = {
    sealKey,
    sealKeyPrevious,
    apnsDispatcher,
    fcmDispatcher,
    requireConfiguredUpstream: true,
    now: extra?.now
  }

  return {
    options: relayOptions,
    handle: (request: Request) => handleStatelessNotifyRelayRequest(request, relayOptions),
    close: async () => {
      await apnsDispatcher?.close?.()
    }
  }
}
