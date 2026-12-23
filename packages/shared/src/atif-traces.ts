import { Schema } from "effect"
import {
  ATIF_EXT_OPENAGENTS_TRACE,
  ATIF_V2_SCHEMA_VERSION,
  type AtifRecord,
  type AtifStep,
  type AtifStepRecord,
  type AtifTrajectoryRecord
} from "./atif-v2-types.ts"
import { upgradeAnyAtifToV2Jsonl } from "./atif-v2-migrate.ts"
import {
  ConversationAccessSchema,
  type ConversationAccess
} from "./conversation-access.ts"
import { redactProviderSecrets } from "./provider-security.ts"
import {
  scanSecretBytesWithCoax,
  scanSecretTextWithCoax,
  type CoaxSecretKind,
  type CoaxSecretScrubScanResult
} from "./security/coaxSecretScrub.ts"
import { Sha256, sha256Hex, utf8ByteLength, utf8Compare } from "./sha256.ts"

export {
  ConversationAccessSchema,
  scanSecretBytesWithCoax,
  scanSecretTextWithCoax,
  type CoaxSecretKind,
  type CoaxSecretScrubScanResult,
  type ConversationAccess
}
export * from "./atif-v2.ts"

/**
 * Canonical ATIF v2.0 (`ATIF-v2.0`) historical chat archive validator, digest calculator,
 * lossless v1.0–v1.8 -> v2.0 upgrader, fail-closed server-side secret tripwire, and
 * agent data-mining indexer (#14184, #14833, #14834).
 *
 * Parity & format guarantees:
 *  - `canonicalizeAtifJson` & `computeAtifStepsDigest` match `coax/lib/nostr/atif/digest.coax`
 *    bit-for-bit (UTF-8 byte-order key sorting at every depth, `-0` -> `0`, no whitespace).
 *  - Accepts `ATIF-v2.0` (`trajectories` `.atif.jsonl` and `events` `.atif-e.jsonl`),
 *    legacy OpenAgents `record:"session"` `.atif.jsonl`, and archival `ATIF-v1.0..v1.8`
 *    JSON documents, normalizing `canonicalAtifJsonl` to `ATIF-v2.0` `.atif.jsonl`.
 */

export const ATIF_TRACE_SOURCES = [
  "antigravity",
  "claude",
  "codex",
  "openagents",
  "opencode",
  "custom"
] as const

export const AtifTraceSourceSchema = Schema.Literals(ATIF_TRACE_SOURCES)
export type AtifTraceSource = typeof AtifTraceSourceSchema.Type

export const ATIF_TRACE_STATES = ["ended", "interrupted"] as const
export const AtifTraceStateSchema = Schema.Literals(ATIF_TRACE_STATES)
export type AtifTraceState = typeof AtifTraceStateSchema.Type

export const MAX_ATIF_TRACE_BYTES = 16 * 1024 * 1024 // 16 MiB
export const INLINE_ATIF_MAX_BYTES = 256 * 1024 // 256 KiB inline in Convex doc; larger -> _storage
export const MAX_ATIF_CHUNK_BYTES = 512 * 1024 // 512 KiB per chunk
export const MAX_ATIF_CHUNKS = 32 // 32 * 512 KiB = 16 MiB
export const MAX_ATIF_STEPS = 20_000
export const MAX_ATIF_SEARCH_TEXT_CHARS = 32_768
export const MAX_ATIF_STEP_PREVIEW_CHARS = 500
export const MAX_ATIF_OBS_PREVIEW_CHARS = 500
export const MAX_ATIF_TAGS = 24

export const AtifToolCallSummarySchema = Schema.Struct({
  toolCallId: Schema.String,
  functionName: Schema.String,
  argumentsPreview: Schema.String
})
export type AtifToolCallSummary = typeof AtifToolCallSummarySchema.Type

export const AtifObservationSummarySchema = Schema.Struct({
  sourceCallId: Schema.String,
  contentPreview: Schema.String,
  isError: Schema.Boolean
})
export type AtifObservationSummary = typeof AtifObservationSummarySchema.Type

export const AtifTraceStepSummarySchema = Schema.Struct({
  stepId: Schema.Number,
  source: Schema.Literals(["system", "user", "agent"]),
  timestamp: Schema.optional(Schema.String),
  modelName: Schema.optional(Schema.String),
  message: Schema.String,
  messagePreview: Schema.String,
  reasoningPreview: Schema.optional(Schema.String),
  toolCalls: Schema.Array(AtifToolCallSummarySchema),
  observations: Schema.Array(AtifObservationSummarySchema),
  hasError: Schema.Boolean,
  promptTokens: Schema.optional(Schema.Number),
  completionTokens: Schema.optional(Schema.Number),
  cachedTokens: Schema.optional(Schema.Number),
  cacheWriteTokens: Schema.optional(Schema.Number),
  reasoningTokens: Schema.optional(Schema.Number),
  costUsdMicros: Schema.optional(Schema.Number)
})
export type AtifTraceStepSummary = typeof AtifTraceStepSummarySchema.Type

export const AtifTraceSummarySchema = Schema.Struct({
  id: Schema.String,
  accountId: Schema.String,
  teamId: Schema.optional(Schema.String),
  access: Schema.optional(ConversationAccessSchema),
  memberAccountIds: Schema.optional(Schema.Array(Schema.String)),
  schemaVersion: Schema.String,
  trajectoryId: Schema.String,
  externalSessionId: Schema.String,
  sourceHarness: AtifTraceSourceSchema,
  title: Schema.String,
  project: Schema.String,
  cwd: Schema.optional(Schema.String),
  gitBranch: Schema.optional(Schema.String),
  agentName: Schema.String,
  modelNames: Schema.Array(Schema.String),
  toolNames: Schema.Array(Schema.String),
  tags: Schema.Array(Schema.String),
  state: AtifTraceStateSchema,
  stepCount: Schema.Number,
  turnCount: Schema.Number,
  toolCallCount: Schema.Number,
  failedToolCallCount: Schema.Number,
  promptTokens: Schema.Number,
  completionTokens: Schema.Number,
  cachedTokens: Schema.Number,
  costUsdMicros: Schema.Number,
  byteLength: Schema.Number,
  artifactSha256: Schema.String,
  stepsDigest: Schema.String,
  startedAt: Schema.optional(Schema.String),
  endedAt: Schema.optional(Schema.String),
  uploadedMs: Schema.Number,
  updatedMs: Schema.Number
})
export type AtifTraceSummary = typeof AtifTraceSummarySchema.Type

export const AtifTraceSearchMatchSchema = Schema.Struct({
  stepId: Schema.Number,
  source: Schema.Literals(["system", "user", "agent"]),
  timestamp: Schema.optional(Schema.String),
  toolNames: Schema.Array(Schema.String),
  hasError: Schema.Boolean,
  snippet: Schema.String
})
export type AtifTraceSearchMatch = typeof AtifTraceSearchMatchSchema.Type

export const AtifTraceSearchHitSchema = Schema.Struct({
  trace: AtifTraceSummarySchema,
  score: Schema.Number,
  matches: Schema.Array(AtifTraceSearchMatchSchema)
})
export type AtifTraceSearchHit = typeof AtifTraceSearchHitSchema.Type

export const AtifTraceToolStatSchema = Schema.Struct({
  tool: Schema.String,
  calls: Schema.Number,
  errors: Schema.Number
})

export const AtifTraceCountStatSchema = Schema.Struct({
  name: Schema.String,
  count: Schema.Number
})

export const AtifTraceStatsSchema = Schema.Struct({
  totalTraces: Schema.Number,
  totalSteps: Schema.Number,
  totalTurns: Schema.Number,
  totalToolCalls: Schema.Number,
  totalFailedToolCalls: Schema.Number,
  totalBytes: Schema.Number,
  totalPromptTokens: Schema.Number,
  totalCompletionTokens: Schema.Number,
  totalCachedTokens: Schema.Number,
  totalCostUsdMicros: Schema.Number,
  bySource: Schema.Array(AtifTraceCountStatSchema),
  topModels: Schema.Array(AtifTraceCountStatSchema),
  topProjects: Schema.Array(AtifTraceCountStatSchema),
  topTools: Schema.Array(AtifTraceToolStatSchema),
  oldestUploadedMs: Schema.optional(Schema.Number),
  newestUploadedMs: Schema.optional(Schema.Number)
})
export type AtifTraceStats = typeof AtifTraceStatsSchema.Type

// ---- Canonical ATIF JSON & Digest (bit-exact with coax/lib/nostr/atif/digest.coax) ----

const utf8KeyCompare = (a: string, b: string): number => utf8Compare(a, b)

export const canonicalizeAtifJson = (value: unknown): string => {
  if (value === null || value === undefined) return "null"
  if (typeof value === "boolean") return value ? "true" : "false"
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return "null"
    if (Object.is(value, -0)) return "0"
    return JSON.stringify(value)
  }
  if (typeof value === "string") {
    return JSON.stringify(value)
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalizeAtifJson(item)).join(",")}]`
  }
  if (typeof value === "object") {
    const rec = value as Record<string, unknown>
    const keys = Object.keys(rec)
      .filter((k) => rec[k] !== undefined)
      .sort(utf8KeyCompare)
    const parts: Array<string> = []
    for (const k of keys) {
      parts.push(`${JSON.stringify(k)}:${canonicalizeAtifJson(rec[k])}`)
    }
    return `{${parts.join(",")}}`
  }
  return "null"
}

export const computeSha256Hex = (data: string | Uint8Array): string =>
  sha256Hex(data)

export const computeAtifStepsDigest = (steps: ReadonlyArray<unknown>): string => {
  const hash = new Sha256()
  hash.update("[")
  for (let i = 0; i < steps.length; i++) {
    if (i > 0) hash.update(",")
    hash.update(canonicalizeAtifJson(steps[i]))
  }
  hash.update("]")
  return hash.digestHex()
}

// ---- Fail-Closed Server-Side Secret Tripwire ----

export interface SecretTripwireHit {
  readonly ok: false
  readonly rule: string
  readonly line: number
  readonly reason: string
}

export type SecretTripwireResult = { readonly ok: true } | SecretTripwireHit

interface SecretRule {
  readonly name: string
  readonly pattern: RegExp
}

const SECRET_RULES: ReadonlyArray<SecretRule> = [
  {
    name: "private_key_pem",
    pattern: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/
  },
  {
    name: "openagents_token",
    pattern:
      /(?:^|[^A-Za-z0-9_-])(?:oa_pat_[A-Za-z0-9._-]{12,}|oa_at_[A-Za-z0-9._-]{16,}|oa_rt_[A-Za-z0-9._-]{16,}|oa_agent_[A-Za-z0-9._-]{12,}|oa_sk_[0-9A-Fa-f]{16,}|oak_[A-Za-z0-9]+\.[A-Za-z0-9_-]{8,}|smct_[A-Za-z0-9_-]{12,})/
  },
  {
    name: "anthropic_key",
    pattern: /(?:^|[^A-Za-z0-9_-])sk-ant-[A-Za-z0-9_-]{16,}/
  },
  {
    name: "provider_sk_key",
    pattern: /(?:^|[^A-Za-z0-9_-])sk-(?:proj-|svcacct-|or-)?[A-Za-z0-9_-]{20,}/
  },
  {
    name: "aws_access_key",
    pattern: /(?:^|[^A-Za-z0-9_])(?:AKIA|ASIA)[0-9A-Z]{16}(?:$|[^A-Za-z0-9_])/
  },
  {
    name: "github_token",
    pattern: /(?:^|[^A-Za-z0-9_])(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/
  },
  {
    name: "gitlab_token",
    pattern: /(?:^|[^A-Za-z0-9_])glpat-[A-Za-z0-9_-]{16,}/
  },
  {
    name: "google_api_key",
    pattern: /(?:^|[^A-Za-z0-9_])AIza[0-9A-Za-z_-]{30,}/
  },
  {
    name: "slack_token",
    pattern: /(?:^|[^A-Za-z0-9_])xox[abprs]-[A-Za-z0-9-]{10,}/
  },
  {
    name: "nostr_nsec",
    pattern: /(?:^|[^A-Za-z0-9_])nsec1[02-9ac-hj-np-z]{50,}/
  },
  {
    name: "bitcoin_xprv",
    pattern: /(?:^|[^A-Za-z0-9_])xprv[1-9A-HJ-NP-Za-km-z]{60,}/
  },
  {
    name: "jwt_token",
    pattern: /(?:^|[^A-Za-z0-9_-])eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/
  },
  {
    name: "bearer_token",
    pattern: /(?:^|[^A-Za-z0-9_])[Bb]earer\s+(?!\[REDACTED)[A-Za-z0-9._~+/-]{20,}=*/
  },
  {
    name: "claude_oauth_env",
    pattern:
      /CLAUDE_CODE_OAUTH_TOKEN(?:\\"|["'])?\s*[=:]\s*(?:\\"(?!\[REDACTED)(?:\\\\.|[^"\\]){8,}\\"|"(?!\[REDACTED)(?:\\.|[^"\\]){8,}"|'(?!\[REDACTED)(?:\\.|[^'\\]){8,}'|(?!\[REDACTED|""|''|\\"|null\b|undefined\b|false\b|true\b)[^\s"',;}\\]]{8,})/
  },
  {
    name: "env_secret_assignment",
    pattern:
      /(?:^|[^A-Za-z0-9_])(?:\\"|["'])?(?:[A-Z0-9_]*?(?:API_KEY|SECRET_KEY|SECRET_ACCESS_KEY|PRIVATE_KEY|ACCESS_TOKEN|AUTH_TOKEN|OAUTH_TOKEN|REFRESH_TOKEN|CLIENT_SECRET|SESSION_TOKEN|PASSWORD|PASSWD|MNEMONIC|SEED_PHRASE)|SECRET)(?:\\"|["'])?\s*[=:]\s*(?:\\"(?!\[REDACTED)(?:\\\\.|[^"\\]){8,}\\"|"(?!\[REDACTED)(?:\\.|[^"\\]){8,}"|'(?!\[REDACTED)(?:\\.|[^'\\]){8,}'|(?!\[REDACTED|""|''|\\"|null\b|undefined\b|false\b|true\b|[01]\b)[^\s"',;}\\]]{8,})/
  }
]

const SENSITIVE_JSON_OBJECT_KEY_RE =
  /^(?:CLAUDE_CODE_OAUTH_TOKEN|(?:[A-Z][A-Z0-9_]*_)?(?:API_KEY|SECRET_KEY|SECRET_ACCESS_KEY|PRIVATE_KEY|ACCESS_TOKEN|AUTH_TOKEN|OAUTH_TOKEN|REFRESH_TOKEN|CLIENT_SECRET|SESSION_TOKEN|PASSWORD|PASSWD|MNEMONIC|SEED_PHRASE)|SECRET|apiKey|clientSecret|privateKey|awsSecretAccessKey|awsSessionToken|accessToken|refreshToken|mnemonic|seedPhrase)$/

const isUnredactedSensitiveValue = (val: string): boolean => {
  const trimmed = val.trim()
  if (trimmed.length < 8) return false
  if (trimmed.startsWith("[REDACTED")) return false
  if (
    trimmed === "null" ||
    trimmed === "undefined" ||
    trimmed === "true" ||
    trimmed === "false"
  ) {
    return false
  }
  return true
}

const ENV_ONLY_SECRET_RULES: ReadonlyArray<SecretRule> = SECRET_RULES.filter(
  (r) => r.name === "claude_oauth_env" || r.name === "env_secret_assignment"
)

const scanScalarStringWithRules = (
  text: string,
  rules: ReadonlyArray<SecretRule>
): string | null => {
  if (text.length === 0) return null
  const subLines = text.split(/\r?\n/)
  for (const sub of subLines) {
    if (sub.length === 0) continue
    for (const rule of rules) {
      if (rule.pattern.test(sub)) {
        return rule.name
      }
    }
  }
  return null
}

const scanParsedJsonValueForSecrets = (
  value: unknown,
  depth = 0
): string | null => {
  if (depth > 24 || value === null || value === undefined) return null
  if (typeof value === "string") {
    const directHit = scanScalarStringWithRules(value, SECRET_RULES)
    if (directHit) return directHit
    const trimmed = value.trim()
    if (
      trimmed.length >= 2 &&
      ((trimmed.startsWith("{") && trimmed.endsWith("}")) ||
        (trimmed.startsWith("[") && trimmed.endsWith("]")))
    ) {
      try {
        const nested = JSON.parse(trimmed) as unknown
        return scanParsedJsonValueForSecrets(nested, depth + 1)
      } catch {
        // Plain text string
      }
    }
    return null
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      const hit = scanParsedJsonValueForSecrets(item, depth + 1)
      if (hit) return hit
    }
    return null
  }
  if (typeof value === "object") {
    const rec = value as Record<string, unknown>
    for (const key of Object.keys(rec)) {
      const propVal = rec[key]
      if (typeof propVal === "string" && SENSITIVE_JSON_OBJECT_KEY_RE.test(key)) {
        if (isUnredactedSensitiveValue(propVal)) {
          return key === "CLAUDE_CODE_OAUTH_TOKEN" ? "claude_oauth_env" : "env_secret_assignment"
        }
      }
      const hit = scanParsedJsonValueForSecrets(propVal, depth + 1)
      if (hit) return hit
    }
  }
  return null
}

export const scanAtifForSecrets = (rawText: string): SecretTripwireResult => {
  if (rawText.length === 0) return { ok: true }

  const hasNonStandardWs = /[\r\f\v\u00a0]/.test(rawText)
  const hasJsonEscapes = rawText.includes('\\"') || rawText.includes("\\n")
  const coaxPrepassClean =
    !hasNonStandardWs && !hasJsonEscapes && scanSecretTextWithCoax(rawText).clean
  if (
    coaxPrepassClean &&
    !rawText.includes("=") &&
    !rawText.includes(":") &&
    !rawText.includes("CLAUDE_CODE_OAUTH_TOKEN")
  ) {
    return { ok: true }
  }

  const activeRules = coaxPrepassClean ? ENV_ONLY_SECRET_RULES : SECRET_RULES
  const lines = rawText.split("\n")
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!
    if (line.length === 0) continue
    for (const rule of activeRules) {
      if (rule.pattern.test(line)) {
        return {
          ok: false,
          rule: rule.name,
          line: i + 1,
          reason: `Unredacted credential (${rule.name}) detected on line ${i + 1}. Redact the trace before uploading.`
        }
      }
    }
    const trimmed = line.trim()
    if (
      (trimmed.startsWith("{") && trimmed.endsWith("}")) ||
      (trimmed.startsWith("[") && trimmed.endsWith("]"))
    ) {
      try {
        const parsedLine = JSON.parse(trimmed) as unknown
        const jsonHit = scanParsedJsonValueForSecrets(parsedLine)
        if (jsonHit) {
          return {
            ok: false,
            rule: jsonHit,
            line: i + 1,
            reason: `Unredacted credential (${jsonHit}) detected on line ${i + 1}. Redact the trace before uploading.`
          }
        }
      } catch {
        // Malformed JSON line already scanned via raw regexes above
      }
    }
  }
  return { ok: true }
}

const redactAtifScalarString = (rawText: string): string => {
  if (!rawText || rawText.length === 0) return rawText
  let out = redactProviderSecrets(rawText)
  out = out.replace(
    /(^|[^A-Za-z0-9_-])(?:oa_pat_[A-Za-z0-9._-]{12,}|oa_at_[A-Za-z0-9._-]{16,}|oa_rt_[A-Za-z0-9._-]{16,}|oa_agent_[A-Za-z0-9._-]{12,}|oa_sk_[0-9A-Fa-f]{16,}|oak_[A-Za-z0-9]+\.[A-Za-z0-9_-]{8,}|smct_[A-Za-z0-9_-]{12,})/g,
    "$1[REDACTED_TOKEN]"
  )
  out = out.replace(/(^|[^A-Za-z0-9_])(?:AKIA|ASIA)[0-9A-Z]{16}(?=$|[^A-Za-z0-9_])/g, "$1[REDACTED_AWS_KEY]")
  out = out.replace(/(^|[^A-Za-z0-9_])glpat-[A-Za-z0-9_-]{16,}/g, "$1[REDACTED_GITLAB_TOKEN]")
  out = out.replace(/(^|[^A-Za-z0-9_])nsec1[02-9ac-hj-np-z]{50,}/g, "$1[REDACTED_NOSTR_NSEC]")
  out = out.replace(/(^|[^A-Za-z0-9_])xprv[1-9A-HJ-NP-Za-km-z]{60,}/g, "$1[REDACTED_XPRV]")
  out = out.replace(
    /(CLAUDE_CODE_OAUTH_TOKEN(?:\\"|["'])?\s*[=:]\s*\\")(?!\[REDACTED)(?:\\\\.|[^"\\]){8,}(\\")/g,
    "$1[REDACTED_TOKEN]$2"
  )
  out = out.replace(
    /(CLAUDE_CODE_OAUTH_TOKEN(?:\\"|["'])?\s*[=:]\s*")(?!\[REDACTED)(?:\\.|[^"\\]){8,}(")/g,
    "$1[REDACTED_TOKEN]$2"
  )
  out = out.replace(
    /(CLAUDE_CODE_OAUTH_TOKEN(?:\\"|["'])?\s*[=:]\s*')(?!\[REDACTED)(?:\\.|[^'\\]){8,}(')/g,
    "$1[REDACTED_TOKEN]$2"
  )
  out = out.replace(
    /(CLAUDE_CODE_OAUTH_TOKEN(?:\\"|["'])?\s*[=:]\s*)(?!\[REDACTED|["'\\]|null\b|undefined\b|false\b|true\b)[^\s"',;}\\]]{8,}/g,
    "$1[REDACTED_TOKEN]"
  )
  out = out.replace(
    /(^|[^A-Za-z0-9_])((?:\\"|["'])?(?:[A-Z0-9_]*?(?:API_KEY|SECRET_KEY|SECRET_ACCESS_KEY|PRIVATE_KEY|ACCESS_TOKEN|AUTH_TOKEN|OAUTH_TOKEN|REFRESH_TOKEN|CLIENT_SECRET|SESSION_TOKEN|PASSWORD|PASSWD|MNEMONIC|SEED_PHRASE)|SECRET)(?:\\"|["'])?\s*[=:]\s*\\")(?!\[REDACTED)(?:\\\\.|[^"\\]){8,}(\\")/g,
    "$1$2[REDACTED_SECRET]$3"
  )
  out = out.replace(
    /(^|[^A-Za-z0-9_])((?:\\"|["'])?(?:[A-Z0-9_]*?(?:API_KEY|SECRET_KEY|SECRET_ACCESS_KEY|PRIVATE_KEY|ACCESS_TOKEN|AUTH_TOKEN|OAUTH_TOKEN|REFRESH_TOKEN|CLIENT_SECRET|SESSION_TOKEN|PASSWORD|PASSWD|MNEMONIC|SEED_PHRASE)|SECRET)(?:\\"|["'])?\s*[=:]\s*")(?!\[REDACTED)(?:\\.|[^"\\]){8,}(")/g,
    "$1$2[REDACTED_SECRET]$3"
  )
  out = out.replace(
    /(^|[^A-Za-z0-9_])((?:\\"|["'])?(?:[A-Z0-9_]*?(?:API_KEY|SECRET_KEY|SECRET_ACCESS_KEY|PRIVATE_KEY|ACCESS_TOKEN|AUTH_TOKEN|OAUTH_TOKEN|REFRESH_TOKEN|CLIENT_SECRET|SESSION_TOKEN|PASSWORD|PASSWD|MNEMONIC|SEED_PHRASE)|SECRET)(?:\\"|["'])?\s*[=:]\s*')(?!\[REDACTED)(?:\\.|[^'\\]){8,}(')/g,
    "$1$2[REDACTED_SECRET]$3"
  )
  out = out.replace(
    /(^|[^A-Za-z0-9_])((?:\\"|["'])?(?:[A-Z0-9_]*?(?:API_KEY|SECRET_KEY|SECRET_ACCESS_KEY|PRIVATE_KEY|ACCESS_TOKEN|AUTH_TOKEN|OAUTH_TOKEN|REFRESH_TOKEN|CLIENT_SECRET|SESSION_TOKEN|PASSWORD|PASSWD|MNEMONIC|SEED_PHRASE)|SECRET)(?:\\"|["'])?\s*[=:]\s*)(?!\[REDACTED|["'\\]|null\b|undefined\b|false\b|true\b|[01]\b)[^\s"',;}\\]]{8,}/g,
    "$1$2[REDACTED_SECRET]"
  )
  return out
}

const countScalarRedactions = (beforeText: string, afterText: string): number => {
  if (afterText === beforeText) return 0
  const before = (beforeText.match(/\[REDACTED/g) ?? []).length
  const after = (afterText.match(/\[REDACTED/g) ?? []).length
  return Math.max(1, after - before)
}

const redactParsedJsonValueWithCount = (
  value: unknown,
  depth = 0
): { readonly value: unknown; readonly count: number; readonly changed: boolean } => {
  if (depth > 24 || value === null || value === undefined) {
    return { value, count: 0, changed: false }
  }
  if (typeof value === "string") {
    const trimmed = value.trim()
    if (
      trimmed.length >= 2 &&
      ((trimmed.startsWith("{") && trimmed.endsWith("}")) ||
        (trimmed.startsWith("[") && trimmed.endsWith("]")))
    ) {
      try {
        const parsedNested = JSON.parse(trimmed) as unknown
        const nestedRes = redactParsedJsonValueWithCount(parsedNested, depth + 1)
        if (nestedRes.changed) {
          const pretty = value.includes("\n  ")
          const serialized = pretty
            ? JSON.stringify(nestedRes.value, null, 2)
            : JSON.stringify(nestedRes.value)
          return { value: serialized, count: nestedRes.count, changed: true }
        }
        return { value, count: 0, changed: false }
      } catch {
        // Fall through to scalar string redaction
      }
    }
    const scrubbed = redactAtifScalarString(value)
    const count = countScalarRedactions(value, scrubbed)
    return { value: scrubbed, count, changed: scrubbed !== value }
  }
  if (Array.isArray(value)) {
    let total = 0
    let anyChanged = false
    const nextArr = value.map((item) => {
      const r = redactParsedJsonValueWithCount(item, depth + 1)
      total += r.count
      if (r.changed) anyChanged = true
      return r.value
    })
    return { value: anyChanged ? nextArr : value, count: total, changed: anyChanged }
  }
  if (typeof value === "object") {
    const rec = value as Record<string, unknown>
    let total = 0
    let anyChanged = false
    const nextRec: Record<string, unknown> = {}
    for (const key of Object.keys(rec)) {
      const propVal = rec[key]
      if (
        typeof propVal === "string" &&
        SENSITIVE_JSON_OBJECT_KEY_RE.test(key) &&
        isUnredactedSensitiveValue(propVal)
      ) {
        nextRec[key] = key === "CLAUDE_CODE_OAUTH_TOKEN" ? "[REDACTED_TOKEN]" : "[REDACTED_SECRET]"
        total += 1
        anyChanged = true
        continue
      }
      const r = redactParsedJsonValueWithCount(propVal, depth + 1)
      nextRec[key] = r.value
      total += r.count
      if (r.changed) anyChanged = true
    }
    return { value: anyChanged ? nextRec : value, count: total, changed: anyChanged }
  }
  return { value, count: 0, changed: false }
}

/**
 * Deterministically redacts credentials, provider API keys, OpenAgents tokens,
 * PEM private keys (including truncated/unclosed PEM blocks), Nostr `nsec1` /
 * Bitcoin `xprv` keys, JWTs, Bearer tokens, and sensitive env assignments from
 * ATIF JSONL or plain text so outputs pass `scanAtifForSecrets` while keeping
 * every JSONL record 100% syntactically valid JSON.
 */
export const redactAtifContentWithCount = (
  rawText: string
): { readonly text: string; readonly count: number } => {
  if (!rawText || rawText.length === 0) return { text: rawText, count: 0 }

  // Multi-line JSON document (e.g. archival ATIF v1.x JSON array/object)
  const trimmedAll = rawText.trim()
  if (
    trimmedAll.includes("\n") &&
    ((trimmedAll.startsWith("{") && trimmedAll.endsWith("}")) ||
      (trimmedAll.startsWith("[") && trimmedAll.endsWith("]")))
  ) {
    try {
      const parsedDoc = JSON.parse(trimmedAll) as unknown
      const docRes = redactParsedJsonValueWithCount(parsedDoc)
      if (!docRes.changed) return { text: rawText, count: 0 }
      const trailingNewline = rawText.endsWith("\n") ? "\n" : ""
      const pretty = rawText.includes("\n  ")
      const outJson = pretty
        ? JSON.stringify(docRes.value, null, 2)
        : JSON.stringify(docRes.value)
      return { text: `${outJson}${trailingNewline}`, count: docRes.count }
    } catch {
      // Not a single JSON document; process line-by-line as JSONL or prose below
    }
  }

  const lines = rawText.split("\n")
  let hasAnyJsonLine = false
  let anyLineChanged = false
  let totalCount = 0
  const outLines: Array<string> = []

  for (const line of lines) {
    const trimmed = line.trim()
    if (
      (trimmed.startsWith("{") && trimmed.endsWith("}")) ||
      (trimmed.startsWith("[") && trimmed.endsWith("]"))
    ) {
      try {
        const parsedLine = JSON.parse(trimmed) as unknown
        hasAnyJsonLine = true
        const res = redactParsedJsonValueWithCount(parsedLine)
        if (res.changed) {
          anyLineChanged = true
          totalCount += res.count
          outLines.push(JSON.stringify(res.value))
        } else {
          outLines.push(line)
        }
        continue
      } catch {
        // Fall through to scalar line redaction
      }
    }
    if (hasAnyJsonLine) {
      const scrubbedLine = redactAtifScalarString(line)
      if (scrubbedLine !== line) {
        anyLineChanged = true
        totalCount += countScalarRedactions(line, scrubbedLine)
      }
      outLines.push(scrubbedLine)
    }
  }

  if (hasAnyJsonLine) {
    return anyLineChanged
      ? { text: outLines.join("\n"), count: totalCount }
      : { text: rawText, count: 0 }
  }

  const scrubbed = redactAtifScalarString(rawText)
  return {
    text: scrubbed,
    count: countScalarRedactions(rawText, scrubbed)
  }
}

export const redactAtifContent = (rawText: string): string =>
  redactAtifContentWithCount(rawText).text

// ---- ATIF v2.0 Parsing, Normalization, Validation & Indexing ----

export const normalizeAtifSource = (raw: string | undefined | null): AtifTraceSource => {
  const s = (raw ?? "").trim().toLowerCase()
  if (s === "antigravity" || s === "antigravity-cli" || s === "agy") return "antigravity"
  if (
    s === "claude" ||
    s === "claude-code" ||
    s === "claude_code" ||
    s === "claude-desktop" ||
    s === "claude_desktop" ||
    s === "claude-ai" ||
    s === "claude-export"
  ) {
    return "claude"
  }
  if (s === "codex" || s === "codex-cli") return "codex"
  if (
    s === "openagents" ||
    s === "openagents-desktop" ||
    s === "psionic-code" ||
    s === "psionic-code-subagent" ||
    s === "psionic" ||
    s === "coder" ||
    s === "oa-worker"
  ) {
    return "openagents"
  }
  if (s === "opencode") return "opencode"
  return "custom"
}

export const isAtifVersionSupported = (v: string): boolean =>
  /^ATIF-v2\.\d+$/.test(v) || /^ATIF-v1\.[0-8]$/.test(v)

const asNonEmptyString = (v: unknown): string | undefined => {
  if (typeof v !== "string") return undefined
  const trimmed = v.trim()
  return trimmed.length > 0 ? trimmed : undefined
}

const asFiniteNumber = (v: unknown): number | undefined => {
  if (typeof v === "number" && Number.isFinite(v)) return v
  if (typeof v === "string" && /^-?\d+(?:\.\d+)?$/.test(v.trim())) {
    const n = Number(v.trim())
    return Number.isFinite(n) ? n : undefined
  }
  return undefined
}

const clipText = (s: string, maxChars: number): string => {
  if (s.length <= maxChars) return s
  return `${s.slice(0, Math.max(0, maxChars - 1))}…`
}

const normalizeTags = (tags?: ReadonlyArray<string> | undefined): ReadonlyArray<string> => {
  if (!tags || tags.length === 0) return []
  const out: Array<string> = []
  const seen = new Set<string>()
  for (const raw of tags) {
    const clean = raw.trim().toLowerCase().slice(0, 48)
    if (clean.length === 0 || seen.has(clean)) continue
    seen.add(clean)
    out.push(clean)
    if (out.length >= MAX_ATIF_TAGS) break
  }
  return out
}

const deriveProjectFromCwd = (cwd: string | undefined): string => {
  if (!cwd) return ""
  const clean = cwd.replace(/\/+$/, "")
  const slash = clean.lastIndexOf("/")
  const base = slash >= 0 ? clean.slice(slash + 1) : clean
  if (base === "." || base === "~" || base === "[REDACTED_HOME]" || base === "[REDACTED_LOCAL_PATH]") {
    return ""
  }
  return base.slice(0, 120)
}

const deriveTitleFromSteps = (
  explicitTitle: string | undefined,
  steps: ReadonlyArray<AtifTraceStepSummary>,
  fallbackId: string
): string => {
  if (explicitTitle && explicitTitle.trim().length > 0) {
    return clipText(explicitTitle.trim().replace(/\s+/g, " "), 140)
  }
  for (const step of steps) {
    if (step.source !== "user") continue
    const clean = step.message.replace(/\s+/g, " ").trim()
    if (clean.length === 0) continue
    if (clean.startsWith("/") && clean.length <= 24) continue
    return clipText(clean, 140)
  }
  return clipText(fallbackId || "Archived ATIF Trace", 140)
}

export interface ParsedAtifTrace {
  readonly canonicalAtifJsonl: string
  readonly records: ReadonlyArray<AtifRecord>
  readonly byteLength: number
  readonly artifactSha256: string
  readonly stepsDigest: string
  readonly schemaVersion: string
  readonly trajectoryId: string
  readonly externalSessionId: string
  readonly sourceHarness: AtifTraceSource
  readonly title: string
  readonly project: string
  readonly cwd?: string | undefined
  readonly gitBranch?: string | undefined
  readonly agentName: string
  readonly modelNames: ReadonlyArray<string>
  readonly toolNames: ReadonlyArray<string>
  readonly tags: ReadonlyArray<string>
  readonly state: AtifTraceState
  readonly stepCount: number
  readonly turnCount: number
  readonly toolCallCount: number
  readonly failedToolCallCount: number
  readonly promptTokens: number
  readonly completionTokens: number
  readonly cachedTokens: number
  readonly costUsdMicros: number
  readonly startedAt?: string | undefined
  readonly endedAt?: string | undefined
  readonly searchText: string
  readonly steps: ReadonlyArray<AtifTraceStepSummary>
}

export type ParseAtifResult =
  | { readonly ok: true; readonly parsed: ParsedAtifTrace }
  | {
      readonly ok: false
      readonly status: 400 | 413 | 422
      readonly code: string
      readonly message: string
      readonly rule?: string | undefined
    }

export interface ParseAtifOptions {
  readonly source?: string | undefined
  readonly externalSessionId?: string | undefined
  readonly project?: string | undefined
  readonly title?: string | undefined
  readonly tags?: ReadonlyArray<string> | undefined
  readonly expectedStepsDigest?: string | undefined
  readonly expectedArtifactSha256?: string | undefined
  readonly skipSecretScan?: boolean | undefined
  readonly maxBytes?: number | undefined
}

const extractV2StepSummary = (
  step: AtifStep,
  fallbackStepId: number
):
  | { readonly ok: true; readonly summary: AtifTraceStepSummary; readonly toolErrors: number }
  | { readonly ok: false; readonly message: string } => {
  const rawStepId = asFiniteNumber(step.step_id)
  const stepId = rawStepId !== undefined ? Math.floor(rawStepId) : fallbackStepId
  if (stepId < 1) {
    return { ok: false, message: `ATIF step has invalid step_id (${String(step.step_id)}).` }
  }
  const source = step.source
  if (source !== "system" && source !== "user" && source !== "agent") {
    return { ok: false, message: `ATIF step ${stepId} has invalid source "${String(source)}".` }
  }

  const textParts: Array<string> = []
  const reasoningParts: Array<string> = []
  for (const part of step.content ?? []) {
    if (part.type === "text" || (part.type === undefined && typeof part.text === "string")) {
      if (typeof part.text === "string") textParts.push(part.text)
    } else if (part.type === "reasoning" || part.reasoning !== undefined) {
      if (typeof part.reasoning?.text === "string" && part.reasoning.text.length > 0) {
        reasoningParts.push(part.reasoning.text)
      }
    } else if (part.type === "data" && part.data !== undefined) {
      textParts.push(JSON.stringify(part.data))
    } else if (part.source !== undefined && part.type !== "action") {
      textParts.push(`[${part.type ?? "media"}:${part.source.media_type}]`)
    }
  }
  if (textParts.length === 0 && step.compaction?.summary) {
    textParts.push(step.compaction.summary)
  }

  const message = textParts.join("\n")
  const reasoning = reasoningParts.length > 0 ? reasoningParts.join("\n") : undefined
  const timestamp = asNonEmptyString(step.start_time) ?? asNonEmptyString(step.end_time)
  const modelName = asNonEmptyString(step.model?.name)

  const toolCalls: Array<AtifToolCallSummary> = []
  const observations: Array<AtifObservationSummary> = []
  let toolErrors = 0

  for (const act of step.actions ?? []) {
    const fnName = asNonEmptyString(act.name) ?? "tool"
    const callId = asNonEmptyString(act.action_id) ?? ""
    if (act.type !== "internal") {
      const argsStr = act.arguments === undefined ? "{}" : JSON.stringify(act.arguments)
      toolCalls.push({
        toolCallId: callId,
        functionName: fnName,
        argumentsPreview: clipText(argsStr, 280)
      })
    }
    const isErr = act.errored === true || act.error !== undefined
    if (isErr) toolErrors += 1
    if ((act.output && act.output.length > 0) || isErr) {
      const outStr = (act.output ?? [])
        .map((o) =>
          o.type === "text" || o.text !== undefined
            ? (o.text ?? "")
            : JSON.stringify(o)
        )
        .join("\n")
      observations.push({
        sourceCallId: callId,
        contentPreview: clipText(outStr || act.error?.message || "", MAX_ATIF_OBS_PREVIEW_CHARS),
        isError: isErr
      })
    }
  }

  const m = step.metrics
  const inputTokens = m ? asFiniteNumber(m.input_tokens) : undefined
  const outputTokens = m ? asFiniteNumber(m.output_tokens) : undefined
  const cacheReadTokens = m ? asFiniteNumber(m.cache_read_tokens) : undefined
  const cacheWriteTokens = m ? asFiniteNumber(m.cache_write_tokens) : undefined
  const reasoningTokens = m ? asFiniteNumber(m.reasoning_tokens) : undefined

  if (
    (cacheReadTokens !== undefined || cacheWriteTokens !== undefined) &&
    (inputTokens === undefined ||
      inputTokens < (cacheReadTokens ?? 0) + (cacheWriteTokens ?? 0))
  ) {
    return {
      ok: false,
      message: `ATIF step ${stepId} violates inclusive input_tokens invariant.`
    }
  }
  if (
    reasoningTokens !== undefined &&
    (outputTokens === undefined || outputTokens < reasoningTokens)
  ) {
    return {
      ok: false,
      message: `ATIF step ${stepId} violates inclusive output_tokens invariant.`
    }
  }

  const costUsd = m ? asFiniteNumber(m.cost_usd) : undefined
  const costUsdMicros =
    costUsd !== undefined ? Math.max(0, Math.round(costUsd * 1_000_000)) : undefined

  const summary: AtifTraceStepSummary = {
    stepId,
    source,
    ...(timestamp !== undefined ? { timestamp } : {}),
    ...(modelName !== undefined ? { modelName } : {}),
    message,
    messagePreview: clipText(message, MAX_ATIF_STEP_PREVIEW_CHARS),
    ...(reasoning !== undefined ? { reasoningPreview: clipText(reasoning, 300) } : {}),
    toolCalls,
    observations,
    hasError: toolErrors > 0 || step.stop_reason === "errored" || step.error !== undefined,
    ...(inputTokens !== undefined ? { promptTokens: Math.max(0, Math.floor(inputTokens)) } : {}),
    ...(outputTokens !== undefined
      ? { completionTokens: Math.max(0, Math.floor(outputTokens)) }
      : {}),
    ...(cacheReadTokens !== undefined
      ? { cachedTokens: Math.max(0, Math.floor(cacheReadTokens)) }
      : {}),
    ...(cacheWriteTokens !== undefined
      ? { cacheWriteTokens: Math.max(0, Math.floor(cacheWriteTokens)) }
      : {}),
    ...(reasoningTokens !== undefined
      ? { reasoningTokens: Math.max(0, Math.floor(reasoningTokens)) }
      : {}),
    ...(costUsdMicros !== undefined ? { costUsdMicros } : {})
  }
  return { ok: true, summary, toolErrors }
}

const extractLegacyStepsDigestIfPossible = (rawInput: string): string | undefined => {
  const trimmed = rawInput.trim()
  try {
    if (trimmed.startsWith("{") && !trimmed.includes('\n{"record"')) {
      const doc = JSON.parse(trimmed) as Record<string, unknown>
      if (Array.isArray(doc["steps"])) {
        return computeAtifStepsDigest(doc["steps"])
      }
    }
    const rawSteps: Array<unknown> = []
    for (const line of rawInput.split("\n")) {
      const l = line.trim()
      if (!l) continue
      const obj = JSON.parse(l) as Record<string, unknown>
      if (obj["record"] === "step" && obj["step"] && typeof obj["step"] === "object") {
        rawSteps.push(obj["step"])
      }
    }
    if (rawSteps.length > 0) {
      return computeAtifStepsDigest(rawSteps)
    }
  } catch {
    // Ignore fallback legacy digest check errors
  }
  return undefined
}

export const parseAndValidateAtif = (
  rawInput: string,
  options?: ParseAtifOptions
): ParseAtifResult => {
  const maxBytes = options?.maxBytes ?? MAX_ATIF_TRACE_BYTES
  const inputBytes = utf8ByteLength(rawInput)
  if (inputBytes === 0 || rawInput.trim().length === 0) {
    return { ok: false, status: 400, code: "empty_trace", message: "ATIF trace payload cannot be empty." }
  }
  if (inputBytes > maxBytes) {
    return {
      ok: false,
      status: 413,
      code: "trace_too_large",
      message: `ATIF trace exceeds the ${Math.round(maxBytes / (1024 * 1024))} MiB limit (${inputBytes} bytes).`
    }
  }

  const upgraded = upgradeAnyAtifToV2Jsonl(rawInput)
  if (!upgraded.ok) {
    const isUnsupportedVer = upgraded.message.includes("Unsupported ATIF schema_version")
    const isMalformedJson = upgraded.message.startsWith("Malformed")
    const isUnknownRecord = upgraded.message.startsWith("Unknown ATIF record type")
    return {
      ok: false,
      status: 400,
      code: isUnsupportedVer
        ? "invalid_schema_version"
        : isMalformedJson
          ? "invalid_json"
          : isUnknownRecord
            ? "unknown_record"
            : "invalid_record",
      message: upgraded.message
    }
  }

  const { records, jsonl: canonicalAtifJsonl, detectedKind } = upgraded
  const byteLength = utf8ByteLength(canonicalAtifJsonl)
  if (byteLength > maxBytes) {
    return {
      ok: false,
      status: 413,
      code: "trace_too_large",
      message: `Normalized ATIF v2.0 trace exceeds ${Math.round(maxBytes / (1024 * 1024))} MiB.`
    }
  }

  const firstRec = records[0]
  if (!firstRec || firstRec.type !== "meta") {
    return {
      ok: false,
      status: 400,
      code: "missing_meta",
      message: "ATIF v2.0 document must start with a line-1 'meta' record."
    }
  }
  const declaredVer = asNonEmptyString(firstRec.meta?.schema_version) ?? ""
  if (!/^ATIF-v2\.\d+$/.test(declaredVer)) {
    return {
      ok: false,
      status: 400,
      code: "invalid_schema_version",
      message: `Unsupported ATIF v2 schema_version "${declaredVer}".`
    }
  }

  const trajRecords = records.filter(
    (r): r is AtifTrajectoryRecord => r.type === "trajectory"
  )
  const stepRecords = records.filter((r): r is AtifStepRecord => r.type === "step")

  if (trajRecords.length === 0) {
    return {
      ok: false,
      status: 400,
      code: "missing_trajectory",
      message: "ATIF v2.0 document contains zero 'trajectory' records."
    }
  }
  if (stepRecords.length > MAX_ATIF_STEPS) {
    return {
      ok: false,
      status: 413,
      code: "too_many_steps",
      message: `ATIF trace exceeds maximum step limit (${MAX_ATIF_STEPS}).`
    }
  }

  // Validate record ordering (`trajectory` before its `step` records, contiguous `step_id`s)
  const seenTrajIds = new Set<string>()
  const lastStepIdByTraj = new Map<string, number>()
  const firstStepExpected = new Map<string, number>()

  for (const r of records) {
    if (r.type === "trajectory") {
      if (seenTrajIds.has(r.trajectory_id)) {
        return {
          ok: false,
          status: 400,
          code: "duplicate_trajectory",
          message: `Duplicate trajectory_id "${r.trajectory_id}".`
        }
      }
      seenTrajIds.add(r.trajectory_id)
      firstStepExpected.set(r.trajectory_id, r.trajectory.first_step_id ?? 1)
    } else if (r.type === "step") {
      if (!seenTrajIds.has(r.trajectory_id)) {
        return {
          ok: false,
          status: 400,
          code: "step_before_trajectory",
          message: `Step record for "${r.trajectory_id}" appeared before its trajectory record.`
        }
      }
      const sid = asFiniteNumber(r.step.step_id)
      if (sid === undefined || sid < 1 || Math.floor(sid) !== sid) {
        return {
          ok: false,
          status: 400,
          code: "invalid_step",
          message: `ATIF step in "${r.trajectory_id}" has invalid step_id (${String(r.step.step_id)}).`
        }
      }
      const prevSid = lastStepIdByTraj.get(r.trajectory_id)
      const expectedSid = prevSid !== undefined ? prevSid + 1 : (firstStepExpected.get(r.trajectory_id) ?? 1)
      if (sid !== expectedSid) {
        return {
          ok: false,
          status: 400,
          code: "non_contiguous_step_id",
          message: `Expected step_id ${expectedSid} in "${r.trajectory_id}", got ${sid}.`
        }
      }
      lastStepIdByTraj.set(r.trajectory_id, sid)
    }
  }

  const rootTraj =
    trajRecords.find((t) => !t.trajectory.parent_trajectory_id) ?? trajRecords[0]!
  const rootId = rootTraj.trajectory_id
  const sessionId = rootTraj.session_id ?? ""
  const agentName = asNonEmptyString(rootTraj.trajectory.agent?.name) ?? "unknown"
  const env0 = rootTraj.trajectory.environments?.[0]
  const cwd = asNonEmptyString(env0?.cwd)
  const gitBranch = asNonEmptyString(env0?.vcs?.branch)

  const oaTraceExt = rootTraj.trajectory.extensions?.[ATIF_EXT_OPENAGENTS_TRACE]
  const headerSourceHarness = asNonEmptyString(oaTraceExt?.["source_harness"])

  const modelSet = new Set<string>()
  const toolSet = new Set<string>()
  for (const tr of trajRecords) {
    const mName = asNonEmptyString(tr.trajectory.agent?.model?.name)
    if (mName) modelSet.add(mName)
  }

  const rootStepSummaries: Array<AtifTraceStepSummary> = []
  let turnCount = 0
  let toolCallCount = 0
  let failedToolCallCount = 0
  let promptTokens = 0
  let completionTokens = 0
  let cachedTokens = 0
  let costUsdMicros = 0
  let startedAt = asNonEmptyString(rootTraj.trajectory.start_time)
  let endedAt = asNonEmptyString(rootTraj.trajectory.end_time)

  for (let i = 0; i < stepRecords.length; i += 1) {
    const sr = stepRecords[i]!
    const res = extractV2StepSummary(sr.step, i + 1)
    if (!res.ok) {
      return { ok: false, status: 400, code: "invalid_step", message: res.message }
    }
    const s = res.summary
    const isRoot = sr.trajectory_id === rootId
    const isNative = !sr.step.original_trajectory_id

    if (isRoot) {
      rootStepSummaries.push(s)
      if (s.source === "user") turnCount += 1
    }
    if (s.modelName) modelSet.add(s.modelName)
    if (!startedAt && s.timestamp) startedAt = s.timestamp
    if (s.timestamp && (!endedAt || s.timestamp > endedAt)) endedAt = s.timestamp

    if (isNative) {
      if (isRoot) {
        for (const tc of s.toolCalls) {
          toolCallCount += 1
          toolSet.add(tc.functionName)
        }
        failedToolCallCount += res.toolErrors
      } else {
        for (const tc of s.toolCalls) {
          toolSet.add(tc.functionName)
        }
      }
      if (s.promptTokens !== undefined) promptTokens += s.promptTokens
      if (s.completionTokens !== undefined) completionTokens += s.completionTokens
      if (s.cachedTokens !== undefined) cachedTokens += s.cachedTokens
      if (s.costUsdMicros !== undefined) costUsdMicros += s.costUsdMicros
    }
  }

  // Honor explicit `Trajectory.final_metrics` when individual steps omitted `metrics`
  const rootFm = rootTraj.trajectory.final_metrics
  if (promptTokens === 0 && rootFm?.total_input_tokens !== undefined) {
    promptTokens = Math.max(0, Math.floor(rootFm.total_input_tokens))
  }
  if (completionTokens === 0 && rootFm?.total_output_tokens !== undefined) {
    completionTokens = Math.max(0, Math.floor(rootFm.total_output_tokens))
  }
  if (cachedTokens === 0 && rootFm?.total_cache_read_tokens !== undefined) {
    cachedTokens = Math.max(0, Math.floor(rootFm.total_cache_read_tokens))
  }
  if (costUsdMicros === 0 && rootFm?.total_cost_usd !== undefined) {
    costUsdMicros = Math.max(0, Math.round(rootFm.total_cost_usd * 1_000_000))
  }

  // Fail-closed server-side secret tripwire
  if (options?.skipSecretScan !== true) {
    const scan = scanAtifForSecrets(canonicalAtifJsonl)
    if (!scan.ok) {
      return {
        ok: false,
        status: 422,
        code: "secret_detected",
        rule: scan.rule,
        message: scan.reason
      }
    }
  }

  const artifactSha256 = computeSha256Hex(canonicalAtifJsonl)
  const rawNormalizedInput = rawInput.endsWith("\n") ? rawInput : `${rawInput}\n`
  const rawInputSha256 = computeSha256Hex(rawNormalizedInput)

  const digestPayload =
    trajRecords.length === 1
      ? stepRecords.map((sr) => sr.step)
      : stepRecords.map((sr) => ({ trajectory_id: sr.trajectory_id, step: sr.step }))
  const stepsDigest = computeAtifStepsDigest(digestPayload)

  if (options?.expectedArtifactSha256) {
    const wantSha = options.expectedArtifactSha256.trim().toLowerCase()
    if (wantSha !== artifactSha256 && wantSha !== rawInputSha256) {
      return {
        ok: false,
        status: 400,
        code: "artifact_digest_mismatch",
        message: "Uploaded ATIF payload SHA-256 does not match expected digest."
      }
    }
  }

  if (options?.expectedStepsDigest) {
    const wantSteps = options.expectedStepsDigest.trim().toLowerCase()
    const legacyStepsDigest =
      detectedKind === "oa_v1_jsonl" || detectedKind === "v1_json"
        ? extractLegacyStepsDigestIfPossible(rawInput)
        : undefined
    if (wantSteps !== stepsDigest && wantSteps !== legacyStepsDigest) {
      return {
        ok: false,
        status: 400,
        code: "steps_digest_mismatch",
        message: "Computed ATIF steps_digest does not match expected steps_digest."
      }
    }
  }

  const status = rootTraj.trajectory.status ?? "completed"
  const state: AtifTraceState =
    status === "cancelled" || status === "failed" || status === "running"
      ? "interrupted"
      : "ended"

  const sourceHarness = normalizeAtifSource(
    options?.source ?? headerSourceHarness ?? (agentName !== "unknown" ? agentName : undefined)
  )
  const resolvedTrajectoryId =
    rootId || options?.externalSessionId?.trim() || `atif_${artifactSha256.slice(0, 16)}`
  const resolvedExternalId = (
    options?.externalSessionId?.trim() ||
    sessionId ||
    resolvedTrajectoryId
  ).slice(0, 256)
  const project = (
    options?.project?.trim() ||
    deriveProjectFromCwd(cwd) ||
    sourceHarness
  ).slice(0, 120)
  const title = deriveTitleFromSteps(
    options?.title ?? rootTraj.trajectory.title,
    rootStepSummaries,
    resolvedExternalId
  )
  const modelNames = Array.from(modelSet).sort().slice(0, 32)
  const toolNames = Array.from(toolSet).sort().slice(0, 64)
  const tags = normalizeTags(options?.tags ?? rootTraj.trajectory.tags)

  const searchParts: Array<string> = [
    title,
    project,
    sourceHarness,
    resolvedExternalId,
    agentName,
    ...modelNames,
    ...toolNames,
    ...tags
  ]
  let searchChars = searchParts.join(" ").length
  for (const step of rootStepSummaries) {
    if (searchChars >= MAX_ATIF_SEARCH_TEXT_CHARS) break
    const piece = step.messagePreview.replace(/\s+/g, " ").trim()
    if (piece.length > 0) {
      searchParts.push(piece)
      searchChars += piece.length + 1
    }
    for (const obs of step.observations) {
      if (obs.isError && searchChars < MAX_ATIF_SEARCH_TEXT_CHARS) {
        const errPiece = obs.contentPreview.replace(/\s+/g, " ").trim().slice(0, 200)
        if (errPiece.length > 0) {
          searchParts.push(errPiece)
          searchChars += errPiece.length + 1
        }
      }
    }
  }
  const searchText = searchParts.join("\n").slice(0, MAX_ATIF_SEARCH_TEXT_CHARS)

  return {
    ok: true,
    parsed: {
      canonicalAtifJsonl,
      records,
      byteLength,
      artifactSha256,
      stepsDigest,
      schemaVersion: ATIF_V2_SCHEMA_VERSION,
      trajectoryId: resolvedTrajectoryId,
      externalSessionId: resolvedExternalId,
      sourceHarness,
      title,
      project,
      ...(cwd !== undefined ? { cwd } : {}),
      ...(gitBranch !== undefined ? { gitBranch } : {}),
      agentName,
      modelNames,
      toolNames,
      tags,
      state,
      stepCount: rootStepSummaries.length,
      turnCount,
      toolCallCount,
      failedToolCallCount,
      promptTokens,
      completionTokens,
      cachedTokens,
      costUsdMicros,
      ...(startedAt !== undefined ? { startedAt } : {}),
      ...(endedAt !== undefined ? { endedAt } : {}),
      searchText,
      steps: rootStepSummaries
    }
  }
}

// ---- Mining: Step Filtering, Search Ranking & Stats Aggregation ----

export interface AtifStepSliceOptions {
  readonly offset?: number | undefined
  readonly limit?: number | undefined
  readonly source?: "system" | "user" | "agent" | undefined
  readonly tool?: string | undefined
  readonly errorsOnly?: boolean | undefined
  readonly query?: string | undefined
}

export const sliceAtifSteps = (
  steps: ReadonlyArray<AtifTraceStepSummary>,
  opts?: AtifStepSliceOptions
): {
  readonly totalSteps: number
  readonly matchedSteps: number
  readonly offset: number
  readonly limit: number
  readonly steps: ReadonlyArray<AtifTraceStepSummary>
} => {
  const q = (opts?.query ?? "").trim().toLowerCase()
  const toolFilter = (opts?.tool ?? "").trim().toLowerCase()
  const filtered = steps.filter((s) => {
    if (opts?.source && s.source !== opts.source) return false
    if (opts?.errorsOnly && !s.hasError) return false
    if (
      toolFilter.length > 0 &&
      !s.toolCalls.some((tc) => tc.functionName.toLowerCase().includes(toolFilter))
    ) {
      return false
    }
    if (q.length > 0) {
      const hay = [
        s.message,
        s.reasoningPreview ?? "",
        ...s.toolCalls.map((tc) => `${tc.functionName} ${tc.argumentsPreview}`),
        ...s.observations.map((o) => o.contentPreview)
      ]
        .join("\n")
        .toLowerCase()
      if (!hay.includes(q)) return false
    }
    return true
  })
  const offset = Math.max(0, Math.floor(opts?.offset ?? 0))
  const limit = Math.min(200, Math.max(1, Math.floor(opts?.limit ?? 50)))
  return {
    totalSteps: steps.length,
    matchedSteps: filtered.length,
    offset,
    limit,
    steps: filtered.slice(offset, offset + limit)
  }
}

const buildSnippetAround = (text: string, term: string, maxLen = 220): string => {
  const flat = text.replace(/\s+/g, " ").trim()
  if (flat.length <= maxLen) return flat
  const idx = flat.toLowerCase().indexOf(term)
  if (idx < 0) return clipText(flat, maxLen)
  const start = Math.max(0, idx - Math.floor(maxLen / 3))
  const end = Math.min(flat.length, start + maxLen)
  const prefix = start > 0 ? "…" : ""
  const suffix = end < flat.length ? "…" : ""
  return `${prefix}${flat.slice(start, end)}${suffix}`
}

export const scoreAndExtractTraceMatches = (
  trace: AtifTraceSummary,
  steps: ReadonlyArray<AtifTraceStepSummary>,
  rawQuery: string,
  opts?: { readonly maxMatches?: number | undefined; readonly errorsOnly?: boolean | undefined }
): AtifTraceSearchHit | null => {
  const q = rawQuery.trim().toLowerCase()
  const tokens = q.split(/\s+/).filter((t) => t.length > 0)
  if (tokens.length === 0) return null

  let score = 0
  const metaHay = `${trace.title} ${trace.project} ${trace.sourceHarness} ${trace.modelNames.join(" ")} ${trace.toolNames.join(" ")} ${trace.tags.join(" ")}`.toLowerCase()
  if (metaHay.includes(q)) score += 20
  for (const tok of tokens) {
    if (trace.title.toLowerCase().includes(tok)) score += 10
    if (trace.project.toLowerCase().includes(tok)) score += 6
    if (trace.toolNames.some((t) => t.toLowerCase().includes(tok))) score += 5
    if (trace.modelNames.some((m) => m.toLowerCase().includes(tok))) score += 4
    if (trace.tags.some((t) => t.toLowerCase().includes(tok))) score += 5
  }

  const maxMatches = Math.min(20, Math.max(1, opts?.maxMatches ?? 5))
  const matches: Array<AtifTraceSearchMatch> = []
  for (const step of steps) {
    if (opts?.errorsOnly && !step.hasError) continue
    const stepText = [
      step.message,
      step.reasoningPreview ?? "",
      ...step.toolCalls.map((tc) => `${tc.functionName}(${tc.argumentsPreview})`),
      ...step.observations.map((o) => o.contentPreview)
    ].join("\n")
    const lower = stepText.toLowerCase()
    let matchedTokens = 0
    for (const tok of tokens) {
      if (lower.includes(tok)) matchedTokens += 1
    }
    if (matchedTokens === 0) continue
    const exactPhrase = lower.includes(q)
    score += matchedTokens * 3 + (exactPhrase ? 8 : 0) + (step.hasError ? 2 : 0)
    if (matches.length < maxMatches) {
      matches.push({
        stepId: step.stepId,
        source: step.source,
        ...(step.timestamp !== undefined ? { timestamp: step.timestamp } : {}),
        toolNames: step.toolCalls.map((tc) => tc.functionName),
        hasError: step.hasError,
        snippet: buildSnippetAround(stepText, exactPhrase ? q : tokens[0]!)
      })
    }
  }

  if (score === 0) return null
  return { trace, score, matches }
}

export const aggregateAtifTraceStats = (
  traces: ReadonlyArray<AtifTraceSummary>,
  stepLists?: ReadonlyArray<ReadonlyArray<AtifTraceStepSummary>>
): AtifTraceStats => {
  let totalSteps = 0
  let totalTurns = 0
  let totalToolCalls = 0
  let totalFailedToolCalls = 0
  let totalBytes = 0
  let totalPromptTokens = 0
  let totalCompletionTokens = 0
  let totalCachedTokens = 0
  let totalCostUsdMicros = 0
  let oldestUploadedMs: number | undefined
  let newestUploadedMs: number | undefined

  const sourceCounts = new Map<string, number>()
  const modelCounts = new Map<string, number>()
  const projectCounts = new Map<string, number>()
  const toolStats = new Map<string, { calls: number; errors: number }>()

  for (const t of traces) {
    totalSteps += t.stepCount
    totalTurns += t.turnCount
    totalToolCalls += t.toolCallCount
    totalFailedToolCalls += t.failedToolCallCount
    totalBytes += t.byteLength
    totalPromptTokens += t.promptTokens
    totalCompletionTokens += t.completionTokens
    totalCachedTokens += t.cachedTokens
    totalCostUsdMicros += t.costUsdMicros
    if (oldestUploadedMs === undefined || t.uploadedMs < oldestUploadedMs) {
      oldestUploadedMs = t.uploadedMs
    }
    if (newestUploadedMs === undefined || t.uploadedMs > newestUploadedMs) {
      newestUploadedMs = t.uploadedMs
    }
    sourceCounts.set(t.sourceHarness, (sourceCounts.get(t.sourceHarness) ?? 0) + 1)
    if (t.project.length > 0) {
      projectCounts.set(t.project, (projectCounts.get(t.project) ?? 0) + 1)
    }
    for (const m of t.modelNames) {
      modelCounts.set(m, (modelCounts.get(m) ?? 0) + 1)
    }
    if (!stepLists) {
      for (const tool of t.toolNames) {
        const cur = toolStats.get(tool) ?? { calls: 0, errors: 0 }
        cur.calls += 1
        toolStats.set(tool, cur)
      }
    }
  }

  if (stepLists) {
    for (const steps of stepLists) {
      const callIdToTool = new Map<string, string>()
      for (const step of steps) {
        for (const tc of step.toolCalls) {
          if (tc.toolCallId) callIdToTool.set(tc.toolCallId, tc.functionName)
          const cur = toolStats.get(tc.functionName) ?? { calls: 0, errors: 0 }
          cur.calls += 1
          toolStats.set(tc.functionName, cur)
        }
        for (const obs of step.observations) {
          if (!obs.isError) continue
          const fn = (obs.sourceCallId && callIdToTool.get(obs.sourceCallId)) || "unknown"
          const cur = toolStats.get(fn) ?? { calls: 0, errors: 0 }
          cur.errors += 1
          toolStats.set(fn, cur)
        }
      }
    }
  }

  const sortCounts = (m: Map<string, number>, limit: number) =>
    Array.from(m.entries())
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
      .slice(0, limit)

  return {
    totalTraces: traces.length,
    totalSteps,
    totalTurns,
    totalToolCalls,
    totalFailedToolCalls,
    totalBytes,
    totalPromptTokens,
    totalCompletionTokens,
    totalCachedTokens,
    totalCostUsdMicros,
    bySource: sortCounts(sourceCounts, 16),
    topModels: sortCounts(modelCounts, 24),
    topProjects: sortCounts(projectCounts, 24),
    topTools: Array.from(toolStats.entries())
      .map(([tool, st]) => ({ tool, calls: st.calls, errors: st.errors }))
      .sort((a, b) => b.calls - a.calls || a.tool.localeCompare(b.tool))
      .slice(0, 32),
    ...(oldestUploadedMs !== undefined ? { oldestUploadedMs } : {}),
    ...(newestUploadedMs !== undefined ? { newestUploadedMs } : {})
  }
}
