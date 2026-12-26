/**
 * Isomorphic `Effect.Schema` Request/Client Validation & Regex-Free `precognitive(schema)`
 * Middleware (`@openagentsinc/effuse/server/validation`).
 *
 * ZERO dynamic `new RegExp(...)` compilation on `Precognition-Validate-Only` headers —
 * 100% immune to ReDoS CPU amplification.
 */
import { Effect, Result, Schema } from "effect"
import {
  type ClientValidationResult,
  filterFieldErrorsByPatterns,
  formatSchemaIssueToFieldMap,
  matchesPrecognitionPattern,
  parsePrecognitionValidateOnly,
  summarizeValidationErrors,
  validateSchemaClient
} from "../clientValidation.js"
import {
  EffuseResponse,
  Middleware,
  type MiddlewareDefinition,
  type RequestContext
} from "./middleware.js"

export {
  type ClientValidationResult,
  filterFieldErrorsByPatterns,
  formatSchemaIssueToFieldMap,
  matchesPrecognitionPattern,
  parsePrecognitionValidateOnly,
  summarizeValidationErrors,
  validateSchemaClient
}

export class ValidationError extends Schema.TaggedError<ValidationError>()(
  "ValidationError",
  {
    message: Schema.String,
    errors: Schema.Record(Schema.String, Schema.Array(Schema.String))
  }
) {}

export type Valid<S extends Schema.Constraint> = S["Type"]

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
            return EffuseResponse.json(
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

          return EffuseResponse.noContent({
            Precognition: "true",
            "Precognition-Success": "true",
            Vary: "Precognition"
          })
        }

        if (Result.isFailure(decodedRes)) {
          return yield* decodedRes.failure
        }
        if (options?.refine) {
          yield* options.refine(decodedRes.success, ctx)
        }
        const response = yield* next(ctx.withValidated(decodedRes.success)) as Effect.Effect<
          EffuseResponse,
          ValidationError,
          S["DecodingServices"] | R
        >
        return response.withHeader("Vary", "Precognition")
      })
  })
}
