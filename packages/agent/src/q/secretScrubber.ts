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

const scrubMessageContent = (
  content: unknown
): { readonly content: unknown; readonly redactedCount: number } => {
  if (typeof content === "string") {
    const res = scrubSplitEgressText(content)
    return { content: res.text, redactedCount: res.redactedCount }
  }
  if (!Array.isArray(content)) {
    return { content, redactedCount: 0 }
  }
  let total = 0
  const next = content.map((part) => {
    if (typeof part === "string") {
      const res = scrubSplitEgressText(part)
      total += res.redactedCount
      return res.text
    }
    if (typeof part === "object" && part !== null && !Array.isArray(part)) {
      const rec = part as Record<string, unknown>
      if (rec["type"] === "text" && typeof rec["text"] === "string") {
        const res = scrubSplitEgressText(rec["text"])
        total += res.redactedCount
        if (res.redactedCount > 0) {
          return { ...rec, text: res.text }
        }
      }
    }
    return part
  })
  return { content: next, redactedCount: total }
}

/**
 * Recursively scrubs secret strings across OpenAI-compatible `messages` arrays prior
 * to remote split-inference transmission while preserving roles, tool_call_id, and structure.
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
    // Preserve static system prompt byte-for-byte for Snapshot A/B prefix cache stability;
    // scrub user, tool, and assistant message payloads that may carry repo/env secrets.
    if (rec["role"] === "system") {
      return msg
    }
    const contentRes = scrubMessageContent(rec["content"])
    total += contentRes.redactedCount
    if (contentRes.redactedCount === 0) {
      return msg
    }
    return { ...rec, content: contentRes.content }
  })
  return { messages: scrubbed, redactedCount: total }
}
