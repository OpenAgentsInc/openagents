/**
 * Shared Effuse Server Safety & Observability Adoption Adapter (`#15089` / Wave C13).
 *
 * Bridges `@openagentsinc/server-core/server` security & telemetry primitives into `apps/web`
 * (`openagents.com`) without touching Convex/Confect or creating interior Effect runtime escapes:
 *   1. `TrustHosts` & `validateTrustedHostHeader` host-header poisoning defense.
 *   2. Iterative JSON container nesting (`<= 32`) & key-count (`<= 1_000`) + URL-encoded bracket
 *      memory-amplification inspection (`inspectAndSanitizeContainerBounds`, `parseBoundedUrlEncoded`).
 *   3. Safe same-origin `backRedirect` stripping cross-origin `Referer`, `//evil`, `/\evil`, and CRLF.
 *   4. Closed 34-field `tracingPolicy` (`EXPORTED_FIELDS`, `sanitizeTelemetryAttributes`,
 *      `exportSafeSpan`, `exportSafeLogRecord`, `scrubProviderHttpError`) with 15-canary PII immunity.
 */
import { Effect } from "effect"
import type { HttpServerRequest } from "effect/http"
import {
  backRedirect,
  EXPORTED_FIELDS,
  type ExportedLogRecord,
  type ExportedSpan,
  type ExportedTelemetryField,
  exportSafeLogRecord,
  exportSafeSpan,
  HttpSecurityError,
  inspectAndSanitizeContainerBounds,
  isAllowedTelemetryField,
  MAX_CONTAINER_KEY_COUNT,
  MAX_CONTAINER_NESTING_DEPTH,
  parseBoundedUrlEncoded,
  type ProviderHttpErrorInput,
  type RawLogInput,
  type RawSpanInput,
  type SafeTelemetryAttributes,
  sanitizeTelemetryAttributes,
  scrubProviderHttpError,
  scrubTelemetryKey,
  scrubTelemetryPath,
  scrubTelemetrySql,
  trustHosts,
  validateTrustedHostHeader
} from "@openagentsinc/server-core/server"

export {
  backRedirect,
  EXPORTED_FIELDS,
  type ExportedLogRecord,
  type ExportedSpan,
  type ExportedTelemetryField,
  HttpSecurityError,
  isAllowedTelemetryField,
  MAX_CONTAINER_KEY_COUNT,
  MAX_CONTAINER_NESTING_DEPTH,
  type ProviderHttpErrorInput,
  type RawLogInput,
  type RawSpanInput,
  type SafeTelemetryAttributes
}

export const TrustHosts = trustHosts

export const DEFAULT_OPENAGENTS_TRUSTED_HOSTS = [
  "openagents.com",
  "*.openagents.com",
  "localhost",
  "127.0.0.1",
  "[::1]"
] as const

export function resolveOpenAgentsTrustedHosts(
  extraHosts?: ReadonlyArray<string>
): ReadonlyArray<string> {
  if (!extraHosts || extraHosts.length === 0) {
    return DEFAULT_OPENAGENTS_TRUSTED_HOSTS
  }
  const merged = new Set<string>(DEFAULT_OPENAGENTS_TRUSTED_HOSTS)
  for (const raw of extraHosts) {
    const trimmed = raw.trim().toLowerCase()
    if (trimmed.length > 0) merged.add(trimmed)
  }
  return [...merged]
}

export function isTrustedWebRequestHost(
  hostHeader: string | undefined,
  allowedPatterns: ReadonlyArray<string> = DEFAULT_OPENAGENTS_TRUSTED_HOSTS
): boolean {
  return validateTrustedHostHeader(hostHeader, allowedPatterns)
}

export function assertTrustedWebRequestHost(
  req: {
    readonly headers: Readonly<Record<string, string | undefined>>
    readonly originalUrl?: string | undefined
  },
  allowedPatterns: ReadonlyArray<string> = DEFAULT_OPENAGENTS_TRUSTED_HOSTS
): Effect.Effect<string, HttpSecurityError> {
  const fwdHost = req.headers["x-forwarded-host"]?.split(",")[0]?.trim()
  const rawHost = fwdHost && fwdHost.length > 0 ? fwdHost : req.headers["host"]?.trim()
  if (!validateTrustedHostHeader(rawHost, allowedPatterns)) {
    return Effect.fail(
      new HttpSecurityError({
        status: 400,
        code: "untrusted_host",
        message: "Untrusted Host header rejected."
      })
    )
  }
  return Effect.succeed(rawHost ?? "localhost")
}

export interface WebContainerBoundsOptions {
  readonly maxDepth?: number | undefined
  readonly maxKeys?: number | undefined
}

export function inspectWebJsonPayloadBounds(
  payload: unknown,
  options?: WebContainerBoundsOptions
):
  | { readonly ok: true; readonly sanitized: unknown }
  | { readonly ok: false; readonly error: HttpSecurityError } {
  return inspectAndSanitizeContainerBounds(payload, {
    maxDepth: options?.maxDepth ?? MAX_CONTAINER_NESTING_DEPTH,
    maxKeys: options?.maxKeys ?? MAX_CONTAINER_KEY_COUNT
  })
}

export function decodeBoundedWebJson(
  payload: unknown,
  options?: WebContainerBoundsOptions
): Effect.Effect<unknown, HttpSecurityError> {
  const checked = inspectWebJsonPayloadBounds(payload, options)
  return checked.ok ? Effect.succeed(checked.sanitized) : Effect.fail(checked.error)
}

export function inspectWebQueryBounds(
  rawQueryString: string,
  options?: WebContainerBoundsOptions
):
  | { readonly ok: true; readonly data: Record<string, unknown> }
  | { readonly ok: false; readonly error: HttpSecurityError } {
  return parseBoundedUrlEncoded(rawQueryString, {
    maxDepth: options?.maxDepth ?? MAX_CONTAINER_NESTING_DEPTH,
    maxKeys: options?.maxKeys ?? MAX_CONTAINER_KEY_COUNT
  })
}

function isLoginLoopPath(pathnameAndQuery: string): boolean {
  return (
    pathnameAndQuery === "/login" ||
    pathnameAndQuery.startsWith("/login?") ||
    (pathnameAndQuery.startsWith("/login/") && !pathnameAndQuery.startsWith("/login/device"))
  )
}

export function sanitizeWebReturnPath(
  rawReturnTo: string | null | undefined,
  fallback = "/chat"
): string {
  const safeFallback =
    fallback.startsWith("/") && !fallback.startsWith("//") && !fallback.includes("\\")
      ? fallback
      : "/chat"
  const candidate = (rawReturnTo ?? "").trim()
  if (candidate.length === 0) return safeFallback
  const resolved = backRedirect(
    {
      url: "https://openagents.com/",
      headers: {
        get: (name: string) => (name.toLowerCase() === "referer" ? candidate : null)
      }
    },
    safeFallback,
    { appOrigin: "https://openagents.com" }
  )
  if (isLoginLoopPath(resolved)) return safeFallback
  return resolved
}

/**
 * Resolves a safe same-origin redirect target from Effect `HttpServerRequest` or Web `Request`
 * `Referer` headers, stripping cross-origin URLs, `//evil`, `/\evil`, and `/login` redirect loops.
 */
export function resolveSafeWebBackRedirect(
  req:
    | Request
    | Pick<HttpServerRequest.HttpServerRequest, "headers" | "url">
    | {
        readonly url: string
        readonly headers: Readonly<Record<string, string | undefined>>
      },
  fallback = "/chat",
  options?: { readonly appOrigin?: string | undefined }
): string {
  const safeFallback =
    fallback.startsWith("/") && !fallback.startsWith("//") && !fallback.includes("\\")
      ? fallback
      : "/chat"
  const resolved =
    req instanceof Request
      ? backRedirect(req, safeFallback, options)
      : backRedirect(
          {
            url: req.url,
            headers: {
              get: (name: string) => {
                const hit = req.headers[name.toLowerCase()] ?? req.headers[name]
                return typeof hit === "string" ? hit : null
              }
            }
          },
          safeFallback,
          options
        )
  if (isLoginLoopPath(resolved)) return safeFallback
  return resolved
}

export function sanitizeWebSpanAttributes(
  raw: Readonly<Record<string, unknown>>
): SafeTelemetryAttributes {
  return sanitizeTelemetryAttributes(raw)
}

export function exportSafeWebSpan(input: RawSpanInput): ExportedSpan {
  return exportSafeSpan(input)
}

export function exportSafeWebLogRecord(input: RawLogInput): ExportedLogRecord {
  return exportSafeLogRecord(input)
}

export function scrubWebProviderError(input: ProviderHttpErrorInput | string): string {
  return scrubProviderHttpError(input)
}

export const tracingPolicy = {
  EXPORTED_FIELDS,
  isAllowedField: isAllowedTelemetryField,
  sanitizeAttributes: sanitizeTelemetryAttributes,
  exportSafeSpan,
  exportSafeLogRecord,
  scrubProviderHttpError,
  scrubPath: scrubTelemetryPath,
  scrubSql: scrubTelemetrySql,
  scrubKey: scrubTelemetryKey
} as const
