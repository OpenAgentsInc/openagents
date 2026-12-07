// Firm reason: 1 (Node crypto implementation of Slack v0 HMAC-SHA256 request signature verification and form-encoded interactivity payload decoding, paired with #authority runtime/cloud/slack-agent-policy.coax).
import { createHmac, timingSafeEqual } from "node:crypto"

export const SLACK_SIGNATURE_MAX_SKEW_SECONDS = 300

export type SlackSignatureVerifyCode =
  | "ok"
  | "empty_secret"
  | "bad_timestamp"
  | "expired"
  | "bad_header"
  | "mismatch"

export interface SlackSignatureVerifyResult {
  readonly ok: boolean
  readonly code: SlackSignatureVerifyCode
}

export const signSlackRequestBody = (
  signingSecret: string,
  timestampHeader: string,
  rawBody: string
): string => {
  const secret = signingSecret.trim()
  const ts = timestampHeader.trim()
  if (secret.length === 0 || ts.length === 0) return ""
  const basestring = `v0:${ts}:${rawBody}`
  const hex = createHmac("sha256", secret).update(basestring, "utf8").digest("hex")
  return `v0=${hex}`
}

export const verifySlackRequestSignature = (opts: {
  readonly signingSecret: string
  readonly timestampHeader: string | undefined | null
  readonly signatureHeader: string | undefined | null
  readonly rawBody: string
  readonly nowSeconds?: number | undefined
  readonly maxSkewSeconds?: number | undefined
}): SlackSignatureVerifyResult => {
  const secret = opts.signingSecret.trim()
  if (secret.length === 0) {
    return { ok: false, code: "empty_secret" }
  }
  const tsStr = (opts.timestampHeader ?? "").trim()
  if (!/^\d{1,16}$/.test(tsStr)) {
    return { ok: false, code: "bad_timestamp" }
  }
  const tsSec = Number(tsStr)
  const nowSec =
    opts.nowSeconds !== undefined && Number.isFinite(opts.nowSeconds)
      ? Math.floor(opts.nowSeconds)
      : Math.floor(Date.now() / 1000)
  if (!Number.isFinite(tsSec) || tsSec <= 0 || nowSec <= 0) {
    return { ok: false, code: "bad_timestamp" }
  }
  const maxSkew = opts.maxSkewSeconds ?? SLACK_SIGNATURE_MAX_SKEW_SECONDS
  if (Math.abs(nowSec - tsSec) > maxSkew) {
    return { ok: false, code: "expired" }
  }
  const sig = (opts.signatureHeader ?? "").trim()
  if (!/^v0=[0-9a-fA-F]{64}$/.test(sig)) {
    return { ok: false, code: "bad_header" }
  }
  const expected = signSlackRequestBody(secret, tsStr, opts.rawBody)
  if (expected.length !== 67) {
    return { ok: false, code: "bad_header" }
  }
  const a = Buffer.from(sig.toLowerCase(), "utf8")
  const b = Buffer.from(expected, "utf8")
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    return { ok: false, code: "mismatch" }
  }
  return { ok: true, code: "ok" }
}

/**
 * Decodes Slack interactivity (`application/x-www-form-urlencoded` with `payload=<json>`)
 * or slash command (`command=/openagents&text=...`) bodies cleanly.
 */
export const parseSlackFormParams = (rawBody: string): URLSearchParams =>
  new URLSearchParams(rawBody)

export const parseSlackInteractivePayload = (rawBody: string): Record<string, unknown> | null => {
  const trimmed = rawBody.trim()
  if (trimmed.startsWith("{")) {
    try {
      const parsed = JSON.parse(trimmed) as unknown
      return parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : null
    } catch {
      return null
    }
  }
  const params = parseSlackFormParams(rawBody)
  const payloadRaw = params.get("payload")
  if (!payloadRaw) return null
  try {
    const parsed = JSON.parse(payloadRaw) as unknown
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null
  } catch {
    return null
  }
}
