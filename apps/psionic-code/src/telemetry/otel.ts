/**
 * Layer 1 — Opt-In Post-Trust Lazy OTLP/HTTP JSON Exporter for Psionic Code.
 *
 * Activates ONLY when:
 *   1. `OTEL_EXPORTER_OTLP_ENDPOINT` (or explicit `config.endpoint`) is set to a valid http(s) URL
 *   2. Workspace trust (`trustedWorkspace === true`) is satisfied
 *   3. Telemetry is not disabled (`optedIn !== false`, `OTEL_SDK_DISABLED !== "true"`)
 *
 * Adds < 1ms overhead when disabled (zero payload serialization, zero network I/O).
 */
import crypto from "node:crypto"
import { PSIONIC_CODE_VERSION } from "../version.ts"

export type OtelAttributeValue = string | number | boolean

export interface OtelSpanInput {
  readonly name: string
  readonly startTimeUnixNano?: string | undefined
  readonly endTimeUnixNano?: string | undefined
  readonly durationMs?: number | undefined
  readonly status?: "ok" | "error" | "unset" | undefined
  readonly statusMessage?: string | undefined
  readonly traceId?: string | undefined
  readonly spanId?: string | undefined
  readonly parentSpanId?: string | undefined
  readonly attributes?: Readonly<Record<string, OtelAttributeValue>> | undefined
}

export interface OtelMetricInput {
  readonly name: string
  readonly description?: string | undefined
  readonly unit?: string | undefined
  readonly value: number
  readonly kind?: "sum" | "gauge" | undefined
  readonly timestampUnixNano?: string | undefined
  readonly attributes?: Readonly<Record<string, OtelAttributeValue>> | undefined
}

export interface LazyOtlpExporterOptions {
  readonly endpoint?: string | undefined
  readonly headers?: Readonly<Record<string, string>> | undefined
  readonly serviceName?: string | undefined
  readonly serviceVersion?: string | undefined
  /** Post-trust gate: OTLP export ONLY activates when workspace trust is explicitly satisfied. */
  readonly trustedWorkspace?: boolean | undefined
  /** Explicit opt-in flag (`false` disables export even when endpoint is set). */
  readonly optedIn?: boolean | undefined
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly timeoutMs?: number | undefined
}

export interface OtlpFlushResult {
  readonly ok: boolean
  readonly skipped?: boolean | undefined
  readonly tracesSent: number
  readonly metricsSent: number
  readonly errors: ReadonlyArray<string>
}

interface OtlpKeyValue {
  readonly key: string
  readonly value:
    | { readonly stringValue: string }
    | { readonly intValue: string }
    | { readonly doubleValue: number }
    | { readonly boolValue: boolean }
}

function encodeOtlpAttributes(
  attrs?: Readonly<Record<string, OtelAttributeValue>>
): ReadonlyArray<OtlpKeyValue> {
  if (!attrs) return []
  const out: Array<OtlpKeyValue> = []
  for (const [key, val] of Object.entries(attrs)) {
    if (typeof val === "string") {
      out.push({ key, value: { stringValue: val } })
    } else if (typeof val === "boolean") {
      out.push({ key, value: { boolValue: val } })
    } else if (typeof val === "number" && Number.isFinite(val)) {
      if (Number.isInteger(val)) {
        out.push({ key, value: { intValue: String(val) } })
      } else {
        out.push({ key, value: { doubleValue: val } })
      }
    }
  }
  return out
}

function parseOtlpHeadersEnv(raw?: string): Record<string, string> {
  const out: Record<string, string> = {}
  if (!raw) return out
  for (const pair of raw.split(",")) {
    const idx = pair.indexOf("=")
    if (idx <= 0) continue
    const k = pair.slice(0, idx).trim()
    const v = pair.slice(idx + 1).trim()
    if (k.length > 0 && v.length > 0) {
      out[k] = v
    }
  }
  return out
}

function resolveSignalEndpoint(baseUrl: string, signal: "traces" | "metrics"): string {
  const trimmed = baseUrl.trim().replace(/\/+$/, "")
  if (trimmed.endsWith(`/v1/${signal}`)) return trimmed
  if (trimmed.endsWith("/v1/traces") || trimmed.endsWith("/v1/metrics")) {
    return trimmed.replace(/\/v1\/(?:traces|metrics)$/, `/v1/${signal}`)
  }
  return `${trimmed}/v1/${signal}`
}

function isValidHttpEndpoint(raw: string | undefined): raw is string {
  if (!raw || raw.trim().length === 0) return false
  try {
    const parsed = new URL(raw.trim())
    return parsed.protocol === "http:" || parsed.protocol === "https:"
  } catch {
    return false
  }
}

function nowUnixNanoString(): string {
  return `${BigInt(Date.now()) * 1_000_000n}`
}

export function buildOtlpTracesPayload(
  spans: ReadonlyArray<OtelSpanInput>,
  resource: { readonly serviceName: string; readonly serviceVersion: string }
): Readonly<Record<string, unknown>> {
  const nowNano = nowUnixNanoString()
  return {
    resourceSpans: [
      {
        resource: {
          attributes: encodeOtlpAttributes({
            "service.name": resource.serviceName,
            "service.version": resource.serviceVersion
          })
        },
        scopeSpans: [
          {
            scope: {
              name: "psionic-code",
              version: resource.serviceVersion
            },
            spans: spans.map((s) => {
              const endNano = s.endTimeUnixNano ?? nowNano
              const startNano =
                s.startTimeUnixNano ??
                (s.durationMs !== undefined
                  ? `${BigInt(endNano) - BigInt(Math.max(0, Math.round(s.durationMs * 1_000_000)))}`
                  : endNano)
              const statusCode = s.status === "error" ? 2 : s.status === "ok" ? 1 : 0
              return {
                traceId: s.traceId ?? crypto.randomBytes(16).toString("hex"),
                spanId: s.spanId ?? crypto.randomBytes(8).toString("hex"),
                ...(s.parentSpanId ? { parentSpanId: s.parentSpanId } : {}),
                name: s.name,
                kind: 1,
                startTimeUnixNano: startNano,
                endTimeUnixNano: endNano,
                attributes: encodeOtlpAttributes(s.attributes),
                status: {
                  code: statusCode,
                  ...(s.statusMessage ? { message: s.statusMessage } : {})
                }
              }
            })
          }
        ]
      }
    ]
  }
}

export function buildOtlpMetricsPayload(
  metrics: ReadonlyArray<OtelMetricInput>,
  resource: { readonly serviceName: string; readonly serviceVersion: string }
): Readonly<Record<string, unknown>> {
  const nowNano = nowUnixNanoString()
  return {
    resourceMetrics: [
      {
        resource: {
          attributes: encodeOtlpAttributes({
            "service.name": resource.serviceName,
            "service.version": resource.serviceVersion
          })
        },
        scopeMetrics: [
          {
            scope: {
              name: "psionic-code",
              version: resource.serviceVersion
            },
            metrics: metrics.map((m) => {
              const point = {
                timeUnixNano: m.timestampUnixNano ?? nowNano,
                ...(Number.isInteger(m.value)
                  ? { asInt: String(m.value) }
                  : { asDouble: m.value }),
                attributes: encodeOtlpAttributes(m.attributes)
              }
              if (m.kind === "gauge") {
                return {
                  name: m.name,
                  ...(m.description ? { description: m.description } : {}),
                  ...(m.unit ? { unit: m.unit } : {}),
                  gauge: { dataPoints: [point] }
                }
              }
              return {
                name: m.name,
                ...(m.description ? { description: m.description } : {}),
                ...(m.unit ? { unit: m.unit } : {}),
                sum: {
                  aggregationTemporality: 1,
                  isMonotonic: true,
                  dataPoints: [point]
                }
              }
            })
          }
        ]
      }
    ]
  }
}

export class LazyOtlpExporter {
  readonly enabled: boolean
  readonly tracesEndpoint: string | undefined
  readonly metricsEndpoint: string | undefined

  private readonly serviceName: string
  private readonly serviceVersion: string
  private readonly headers: Readonly<Record<string, string>>
  private readonly fetchImpl: typeof fetch | undefined
  private readonly timeoutMs: number
  private readonly pendingSpans: Array<OtelSpanInput> = []
  private readonly pendingMetrics: Array<OtelMetricInput> = []

  constructor(options: LazyOtlpExporterOptions = {}) {
    const env = options.env ?? process.env
    const sdkDisabled =
      env["OTEL_SDK_DISABLED"]?.trim().toLowerCase() === "true" ||
      env["PSIONIC_OTEL_DISABLED"] === "1"
    const rawEndpoint = options.endpoint?.trim() || env["OTEL_EXPORTER_OTLP_ENDPOINT"]?.trim()
    const trusted = options.trustedWorkspace === true
    const optedIn = options.optedIn !== false

    this.serviceName =
      options.serviceName?.trim() || env["OTEL_SERVICE_NAME"]?.trim() || "psionic-code"
    this.serviceVersion = options.serviceVersion?.trim() || PSIONIC_CODE_VERSION
    this.timeoutMs = Math.max(250, options.timeoutMs ?? 5_000)
    this.fetchImpl = options.fetchImpl

    if (!sdkDisabled && trusted && optedIn && isValidHttpEndpoint(rawEndpoint)) {
      this.enabled = true
      this.tracesEndpoint = resolveSignalEndpoint(rawEndpoint, "traces")
      this.metricsEndpoint = resolveSignalEndpoint(rawEndpoint, "metrics")
      this.headers = {
        ...parseOtlpHeadersEnv(env["OTEL_EXPORTER_OTLP_HEADERS"]),
        ...options.headers
      }
    } else {
      this.enabled = false
      this.tracesEndpoint = undefined
      this.metricsEndpoint = undefined
      this.headers = {}
    }
  }

  recordSpan(span: OtelSpanInput): void {
    if (!this.enabled) return
    this.pendingSpans.push(span)
  }

  recordMetric(metric: OtelMetricInput): void {
    if (!this.enabled) return
    this.pendingMetrics.push(metric)
  }

  getPendingCounts(): { readonly spans: number; readonly metrics: number } {
    return {
      spans: this.pendingSpans.length,
      metrics: this.pendingMetrics.length
    }
  }

  async flush(): Promise<OtlpFlushResult> {
    if (!this.enabled) {
      return { ok: true, skipped: true, tracesSent: 0, metricsSent: 0, errors: [] }
    }
    const spans = this.pendingSpans.splice(0, this.pendingSpans.length)
    const metrics = this.pendingMetrics.splice(0, this.pendingMetrics.length)
    if (spans.length === 0 && metrics.length === 0) {
      return { ok: true, tracesSent: 0, metricsSent: 0, errors: [] }
    }

    const fetchFn = this.fetchImpl ?? fetch
    const resource = {
      serviceName: this.serviceName,
      serviceVersion: this.serviceVersion
    }
    const baseHeaders: Record<string, string> = {
      "content-type": "application/json",
      ...this.headers
    }
    const errors: Array<string> = []
    let tracesSent = 0
    let metricsSent = 0

    if (spans.length > 0 && this.tracesEndpoint) {
      try {
        const body = JSON.stringify(buildOtlpTracesPayload(spans, resource))
        const res = await fetchFn(this.tracesEndpoint, {
          method: "POST",
          headers: baseHeaders,
          body,
          signal: AbortSignal.timeout(this.timeoutMs)
        })
        if (res.ok) {
          tracesSent = spans.length
        } else {
          errors.push(`OTLP traces export HTTP ${res.status}`)
        }
      } catch (err) {
        errors.push(`OTLP traces export failed: ${err instanceof Error ? err.message : String(err)}`)
      }
    }

    if (metrics.length > 0 && this.metricsEndpoint) {
      try {
        const body = JSON.stringify(buildOtlpMetricsPayload(metrics, resource))
        const res = await fetchFn(this.metricsEndpoint, {
          method: "POST",
          headers: baseHeaders,
          body,
          signal: AbortSignal.timeout(this.timeoutMs)
        })
        if (res.ok) {
          metricsSent = metrics.length
        } else {
          errors.push(`OTLP metrics export HTTP ${res.status}`)
        }
      } catch (err) {
        errors.push(
          `OTLP metrics export failed: ${err instanceof Error ? err.message : String(err)}`
        )
      }
    }

    return {
      ok: errors.length === 0,
      tracesSent,
      metricsSent,
      errors
    }
  }
}
