import { Clock, Effect, Metric } from "effect"

/**
 * Pure Effect OpenTelemetry / W3C Trace Context helpers aligned with
 * MCP `2026-07-28` semantic conventions (`mcp.*`).
 */

export interface W3cTraceMeta {
  readonly traceparent?: string | undefined
  readonly tracestate?: string | undefined
  readonly baggage?: string | undefined
}

const TRACEPARENT_RE = /^00-[0-9a-f]{32}-[0-9a-f]{16}-[0-9a-f]{2}$/

const SENSITIVE_KEY_RE =
  /(token|secret|password|authorization|cookie|api[_-]?key|private[_-]?key|session|bearer)/i

export const mcpRequestsCounter = Metric.counter("openagents_mcp_requests_total", {
  description: "Total MCP requests handled by OpenAgents"
})

export const mcpErrorsCounter = Metric.counter("openagents_mcp_errors_total", {
  description: "Total MCP requests that ended in error"
})

export const mcpRequestDurationMs = Metric.histogram("openagents_mcp_request_duration_ms", {
  description: "MCP request handling duration in milliseconds",
  boundaries: [5, 10, 25, 50, 100, 250, 500, 1000, 2500, 5000, 15000, 60000]
})

/**
 * Extracts valid W3C Trace Context fields (`traceparent`, `tracestate`, `baggage`)
 * from MCP `params._meta` or HTTP headers.
 */
export const extractW3cTraceMeta = (
  meta: unknown
): W3cTraceMeta => {
  if (typeof meta !== "object" || meta === null || Array.isArray(meta)) {
    return {}
  }
  const rec = meta as Record<string, unknown>
  const tp = typeof rec["traceparent"] === "string" ? rec["traceparent"].trim() : ""
  const ts = typeof rec["tracestate"] === "string" ? rec["tracestate"].trim() : ""
  const bg = typeof rec["baggage"] === "string" ? rec["baggage"].trim() : ""
  return {
    ...(TRACEPARENT_RE.test(tp) ? { traceparent: tp } : {}),
    ...(ts.length > 0 && ts.length <= 512 ? { tracestate: ts } : {}),
    ...(bg.length > 0 && bg.length <= 2048 ? { baggage: bg } : {})
  }
}

/**
 * Injects W3C Trace Context fields into an outgoing MCP `_meta` object
 * without mutating caller state.
 */
export const injectW3cTraceMeta = (
  meta: Readonly<Record<string, unknown>> | undefined,
  trace: W3cTraceMeta
): Record<string, unknown> => ({
  ...(meta ?? {}),
  ...(trace.traceparent !== undefined ? { traceparent: trace.traceparent } : {}),
  ...(trace.tracestate !== undefined ? { tracestate: trace.tracestate } : {}),
  ...(trace.baggage !== undefined ? { baggage: trace.baggage } : {})
})

/**
 * Recursively redacts secret-looking fields so credentials never leak into
 * OpenTelemetry spans or structured logs.
 */
export const redactMcpMeta = (value: unknown, depth = 0): unknown => {
  if (depth > 4) return "[truncated]"
  if (value === null || value === undefined) return value
  if (typeof value === "string") {
    return value.length > 256 ? `${value.slice(0, 256)}...` : value
  }
  if (typeof value !== "object") return value
  if (Array.isArray(value)) {
    return value.slice(0, 32).map((item) => redactMcpMeta(item, depth + 1))
  }
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    out[k] = SENSITIVE_KEY_RE.test(k) ? "[REDACTED]" : redactMcpMeta(v, depth + 1)
  }
  return out
}

export interface McpSpanOptions {
  readonly method: string
  readonly target?: string | undefined
  readonly protocolVersion?: string | undefined
  readonly transport?: "http" | "stdio" | "in-memory" | undefined
  readonly accountId?: string | undefined
}

/**
 * Wraps an MCP server/client Effect with OpenTelemetry MCP semantic convention
 * span attributes and Effect latency/error metrics.
 */
export const withMcpSpan =
  (options: McpSpanOptions) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> => {
    const spanName = options.target ? `${options.method} ${options.target}` : options.method
    const attributes: Record<string, string> = {
      "mcp.method.name": options.method,
      "mcp.protocol.version": options.protocolVersion ?? "2026-07-28",
      "network.transport": options.transport ?? "http",
      ...(options.target ? { "mcp.target": options.target } : {}),
      ...(options.accountId ? { "openagents.account_id": options.accountId } : {})
    }
    return Effect.gen(function*() {
      const startMs = yield* Clock.currentTimeMillis
      yield* Metric.update(mcpRequestsCounter, 1)
      const result = yield* effect.pipe(
        Effect.tapError(() => Metric.update(mcpErrorsCounter, 1)),
        Effect.ensuring(
          Clock.currentTimeMillis.pipe(
            Effect.flatMap((endMs) =>
              Metric.update(mcpRequestDurationMs, Math.max(0, endMs - startMs))
            )
          )
        ),
        Effect.withSpan(spanName, { attributes })
      )
      return result
    })
  }
