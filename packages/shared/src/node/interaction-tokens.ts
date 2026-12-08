// Firm reason: 6 (Approved packages/shared/node TypeScript cryptographic helper for HMAC-SHA256 Interaction reply tokens & SHA-256 digests).
/**
 * Node-only HMAC-SHA256 minting and constant-time verification for single-purpose
 * OpenAgents `Interaction` (`ixn_`) reply correlation tokens.
 *
 * Raw tokens (`oair1.<payloadB64Url>.<sigB64Url>`) are sent only to the designated
 * recipient; Convex stores only the SHA-256 hex `primaryReplyTokenDigest`.
 */
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto"
import { Option, Schema } from "effect"
import type { InteractionDeliveryChannel } from "../interactions.ts"

const InteractionTokenJsonUnknownSchema = Schema.fromJsonString(Schema.Unknown)
const decodeInteractionTokenJsonOption = Schema.decodeUnknownOption(InteractionTokenJsonUnknownSchema)

const TOKEN_PREFIX = "oair1"
const DEFAULT_TTL_MS = 14 * 24 * 60 * 60 * 1_000 // 14 days

export interface InteractionReplyTokenClaims {
  readonly interactionId: string
  readonly channel: InteractionDeliveryChannel
  readonly expiresAtMs: number
  readonly nonce: string
}

export interface MintedInteractionReplyToken {
  readonly token: string
  readonly tokenDigest: string
  readonly expiresAtMs: number
}

export const hashInteractionReplyToken = (token: string): string =>
  createHash("sha256").update(token.trim(), "utf8").digest("hex")

const signPayloadB64 = (payloadB64: string, secret: string): string =>
  createHmac("sha256", secret)
    .update(`${TOKEN_PREFIX}.${payloadB64}`, "utf8")
    .digest("base64url")

export const mintInteractionReplyToken = (input: {
  readonly interactionId: string
  readonly channel: InteractionDeliveryChannel
  readonly secret: string
  readonly nowMs?: number | undefined
  readonly ttlMs?: number | undefined
}): MintedInteractionReplyToken => {
  const nowMs = input.nowMs ?? Date.now()
  const expiresAtMs = nowMs + Math.max(60_000, input.ttlMs ?? DEFAULT_TTL_MS)
  const nonce = randomBytes(12).toString("base64url")
  const claims: InteractionReplyTokenClaims = {
    interactionId: input.interactionId,
    channel: input.channel,
    expiresAtMs,
    nonce
  }
  const payloadB64 = Buffer.from(JSON.stringify(claims), "utf8").toString("base64url")
  const sigB64 = signPayloadB64(payloadB64, input.secret)
  const token = `${TOKEN_PREFIX}.${payloadB64}.${sigB64}`
  return {
    token,
    tokenDigest: hashInteractionReplyToken(token),
    expiresAtMs
  }
}

export type VerifyInteractionReplyTokenResult =
  | {
      readonly ok: true
      readonly claims: InteractionReplyTokenClaims
      readonly tokenDigest: string
    }
  | {
      readonly ok: false
      readonly reason: "malformed" | "invalid_signature" | "expired"
    }

export const verifyInteractionReplyToken = (input: {
  readonly token: string
  readonly secret: string
  readonly nowMs?: number | undefined
}): VerifyInteractionReplyTokenResult => {
  const trimmed = input.token.trim()
  const parts = trimmed.split(".")
  if (parts.length !== 3 || parts[0] !== TOKEN_PREFIX) {
    return { ok: false, reason: "malformed" }
  }
  const payloadB64 = parts[1]!
  const providedSigB64 = parts[2]!
  if (!payloadB64 || !providedSigB64) {
    return { ok: false, reason: "malformed" }
  }

  const expectedSigB64 = signPayloadB64(payloadB64, input.secret)
  const a = Buffer.from(providedSigB64, "utf8")
  const b = Buffer.from(expectedSigB64, "utf8")
  if (a.byteLength !== b.byteLength || !timingSafeEqual(a, b)) {
    return { ok: false, reason: "invalid_signature" }
  }

  const parsedOpt = decodeInteractionTokenJsonOption(
    Buffer.from(payloadB64, "base64url").toString("utf8")
  )
  if (Option.isNone(parsedOpt)) {
    return { ok: false, reason: "malformed" }
  }
  const parsed: unknown = parsedOpt.value

  if (typeof parsed !== "object" || parsed === null) {
    return { ok: false, reason: "malformed" }
  }
  const rec = parsed as Record<string, unknown>
  const interactionId = typeof rec["interactionId"] === "string" ? rec["interactionId"] : ""
  const channel = typeof rec["channel"] === "string" ? rec["channel"] : ""
  const expiresAtMs = typeof rec["expiresAtMs"] === "number" ? rec["expiresAtMs"] : NaN
  const nonce = typeof rec["nonce"] === "string" ? rec["nonce"] : ""

  if (
    !interactionId ||
    !nonce ||
    !Number.isFinite(expiresAtMs) ||
    (channel !== "in_app" &&
      channel !== "email" &&
      channel !== "slack" &&
      channel !== "sms" &&
      channel !== "mcp_push")
  ) {
    return { ok: false, reason: "malformed" }
  }

  const nowMs = input.nowMs ?? Date.now()
  if (nowMs > expiresAtMs) {
    return { ok: false, reason: "expired" }
  }

  return {
    ok: true,
    claims: {
      interactionId,
      channel,
      expiresAtMs,
      nonce
    },
    tokenDigest: hashInteractionReplyToken(trimmed)
  }
}
