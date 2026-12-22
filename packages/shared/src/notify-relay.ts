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
import crypto from "node:crypto"

export const NOTIFY_ROUTE_VERSION_BYTE = 0x02
export const NOTIFY_ROUTE_AAD = Buffer.from("psionic-notify-route-v2", "utf8")
export const PUSH_HKDF_INFO_V2 = Buffer.from("Psionic mobile notifications v2", "utf8")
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
  const ref = crypto.randomBytes(16).toString("hex")
  const claims: SealedNotifyRouteClaims = {
    v: 2,
    p: input.platform,
    t: token,
    e: input.apnsEnv ?? "production",
    r: ref,
    x: expiresAtMs
  }
  const iv = crypto.randomBytes(12)
  const cipher = crypto.createCipheriv("aes-256-gcm", Buffer.from(input.sealKey), iv)
  cipher.setAAD(NOTIFY_ROUTE_AAD)
  const ct = Buffer.concat([cipher.update(JSON.stringify(claims), "utf8"), cipher.final()])
  const tag = cipher.getAuthTag()
  const wire = Buffer.concat([Buffer.from([NOTIFY_ROUTE_VERSION_BYTE]), iv, ct, tag])
  const tokenBlob = wire.toString("base64url")
  return {
    tokenBlob,
    path: `/v2/notify/${tokenBlob}`,
    ref,
    expiresAtMs
  }
}

function tryOpenWithKey(raw: Buffer, key: Uint8Array): SealedNotifyRouteClaims | undefined {
  if (key.byteLength !== 32 || raw.byteLength < 1 + 12 + 16 + 2) return undefined
  if (raw[0] !== NOTIFY_ROUTE_VERSION_BYTE) return undefined
  const iv = raw.subarray(1, 13)
  const tag = raw.subarray(raw.byteLength - 16)
  const ct = raw.subarray(13, raw.byteLength - 16)
  try {
    const decipher = crypto.createDecipheriv("aes-256-gcm", Buffer.from(key), iv)
    decipher.setAAD(NOTIFY_ROUTE_AAD)
    decipher.setAuthTag(tag)
    const plain = Buffer.concat([decipher.update(ct), decipher.final()]).toString("utf8")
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
  let raw: Buffer
  try {
    raw = Buffer.from(options.tokenBlob.trim(), "base64url")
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
  return Buffer.byteLength(JSON.stringify(value), "utf8")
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
  const kp = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" })
  const pubDer = kp.publicKey.export({ type: "spki", format: "der" })
  const privDer = kp.privateKey.export({ type: "pkcs8", format: "der" })
  return {
    publicKeySpkiBase64Url: Buffer.from(pubDer).toString("base64url"),
    privateKeyPkcs8Base64Url: Buffer.from(privDer).toString("base64url")
  }
}

export function encryptPushPayloadV2(options: {
  readonly recipientPublicKeySpkiBase64Url: string
  readonly payload: Omit<PushNotificationPayloadV2, "truncated"> & { readonly truncated?: boolean | undefined }
}): { readonly envelope: EncryptedPushEnvelopeV2; readonly finalPayload: PushNotificationPayloadV2 } {
  const finalPayload = truncatePushPayloadV2(options.payload)
  const recipientPub = crypto.createPublicKey({
    key: Buffer.from(options.recipientPublicKeySpkiBase64Url, "base64url"),
    format: "der",
    type: "spki"
  })
  const ephemeral = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" })
  const shared = crypto.diffieHellman({
    privateKey: ephemeral.privateKey,
    publicKey: recipientPub
  })
  const epkDer = Buffer.from(ephemeral.publicKey.export({ type: "spki", format: "der" }))
  const aesKey = Buffer.from(crypto.hkdfSync("sha256", shared, epkDer, PUSH_HKDF_INFO_V2, 32))
  const iv = crypto.randomBytes(12)
  const cipher = crypto.createCipheriv("aes-256-gcm", aesKey, iv)
  cipher.setAAD(epkDer)
  const ct = Buffer.concat([cipher.update(JSON.stringify(finalPayload), "utf8"), cipher.final()])
  const tag = cipher.getAuthTag()
  return {
    finalPayload,
    envelope: {
      v: 2,
      epk: epkDer.toString("base64url"),
      iv: iv.toString("base64url"),
      box: Buffer.concat([ct, tag]).toString("base64url"),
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
  const recipientPriv = crypto.createPrivateKey({
    key: Buffer.from(options.recipientPrivateKeyPkcs8Base64Url, "base64url"),
    format: "der",
    type: "pkcs8"
  })
  const epkDer = Buffer.from(options.envelope.epk, "base64url")
  const senderPub = crypto.createPublicKey({
    key: epkDer,
    format: "der",
    type: "spki"
  })
  const shared = crypto.diffieHellman({
    privateKey: recipientPriv,
    publicKey: senderPub
  })
  const aesKey = Buffer.from(crypto.hkdfSync("sha256", shared, epkDer, PUSH_HKDF_INFO_V2, 32))
  const iv = Buffer.from(options.envelope.iv, "base64url")
  const combined = Buffer.from(options.envelope.box, "base64url")
  if (combined.byteLength < 17) {
    throw new Error("Push ciphertext too short")
  }
  const ct = combined.subarray(0, combined.byteLength - 16)
  const tag = combined.subarray(combined.byteLength - 16)
  const decipher = crypto.createDecipheriv("aes-256-gcm", aesKey, iv)
  decipher.setAAD(epkDer)
  decipher.setAuthTag(tag)
  const plain = Buffer.concat([decipher.update(ct), decipher.final()]).toString("utf8")
  return JSON.parse(plain) as PushNotificationPayloadV2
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
