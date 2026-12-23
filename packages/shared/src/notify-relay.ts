/**
 * Zero-Storage, Mutual-Blindness E2EE Push Relay & Payload Truncation (`OPC-21`, `OPC-22`).
 *
 * - Seals `{ v: 2, p: "apns" | "fcm", t: deviceToken, e: apnsEnv, r: ref, x: expMs }`
 *   under `SEAL_KEY` (`AES-256-GCM`, `AAD = "psionic-notify-route-v2"`) into opaque
 *   30-day `/v2/notify/<sealed>` capability URLs (`0` DB, `0` KV, `0` logs).
 * - Encrypts push payloads end-to-end (`ECDH P-256` + `HKDF-SHA256` + `AES-256-GCM`)
 *   with a deterministic 7-step `2,600 B` UTF-8 payload truncator setting `truncated: true`
 *   so mobile never exposes blind 1-tap approval on clipped commands/diffs.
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
import { bytesToHex, concatBytes, utf8ByteLength, utf8Encode } from "./sha256.ts"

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

export const NOTIFY_ROUTE_VERSION_BYTE = 0x02
export const NOTIFY_ROUTE_AAD = utf8Encode("psionic-notify-route-v2")
export const PUSH_HKDF_INFO_V2 = utf8Encode("Psionic mobile notifications v2")
export const DEFAULT_NOTIFY_SEAL_TTL_MS = 30 * 24 * 60 * 60 * 1000
export const MAX_PUSH_PLAIN_UTF8_BYTES = 2_600
export const VIEWED_AFTER_CLEAR_GRACE_MS = 5_000
export const DESKTOP_FOCUS_SUPPRESS_MS = 30_000

export type PushPlatform = "apns" | "fcm"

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

export interface PushNotificationPayloadV2 {
  readonly v: 2
  readonly kind: "approval" | "ready" | "error" | "clear"
  readonly hostId: string
  readonly hostName: string
  readonly sessionId: string
  readonly approvalId?: string | undefined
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

export interface EncryptedPushEnvelopeV2 {
  readonly v: 2
  readonly epk: string
  readonly iv: string
  readonly box: string
  readonly silent?: boolean | undefined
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
}): { readonly envelope: EncryptedPushEnvelopeV2; readonly finalPayload: PushNotificationPayloadV2 } {
  const finalPayload = truncatePushPayloadV2(options.payload)
  const recipientPk65 = decodeP256SpkiDer(base64UrlToBytes(options.recipientPublicKeySpkiBase64Url))
  const ephemeral = p256GenerateKeyPair()
  const shared = p256Ecdh(ephemeral.secretKey, recipientPk65)
  const epkDer = encodeP256SpkiDer(ephemeral.publicKey)
  const aesKey = hkdfSha256(shared, epkDer, PUSH_HKDF_INFO_V2, 32)
  const iv = randomBytes(12)
  const ctAndTag = aes256GcmSeal(aesKey, iv, epkDer, utf8Encode(JSON.stringify(finalPayload)))
  return {
    finalPayload,
    envelope: {
      v: 2,
      epk: bytesToBase64Url(epkDer),
      iv: bytesToBase64Url(iv),
      box: bytesToBase64Url(ctAndTag),
      ...(finalPayload.kind === "clear" ? { silent: true } : {})
    }
  }
}

export function decryptPushPayloadV2(options: {
  readonly recipientPrivateKeyPkcs8Base64Url: string
  readonly envelope: EncryptedPushEnvelopeV2
}): PushNotificationPayloadV2 {
  if (options.envelope.v !== 2) {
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

export function shouldSendRemotePushNotification(options: {
  readonly lastDesktopInputAtMs?: number | undefined
  readonly nowMs: number
}): boolean {
  if (options.lastDesktopInputAtMs === undefined) return true
  return options.nowMs - options.lastDesktopInputAtMs > DESKTOP_FOCUS_SUPPRESS_MS
}

export function shouldEmitViewedClearTombstone(options: {
  readonly turnIdleAtMs: number
  readonly viewedStartedAtMs: number
  readonly nowMs: number
}): boolean {
  if (options.viewedStartedAtMs < options.turnIdleAtMs) return false
  return options.nowMs - options.viewedStartedAtMs >= VIEWED_AFTER_CLEAR_GRACE_MS
}

export interface StatelessNotifyRelayOptions {
  readonly sealKey: Uint8Array
  readonly sealKeyPrevious?: Uint8Array | undefined
  readonly now?: (() => number) | undefined
  readonly onDeliver?: (delivery: {
    readonly claims: SealedNotifyRouteClaims
    readonly envelope: EncryptedPushEnvelopeV2
    readonly apnsAlert: { readonly title: string; readonly body: string; readonly mutableContent: 1 } | null
  }) => Promise<void> | void
}

const ALLOWED_ENVELOPE_KEYS = new Set(["v", "epk", "iv", "box", "silent"])

export async function handleStatelessNotifyRelayRequest(
  request: Request,
  options: StatelessNotifyRelayOptions
): Promise<Response> {
  const url = new URL(request.url, "http://127.0.0.1")
  const nowMs = options.now ? options.now() : Date.now()

  if (request.method === "POST" && url.pathname === "/v2/seal") {
    let body: Record<string, unknown>
    try {
      body = (await request.json()) as Record<string, unknown>
    } catch {
      return Response.json({ error: "Invalid JSON" }, { status: 400 })
    }
    const platform = body["platform"]
    const deviceToken = body["deviceToken"]
    const apnsEnv = body["apnsEnv"]
    if (
      (platform !== "apns" && platform !== "fcm") ||
      typeof deviceToken !== "string" ||
      (apnsEnv !== undefined && apnsEnv !== "sandbox" && apnsEnv !== "production")
    ) {
      return Response.json({ error: "Invalid seal request" }, { status: 400 })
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
        { status: 200, headers: { "cache-control": "no-store" } }
      )
    } catch (err) {
      return Response.json(
        { error: err instanceof Error ? err.message : "Seal failed" },
        { status: 400 }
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
      return Response.json({ error: unsealed.reason }, { status })
    }

    let rawBody: unknown
    try {
      rawBody = await request.json()
    } catch {
      return Response.json({ error: "Invalid JSON" }, { status: 400 })
    }
    if (typeof rawBody !== "object" || rawBody === null || Array.isArray(rawBody)) {
      return Response.json({ error: "Expected encrypted envelope object" }, { status: 400 })
    }
    const obj = rawBody as Record<string, unknown>
    for (const key of Object.keys(obj)) {
      if (!ALLOWED_ENVELOPE_KEYS.has(key)) {
        // Reject any plaintext field leaks strictly (`OPC-21`).
        return Response.json(
          { error: `Forbidden plaintext field '${key}' on blind notify endpoint` },
          { status: 400 }
        )
      }
    }
    if (
      obj["v"] !== 2 ||
      typeof obj["epk"] !== "string" ||
      typeof obj["iv"] !== "string" ||
      typeof obj["box"] !== "string"
    ) {
      return Response.json({ error: "Malformed encrypted V2 push envelope" }, { status: 400 })
    }
    const envelope: EncryptedPushEnvelopeV2 = {
      v: 2,
      epk: obj["epk"],
      iv: obj["iv"],
      box: obj["box"],
      ...(typeof obj["silent"] === "boolean" ? { silent: obj["silent"] } : {})
    }
    const apnsAlert =
      envelope.silent === true
        ? null
        : {
            title: "Psionic Code",
            body: "New activity",
            mutableContent: 1 as const
          }
    if (options.onDeliver) {
      await options.onDeliver({ claims: unsealed.claims, envelope, apnsAlert })
    }
    return Response.json({ ok: true, delivered: true }, { status: 202 })
  }

  return Response.json({ error: "Not found" }, { status: 404 })
}
