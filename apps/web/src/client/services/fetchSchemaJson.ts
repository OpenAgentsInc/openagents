import { Data, Effect, Option, Schema } from "effect"

/**
 * Schema for standard OpenAgents JSON error envelopes (`{ error?, message?, code? }`).
 */
export const HttpErrorEnvelopeSchema = Schema.Struct({
  error: Schema.optional(Schema.Unknown),
  message: Schema.optional(Schema.Unknown),
  code: Schema.optional(Schema.Unknown)
})
export type HttpErrorEnvelope = typeof HttpErrorEnvelopeSchema.Type

const HttpErrorEnvelopeFromJson = Schema.fromJsonString(HttpErrorEnvelopeSchema)

export interface HttpErrorDetail {
  readonly message: string
  readonly status: number
  readonly code?: string | undefined
}

/**
 * Typed HTTP JSON error preserving `status`, optional error `code`, and classification
 * helpers (`isUnauthorized`, `isForbidden`, `isServerError`) so `401`, `403`, and `5xx`
 * failures are never silently masked as empty data.
 */
export class HttpJsonError extends Data.TaggedError("HttpJsonError")<{
  readonly message: string
  readonly status: number
  readonly code: string | undefined
}> {
  constructor(detail: HttpErrorDetail) {
    super({ message: detail.message, status: detail.status, code: detail.code })
  }

  get isUnauthorized(): boolean {
    return this.status === 401
  }

  get isForbidden(): boolean {
    return this.status === 403
  }

  get isServerError(): boolean {
    return this.status >= 500 && this.status <= 599
  }
}

const nonEmptyTrimmedString = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined

/**
 * Parse an error message and optional error code from a raw HTTP body string
 * using `effect/Schema` (`HttpErrorEnvelopeFromJson`) with safe plain-text fallback.
 */
export const parseErrorDetailFromText = (
  rawText: string,
  status: number,
  fallback: string,
  opts?: { readonly allowPlainTextFallback?: boolean | undefined }
): HttpErrorDetail => {
  const trimmed = rawText.trim()
  if (trimmed.length > 0) {
    const decoded = Schema.decodeUnknownOption(HttpErrorEnvelopeFromJson)(trimmed)
    if (Option.isSome(decoded)) {
      const errMsg =
        nonEmptyTrimmedString(decoded.value.error) ??
        nonEmptyTrimmedString(decoded.value.message)
      const code = nonEmptyTrimmedString(decoded.value.code)
      if (errMsg !== undefined) {
        return {
          message: errMsg,
          status,
          ...(code !== undefined ? { code } : {})
        }
      }
      if (code !== undefined) {
        return { message: fallback, status, code }
      }
    } else if (opts?.allowPlainTextFallback === true) {
      return {
        message: rawText.slice(0, 200) || fallback,
        status
      }
    }
  }
  return { message: fallback, status }
}

/**
 * Read a failed `Response` body once and extract `{ message, status, code }`
 * without any unvalidated `(await res.json()) as ...` casts.
 */
export const readHttpErrorDetail = async (
  res: Response,
  fallback?: string,
  opts?: { readonly allowPlainTextFallback?: boolean | undefined }
): Promise<HttpErrorDetail> => {
  const resolvedFallback =
    fallback !== undefined && fallback.length > 0
      ? fallback
      : `HTTP ${res.status}`
  const text = await res.text().catch(() => "")
  return parseErrorDetailFromText(text, res.status, resolvedFallback, opts)
}

/**
 * Extract a human-readable error message from a non-OK `Response` using `effect/Schema`.
 * Falls back to `${fallback} (HTTP ${res.status})` when `fallback` does not already
 * mention the HTTP status, matching existing query/command error messages.
 */
export const parseHttpErrorMessage = async (
  res: Response,
  fallback: string,
  opts?: {
    readonly appendStatusToFallback?: boolean | undefined
    readonly allowPlainTextFallback?: boolean | undefined
  }
): Promise<string> => {
  const appendStatus = opts?.appendStatusToFallback ?? true
  const resolvedFallback = appendStatus ? `${fallback} (HTTP ${res.status})` : fallback
  const detail = await readHttpErrorDetail(res, resolvedFallback, {
    allowPlainTextFallback: opts?.allowPlainTextFallback
  })
  return detail.message
}

/**
 * Read `res.json()` as `unknown` and validate it synchronously against `schema`.
 */
export const decodeResponseJson = async <A>(
  res: Response,
  schema: Schema.Decoder<A, never>
): Promise<A> => {
  const raw: unknown = await res.json()
  return Schema.decodeUnknownSync(schema)(raw)
}

/**
 * Best-effort variant of `decodeResponseJson` for endpoints whose `200 OK` body
 * may legitimately be empty (e.g. `{}` or `204`), returning `fallback()` if body
 * parsing or schema decoding fails AFTER `res.ok` has already been verified.
 */
export const decodeResponseJsonOrElse = async <A>(
  res: Response,
  schema: Schema.Decoder<A, never>,
  fallback: () => NoInfer<A>
): Promise<A> => {
  try {
    const raw: unknown = await res.json()
    const decoded = Schema.decodeUnknownOption(schema)(raw)
    return Option.isSome(decoded) ? decoded.value : fallback()
  } catch {
    return fallback()
  }
}

export interface FetchSchemaJsonOptions extends RequestInit {
  readonly errorFallback?: string | undefined
  readonly appendStatusToFallback?: boolean | undefined
  readonly allowPlainTextErrorFallback?: boolean | undefined
}

/**
 * Fetch `url`, verify `res.ok` FIRST (throwing `HttpJsonError` carrying `res.status`
 * and optional `code` so `401` and `5xx` are never swallowed as empty state), and
 * decode the JSON response body via `effect/Schema`.
 */
export const fetchSchemaJson = async <A>(
  url: string,
  schema: Schema.Decoder<A, never>,
  options?: FetchSchemaJsonOptions
): Promise<A> => {
  const {
    errorFallback,
    appendStatusToFallback,
    allowPlainTextErrorFallback,
    headers,
    ...restInit
  } = options ?? {}

  const mergedHeaders = new Headers(headers)
  if (!mergedHeaders.has("accept")) {
    mergedHeaders.set("accept", "application/json")
  }

  const res = await fetch(url, {
    ...restInit,
    headers: mergedHeaders
  })

  if (!res.ok) {
    const baseFallback =
      errorFallback !== undefined && errorFallback.length > 0
        ? appendStatusToFallback === false
          ? errorFallback
          : `${errorFallback} (HTTP ${res.status})`
        : `HTTP ${res.status}`
    const detail = await readHttpErrorDetail(res, baseFallback, {
      allowPlainTextFallback: allowPlainTextErrorFallback ?? errorFallback === undefined
    })
    throw new HttpJsonError(detail)
  }

  return decodeResponseJson(res, schema)
}

/**
 * `Effect`-returning variant of `fetchSchemaJson` failing with `HttpJsonError`
 * on transport errors, non-OK HTTP statuses (`401`, `403`, `4xx`, `5xx`), or
 * `effect/Schema` validation mismatches.
 */
export const fetchSchemaJsonEffect = <A>(
  url: string,
  schema: Schema.Decoder<A, never>,
  options?: FetchSchemaJsonOptions
): Effect.Effect<A, HttpJsonError> =>
  Effect.tryPromise({
    try: () => fetchSchemaJson(url, schema, options),
    catch: (err) =>
      err instanceof HttpJsonError
        ? err
        : new HttpJsonError({
            message: err instanceof Error ? err.message : String(err),
            status: 0
          })
  })
