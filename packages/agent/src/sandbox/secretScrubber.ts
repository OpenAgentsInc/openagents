// Firm reason: 6 (Approved packages/agent TypeScript Effect v4 module — outbound secret scrubbing for Agent Q split inference #14391)
/**
 * Outbound Secret Scrubbing for Split Inference Egress (`SPLIT_INFERENCE_EXECUTION_SPEC.md` §5.5, #14391).
 *
 * Ensures local credentials (`.env` tokens, PEM private keys, Bearer headers, provider API keys,
 * JWTs, Swarm passkeys) are redacted before crossing Tailscale to a remote inference node when
 * `QSecretEgressPolicy === "scrub_secrets"` (the fail-safe default).
 */
import { redactFleetSecrets } from "@openagentsinc/shared/desktop-host-telemetry.ts"

export interface ScrubResult {
  readonly text: string
  readonly redactedCount: number
}

const EXTRA_SECRET_PATTERNS: ReadonlyArray<{ readonly re: RegExp; readonly replacement: string }> = [
  // AWS access key IDs
  { re: /(?<![A-Z0-9])AKIA[0-9A-Z]{16}(?![A-Z0-9])/g, replacement: "[REDACTED_AWS_KEY]" },
  // Pirateface / tracker passkeys
  { re: /\bpfct_[A-Za-z0-9._~+=-]{6,}/gi, replacement: "[REDACTED_PASSKEY]" },
  // Generic high-confidence secret env exports (`export FOO_SECRET=...` or quoted values)
  {
    re: /(\b(?:[A-Z0-9_]*?(?:PRIVATE_KEY|SECRET_KEY|ACCESS_KEY|AUTH_TOKEN|API_TOKEN|CLIENT_SECRET|SIGNING_KEY))\s*[:=]\s*["']?)([^\s"'`;,\r\n]{6,})(["']?)/gi,
    replacement: "$1[REDACTED]$3"
  }
]

export const scrubSplitEgressText = (input: string): ScrubResult => {
  if (!input || input.length === 0) {
    return { text: input, redactedCount: 0 }
  }
  let redactedCount = 0
  let out = redactFleetSecrets(input)
  if (out !== input) {
    const matches = out.match(/\[REDACTED(?:_PEM_KEY)?\]/g)
    redactedCount += matches ? matches.length : 1
  }
  for (const pat of EXTRA_SECRET_PATTERNS) {
    out = out.replace(pat.re, (...args) => {
      redactedCount += 1
      const match = args[0] as string
      if (pat.replacement.includes("$1")) {
        const g1 = String(args[1] ?? "")
        const g3 = String(args[3] ?? "")
        return `${g1}[REDACTED]${g3}`
      }
      return pat.replacement || match
    })
  }
  return { text: out, redactedCount }
}

const scrubStructuredValue = (
  value: unknown
): { readonly value: unknown; readonly redactedCount: number } => {
  if (typeof value === "string") {
    const res = scrubSplitEgressText(value)
    return res.redactedCount === 0
      ? { value, redactedCount: 0 }
      : { value: res.text, redactedCount: res.redactedCount }
  }
  if (Array.isArray(value)) {
    let total = 0
    let changed = false
    const next = value.map((item) => {
      const res = scrubStructuredValue(item)
      if (res.redactedCount > 0) {
        total += res.redactedCount
        changed = true
        return res.value
      }
      return item
    })
    return changed ? { value: next, redactedCount: total } : { value, redactedCount: 0 }
  }
  if (typeof value === "object" && value !== null) {
    const rec = value as Record<string, unknown>
    let total = 0
    let changed = false
    let next: Record<string, unknown> | undefined
    for (const [k, v] of Object.entries(rec)) {
      const res = scrubStructuredValue(v)
      if (res.redactedCount > 0) {
        if (!changed) {
          next = { ...rec }
          changed = true
        }
        next![k] = res.value
        total += res.redactedCount
      }
    }
    return changed ? { value: next!, redactedCount: total } : { value, redactedCount: 0 }
  }
  return { value, redactedCount: 0 }
}

const SCRUBBED_MESSAGE_FIELDS = [
  "content",
  "tool_calls",
  "function_call",
  "reasoning",
  "reasoning_content",
  "thinking"
] as const

/**
 * Recursively scrubs secret strings across OpenAI-compatible `messages` arrays prior
 * to remote split-inference transmission while preserving roles, tool_call_id, and structure.
 *
 * - Scrubs `content` (strings, structured content parts, nested JSON), `tool_calls[].function.arguments`,
 *   `function_call`, and reasoning fields.
 * - Scrubs `role === "system"` messages ONLY when a secret regex actually matches; when no secret
 *   is present, returns the exact original message/string reference untouched so prompt prefix
 *   caching is 100% preserved.
 */
export const scrubSplitMessages = (
  messages: ReadonlyArray<unknown>
): { readonly messages: ReadonlyArray<unknown>; readonly redactedCount: number } => {
  let total = 0
  const scrubbed = messages.map((msg) => {
    if (typeof msg !== "object" || msg === null || Array.isArray(msg)) {
      return msg
    }
    const rec = msg as Record<string, unknown>
    let msgRedacted = 0
    let next: Record<string, unknown> | undefined
    for (const field of SCRUBBED_MESSAGE_FIELDS) {
      if (!(field in rec) || rec[field] === undefined || rec[field] === null) continue
      const res = scrubStructuredValue(rec[field])
      if (res.redactedCount > 0) {
        if (next === undefined) {
          next = { ...rec }
        }
        next[field] = res.value
        msgRedacted += res.redactedCount
      }
    }
    if (msgRedacted === 0) {
      return msg
    }
    total += msgRedacted
    return next!
  })
  return { messages: scrubbed, redactedCount: total }
}
