/**
 * Deterministic secret & PII detection and cloud-egress redaction helpers.
 *
 * Kept as a zero-runtime-dependency leaf module so both `systemone/router.ts`
 * and `chat/provider.ts` can enforce the cloud-egress security wall without
 * circular imports.
 */
import type {
  ChatEndpoint,
  ChatMessage
} from "@openagentsinc/agent/psionic-engine/providers/index.ts"

interface SecretDetector {
  readonly kind: string
  readonly pattern: RegExp
  readonly redactPattern?: RegExp | undefined
  readonly redactReplacement?: string | ((...args: Array<string>) => string) | undefined
}

const SECRET_DETECTORS: ReadonlyArray<SecretDetector> = [
  {
    kind: "private_key_pem",
    pattern: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/,
    redactPattern:
      /-----BEGIN ([A-Z0-9 ]*)PRIVATE KEY-----[\s\S]*?(?:-----END \1PRIVATE KEY-----|$)/g
  },
  { kind: "stripe_live_key", pattern: /\b(?:sk|rk)_live_[A-Za-z0-9]{16,}\b/ },
  { kind: "anthropic_key", pattern: /\bsk-ant-[A-Za-z0-9_-]{20,}\b/ },
  { kind: "openai_key", pattern: /\bsk-(?:proj-|live-|test-)?[A-Za-z0-9_-]{20,}\b/ },
  {
    kind: "github_token",
    pattern: /\b(?:(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/
  },
  { kind: "aws_access_key", pattern: /\bAKIA[0-9A-Z]{16}\b/ },
  { kind: "slack_token", pattern: /\bxox[baprs]-[A-Za-z0-9-]{16,}\b/ },
  { kind: "openagents_key", pattern: /\boa_(?:live|secret|key)_[A-Za-z0-9_-]{16,}\b/ },
  {
    kind: "env_secret_assignment",
    pattern:
      /\b(?:API_KEY|SECRET_KEY|ACCESS_TOKEN|PRIVATE_KEY|DATABASE_URL|DB_PASSWORD)\s*=\s*['"]?[A-Za-z0-9_:/@.+=-]{12,}/,
    redactPattern:
      /\b(API_KEY|SECRET_KEY|ACCESS_TOKEN|PRIVATE_KEY|DATABASE_URL|DB_PASSWORD)(\s*=\s*)(['"]?)[A-Za-z0-9_:/@.+=-]{12,}\3/g,
    redactReplacement: (_match: string, key: string, eq: string) =>
      `${key}${eq}[REDACTED:env_secret_assignment]`
  },
  { kind: "ssn_pii", pattern: /\b\d{3}-\d{2}-\d{4}\b/ }
]

export function detectSecretsOrPii(text: string): ReadonlyArray<string> {
  const hits: Array<string> = []
  for (const detector of SECRET_DETECTORS) {
    if (detector.pattern.test(text)) {
      hits.push(detector.kind)
    }
  }
  return hits
}

export interface RedactSecretsResult {
  readonly text: string
  readonly redactedKinds: ReadonlyArray<string>
}

/**
 * Deterministically redact any secret or PII matching `SECRET_DETECTORS`
 * with `[REDACTED:<kind>]` before content can leave the machine to a cloud LLM.
 */
export function redactSecretsOrPii(text: string): RedactSecretsResult {
  if (text.length === 0) {
    return { text, redactedKinds: [] }
  }
  let current = text
  const redactedKinds: Array<string> = []
  for (const detector of SECRET_DETECTORS) {
    const globalPattern =
      detector.redactPattern !== undefined
        ? new RegExp(detector.redactPattern.source, detector.redactPattern.flags)
        : new RegExp(
            detector.pattern.source,
            detector.pattern.flags.includes("g")
              ? detector.pattern.flags
              : `${detector.pattern.flags}g`
          )
    let matched = false
    const replacement = detector.redactReplacement ?? `[REDACTED:${detector.kind}]`
    const next = current.replace(globalPattern, (...args) => {
      matched = true
      if (typeof replacement === "function") {
        return replacement(...(args as Array<string>))
      }
      return replacement
    })
    if (matched) {
      current = next
      redactedKinds.push(detector.kind)
    }
  }
  return { text: current, redactedKinds }
}

export function isLocalEndpoint(endpoint: {
  readonly provider: string
  readonly baseUrl: string
}): boolean {
  const providerLow = endpoint.provider.trim().toLowerCase()
  if (
    providerLow === "openagents" ||
    providerLow === "anthropic" ||
    providerLow === "openai" ||
    providerLow === "openrouter" ||
    providerLow === "fireworks"
  ) {
    return false
  }
  if (providerLow.startsWith("psionic-") || providerLow === "local") return true
  try {
    const parsed = new URL(endpoint.baseUrl)
    return (
      parsed.hostname === "127.0.0.1" ||
      parsed.hostname === "localhost" ||
      parsed.hostname === "::1"
    )
  } catch {
    return false
  }
}

/**
 * Redact any detected secrets/PII from outbound chat messages when targeting
 * a non-local (cloud) endpoint. Local Psionic endpoints are untouched so
 * sensitive files remain inspectable on-device.
 */
export function sanitizeMessagesForCloudEgress(
  endpoint: Pick<ChatEndpoint, "provider" | "baseUrl">,
  messages: ReadonlyArray<ChatMessage>
): ReadonlyArray<ChatMessage> {
  if (isLocalEndpoint(endpoint) || messages.length === 0) {
    return messages
  }
  let changed = false
  const out = messages.map((msg) => {
    let msgChanged = false
    const contentRedacted = redactSecretsOrPii(msg.content)
    if (contentRedacted.redactedKinds.length > 0) {
      msgChanged = true
    }

    let nextReasoning = msg.reasoningContent
    if (typeof msg.reasoningContent === "string" && msg.reasoningContent.length > 0) {
      const reasoningRedacted = redactSecretsOrPii(msg.reasoningContent)
      if (reasoningRedacted.redactedKinds.length > 0) {
        nextReasoning = reasoningRedacted.text
        msgChanged = true
      }
    }

    let nextToolCalls = msg.toolCalls
    if (msg.toolCalls && msg.toolCalls.length > 0) {
      let callsChanged = false
      const mappedCalls = msg.toolCalls.map((tc) => {
        const argsRedacted = redactSecretsOrPii(tc.arguments)
        if (argsRedacted.redactedKinds.length > 0) {
          callsChanged = true
          return { ...tc, arguments: argsRedacted.text }
        }
        return tc
      })
      if (callsChanged) {
        nextToolCalls = mappedCalls
        msgChanged = true
      }
    }

    if (!msgChanged) {
      return msg
    }
    changed = true
    return {
      ...msg,
      content: contentRedacted.text,
      ...(nextReasoning !== undefined ? { reasoningContent: nextReasoning } : {}),
      ...(nextToolCalls !== undefined ? { toolCalls: nextToolCalls } : {})
    }
  })
  return changed ? out : messages
}

export function sanitizeWorkspaceSnippetsForCloudEgress<T extends { readonly content: string }>(
  endpoint: Pick<ChatEndpoint, "provider" | "baseUrl">,
  snippets: ReadonlyArray<T> | undefined
): ReadonlyArray<T> | undefined {
  if (!snippets || snippets.length === 0 || isLocalEndpoint(endpoint)) {
    return snippets
  }
  let changed = false
  const out = snippets.map((snippet) => {
    const contentRedacted = redactSecretsOrPii(snippet.content)
    if (contentRedacted.redactedKinds.length > 0) {
      changed = true
      return { ...snippet, content: contentRedacted.text }
    }
    return snippet
  })
  return changed ? out : snippets
}
