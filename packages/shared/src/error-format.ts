import { Effect, Option, Schema } from "effect"

const JsonRecordSchema = Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown))
const decodeJsonRecordOption = Schema.decodeUnknownOption(JsonRecordSchema)

/**
 * Parses raw HTTP / JSON / stream / sandbox worker error strings into
 * human-readable headlines, actionable summaries, error codes, and structured
 * diagnostic details so users never see ugly raw JSON blobs like
 * `{"error":"Service Unavailable"}`.
 */

export interface StructuredCommandErrorPayload {
  readonly kind: "oa_http_error"
  readonly status?: number | undefined
  readonly statusText?: string | undefined
  readonly method?: string | undefined
  readonly url?: string | undefined
  readonly message: string
  readonly rawBody?: string | undefined
  readonly timestamp?: string | undefined
}

export interface FormattedUiError {
  readonly title: string
  readonly summary: string
  readonly code?: string | undefined
  readonly details: string
}

const STRUCTURED_PREFIX = "__OA_ERR__:"

export const encodeCommandError = (payload: Omit<StructuredCommandErrorPayload, "kind">): string => {
  const full: StructuredCommandErrorPayload = {
    kind: "oa_http_error",
    ...payload
  }
  return `${STRUCTURED_PREFIX}${JSON.stringify(full)}`
}

export const extractMessageFromRawBody = (raw: string): string => {
  const trimmed = raw.trim()
  if (trimmed.length === 0) return ""
  if (trimmed.startsWith("{")) {
    const decoded = decodeJsonRecordOption(trimmed)
    if (Option.isSome(decoded)) {
      const parsed = decoded.value
      for (const key of ["error", "message", "detail", "reason"]) {
        const val = parsed[key]
        if (typeof val === "string" && val.trim().length > 0) {
          return val.trim()
        }
        if (typeof val === "object" && val !== null) {
          const nested = (val as Record<string, unknown>)["message"]
          if (typeof nested === "string" && nested.trim().length > 0) {
            return nested.trim()
          }
        }
      }
    }
  }
  return trimmed
}

const parseStructured = (raw: string): StructuredCommandErrorPayload | null => {
  if (!raw.startsWith(STRUCTURED_PREFIX)) return null
  const decoded = decodeJsonRecordOption(raw.slice(STRUCTURED_PREFIX.length))
  if (Option.isSome(decoded)) {
    const parsed = decoded.value
    if (parsed["kind"] === "oa_http_error" && typeof parsed["message"] === "string") {
      return parsed as unknown as StructuredCommandErrorPayload
    }
  }
  return null
}

const detectHttpStatus = (text: string, explicitStatus?: number): number | undefined => {
  if (typeof explicitStatus === "number" && Number.isFinite(explicitStatus) && explicitStatus > 0) {
    return explicitStatus
  }
  const m = /\b(?:HTTP\s*|status[=:\s]+|\()([45]\d{2})\b/i.exec(text)
  if (m && m[1]) return Number(m[1])
  if (/service unavailable/i.test(text)) return 503
  if (/bad gateway/i.test(text)) return 502
  if (/gateway timeout|timed out/i.test(text)) return 504
  if (/concurrency limit|too many requests|rate limit/i.test(text)) return 429
  return undefined
}

export const formatUiError = (
  raw: string,
  context?: {
    readonly source?: "composer" | "worker" | "stream" | undefined
    readonly sessionId?: string | undefined
  }
): FormattedUiError => {
  const structured = parseStructured(raw)
  const rawBodyRaw = structured?.rawBody ?? (structured ? undefined : raw)
  const stripLegacyAdvice = (s: string): string =>
    s
      .replace(
        /\s*If generating a large file write or edit,\s*split it into smaller incremental steps\.?/gi,
        ""
      )
      .trim()
  const rawBody = rawBodyRaw !== undefined ? stripLegacyAdvice(rawBodyRaw) : undefined
  const rawUnwrapped = structured
    ? extractMessageFromRawBody(structured.message) || extractMessageFromRawBody(structured.rawBody ?? "")
    : extractMessageFromRawBody(raw)
  const unwrapped = stripLegacyAdvice(rawUnwrapped)
  const status = detectHttpStatus(`${unwrapped} ${rawBody ?? ""}`, structured?.status)
  const lower = unwrapped.toLowerCase()

  let title = "Request failed"
  let summary = unwrapped || "An unexpected error occurred."
  let code = status !== undefined ? `HTTP ${status}` : undefined

  if (status === 503 || lower.includes("service unavailable")) {
    title = "Cloud sandbox temporarily unavailable"
    summary =
      "The sandbox restarted or was briefly busy while starting your request. Your conversation history is safe — wait a few seconds or retry."
    code = code ?? "HTTP 503"
  } else if (status === 502 || status === 504 || lower.includes("gateway") || lower.includes("timed out")) {
    title = "Sandbox gateway timeout"
    summary =
      "The sandbox took too long to respond to this request. If the turn already started, it will keep streaming automatically; otherwise retry."
    code = code ?? (status ? `HTTP ${status}` : "TIMEOUT")
  } else if (status === 429 || lower.includes("concurrency limit") || lower.includes("rate")) {
    title = "Too many active sandboxes"
    summary = unwrapped.includes("running")
      ? `${unwrapped} Stop or wait for an active chat to finish, then retry.`
      : "Your account hit the active sandbox or rate limit. Wait a moment for another turn to finish, then retry."
    code = code ?? "HTTP 429"
  } else if (status === 401 || status === 403 || lower.includes("unauthorized")) {
    title = "Authentication required"
    summary = "Your session expired or lacks access for this action. Refresh or log in again."
    code = code ?? (status ? `HTTP ${status}` : "AUTH")
  } else if (
    context?.source === "stream" ||
    lower.startsWith("stream error:") ||
    lower.includes("cannot connect to sandbox stream")
  ) {
    title = "Live connection interrupted"
    summary =
      "Lost connection to the live session stream. Reconnecting automatically — refresh if updates stall."
    code = code ?? "STREAM"
  } else if (lower.includes("failed to fetch") || lower.includes("networkerror") || lower.includes("load failed")) {
    title = "Network error"
    summary = "Could not reach openagents.com. Check your connection and retry."
    code = "NETWORK"
  } else if (lower.includes("restarted mid-turn") || lower.includes("interrupted")) {
    title = "Sandbox restarted"
    summary = unwrapped
    code = code ?? "SANDBOX"
  } else if (context?.source === "worker") {
    title = "Agent turn error"
    summary = unwrapped || "The agent encountered an error during this turn."
  }

  const detailLines: Array<string> = []
  if (code) detailLines.push(`Code: ${code}`)
  if (structured?.method && structured?.url) {
    detailLines.push(`Endpoint: ${structured.method} ${structured.url}`)
  }
  if (context?.sessionId) {
    detailLines.push(`Session: ${context.sessionId}`)
  }
  if (context?.source) {
    detailLines.push(`Source: ${context.source}`)
  }
  if (structured?.timestamp) {
    detailLines.push(`Time: ${structured.timestamp}`)
  }
  if (unwrapped.length > 0) {
    detailLines.push(`Message: ${unwrapped}`)
  }
  if (rawBody && rawBody.trim().length > 0 && rawBody.trim() !== unwrapped) {
    detailLines.push(`Raw response: ${rawBody.trim()}`)
  }

  return {
    title,
    summary,
    ...(code !== undefined ? { code } : {}),
    details: detailLines.join("\n")
  }
}

const isNonFatalDebugEnabled = (): boolean => {
  try {
    if (typeof process !== "undefined" && process.env) {
      const flag = process.env["OA_DEBUG_ERRORS"] ?? process.env["DEBUG"]
      return flag === "1" || flag === "true" || Boolean(flag && flag.includes("openagents"))
    }
    if (typeof globalThis !== "undefined") {
      return Boolean((globalThis as Record<string, unknown>)["__OA_DEBUG_ERRORS__"])
    }
  } catch {
    return false
  }
  return false
}

/**
 * Records a non-fatal caught error in structured debug logs when `OA_DEBUG_ERRORS=1`
 * (or `DEBUG` / `globalThis.__OA_DEBUG_ERRORS__`) is enabled, eliminating silent empty
 * `catch {}` blocks without altering non-fatal recovery semantics (#14521).
 */
export const recordNonFatalError = (
  scope: string,
  error: unknown,
  detail?: string
): void => {
  if (!isNonFatalDebugEnabled()) return
  const message = error instanceof Error ? error.message : String(error)
  const suffix = detail ? ` (${detail})` : ""
  console.debug(`[${scope}] non-fatal error${suffix}: ${message}`)
}

/** Effectful variant routing non-fatal errors to `Effect.logDebug` (#14521). */
export const recordNonFatalErrorEffect = (
  scope: string,
  error: unknown,
  detail?: string
): Effect.Effect<void> => {
  const message = error instanceof Error ? error.message : String(error)
  const suffix = detail ? ` (${detail})` : ""
  return Effect.logDebug(`[${scope}] non-fatal error${suffix}: ${message}`)
}
