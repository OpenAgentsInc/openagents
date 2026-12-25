/**
 * Closed 34-Field OpenTelemetry & Structured Logging Policy (`#15085`, `docs/tracing.md`).
 *
 * Shared 1:1 with `laravel/rust-framework` and `laravel/go-framework`:
 * ONLY the 34 keys in `EXPORTED_FIELDS` may ever be exported on spans or structured log records,
 * and every allowed key's value passes through deterministic PII/secret/SQL/HTTP scrubbers.
 */
import * as crypto from "node:crypto"
import { Clock, Context, Effect, Exit, Layer, Logger, Option, Tracer } from "effect"

export const EXPORTED_FIELDS = [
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

export type ExportedTelemetryField = (typeof EXPORTED_FIELDS)[number]

export type TelemetryScalar = string | number | boolean

export type SafeTelemetryAttributes = Partial<Record<ExportedTelemetryField, TelemetryScalar>>

const EXPORTED_FIELD_SET: ReadonlySet<string> = new Set<string>(EXPORTED_FIELDS)

export function isAllowedTelemetryField(key: string): key is ExportedTelemetryField {
  return EXPORTED_FIELD_SET.has(key)
}

const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g
const PHONE_RE = /(?:\+|00)[1-9][0-9 ()-]{6,20}[0-9]/g
const BEARER_RE = /\bBearer\s+[^\s"',;)}\]]+/gi
const TOKEN_PREFIX_RE =
  /\b(?:pat|oat|pss1|whsec|ghp|gho|ghu|ghs|ghr|github_pat|oa_live|oa_staging|sk)[._-][A-Za-z0-9._~+/=-]{6,}/g
const BASE64_KEY_RE = /\bbase64:[A-Za-z0-9+/=_-]{8,}/g
const AWS_KEY_RE = /\bAKIA[0-9A-Z]{16}\b/g
const QUERY_PARAM_SECRET_RE =
  /(?:[?&]|^)(?:signature|token|secret|password|key|code|X-Amz-Signature|X-Amz-Credential|X-Amz-Security-Token)=[^&#\s"',)]*/gi
const UPSTREAM_ERROR_BODY_RE =
  /\b(Upstream(?:\s+HTTP)?\s+\d{3}|HTTP\s+\d{3}|status[=:\s]+\d{3})\s*[:\-–]\s*[\s\S]*$/i
const JSON_OBJECT_RE = /\{[\s\S]*\}/g
const QUOTED_LITERAL_RE = /"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g
const USERINFO_URL_RE = /([a-z][a-z0-9+.-]*:\/\/)[^/\s@]+@/gi

export function scrubFreeformTelemetryText(raw: string): string {
  if (raw.length === 0) return ""
  let text = raw
  const upstreamMatch = UPSTREAM_ERROR_BODY_RE.exec(text)
  if (upstreamMatch !== null && upstreamMatch[1] !== undefined) {
    return `${upstreamMatch[1]}: [REDACTED_UPSTREAM_BODY]`
  }
  text = text.replace(USERINFO_URL_RE, "$1[REDACTED]@")
  text = text.replace(BEARER_RE, "Bearer [REDACTED]")
  text = text.replace(TOKEN_PREFIX_RE, "[REDACTED_TOKEN]")
  text = text.replace(BASE64_KEY_RE, "base64:[REDACTED]")
  text = text.replace(AWS_KEY_RE, "[REDACTED_AWS_KEY]")
  text = text.replace(QUERY_PARAM_SECRET_RE, "[REDACTED_QUERY]")
  text = text.replace(EMAIL_RE, "[REDACTED_EMAIL]")
  text = text.replace(PHONE_RE, "[REDACTED_PHONE]")
  text = text.replace(JSON_OBJECT_RE, "[REDACTED_JSON]")
  text = text.replace(QUOTED_LITERAL_RE, '"[REDACTED]"')
  // Strip ?query strings embedded inside URLs in text
  text = text.replace(/(https?:\/\/[^\s?#]+)\?[^\s#]*/gi, "$1")
  return text
}

export function scrubTelemetryPath(raw: string): string {
  const trimmed = raw.trim()
  if (trimmed.length === 0) return "/"
  const withoutUserinfo = trimmed.replace(USERINFO_URL_RE, "$1")
  const qIdx = withoutUserinfo.indexOf("?")
  const hIdx = withoutUserinfo.indexOf("#")
  let cut = withoutUserinfo.length
  if (qIdx >= 0 && qIdx < cut) cut = qIdx
  if (hIdx >= 0 && hIdx < cut) cut = hIdx
  const clean = withoutUserinfo.slice(0, cut)
  return scrubFreeformTelemetryText(clean.length > 0 ? clean : "/")
}

export function scrubTelemetrySql(raw: string): string {
  let sql = raw.trim()
  if (sql.length === 0) return ""
  // Strip SQL block and line comments which could carry planted values
  sql = sql.replace(/\/\*[\s\S]*?\*\//g, " ")
  sql = sql.replace(/--[^\r\n]*/g, " ")
  // Replace single-quoted SQL string literals (including escaped '' pairs) with ?
  sql = sql.replace(/'(?:''|\\'|[^'])*'/g, "?")
  // Replace PostgreSQL dollar-quoted literals $$...$$ or $tag$...$tag$ with ?
  sql = sql.replace(/\$([A-Za-z0-9_]*)\$[\s\S]*?\$\1\$/g, "?")
  // Replace CAST(...) literal inner expressions safely if still containing numbers/strings
  sql = sql.replace(/\bCAST\s*\(\s*([^)]+?)\s+AS\s+([A-Za-z0-9_ ()]+)\)/gi, (_full, expr: string, targetType: string) => {
    const trimmedExpr = expr.trim()
    if (/^\$[0-9]+$/.test(trimmedExpr) || trimmedExpr === "?") {
      return `CAST(${trimmedExpr} AS ${targetType.trim()})`
    }
    if (/^[A-Za-z_][A-Za-z0-9_.]*$/.test(trimmedExpr)) {
      return `CAST(${trimmedExpr} AS ${targetType.trim()})`
    }
    return `CAST(? AS ${targetType.trim()})`
  })
  // Normalize numeric literals after comparison operators, LIMIT/OFFSET, or inside VALUES(...)
  sql = sql.replace(/([=<>!]+|\bLIMIT|\bOFFSET|\(|,)\s*-?\d+(?:\.\d+)?\b/gi, "$1 ?")
  sql = scrubFreeformTelemetryText(sql)
  return sql.replace(/\s+/g, " ").trim()
}

export function scrubTelemetryKey(raw: string): string {
  const trimmed = raw.trim()
  if (trimmed.length === 0) return "[REDACTED]"
  const segments = trimmed.split(":")
  if (segments.length <= 1) {
    if (
      EMAIL_RE.test(trimmed) ||
      PHONE_RE.test(trimmed) ||
      TOKEN_PREFIX_RE.test(trimmed) ||
      trimmed.length > 48
    ) {
      EMAIL_RE.lastIndex = 0
      PHONE_RE.lastIndex = 0
      TOKEN_PREFIX_RE.lastIndex = 0
      return "[REDACTED]"
    }
    EMAIL_RE.lastIndex = 0
    PHONE_RE.lastIndex = 0
    TOKEN_PREFIX_RE.lastIndex = 0
    return scrubFreeformTelemetryText(trimmed)
  }
  const safeNamespace: Array<string> = []
  const maxPrefixSegments = Math.min(2, segments.length - 1)
  for (let i = 0; i < maxPrefixSegments; i++) {
    const seg = segments[i] ?? ""
    if (/^[a-z0-9_.-]{1,32}$/i.test(seg) && !seg.includes("@")) {
      safeNamespace.push(seg)
    } else {
      break
    }
  }
  if (safeNamespace.length === 0) {
    return "[REDACTED]"
  }
  return `${safeNamespace.join(":")}:[REDACTED]`
}

export function scrubTelemetryStack(raw: string): string {
  if (raw.trim().length === 0) return ""
  const lines = raw.split(/\r?\n/)
  const out: Array<string> = []
  for (let i = 0; i < lines.length; i++) {
    const line = (lines[i] ?? "").trim()
    if (line.length === 0) continue
    if (i === 0 && !line.startsWith("at ")) {
      const colonIdx = line.indexOf(":")
      const errName = colonIdx > 0 ? line.slice(0, colonIdx).trim() : line
      const safeName = /^[A-Za-z0-9_$.]{1,80}$/.test(errName) ? errName : "Error"
      out.push(safeName)
      continue
    }
    if (line.startsWith("at ")) {
      out.push(scrubFreeformTelemetryText(line))
    }
  }
  return out.join("\n")
}

export interface ProviderHttpErrorInput {
  readonly status: number
  readonly provider?: string | undefined
  readonly method?: string | undefined
  readonly url?: string | undefined
  readonly rawBody?: string | undefined
  readonly headers?: Headers | Readonly<Record<string, string | undefined>> | undefined
}

/**
 * Scrubs upstream HTTP provider errors (including `echoingProvider` 422 JSON bodies and headers
 * that echo prompts, bearer tokens, webhook secrets, or user PII).
 */
export function scrubProviderHttpError(input: ProviderHttpErrorInput | string): string {
  if (typeof input === "string") {
    return scrubFreeformTelemetryText(input)
  }
  const status = Number.isInteger(input.status) ? input.status : 502
  const provider =
    typeof input.provider === "string" && /^[A-Za-z0-9_.-]{1,64}$/.test(input.provider)
      ? input.provider
      : "upstream"
  const pathPart =
    typeof input.url === "string" && input.url.length > 0
      ? ` path=${scrubTelemetryPath(input.url)}`
      : ""
  return `ProviderHttpError status=${status} provider=${provider}${pathPart}`
}

function scrubTelemetryErrorValue(value: unknown): string {
  if (value instanceof Error) {
    const name = /^[A-Za-z0-9_$.]{1,80}$/.test(value.name) ? value.name : "Error"
    const codeProp = "code" in value ? value.code : undefined
    if (typeof codeProp === "string" && /^[A-Za-z0-9_.-]{1,64}$/.test(codeProp)) {
      return `${name}:${codeProp}`
    }
    return name
  }
  if (typeof value === "string") {
    // Keep pure machine codes verbatim; scrub any prose/dynamic/upstream message
    if (/^[A-Za-z0-9_:.-]{1,64}$/.test(value) && !TOKEN_PREFIX_RE.test(value)) {
      TOKEN_PREFIX_RE.lastIndex = 0
      return value
    }
    TOKEN_PREFIX_RE.lastIndex = 0
    if (/^[^\s:]+:\s+/.test(value) && !value.toLowerCase().startsWith("upstream")) {
      const prefix = value.slice(0, value.indexOf(":")).trim()
      if (/^[A-Za-z0-9_$.]{1,64}$/.test(prefix)) {
        return `${prefix}: [REDACTED]`
      }
    }
    const scrubbed = scrubFreeformTelemetryText(value)
    // Never export raw unredacted multi-word exception prose that might embed arbitrary user strings
    if (scrubbed === value && /\s/.test(value)) {
      return "ApplicationError"
    }
    return scrubbed
  }
  return "UnknownError"
}

function sanitizeAllowedFieldValue(
  field: ExportedTelemetryField,
  rawValue: unknown
): TelemetryScalar | undefined {
  if (rawValue === null || rawValue === undefined) return undefined

  if (field === "sql") {
    return typeof rawValue === "string" ? scrubTelemetrySql(rawValue) : undefined
  }
  if (field === "path" || field === "location" || field === "route" || field === "asset") {
    return typeof rawValue === "string" ? scrubTelemetryPath(rawValue) : undefined
  }
  if (field === "key") {
    return typeof rawValue === "string" ? scrubTelemetryKey(rawValue) : undefined
  }
  if (field === "error" || field === "reason") {
    return scrubTelemetryErrorValue(rawValue)
  }
  if (field === "stack") {
    if (rawValue instanceof Error) {
      return scrubTelemetryStack(rawValue.stack ?? rawValue.name)
    }
    return typeof rawValue === "string" ? scrubTelemetryStack(rawValue) : undefined
  }
  if (field === "attachments") {
    if (typeof rawValue === "number" && Number.isFinite(rawValue)) {
      return Math.max(0, Math.trunc(rawValue))
    }
    if (Array.isArray(rawValue)) {
      return rawValue.length
    }
    return undefined
  }
  if (field === "channels" || field === "spans") {
    if (typeof rawValue === "number" && Number.isFinite(rawValue)) {
      return Math.max(0, Math.trunc(rawValue))
    }
    if (Array.isArray(rawValue)) {
      const safeItems: Array<string> = []
      for (const item of rawValue) {
        if (typeof item === "string" && /^[A-Za-z0-9_.:-]{1,48}$/.test(item) && !item.includes("@")) {
          safeItems.push(item)
        }
      }
      return safeItems.length > 0 ? safeItems.join(",") : rawValue.length
    }
    if (typeof rawValue === "string") {
      return scrubFreeformTelemetryText(rawValue)
    }
    return undefined
  }
  if (field === "sender") {
    // Export logical transport/driver sender role only — NEVER raw email address or phone
    if (typeof rawValue === "string") {
      if (rawValue.includes("@") || PHONE_RE.test(rawValue)) {
        PHONE_RE.lastIndex = 0
        return "redacted_sender"
      }
      PHONE_RE.lastIndex = 0
      return scrubFreeformTelemetryText(rawValue)
    }
    return undefined
  }
  if (field === "id" || field === "socket_id" || field === "socket" || field === "batch") {
    if (typeof rawValue === "number" && Number.isFinite(rawValue)) return rawValue
    if (typeof rawValue === "string") {
      if (
        rawValue.includes("@") ||
        PHONE_RE.test(rawValue) ||
        TOKEN_PREFIX_RE.test(rawValue) ||
        BEARER_RE.test(rawValue)
      ) {
        PHONE_RE.lastIndex = 0
        TOKEN_PREFIX_RE.lastIndex = 0
        BEARER_RE.lastIndex = 0
        return "[REDACTED_ID]"
      }
      PHONE_RE.lastIndex = 0
      TOKEN_PREFIX_RE.lastIndex = 0
      BEARER_RE.lastIndex = 0
      return scrubFreeformTelemetryText(rawValue)
    }
    return undefined
  }

  if (typeof rawValue === "boolean") return rawValue
  if (typeof rawValue === "number") {
    return Number.isFinite(rawValue) ? rawValue : undefined
  }
  if (typeof rawValue === "string") {
    return scrubFreeformTelemetryText(rawValue)
  }
  return undefined
}

export function sanitizeTelemetryAttributes(
  raw: Readonly<Record<string, unknown>>
): SafeTelemetryAttributes {
  const out: SafeTelemetryAttributes = {}
  for (const [key, value] of Object.entries(raw)) {
    if (!isAllowedTelemetryField(key)) {
      continue
    }
    const sanitized = sanitizeAllowedFieldValue(key, value)
    if (sanitized !== undefined) {
      out[key] = sanitized
    }
  }
  return out
}

export interface ExportedSpanEvent {
  readonly name: string
  readonly attributes: SafeTelemetryAttributes
}

export interface ExportedSpan {
  readonly name: string
  readonly traceId: string
  readonly spanId: string
  readonly parentSpanId?: string | undefined
  readonly startTimeMs: number
  readonly endTimeMs: number
  readonly durationMs: number
  readonly status: "ok" | "error"
  readonly attributes: SafeTelemetryAttributes
  readonly events: ReadonlyArray<ExportedSpanEvent>
}

export interface ExportedLogRecord {
  readonly timestamp: string
  readonly level: "debug" | "info" | "warn" | "error"
  readonly fields: SafeTelemetryAttributes
}

export interface RawSpanInput {
  readonly name: string
  readonly traceId?: string | undefined
  readonly spanId?: string | undefined
  readonly parentSpanId?: string | undefined
  readonly startTimeMs?: number | undefined
  readonly endTimeMs?: number | undefined
  readonly status?: "ok" | "error" | undefined
  readonly attributes?: Readonly<Record<string, unknown>> | undefined
  readonly events?:
    | ReadonlyArray<{
        readonly name: string
        readonly attributes?: Readonly<Record<string, unknown>> | undefined
      }>
    | undefined
}

export interface RawLogInput {
  readonly timestamp?: string | undefined
  readonly level?: "debug" | "info" | "warn" | "error" | undefined
  readonly event?: string | undefined
  readonly fields?: Readonly<Record<string, unknown>> | undefined
}

function sanitizeSpanName(name: string): string {
  const trimmed = name.trim()
  if (/^[A-Za-z0-9_./:-]{1,96}$/.test(trimmed) && !trimmed.includes("@") && !trimmed.includes("?")) {
    return trimmed
  }
  return scrubTelemetryPath(trimmed)
}

export function exportSafeSpan(input: RawSpanInput): ExportedSpan {
  const startTimeMs = input.startTimeMs ?? 0
  const endTimeMs = input.endTimeMs ?? startTimeMs
  const durationMs = Math.max(0, endTimeMs - startTimeMs)
  const baseAttrs = sanitizeTelemetryAttributes({
    ...(input.attributes ?? {}),
    duration_ms: input.attributes?.["duration_ms"] ?? durationMs
  })
  const safeEvents: Array<ExportedSpanEvent> = []
  for (const ev of input.events ?? []) {
    safeEvents.push({
      name: sanitizeSpanName(ev.name),
      attributes: sanitizeTelemetryAttributes(ev.attributes ?? {})
    })
  }
  const out: ExportedSpan = {
    name: sanitizeSpanName(input.name),
    traceId:
      typeof input.traceId === "string" && /^[0-9a-f]{32}$/i.test(input.traceId)
        ? input.traceId
        : crypto.randomBytes(16).toString("hex"),
    spanId:
      typeof input.spanId === "string" && /^[0-9a-f]{16}$/i.test(input.spanId)
        ? input.spanId
        : crypto.randomBytes(8).toString("hex"),
    startTimeMs,
    endTimeMs,
    durationMs,
    status: input.status ?? "ok",
    attributes: baseAttrs,
    events: safeEvents
  }
  if (typeof input.parentSpanId === "string" && /^[0-9a-f]{16}$/i.test(input.parentSpanId)) {
    return { ...out, parentSpanId: input.parentSpanId }
  }
  return out
}

export function exportSafeLogRecord(input: RawLogInput): ExportedLogRecord {
  const rawFields: Record<string, unknown> = { ...(input.fields ?? {}) }
  if (input.event !== undefined && rawFields["event"] === undefined) {
    rawFields["event"] = input.event
  }
  return {
    timestamp: input.timestamp ?? new Date(0).toISOString(),
    level: input.level ?? "info",
    fields: sanitizeTelemetryAttributes(rawFields)
  }
}

export interface TelemetryApi {
  readonly emit: (
    fields: Readonly<Record<string, unknown>>,
    level?: "debug" | "info" | "warn" | "error" | undefined
  ) => Effect.Effect<void>
  readonly recordSpan: (span: RawSpanInput) => Effect.Effect<ExportedSpan>
  readonly withSpan: <A, E, R>(
    name: string,
    attributes: Readonly<Record<string, unknown>>,
    effect: Effect.Effect<A, E, R>
  ) => Effect.Effect<A, E, R>
  readonly recordSql: (params: {
    readonly dialect: "sqlite" | "postgres" | "mysql" | string
    readonly sql: string
    readonly bindings?: ReadonlyArray<unknown> | undefined
    readonly durationMs: number
    readonly error?: unknown
  }) => Effect.Effect<ExportedSpan>
  readonly recordRedis: (params: {
    readonly store?: string | undefined
    readonly command: string
    readonly key?: string | undefined
    readonly args?: ReadonlyArray<unknown> | undefined
    readonly durationMs: number
    readonly error?: unknown
  }) => Effect.Effect<ExportedSpan>
  readonly recordProviderError: (params: ProviderHttpErrorInput) => Effect.Effect<ExportedLogRecord>
  readonly exportedSpans: Effect.Effect<ReadonlyArray<ExportedSpan>>
  readonly exportedLogs: Effect.Effect<ReadonlyArray<ExportedLogRecord>>
  readonly reset: Effect.Effect<void>
}

export interface TelemetryLayerOptions {
  readonly program?: string | undefined
  readonly captureEffectLogs?: boolean | undefined
}

export class Telemetry extends Context.Service<Telemetry, TelemetryApi>()(
  "@openagentsinc/coalesce/server/Telemetry"
) {
  static readonly memoryLayer = (
    options: TelemetryLayerOptions = {}
  ): Layer.Layer<Telemetry> => {
    const spansStore: Array<ExportedSpan> = []
    const logsStore: Array<ExportedLogRecord> = []
    const programName = options.program

    const withProgram = (
      attrs: Readonly<Record<string, unknown>>
    ): Record<string, unknown> => {
      const merged: Record<string, unknown> = { ...attrs }
      if (programName !== undefined && merged["program"] === undefined) {
        merged["program"] = programName
      }
      return merged
    }

    const emit: TelemetryApi["emit"] = Effect.fn("Telemetry.emit")(function* (fields, level) {
      const nowMs = yield* Clock.currentTimeMillis
      const safe = exportSafeLogRecord({
        timestamp: new Date(nowMs).toISOString(),
        level: level ?? "info",
        fields: withProgram(fields)
      })
      logsStore.push(safe)
    })

    const recordSpan: TelemetryApi["recordSpan"] = (span) =>
      Effect.sync(() => {
        const safe = exportSafeSpan({
          ...span,
          attributes: withProgram(span.attributes ?? {})
        })
        spansStore.push(safe)
        return safe
      })

    const withSpan: TelemetryApi["withSpan"] = <A, E, R>(
      name: string,
      attributes: Readonly<Record<string, unknown>>,
      effect: Effect.Effect<A, E, R>
    ): Effect.Effect<A, E, R> =>
      Effect.gen(function* () {
        const startMs = yield* Clock.currentTimeMillis
        const traceId = crypto.randomBytes(16).toString("hex")
        const spanId = crypto.randomBytes(8).toString("hex")
        return yield* Effect.onExit(effect, (exit) =>
          Effect.gen(function* () {
            const endMs = yield* Clock.currentTimeMillis
            if (Exit.isSuccess(exit)) {
              yield* recordSpan({
                name,
                traceId,
                spanId,
                startTimeMs: startMs,
                endTimeMs: endMs,
                status: "ok",
                attributes
              })
            } else {
              yield* recordSpan({
                name,
                traceId,
                spanId,
                startTimeMs: startMs,
                endTimeMs: endMs,
                status: "error",
                attributes: {
                  ...attributes,
                  error: "span_failed"
                }
              })
            }
          })
        )
      })

    const service = Telemetry.of({
      emit,
      recordSpan,
      withSpan,
      recordSql: Effect.fn("Telemetry.recordSql")(function* (params) {
        const nowMs = yield* Clock.currentTimeMillis
        // Intentionally drop `params.bindings` unconditionally before export!
        const attrs: Record<string, unknown> = {
          dialect: params.dialect,
          sql: params.sql,
          duration_ms: params.durationMs
        }
        if (params.error !== undefined) {
          attrs["error"] = params.error
        }
        return yield* recordSpan({
          name: "db.query",
          startTimeMs: Math.max(0, nowMs - params.durationMs),
          endTimeMs: nowMs,
          status: params.error !== undefined ? "error" : "ok",
          attributes: attrs
        })
      }),
      recordRedis: Effect.fn("Telemetry.recordRedis")(function* (params) {
        const nowMs = yield* Clock.currentTimeMillis
        // Intentionally drop `params.args` unconditionally before export!
        const attrs: Record<string, unknown> = {
          store: params.store ?? "redis",
          action: params.command.toUpperCase(),
          duration_ms: params.durationMs
        }
        if (params.key !== undefined) {
          attrs["key"] = params.key
        }
        if (params.error !== undefined) {
          attrs["error"] = params.error
        }
        return yield* recordSpan({
          name: "redis.command",
          startTimeMs: Math.max(0, nowMs - params.durationMs),
          endTimeMs: nowMs,
          status: params.error !== undefined ? "error" : "ok",
          attributes: attrs
        })
      }),
      recordProviderError: Effect.fn("Telemetry.recordProviderError")(function* (params) {
        const nowMs = yield* Clock.currentTimeMillis
        const safeErr = scrubProviderHttpError(params)
        const rec = exportSafeLogRecord({
          timestamp: new Date(nowMs).toISOString(),
          level: "error",
          event: "provider.http_error",
          fields: withProgram({
            event: "provider.http_error",
            status: params.status,
            error: safeErr,
            ...(params.url !== undefined ? { path: params.url } : {}),
            ...(params.method !== undefined ? { method: params.method } : {})
          })
        })
        logsStore.push(rec)
        return rec
      }),
      exportedSpans: Effect.sync(() => spansStore.slice()),
      exportedLogs: Effect.sync(() => logsStore.slice()),
      reset: Effect.sync(() => {
        spansStore.length = 0
        logsStore.length = 0
      })
    })

    const baseLayer = Layer.succeed(Telemetry, service)
    if (options.captureEffectLogs !== true) {
      return baseLayer
    }

    const mapEffectLogLevel = (
      lvl: string
    ): "debug" | "info" | "warn" | "error" => {
      if (lvl === "Error" || lvl === "Fatal") return "error"
      if (lvl === "Warn") return "warn"
      if (lvl === "Debug" || lvl === "Trace") return "debug"
      return "info"
    }

    const safeLogger = Logger.make((opts) => {
      const safe = exportSafeLogRecord({
        timestamp: opts.date.toISOString(),
        level: mapEffectLogLevel(opts.logLevel),
        event: "effect.log",
        fields: withProgram({})
      })
      logsStore.push(safe)
    })

    class ScrubbedNativeSpan extends Tracer.NativeSpan {
      override end(endTime: bigint, exit: Exit.Exit<unknown, unknown>): void {
        const startNs = this.status.startTime
        super.end(endTime, exit)
        const rawAttrs: Record<string, unknown> = {}
        for (const [k, v] of this.attributes.entries()) {
          rawAttrs[k] = v
        }
        const startMs = Number(startNs / 1_000_000n)
        const endMs = Number(endTime / 1_000_000n)
        const safe = exportSafeSpan({
          name: this.name,
          traceId: this.traceId,
          spanId: this.spanId,
          parentSpanId: Option.isSome(this.parent) ? this.parent.value.spanId : undefined,
          startTimeMs: startMs,
          endTimeMs: endMs,
          status: Exit.isSuccess(exit) ? "ok" : "error",
          attributes: withProgram(rawAttrs)
        })
        spansStore.push(safe)
      }
    }

    const safeTracer = Tracer.make({
      span: (spanOpts) => new ScrubbedNativeSpan(spanOpts)
    })

    return Layer.mergeAll(
      baseLayer,
      Logger.layer([safeLogger]),
      Layer.succeed(Tracer.Tracer, safeTracer)
    )
  }
}

export const TelemetryTracer = {
  EXPORTED_FIELDS,
  isAllowedField: isAllowedTelemetryField,
  sanitizeAttributes: sanitizeTelemetryAttributes,
  exportSafeSpan,
  exportSafeLogRecord,
  scrubProviderHttpError,
  scrubPath: scrubTelemetryPath,
  scrubSql: scrubTelemetrySql,
  scrubKey: scrubTelemetryKey,
  layer: Telemetry.memoryLayer
} as const
