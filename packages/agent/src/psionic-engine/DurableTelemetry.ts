/**
 * Durable OpenTelemetry W3C Trace/Span ID derivation + pre-export tool-definition
 * secret redaction (`#14926` / `VAI-06`).
 *
 * Ensures suspended, resumed, or crash-recovered multi-turn/multi-worker executions
 * deterministically reconstruct identical W3C `traceId` (`32` hex) and `spanId` (`16` hex)
 * trees from `(sessionId, turnId, ...segments)`, and strips auth headers, API keys, and
 * `networkPolicy.domainSecrets` before tool descriptors reach OTel spans or ATIF exports.
 *
 * Pure local core — zero cloud URLs or external telemetry SDK dependencies.
 */
import crypto from "node:crypto"
import {
  type RegisteredSecretsInput,
  type ScrubTextOptions,
  scrubSplitEgressText
} from "../sandbox/secretScrubber.ts"

const ALL_ZERO_TRACE_ID = "0".repeat(32)
const ALL_ZERO_SPAN_ID = "0".repeat(16)

/**
 * Closed 34-field OpenTelemetry & structured log allowlist shared 1:1 with
 * `@openagentsinc/server-core/server` (and re-exported by `@openagentsinc/coalesce/server`),
 * `laravel/rust-framework`, and `laravel/go-framework`.
 */
export const DURABLE_TELEMETRY_EXPORTED_FIELDS = [
  "action",
  "asset",
  "attachments",
  "attempt",
  "batch",
  "callback",
  "channel",
  "channels",
  "dialect",
  "duration_ms",
  "error",
  "event",
  "exit_code",
  "id",
  "job",
  "key",
  "location",
  "mailable",
  "mailer",
  "method",
  "path",
  "program",
  "queue",
  "reason",
  "route",
  "sender",
  "socket",
  "socket_id",
  "spans",
  "sql",
  "stack",
  "status",
  "step",
  "store"
] as const

export type DurableTelemetryField = (typeof DURABLE_TELEMETRY_EXPORTED_FIELDS)[number]

export type DurableTelemetryScalar = string | number | boolean

const EXPORTED_FIELD_SET: ReadonlySet<string> = new Set<string>(DURABLE_TELEMETRY_EXPORTED_FIELDS)

export function isAllowedDurableTelemetryField(key: string): key is DurableTelemetryField {
  return EXPORTED_FIELD_SET.has(key)
}

function ensureNonZeroHex(hex: string, allZero: string): string {
  if (hex === allZero) {
    return `${hex.slice(0, -1)}1`
  }
  return hex
}

/**
 * Derive a deterministic W3C 16-byte (`32` lowercase hex) `traceId` from `(sessionId, turnId?)`.
 * Guaranteed non-zero per W3C Trace-Context specification.
 */
export function deriveDurableTraceId(sessionId: string, turnId?: string): string {
  const seed = `openagents.trace.v1:${sessionId}:${turnId ?? ""}`
  const digest = crypto.createHash("sha256").update(seed).digest("hex").slice(0, 32)
  return ensureNonZeroHex(digest, ALL_ZERO_TRACE_ID)
}

/**
 * Derive a deterministic W3C 8-byte (`16` lowercase hex) `spanId` from
 * `(sessionId, turnId, ...segments)` (e.g. `("sess_1", "turn_1", "round", 2, "tool", "call_9")`).
 * Guaranteed non-zero per W3C Trace-Context specification.
 */
export function deriveDurableSpanId(
  sessionId: string,
  turnId: string,
  ...segments: ReadonlyArray<string | number>
): string {
  const suffix = segments.map((s) => String(s)).join(":")
  const seed = `openagents.span.v1:${sessionId}:${turnId}${suffix.length > 0 ? `:${suffix}` : ""}`
  const digest = crypto.createHash("sha256").update(seed).digest("hex").slice(0, 16)
  return ensureNonZeroHex(digest, ALL_ZERO_SPAN_ID)
}

const SENSITIVE_FIELD_NAMES = new Set([
  "authorization",
  "proxyauthorization",
  "proxy_authorization",
  "apikey",
  "api_key",
  "x_api_key",
  "secret",
  "secretkey",
  "secret_key",
  "clientsecret",
  "client_secret",
  "accesstoken",
  "access_token",
  "refreshtoken",
  "refresh_token",
  "bearertoken",
  "bearer_token",
  "password",
  "cookie",
  "set_cookie",
  "webhooksecret",
  "webhook_secret",
  "signingsecret",
  "signing_secret",
  "email",
  "phone",
  "phonenumber",
  "phone_number",
  "subject",
  "prompt",
  "sql_bindings",
  "bindings",
  "redis_arg",
  "response_body",
  "raw_body",
  "rawbody",
  "cached_value"
])

const EMAIL_PII_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g
const PHONE_PII_RE = /(?:\+|00)[1-9][0-9 ()-]{6,20}[0-9]/g
const BEARER_INLINE_RE = /\bBearer\s+[^\s"',;)}\]]+/gi
const EXTENDED_TOKEN_PREFIX_RE =
  /\b(?:pat|oat|pss1|whsec|ghp|gho|ghu|ghs|ghr|github_pat|oa_live|oa_staging|sk)[._-][A-Za-z0-9._~+/=-]{6,}/g
const BASE64_KEY_INLINE_RE = /\bbase64:[A-Za-z0-9+/=_-]{8,}/g
const USERINFO_URL_INLINE_RE = /([a-z][a-z0-9+.-]*:\/\/)[^/\s@]+@/gi
const QUERY_SECRET_PARAM_RE =
  /(?:[?&]|^)(?:sig|signature|token|secret|password|key|code|X-Amz-Signature|X-Amz-Credential|X-Amz-Security-Token)=[^&#\s"',)]*/gi
const UPSTREAM_ERROR_BODY_RE =
  /\b(Upstream(?:\s+HTTP)?\s+\d{3}|HTTP\s+\d{3}|status[=:\s]+\d{3})\s*[:\-–]\s*[\s\S]*$/i

/**
 * Scrubs credentials, bearer/provider tokens (`pat_`, `pss1.`, `oa_live_`, `ghp_`, `sk-`, `whsec_`),
 * planted email/phone PII, URL query secrets, and echoed upstream HTTP error bodies.
 */
export function scrubDurableTelemetryText(raw: string, options?: ScrubTextOptions): string {
  if (raw.length === 0) return ""
  const upstreamMatch = UPSTREAM_ERROR_BODY_RE.exec(raw)
  if (upstreamMatch !== null && upstreamMatch[1] !== undefined) {
    return `${upstreamMatch[1]}: [REDACTED_UPSTREAM_BODY]`
  }
  let text = scrubSplitEgressText(raw, options).text
  text = text.replace(USERINFO_URL_INLINE_RE, "$1[REDACTED]@")
  text = text.replace(BEARER_INLINE_RE, "Bearer [REDACTED]")
  text = text.replace(EXTENDED_TOKEN_PREFIX_RE, "[REDACTED]")
  text = text.replace(BASE64_KEY_INLINE_RE, "base64:[REDACTED]")
  text = text.replace(QUERY_SECRET_PARAM_RE, "[REDACTED_QUERY]")
  text = text.replace(EMAIL_PII_RE, "[REDACTED_EMAIL]")
  text = text.replace(PHONE_PII_RE, "[REDACTED_PHONE]")
  return text
}

export function scrubDurableTelemetryPath(raw: string, options?: ScrubTextOptions): string {
  const trimmed = raw.trim()
  if (trimmed.length === 0) return "/"
  const withoutUserinfo = trimmed.replace(USERINFO_URL_INLINE_RE, "$1")
  const qIdx = withoutUserinfo.indexOf("?")
  const hIdx = withoutUserinfo.indexOf("#")
  let cut = withoutUserinfo.length
  if (qIdx >= 0 && qIdx < cut) cut = qIdx
  if (hIdx >= 0 && hIdx < cut) cut = hIdx
  const clean = withoutUserinfo.slice(0, cut)
  return scrubDurableTelemetryText(clean.length > 0 ? clean : "/", options)
}

export function scrubDurableTelemetrySql(raw: string, options?: ScrubTextOptions): string {
  let sql = raw.trim()
  if (sql.length === 0) return ""
  sql = sql.replace(/\/\*[\s\S]*?\*\//g, " ")
  sql = sql.replace(/--[^\r\n]*/g, " ")
  sql = sql.replace(/'(?:''|\\'|[^'])*'/g, "?")
  sql = sql.replace(/\$([A-Za-z0-9_]*)\$[\s\S]*?\$\1\$/g, "?")
  sql = sql.replace(
    /\bCAST\s*\(\s*([^)]+?)\s+AS\s+([A-Za-z0-9_ ()]+)\)/gi,
    (_full, expr: string, targetType: string) => {
      const trimmedExpr = expr.trim()
      if (/^\$[0-9]+$/.test(trimmedExpr) || trimmedExpr === "?") {
        return `CAST(${trimmedExpr} AS ${targetType.trim()})`
      }
      if (/^[A-Za-z_][A-Za-z0-9_.]*$/.test(trimmedExpr)) {
        return `CAST(${trimmedExpr} AS ${targetType.trim()})`
      }
      return `CAST(? AS ${targetType.trim()})`
    }
  )
  sql = sql.replace(/([=<>!]+|\bLIMIT|\bOFFSET|\(|,)\s*-?\d+(?:\.\d+)?\b/gi, "$1 ?")
  sql = scrubDurableTelemetryText(sql, options)
  return sql.replace(/\s+/g, " ").trim()
}

function scrubDurableTelemetryKey(raw: string, options?: ScrubTextOptions): string {
  const trimmed = raw.trim()
  if (trimmed.length === 0) return "[REDACTED]"
  const segments = trimmed.split(":")
  if (segments.length <= 1) {
    const scrubbed = scrubDurableTelemetryText(trimmed, options)
    return scrubbed.length > 48 ? "[REDACTED]" : scrubbed
  }
  const safePrefix: Array<string> = []
  const maxPrefix = Math.min(2, segments.length - 1)
  for (let i = 0; i < maxPrefix; i += 1) {
    const seg = segments[i] ?? ""
    if (/^[a-z0-9_.-]{1,32}$/i.test(seg) && !seg.includes("@")) {
      safePrefix.push(seg)
    } else {
      break
    }
  }
  return safePrefix.length > 0 ? `${safePrefix.join(":")}:[REDACTED]` : "[REDACTED]"
}

function scrubDurableTelemetryStack(raw: string, options?: ScrubTextOptions): string {
  if (raw.trim().length === 0) return ""
  const lines = raw.split(/\r?\n/)
  const out: Array<string> = []
  for (let i = 0; i < lines.length; i += 1) {
    const line = (lines[i] ?? "").trim()
    if (line.length === 0) continue
    if (i === 0 && !line.startsWith("at ")) {
      const colonIdx = line.indexOf(":")
      const errName = colonIdx > 0 ? line.slice(0, colonIdx).trim() : line
      out.push(/^[A-Za-z0-9_$.]{1,80}$/.test(errName) ? errName : "Error")
      continue
    }
    if (line.startsWith("at ")) {
      out.push(
        scrubDurableTelemetryText(line, options).replace(/(https?:\/\/[^\s?#]+)\?[^\s#]*/gi, "$1")
      )
    }
  }
  return out.join("\n")
}

export interface DurableProviderHttpErrorInput {
  readonly status: number
  readonly provider?: string | undefined
  readonly method?: string | undefined
  readonly url?: string | undefined
  readonly rawBody?: string | undefined
  readonly headers?: Headers | Readonly<Record<string, string | undefined>> | undefined
}

/**
 * Scrubs upstream HTTP provider errors (including `422` `echoingProvider` JSON bodies and headers
 * that echo prompts, bearer tokens, webhook secrets, or user email/phone PII).
 */
export function scrubDurableProviderErrorSummary(
  input: DurableProviderHttpErrorInput | string,
  options?: ScrubTextOptions
): string {
  if (typeof input === "string") {
    const scrubbed = scrubDurableTelemetryText(input, options)
    return scrubbed.replace(/\{[\s\S]*\}/g, "[REDACTED_JSON]")
  }
  const status = Number.isInteger(input.status) ? input.status : 502
  const provider =
    typeof input.provider === "string" && /^[A-Za-z0-9_.-]{1,64}$/.test(input.provider)
      ? input.provider
      : "upstream"
  const pathPart =
    typeof input.url === "string" && input.url.length > 0
      ? ` path=${scrubDurableTelemetryPath(input.url, options)}`
      : ""
  return `ProviderHttpError status=${status} provider=${provider}${pathPart}`
}

function scrubDurableErrorFieldValue(rawValue: unknown, options?: ScrubTextOptions): string {
  if (rawValue instanceof Error) {
    const safeName = /^[A-Za-z0-9_$.]{1,80}$/.test(rawValue.name) ? rawValue.name : "Error"
    const codeProp = "code" in rawValue ? rawValue.code : undefined
    if (typeof codeProp === "string" && /^[A-Za-z0-9_.-]{1,64}$/.test(codeProp)) {
      return `${safeName}:${codeProp}`
    }
    return safeName
  }
  if (typeof rawValue === "string") {
    if (/^[A-Za-z0-9_:.-]{1,64}$/.test(rawValue)) {
      const scrubbedCode = scrubDurableTelemetryText(rawValue, options)
      if (scrubbedCode === rawValue) return rawValue
    }
    const scrubbed = scrubDurableProviderErrorSummary(rawValue, options)
    if (scrubbed === rawValue && /\s/.test(rawValue)) {
      return "ApplicationError"
    }
    return scrubbed
  }
  return "UnknownError"
}

export interface RedactSpanAttributesOptions {
  /** Keep strictly keys in `DURABLE_TELEMETRY_EXPORTED_FIELDS` (default: `true`). */
  readonly strictAllowlist?: boolean | undefined
  /** Optional registered secrets to scrub across string values alongside built-in PII/token rules. */
  readonly secrets?: RegisteredSecretsInput | undefined
}

/**
 * Sanitizes OpenTelemetry / ATIF span or structured-log attributes through the closed 34-field
 * allowlist and deterministic PII/secret/SQL/URL/422-provider scrubbers.
 */
export function redactSpanAttributesForTelemetry(
  attributes: Readonly<Record<string, unknown>>,
  options?: RedactSpanAttributesOptions
): Record<string, DurableTelemetryScalar> {
  const strictAllowlist = options?.strictAllowlist !== false
  const textOpts: ScrubTextOptions | undefined =
    options?.secrets !== undefined ? { secrets: options.secrets } : undefined
  const out: Record<string, DurableTelemetryScalar> = {}

  for (const [key, rawValue] of Object.entries(attributes)) {
    if (rawValue === null || rawValue === undefined) continue
    const norm = normalizeKeyForSecretCheck(key)
    if (strictAllowlist) {
      if (!isAllowedDurableTelemetryField(key)) continue
    } else if (
      SENSITIVE_FIELD_NAMES.has(norm) ||
      norm === "headers" ||
      norm === "body" ||
      norm === "domainsecrets" ||
      norm === "domain_secrets"
    ) {
      continue
    }

    if (key === "sql") {
      if (typeof rawValue === "string") {
        out[key] = scrubDurableTelemetrySql(rawValue, textOpts)
      }
      continue
    }
    if (key === "path" || key === "location" || key === "route" || key === "asset") {
      if (typeof rawValue === "string") {
        out[key] = scrubDurableTelemetryPath(rawValue, textOpts)
      }
      continue
    }
    if (key === "key") {
      if (typeof rawValue === "string") {
        out[key] = scrubDurableTelemetryKey(rawValue, textOpts)
      }
      continue
    }
    if (key === "error" || key === "reason") {
      out[key] = scrubDurableErrorFieldValue(rawValue, textOpts)
      continue
    }
    if (key === "stack") {
      if (rawValue instanceof Error) {
        out[key] = scrubDurableTelemetryStack(rawValue.stack ?? rawValue.name, textOpts)
      } else if (typeof rawValue === "string") {
        out[key] = scrubDurableTelemetryStack(rawValue, textOpts)
      }
      continue
    }
    if (key === "attachments") {
      if (typeof rawValue === "number" && Number.isFinite(rawValue)) {
        out[key] = Math.max(0, Math.trunc(rawValue))
      } else if (Array.isArray(rawValue)) {
        out[key] = rawValue.length
      }
      continue
    }
    if (key === "channels" || key === "spans") {
      if (typeof rawValue === "number" && Number.isFinite(rawValue)) {
        out[key] = Math.max(0, Math.trunc(rawValue))
      } else if (Array.isArray(rawValue)) {
        const safeItems = rawValue.filter(
          (item): item is string =>
            typeof item === "string" && /^[A-Za-z0-9_.:-]{1,48}$/.test(item) && !item.includes("@")
        )
        out[key] = safeItems.length > 0 ? safeItems.join(",") : rawValue.length
      } else if (typeof rawValue === "string") {
        out[key] = scrubDurableTelemetryText(rawValue, textOpts)
      }
      continue
    }
    if (key === "sender") {
      if (typeof rawValue === "string") {
        const scrubbed = scrubDurableTelemetryText(rawValue, textOpts)
        out[key] = rawValue.includes("@") || scrubbed !== rawValue ? "redacted_sender" : scrubbed
      }
      continue
    }
    if (key === "id" || key === "socket_id" || key === "socket" || key === "batch") {
      if (typeof rawValue === "number" && Number.isFinite(rawValue)) {
        out[key] = rawValue
      } else if (typeof rawValue === "string") {
        const scrubbed = scrubDurableTelemetryText(rawValue, textOpts)
        out[key] = rawValue.includes("@") || scrubbed !== rawValue ? "[REDACTED_ID]" : scrubbed
      }
      continue
    }

    if (typeof rawValue === "boolean") {
      out[key] = rawValue
    } else if (typeof rawValue === "number" && Number.isFinite(rawValue)) {
      out[key] = rawValue
    } else if (typeof rawValue === "string") {
      out[key] = scrubDurableTelemetryText(rawValue, textOpts).replace(
        /(https?:\/\/[^\s?#]+)\?[^\s#]*/gi,
        "$1"
      )
    }
  }

  return out
}

function normalizeKeyForSecretCheck(key: string): string {
  return key.trim().toLowerCase().replace(/-/g, "_")
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

const SCHEMA_DEFINITION_CONTAINER_KEYS = new Set([
  "properties",
  "patternProperties",
  "$defs",
  "definitions"
])

function redactHeadersRecord(headers: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [hKey, hVal] of Object.entries(headers)) {
    out[hKey] = typeof hVal === "string" && hVal.length > 0 ? "[REDACTED]" : "[REDACTED]"
  }
  return out
}

function redactDomainSecretsArray(
  items: ReadonlyArray<unknown>,
  options?: ScrubTextOptions
): ReadonlyArray<unknown> {
  return items.map((item) => {
    if (!isPlainRecord(item)) return item
    const cloned: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(item)) {
      if (
        k === "value" ||
        k === "secret" ||
        k === "token" ||
        SENSITIVE_FIELD_NAMES.has(normalizeKeyForSecretCheck(k))
      ) {
        cloned[k] = "[REDACTED]"
      } else {
        cloned[k] = redactNode(v, false, options)
      }
    }
    return cloned
  })
}

function redactNode(
  value: unknown,
  insideJsonSchemaMap: boolean,
  options?: ScrubTextOptions
): unknown {
  if (typeof value === "string") {
    return scrubDurableTelemetryText(value, options)
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactNode(item, false, options))
  }
  if (!isPlainRecord(value)) {
    return value
  }

  const out: Record<string, unknown> = {}
  for (const [key, child] of Object.entries(value)) {
    // Inside `properties: { apiKey: { type: "string" } }`, `apiKey` is a JSON Schema property
    // descriptor (not a secret value!), so preserve schema structure while recursing cleanly.
    if (insideJsonSchemaMap) {
      out[key] = redactNode(child, false, options)
      continue
    }

    const norm = normalizeKeyForSecretCheck(key)
    if (norm === "headers" && isPlainRecord(child)) {
      out[key] = redactHeadersRecord(child)
      continue
    }
    if ((norm === "domainsecrets" || norm === "domain_secrets") && Array.isArray(child)) {
      out[key] = redactDomainSecretsArray(child, options)
      continue
    }
    if (SENSITIVE_FIELD_NAMES.has(norm)) {
      out[key] = "[REDACTED]"
      continue
    }
    out[key] = redactNode(child, SCHEMA_DEFINITION_CONTAINER_KEYS.has(key), options)
  }
  return out
}

/**
 * Deep-clone and scrub tool definitions before emitting them to OpenTelemetry spans or
 * ATIF trajectory exports. Redacts `headers`, `authorization`, `apiKey`, bearer tokens,
 * planted PII (emails/phones), and `networkPolicy.domainSecrets[].value` while preserving
 * JSON Schema `properties` (even when a tool input parameter is itself named `apiKey` or `password`).
 */
export function redactToolDefinitionsForTelemetry<T>(
  tools: ReadonlyArray<T>,
  options?: ScrubTextOptions
): ReadonlyArray<T> {
  return tools.map((tool) => redactNode(tool, false, options) as T)
}
