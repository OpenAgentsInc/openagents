import { Data, Effect } from "effect"
import { HttpClient, HttpClientRequest } from "effect/http"
import type { ConnectorAccessMode } from "@openagentsinc/shared/scoped-connectors.ts"
import {
  applyParameterDefaults,
  type CompiledOpenApiOperation,
  type OpenApiParameterDefaults
} from "./OpenApiCompiler.ts"

/**
 * Pure Effect v4 OpenAPI Operation HTTP Executor.
 *
 * Executes compiled OpenAPI operations through Effect `HttpClient` with:
 *  - Strict `ConnectorAccessMode` enforcement (`read_only` refuses mutations)
 *  - Safe URL construction (path-traversal checks, SSRF / private-IP policy)
 *  - Bounded response reading (byte cap + media-type classification; binary
 *    payloads return metadata instead of base64 blobs)
 *  - Structured error normalization (`401` / `403` / `429` / `5xx`) with
 *    recovery hints that trigger inline `ConnectorActionCard` reconnect flows.
 */

export class OpenApiExecutionError extends Data.TaggedError("OpenApiExecutionError")<{
  readonly code:
    | "read_only_mount"
    | "invalid_input"
    | "network_refused"
    | "oauth_exchange_failed"
    | "upstream_error"
    | "response_too_large"
    | "timeout"
  readonly status: number
  readonly message: string
  readonly retryable: boolean
  readonly recoveryAction?: string | undefined
  readonly provider?: string | undefined
}> {}

export interface OpenApiAuthInjection {
  readonly headers?: Readonly<Record<string, string>> | undefined
  readonly query?: Readonly<Record<string, string>> | undefined
}

export interface ExecuteOpenApiOperationOptions {
  readonly baseUrl: string
  readonly operation: CompiledOpenApiOperation
  readonly input: Record<string, unknown>
  readonly accessMode: ConnectorAccessMode
  readonly provider?: string | undefined
  readonly parameterDefaults?: OpenApiParameterDefaults | undefined
  readonly forceParameterDefaults?: boolean | undefined
  readonly auth?: OpenApiAuthInjection | undefined
  readonly extraHeaders?: Readonly<Record<string, string>> | undefined
  readonly allowedHosts?: ReadonlyArray<string> | undefined
  readonly allowLoopback?: boolean | undefined
  readonly timeoutMs?: number | undefined
  readonly maxResponseBytes?: number | undefined
}

export interface OpenApiExecutionResult {
  readonly status: number
  readonly contentType: string
  readonly mediaKind: "json" | "text" | "binary" | "empty"
  readonly data: unknown
  readonly truncated: boolean
}

const DEFAULT_TIMEOUT_MS = 20_000
const DEFAULT_MAX_RESPONSE_BYTES = 512 * 1024

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v)

export const isLoopbackHost = (hostname: string): boolean => {
  const lower = hostname.toLowerCase().replace(/^\[|\]$/g, "")
  return (
    lower === "localhost" ||
    lower === "::1" ||
    lower === "0.0.0.0" ||
    lower.startsWith("127.")
  )
}

export const isPrivateOrMetadataHost = (hostname: string): boolean => {
  const lower = hostname.toLowerCase().replace(/^\[|\]$/g, "")
  if (
    lower === "metadata.google.internal" ||
    lower === "metadata.goog" ||
    lower === "169.254.169.254" ||
    lower.endsWith(".internal") ||
    lower.endsWith(".local")
  ) {
    return true
  }
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(lower)
  if (ipv4) {
    const a = Number(ipv4[1])
    const b = Number(ipv4[2])
    if (a === 10) return true
    if (a === 172 && b >= 16 && b <= 31) return true
    if (a === 192 && b === 168) return true
    if (a === 169 && b === 254) return true
    if (a === 100 && b >= 64 && b <= 127) return true
    if (a === 0) return true
  }
  if (lower.startsWith("fc") || lower.startsWith("fd") || lower.startsWith("fe80:")) {
    return true
  }
  return false
}

export const validateOutboundTargetUrl = (
  rawUrl: string,
  options?: {
    readonly allowedHosts?: ReadonlyArray<string> | undefined
    readonly allowLoopback?: boolean | undefined
  }
): Effect.Effect<URL, OpenApiExecutionError> => {
  let parsed: URL
  try {
    parsed = new URL(rawUrl)
  } catch {
    return Effect.fail(
      new OpenApiExecutionError({
        code: "network_refused",
        status: 400,
        message: `Invalid target URL '${rawUrl}'`,
        retryable: false
      })
    )
  }

  const host = parsed.hostname.toLowerCase()
  const loopback = isLoopbackHost(host)
  if (parsed.protocol !== "https:" && !(parsed.protocol === "http:" && loopback && options?.allowLoopback)) {
    return Effect.fail(
      new OpenApiExecutionError({
        code: "network_refused",
        status: 400,
        message: `Refused non-HTTPS outbound URL protocol '${parsed.protocol}' for host '${host}'`,
        retryable: false
      })
    )
  }

  if (loopback && !options?.allowLoopback) {
    return Effect.fail(
      new OpenApiExecutionError({
        code: "network_refused",
        status: 403,
        message: `Refused loopback outbound host '${host}'`,
        retryable: false
      })
    )
  }

  if (!loopback && isPrivateOrMetadataHost(host)) {
    return Effect.fail(
      new OpenApiExecutionError({
        code: "network_refused",
        status: 403,
        message: `Refused private or metadata outbound host '${host}'`,
        retryable: false
      })
    )
  }

  if (options?.allowedHosts && options.allowedHosts.length > 0) {
    const normalizedAllowed = options.allowedHosts.map((h) => h.toLowerCase())
    const matched = normalizedAllowed.some((allowed) =>
      allowed.startsWith("*.")
        ? host === allowed.slice(2) || host.endsWith(allowed.slice(1))
        : host === allowed
    )
    if (!matched) {
      return Effect.fail(
        new OpenApiExecutionError({
          code: "network_refused",
          status: 403,
          message: `Outbound host '${host}' is not in connector allowedHosts [${normalizedAllowed.join(", ")}]`,
          retryable: false
        })
      )
    }
  }

  return Effect.succeed(parsed)
}

const classifyMediaKind = (contentType: string): "json" | "text" | "binary" | "empty" => {
  const mime = contentType.split(";")[0]?.trim().toLowerCase() ?? ""
  if (mime === "") return "empty"
  if (mime === "application/json" || mime.endsWith("+json")) return "json"
  if (
    mime.startsWith("text/") ||
    mime === "application/xml" ||
    mime.endsWith("+xml") ||
    mime === "application/javascript"
  ) {
    return "text"
  }
  return "binary"
}

export const executeOpenApiOperation = (
  options: ExecuteOpenApiOperationOptions
): Effect.Effect<OpenApiExecutionResult, OpenApiExecutionError, HttpClient.HttpClient> =>
  Effect.gen(function*() {
    const { operation, accessMode, provider } = options

    // 1. Enforce ConnectorAccessMode fail-closed
    if (accessMode === "read_only" && !operation.readOnlyHint) {
      return yield* Effect.fail(
        new OpenApiExecutionError({
          code: "read_only_mount",
          status: 403,
          message: `Operation '${operation.name}' (${operation.method} ${operation.path}) is blocked on a read_only mount.`,
          retryable: false,
          ...(provider ? { provider } : {})
        })
      )
    }

    // 2. Apply account/mount parameter defaults
    const effectiveInput = applyParameterDefaults(
      operation,
      options.input,
      options.parameterDefaults,
      options.forceParameterDefaults === true
    )

    const pathParams = isRecord(effectiveInput["path"]) ? effectiveInput["path"] : {}
    const queryParams = isRecord(effectiveInput["query"]) ? effectiveInput["query"] : {}
    const headerParams = isRecord(effectiveInput["headers"]) ? effectiveInput["headers"] : {}

    // 3. Validate & substitute path parameters safely
    let resolvedPath = operation.path
    for (const p of operation.parameters) {
      if (p.in !== "path") continue
      const rawVal = pathParams[p.name]
      if (rawVal === undefined || rawVal === null || String(rawVal).trim() === "") {
        return yield* Effect.fail(
          new OpenApiExecutionError({
            code: "invalid_input",
            status: 400,
            message: `Missing required path parameter 'path.${p.name}' for '${operation.name}'.`,
            retryable: false,
            ...(provider ? { provider } : {})
          })
        )
      }
      const strVal = String(rawVal)
      if (strVal.includes("..") || strVal.includes("/") || strVal.includes("\\")) {
        return yield* Effect.fail(
          new OpenApiExecutionError({
            code: "invalid_input",
            status: 400,
            message: `Invalid path parameter 'path.${p.name}': path traversal characters are forbidden.`,
            retryable: false,
            ...(provider ? { provider } : {})
          })
        )
      }
      resolvedPath = resolvedPath.replaceAll(`{${p.name}}`, encodeURIComponent(strVal))
    }

    // Check required query / header parameters
    for (const p of operation.parameters) {
      if (!p.required || p.in === "path") continue
      const bag = p.in === "query" ? queryParams : headerParams
      if (bag[p.name] === undefined || bag[p.name] === null) {
        return yield* Effect.fail(
          new OpenApiExecutionError({
            code: "invalid_input",
            status: 400,
            message: `Missing required ${p.in} parameter '${p.in === "header" ? "headers" : "query"}.${p.name}' for '${operation.name}'.`,
            retryable: false,
            ...(provider ? { provider } : {})
          })
        )
      }
    }

    // 4. Construct and validate outbound target URL
    const cleanBase = options.baseUrl.replace(/\/+$/, "")
    const fullUrlStr = `${cleanBase}${resolvedPath.startsWith("/") ? resolvedPath : `/${resolvedPath}`}`
    const targetUrl = yield* validateOutboundTargetUrl(fullUrlStr, {
      allowedHosts: options.allowedHosts,
      allowLoopback: options.allowLoopback
    })

    for (const p of operation.parameters) {
      if (p.in !== "query") continue
      const val = queryParams[p.name]
      if (val === undefined || val === null) continue
      if (Array.isArray(val)) {
        for (const item of val) targetUrl.searchParams.append(p.name, String(item))
      } else {
        targetUrl.searchParams.set(p.name, String(val))
      }
    }
    if (options.auth?.query) {
      for (const [k, v] of Object.entries(options.auth.query)) {
        targetUrl.searchParams.set(k, v)
      }
    }

    // 5. Build Effect HttpClientRequest
    let req = HttpClientRequest.make(operation.method)(targetUrl.toString())
    req = HttpClientRequest.setHeader(req, "accept", "application/json, text/plain;q=0.9, */*;q=0.5")

    if (options.extraHeaders) {
      for (const [k, v] of Object.entries(options.extraHeaders)) {
        req = HttpClientRequest.setHeader(req, k, v)
      }
    }
    for (const p of operation.parameters) {
      if (p.in !== "header") continue
      const val = headerParams[p.name]
      if (val === undefined || val === null) continue
      req = HttpClientRequest.setHeader(req, p.name, String(val))
    }
    if (options.auth?.headers) {
      for (const [k, v] of Object.entries(options.auth.headers)) {
        req = HttpClientRequest.setHeader(req, k, v)
      }
    }

    if (operation.requestBody) {
      const bodyVal = effectiveInput["body"]
      if (bodyVal === undefined && operation.requestBody.required) {
        return yield* Effect.fail(
          new OpenApiExecutionError({
            code: "invalid_input",
            status: 400,
            message: `Missing required request body 'body' for '${operation.name}'.`,
            retryable: false,
            ...(provider ? { provider } : {})
          })
        )
      }
      if (bodyVal !== undefined) {
        if (operation.requestBody.mediaType.toLowerCase().includes("x-www-form-urlencoded") && isRecord(bodyVal)) {
          const form = new URLSearchParams()
          for (const [k, v] of Object.entries(bodyVal)) {
            if (v !== undefined && v !== null) form.set(k, String(v))
          }
          req = HttpClientRequest.bodyText(req, form.toString(), "application/x-www-form-urlencoded")
        } else {
          req = HttpClientRequest.bodyText(req, JSON.stringify(bodyVal), "application/json")
        }
      }
    }

    // 6. Execute with hard timeout & bounded response size
    const client = yield* HttpClient.HttpClient
    const timeoutMs = Math.max(500, options.timeoutMs ?? DEFAULT_TIMEOUT_MS)
    const maxBytes = Math.max(1024, options.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES)

    const responseOpt = yield* client.execute(req).pipe(
      Effect.mapError((err) =>
        new OpenApiExecutionError({
          code: "upstream_error",
          status: 502,
          message: `Upstream request failed for '${operation.name}': ${err instanceof Error ? err.message : String(err)}`,
          retryable: operation.readOnlyHint,
          ...(provider ? { provider } : {})
        })
      ),
      Effect.timeoutOption(timeoutMs)
    )

    if (responseOpt._tag === "None") {
      return yield* Effect.fail(
        new OpenApiExecutionError({
          code: "timeout",
          status: 504,
          message: `Operation '${operation.name}' timed out after ${timeoutMs}ms.`,
          retryable: operation.readOnlyHint,
          ...(provider ? { provider } : {})
        })
      )
    }

    const response = responseOpt.value
    const contentType = response.headers["content-type"] ?? ""
    const contentLengthHeader = response.headers["content-length"]
    const declaredLength = contentLengthHeader ? Number(contentLengthHeader) : Number.NaN
    if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
      return yield* Effect.fail(
        new OpenApiExecutionError({
          code: "response_too_large",
          status: 413,
          message: `Response for '${operation.name}' (${declaredLength} bytes) exceeds limit (${maxBytes} bytes).`,
          retryable: false,
          ...(provider ? { provider } : {})
        })
      )
    }

    const rawBytes = yield* response.arrayBuffer.pipe(
      Effect.map((buf) => new Uint8Array(buf)),
      Effect.mapError((err) =>
        new OpenApiExecutionError({
          code: "upstream_error",
          status: 502,
          message: `Failed reading upstream response body: ${err instanceof Error ? err.message : String(err)}`,
          retryable: operation.readOnlyHint,
          ...(provider ? { provider } : {})
        })
      )
    )

    const truncated = rawBytes.byteLength > maxBytes
    const boundedBytes = truncated ? rawBytes.subarray(0, maxBytes) : rawBytes
    const mediaKind =
      rawBytes.byteLength === 0
        ? "empty"
        : classifyMediaKind(contentType)

    // 7. Normalize HTTP error responses cleanly (401 -> oauth_exchange_failed for inline ConnectorActionCard)
    if (response.status >= 400) {
      const preview =
        mediaKind === "binary"
          ? `[binary ${contentType}, ${rawBytes.byteLength} bytes]`
          : new TextDecoder().decode(boundedBytes).slice(0, 400).trim()
      if (response.status === 401) {
        return yield* Effect.fail(
          new OpenApiExecutionError({
            code: "oauth_exchange_failed",
            status: 401,
            message: `OAuth token refresh failed or unauthorized for ${provider ?? "connector"} (HTTP 401): ${preview || "Unauthorized"}`,
            retryable: false,
            recoveryAction: "reconnect",
            ...(provider ? { provider } : {})
          })
        )
      }
      return yield* Effect.fail(
        new OpenApiExecutionError({
          code: "upstream_error",
          status: response.status,
          message: `Upstream ${operation.name} returned HTTP ${response.status}: ${preview || "Error"}`,
          retryable: response.status === 429 || response.status >= 500,
          ...(provider ? { provider } : {})
        })
      )
    }

    if (mediaKind === "empty") {
      return { status: response.status, contentType, mediaKind: "empty", data: null, truncated: false }
    }
    if (mediaKind === "binary") {
      return {
        status: response.status,
        contentType,
        mediaKind: "binary",
        data: {
          binary: true,
          contentType,
          byteLength: rawBytes.byteLength
        },
        truncated
      }
    }

    const text = new TextDecoder().decode(boundedBytes)
    if (mediaKind === "json") {
      if (truncated) {
        return {
          status: response.status,
          contentType,
          mediaKind: "text",
          data: `${text}… [truncated ${rawBytes.byteLength} bytes to ${maxBytes} bytes]`,
          truncated: true
        }
      }
      try {
        return {
          status: response.status,
          contentType,
          mediaKind: "json",
          data: JSON.parse(text),
          truncated: false
        }
      } catch {
        return { status: response.status, contentType, mediaKind: "text", data: text, truncated: false }
      }
    }

    return {
      status: response.status,
      contentType,
      mediaKind: "text",
      data: truncated ? `${text}… [truncated ${rawBytes.byteLength} bytes to ${maxBytes} bytes]` : text,
      truncated
    }
  })
