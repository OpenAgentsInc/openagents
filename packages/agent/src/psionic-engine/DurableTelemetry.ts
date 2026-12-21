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
import { scrubSplitEgressText } from "../sandbox/secretScrubber.ts"

const ALL_ZERO_TRACE_ID = "0".repeat(32)
const ALL_ZERO_SPAN_ID = "0".repeat(16)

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
  "set_cookie"
])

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

function redactDomainSecretsArray(items: ReadonlyArray<unknown>): ReadonlyArray<unknown> {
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
        cloned[k] = redactNode(v, false)
      }
    }
    return cloned
  })
}

function redactNode(value: unknown, insideJsonSchemaMap: boolean): unknown {
  if (typeof value === "string") {
    return scrubSplitEgressText(value).text
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactNode(item, false))
  }
  if (!isPlainRecord(value)) {
    return value
  }

  const out: Record<string, unknown> = {}
  for (const [key, child] of Object.entries(value)) {
    // Inside `properties: { apiKey: { type: "string" } }`, `apiKey` is a JSON Schema property
    // descriptor (not a secret value!), so preserve schema structure while recursing cleanly.
    if (insideJsonSchemaMap) {
      out[key] = redactNode(child, false)
      continue
    }

    const norm = normalizeKeyForSecretCheck(key)
    if (norm === "headers" && isPlainRecord(child)) {
      out[key] = redactHeadersRecord(child)
      continue
    }
    if ((norm === "domainsecrets" || norm === "domain_secrets") && Array.isArray(child)) {
      out[key] = redactDomainSecretsArray(child)
      continue
    }
    if (SENSITIVE_FIELD_NAMES.has(norm)) {
      out[key] = "[REDACTED]"
      continue
    }
    out[key] = redactNode(child, SCHEMA_DEFINITION_CONTAINER_KEYS.has(key))
  }
  return out
}

/**
 * Deep-clone and scrub tool definitions before emitting them to OpenTelemetry spans or
 * ATIF trajectory exports. Redacts `headers`, `authorization`, `apiKey`, bearer tokens,
 * and `networkPolicy.domainSecrets[].value` while preserving JSON Schema `properties`
 * (even when a tool input parameter is itself named `apiKey` or `password`).
 */
export function redactToolDefinitionsForTelemetry<T>(tools: ReadonlyArray<T>): ReadonlyArray<T> {
  return tools.map((tool) => redactNode(tool, false) as T)
}
