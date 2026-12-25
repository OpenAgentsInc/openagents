/**
 * Isomorphic `Effect.Schema` Request/Client Validation & Regex-Free `precognitive(schema)`
 * Middleware (`#15085`, `docs/validation.md`).
 *
 * ZERO dynamic `new RegExp(...)` compilation on `Precognition-Validate-Only` headers —
 * 100% immune to ReDoS CPU amplification.
 */
import { Effect, Result, Schema, SchemaIssue } from "effect"
import {
  CoalesceResponse,
  matchSingleSegmentWildcard,
  Middleware,
  type MiddlewareDefinition,
  type RequestContext
} from "./middleware.js"

export class ValidationError extends Schema.TaggedError<ValidationError>()(
  "ValidationError",
  {
    message: Schema.String,
    errors: Schema.Record(Schema.String, Schema.Array(Schema.String))
  }
) {}

export type Valid<S extends Schema.Constraint> = S["Type"]

/**
 * Pure deterministic segment/wildcard matcher for `Precognition-Validate-Only` patterns
 * (`users.*.email`, `tags.*`, `slug`). Uses ZERO regular expressions!
 */
export function matchesPrecognitionPattern(fieldPath: string, rawPattern: string): boolean {
  const pattern = rawPattern.trim()
  if (pattern.length === 0 || pattern.length > 256) return false
  if (pattern === "*") return true

  const fieldSegs = fieldPath.split(".").filter((s) => s.length > 0)
  const patSegs = pattern.split(".").filter((s) => s.length > 0)
  if (fieldSegs.length === 0 || patSegs.length === 0 || patSegs.length > 32) {
    return false
  }

  // Exact segment-by-segment match (with `*` wildcard support per segment, e.g. `users.*.email`, `tags.*`)
  if (fieldSegs.length === patSegs.length) {
    for (let i = 0; i < patSegs.length; i++) {
      if (!matchSingleSegmentWildcard(fieldSegs[i] ?? "", patSegs[i] ?? "")) {
        return false
      }
    }
    return true
  }

  // Prefix container match ONLY when pattern has no deeper mismatching segments
  // (e.g. `Precognition-Validate-Only: tags` includes `tags.0`, whereas `users.*.email` does NOT match `users.0.name`)
  if (fieldSegs.length > patSegs.length) {
    for (let i = 0; i < patSegs.length; i++) {
      if (!matchSingleSegmentWildcard(fieldSegs[i] ?? "", patSegs[i] ?? "")) {
        return false
      }
    }
    return true
  }

  return false
}

export function parsePrecognitionValidateOnly(
  headerValue: string | undefined
): ReadonlyArray<string> {
  if (!headerValue) return []
  const out: Array<string> = []
  const parts = headerValue.split(",")
  // Cap maximum patterns at 64 so oversized headers stay O(1)-bounded
  const limit = Math.min(parts.length, 64)
  for (let i = 0; i < limit; i++) {
    const trimmed = (parts[i] ?? "").trim()
    if (trimmed.length > 0 && trimmed.length <= 256) {
      out.push(trimmed)
    }
  }
  return out
}

export function filterFieldErrorsByPatterns(
  errors: Readonly<Record<string, ReadonlyArray<string>>>,
  onlyPatterns: ReadonlyArray<string>
): Record<string, ReadonlyArray<string>> {
  if (onlyPatterns.length === 0) {
    const copy: Record<string, ReadonlyArray<string>> = {}
    for (const [k, v] of Object.entries(errors)) {
      copy[k] = v
    }
    return copy
  }
  const filtered: Record<string, ReadonlyArray<string>> = {}
  for (const [fieldPath, messages] of Object.entries(errors)) {
    if (onlyPatterns.some((pat) => matchesPrecognitionPattern(fieldPath, pat))) {
      filtered[fieldPath] = messages
    }
  }
  return filtered
}

export function summarizeValidationErrors(
  errors: Readonly<Record<string, ReadonlyArray<string>>>
): string {
  const allMessages: Array<string> = []
  for (const msgs of Object.values(errors)) {
    for (const m of msgs) {
      allMessages.push(m)
    }
  }
  const first = allMessages[0] ?? "The given data was invalid."
  if (allMessages.length <= 1) {
    return first
  }
  const extraCount = allMessages.length - 1
  return `${first} (and ${extraCount} more error${extraCount === 1 ? "" : "s"})`
}

function formatSchemaIssueToFieldMap(
  issue: SchemaIssue.Issue
): Record<string, ReadonlyArray<string>> {
  const formatted = SchemaIssue.makeFormatterStandardSchemaV1()(issue)
  const grouped = new Map<string, Array<string>>()

  for (const item of formatted.issues) {
    const pathSegments: Array<string> = []
    for (const seg of item.path ?? []) {
      if (typeof seg === "object" && seg !== null && "key" in seg) {
        pathSegments.push(String(seg.key))
      } else {
        pathSegments.push(String(seg))
      }
    }
    const key = pathSegments.length > 0 ? pathSegments.join(".") : "_root"
    const existing = grouped.get(key)
    if (existing) {
      if (!existing.includes(item.message)) {
        existing.push(item.message)
      }
    } else {
      grouped.set(key, [item.message])
    }
  }

  const out: Record<string, ReadonlyArray<string>> = {}
  for (const [k, msgs] of grouped.entries()) {
    out[k] = msgs
  }
  return out
}

export type ClientValidationResult<T> =
  | {
      readonly ok: true
      readonly value: T
      readonly errors: Readonly<Record<string, ReadonlyArray<string>>>
    }
  | {
      readonly ok: false
      readonly message: string
      readonly errors: Readonly<Record<string, ReadonlyArray<string>>>
    }

/**
 * Pure synchronous isomorphic client form validator backed by the exact same `Effect.Schema`
 * used on the server (`0` server I/O dependencies).
 */
export function validateSchemaClient<S extends Schema.ConstraintDecoder<unknown>>(
  schema: S,
  payload: unknown,
  options?: { readonly onlyFields?: ReadonlyArray<string> | undefined }
): ClientValidationResult<S["Type"]> {
  const res = Schema.decodeUnknownResult(schema)(payload, { errors: "all" })
  if (Result.isSuccess(res)) {
    return { ok: true, value: res.success, errors: {} }
  }
  const allErrors = formatSchemaIssueToFieldMap(res.failure.issue)
  const scopedErrors =
    options?.onlyFields && options.onlyFields.length > 0
      ? filterFieldErrorsByPatterns(allErrors, options.onlyFields)
      : allErrors
  return {
    ok: false,
    message: summarizeValidationErrors(scopedErrors),
    errors: scopedErrors
  }
}

/**
 * Decodes `payload` against `schema` inside an Effect handler/service, mapping any
 * `SchemaError` to a structured `422` `ValidationError` (`{ message, errors }`).
 */
export function validateInput<S extends Schema.Constraint>(
  schema: S,
  payload: unknown
): Effect.Effect<S["Type"], ValidationError, S["DecodingServices"]> {
  return Schema.decodeUnknownEffect(schema)(payload, { errors: "all" }).pipe(
    Effect.mapError((schemaErr) => {
      const errors = formatSchemaIssueToFieldMap(schemaErr.issue)
      return new ValidationError({
        message: summarizeValidationErrors(errors),
        errors
      })
    })
  )
}

export function validateRequest<S extends Schema.Constraint>(
  ctx: RequestContext,
  schema: S,
  source: "body" | "query" | "auto" = "auto"
): Effect.Effect<S["Type"], ValidationError, S["DecodingServices"]> {
  const method = ctx.request.method.toUpperCase()
  const useQuery =
    source === "query" || (source === "auto" && (method === "GET" || method === "HEAD"))
  return validateInput(schema, useQuery ? ctx.parsedQuery : ctx.body)
}

export interface PrecognitiveOptions<T, R = never> {
  readonly source?: "body" | "query" | "auto" | undefined
  readonly refine?: ((value: T, ctx: RequestContext) => Effect.Effect<void, ValidationError, R>) | undefined
}

function mergeValidationMaps(
  a: Readonly<Record<string, ReadonlyArray<string>>>,
  b: Readonly<Record<string, ReadonlyArray<string>>>
): Record<string, ReadonlyArray<string>> {
  const merged: Record<string, Array<string>> = {}
  for (const [k, msgs] of Object.entries(a)) {
    merged[k] = [...msgs]
  }
  for (const [k, msgs] of Object.entries(b)) {
    const existing = merged[k] ?? []
    for (const m of msgs) {
      if (!existing.includes(m)) existing.push(m)
    }
    merged[k] = existing
  }
  return merged
}

/**
 * Precognition route middleware (`Precognition: true` + `Precognition-Validate-Only`):
 * - Short-circuits with `204 No Content` (`Precognition: true`, `Precognition-Success: true`, `Vary: Precognition`)
 *   when valid, WITHOUT executing the downstream route handler!
 * - Short-circuits with `422 Unprocessable Content` (`Precognition: true`, `Vary: Precognition`, `{ message, errors }`)
 *   when invalid, filtered deterministically by `Precognition-Validate-Only` with ZERO dynamic regexes!
 */
export function precognitive<S extends Schema.Constraint, R = never>(
  schema: S,
  options?: PrecognitiveOptions<S["Type"], R> | undefined
): MiddlewareDefinition<ValidationError, S["DecodingServices"] | R> {
  return Middleware.define({
    name: "precognitive",
    handle: (ctx, next) =>
      Effect.gen(function* () {
        const isPrecog = ctx.request.isPrecognitive()
        const method = ctx.request.method.toUpperCase()
        const source = options?.source ?? "auto"
        const useQuery =
          source === "query" || (source === "auto" && (method === "GET" || method === "HEAD"))
        const rawInput = useQuery ? ctx.parsedQuery : ctx.body

        const decodedRes = yield* Effect.result(validateInput(schema, rawInput))

        if (isPrecog) {
          const onlyPatterns = parsePrecognitionValidateOnly(
            ctx.request.header("precognition-validate-only")
          )
          let collectedErrors: Record<string, ReadonlyArray<string>> = {}

          if (Result.isFailure(decodedRes)) {
            collectedErrors = decodedRes.failure.errors
          } else if (options?.refine) {
            const refineRes = yield* Effect.result(options.refine(decodedRes.success, ctx))
            if (Result.isFailure(refineRes)) {
              collectedErrors = mergeValidationMaps(collectedErrors, refineRes.failure.errors)
            }
          }

          const relevantErrors = filterFieldErrorsByPatterns(collectedErrors, onlyPatterns)
          if (Object.keys(relevantErrors).length > 0) {
            return CoalesceResponse.json(
              {
                message: summarizeValidationErrors(relevantErrors),
                errors: relevantErrors
              },
              {
                status: 422,
                headers: {
                  Precognition: "true",
                  Vary: "Precognition"
                }
              }
            )
          }

          return CoalesceResponse.noContent({
            Precognition: "true",
            "Precognition-Success": "true",
            Vary: "Precognition"
          })
        }

        // Standard (non-Precognition) submission: validate full schema + refine, then invoke handler
        if (Result.isFailure(decodedRes)) {
          return yield* decodedRes.failure
        }
        if (options?.refine) {
          yield* options.refine(decodedRes.success, ctx)
        }
        const response = yield* next(ctx.withValidated(decodedRes.success)) as Effect.Effect<
          CoalesceResponse,
          ValidationError,
          S["DecodingServices"] | R
        >
        return response.withHeader("Vary", "Precognition")
      })
  })
}
