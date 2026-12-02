import { randomUUID } from "node:crypto"
import { Context, Data, Effect, Layer, Schema } from "effect"
import { assertSecureMcpEndpoint, type InsecureEndpointError } from "../OAuthPolicy.ts"
import {
  McpRequestState,
  type RequestStateBinding,
  type RequestStateError,
  type RequestStateSchema
} from "../RequestState.ts"

/**
 * Pure Effect MCP `2026-07-28` Multi-Round-Trip Elicitation (`elicitation/create`)
 * engine supporting BOTH form-mode (typed JSON Schema subset) and URL-mode
 * (`elicitationId` + `notifications/elicitation/complete`) flows backed by
 * AES-256-GCM AAD-bound `McpRequestState`.
 */

export const ElicitationFieldSchema = Schema.Struct({
  type: Schema.Literals(["string", "number", "integer", "boolean"]),
  title: Schema.optional(Schema.String),
  description: Schema.optional(Schema.String),
  default: Schema.optional(Schema.Union([Schema.String, Schema.Number, Schema.Boolean])),
  enum: Schema.optional(Schema.Array(Schema.String)),
  enumNames: Schema.optional(Schema.Array(Schema.String)),
  minLength: Schema.optional(Schema.Number),
  maxLength: Schema.optional(Schema.Number),
  minimum: Schema.optional(Schema.Number),
  maximum: Schema.optional(Schema.Number),
  format: Schema.optional(Schema.Literals(["email", "uri", "date", "date-time"]))
})

export type ElicitationField = typeof ElicitationFieldSchema.Type

export const ElicitationObjectSchema = Schema.Struct({
  type: Schema.Literal("object"),
  properties: Schema.Record(Schema.String, ElicitationFieldSchema),
  required: Schema.optional(Schema.Array(Schema.String))
})

export type ElicitationObject = typeof ElicitationObjectSchema.Type

export const FormElicitationParamsSchema = Schema.Struct({
  mode: Schema.optional(Schema.Literal("form")),
  message: Schema.String,
  requestedSchema: ElicitationObjectSchema
})

export type FormElicitationParams = typeof FormElicitationParamsSchema.Type

export const UrlElicitationParamsSchema = Schema.Struct({
  mode: Schema.Literal("url"),
  elicitationId: Schema.String,
  url: Schema.String,
  message: Schema.String
})

export type UrlElicitationParams = typeof UrlElicitationParamsSchema.Type

export const ElicitationParamsSchema = Schema.Union([
  UrlElicitationParamsSchema,
  FormElicitationParamsSchema
])

export type ElicitationParams = typeof ElicitationParamsSchema.Type

export const ElicitationResponseSchema = Schema.Struct({
  action: Schema.Literals(["accept", "decline", "cancel"]),
  content: Schema.optional(
    Schema.Record(Schema.String, Schema.Union([Schema.String, Schema.Number, Schema.Boolean]))
  )
})

export type ElicitationResponse = typeof ElicitationResponseSchema.Type

export const ElicitationCompleteNotificationSchema = Schema.Struct({
  method: Schema.Literal("notifications/elicitation/complete"),
  params: Schema.Struct({
    elicitationId: Schema.String
  })
})

export type ElicitationCompleteNotification = typeof ElicitationCompleteNotificationSchema.Type

export class ElicitationValidationError extends Data.TaggedError("ElicitationValidationError")<{
  readonly field?: string | undefined
  readonly message: string
}> {}

export type ParsedInputRequest =
  | {
      readonly key: string
      readonly kind: "elicitation_form"
      readonly message: string
      readonly requestedSchema: ElicitationObject
    }
  | {
      readonly key: string
      readonly kind: "elicitation_url"
      readonly elicitationId: string
      readonly url: string
      readonly message: string
    }
  | {
      readonly key: string
      readonly kind: "roots_list"
    }
  | {
      readonly key: string
      readonly kind: "sampling"
      readonly params: Readonly<Record<string, unknown>>
    }

/**
 * Enforces HTTPS (or loopback HTTP for local development) on URL-mode elicitation targets.
 */
export const assertSafeElicitationUrl = (
  rawUrl: string
): Effect.Effect<string, InsecureEndpointError> =>
  assertSecureMcpEndpoint(rawUrl).pipe(Effect.map((u) => u.toString()))

/**
 * Validates and coerces user-supplied form values against an MCP `requestedSchema`.
 */
export const validateElicitationFormContent = (
  schema: ElicitationObject,
  rawValues: Readonly<Record<string, unknown>>
): Effect.Effect<Record<string, string | number | boolean>, ElicitationValidationError> =>
  Effect.suspend(() => {
    const out: Record<string, string | number | boolean> = {}
    const requiredSet = new Set(schema.required ?? [])

    for (const [fieldName, fieldDef] of Object.entries(schema.properties)) {
      const raw = rawValues[fieldName]
      const isMissing = raw === undefined || raw === null || (fieldDef.type !== "boolean" && raw === "")

      if (isMissing) {
        if (fieldDef.default !== undefined) {
          out[fieldName] = fieldDef.default
          continue
        }
        if (requiredSet.has(fieldName)) {
          return Effect.fail(
            new ElicitationValidationError({
              field: fieldName,
              message: `Field '${fieldDef.title ?? fieldName}' is required`
            })
          )
        }
        continue
      }

      if (fieldDef.type === "string") {
        const str = String(raw)
        if (fieldDef.minLength !== undefined && str.length < fieldDef.minLength) {
          return Effect.fail(
            new ElicitationValidationError({
              field: fieldName,
              message: `'${fieldName}' must be at least ${fieldDef.minLength} characters`
            })
          )
        }
        if (fieldDef.maxLength !== undefined && str.length > fieldDef.maxLength) {
          return Effect.fail(
            new ElicitationValidationError({
              field: fieldName,
              message: `'${fieldName}' must be at most ${fieldDef.maxLength} characters`
            })
          )
        }
        if (fieldDef.enum && !fieldDef.enum.includes(str)) {
          return Effect.fail(
            new ElicitationValidationError({
              field: fieldName,
              message: `'${fieldName}' must be one of: ${fieldDef.enum.join(", ")}`
            })
          )
        }
        if (fieldDef.format === "uri") {
          try {
            new URL(str)
          } catch {
            return Effect.fail(
              new ElicitationValidationError({
                field: fieldName,
                message: `'${fieldName}' must be a valid URI`
              })
            )
          }
        }
        if (fieldDef.format === "email" && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(str)) {
          return Effect.fail(
            new ElicitationValidationError({
              field: fieldName,
              message: `'${fieldName}' must be a valid email address`
            })
          )
        }
        out[fieldName] = str
        continue
      }

      if (fieldDef.type === "number" || fieldDef.type === "integer") {
        const num = typeof raw === "number" ? raw : Number(raw)
        if (!Number.isFinite(num)) {
          return Effect.fail(
            new ElicitationValidationError({
              field: fieldName,
              message: `'${fieldName}' must be a valid number`
            })
          )
        }
        if (fieldDef.type === "integer" && !Number.isInteger(num)) {
          return Effect.fail(
            new ElicitationValidationError({
              field: fieldName,
              message: `'${fieldName}' must be an integer`
            })
          )
        }
        if (fieldDef.minimum !== undefined && num < fieldDef.minimum) {
          return Effect.fail(
            new ElicitationValidationError({
              field: fieldName,
              message: `'${fieldName}' must be >= ${fieldDef.minimum}`
            })
          )
        }
        if (fieldDef.maximum !== undefined && num > fieldDef.maximum) {
          return Effect.fail(
            new ElicitationValidationError({
              field: fieldName,
              message: `'${fieldName}' must be <= ${fieldDef.maximum}`
            })
          )
        }
        out[fieldName] = num
        continue
      }

      if (fieldDef.type === "boolean") {
        const bool =
          typeof raw === "boolean"
            ? raw
            : raw === "true" || raw === "1"
              ? true
              : raw === "false" || raw === "0"
                ? false
                : null
        if (bool === null) {
          return Effect.fail(
            new ElicitationValidationError({
              field: fieldName,
              message: `'${fieldName}' must be a boolean`
            })
          )
        }
        out[fieldName] = bool
      }
    }

    return Effect.succeed(out)
  })

/**
 * Parses `inputRequests` from a `2026-07-28` MRTR `input_required` result into
 * strongly-typed descriptors ready for UI rendering or automated handling.
 */
export const parseInputRequiredRequests = (
  inputRequests: Readonly<Record<string, unknown>> | undefined
): ReadonlyArray<ParsedInputRequest> => {
  if (!inputRequests) return []
  const out: Array<ParsedInputRequest> = []
  for (const [key, raw] of Object.entries(inputRequests)) {
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) continue
    const rec = raw as Record<string, unknown>
    const method = rec["method"]
    const params =
      typeof rec["params"] === "object" && rec["params"] !== null && !Array.isArray(rec["params"])
        ? (rec["params"] as Record<string, unknown>)
        : {}
    if (method === "roots/list") {
      out.push({ key, kind: "roots_list" })
      continue
    }
    if (method === "sampling/createMessage") {
      out.push({ key, kind: "sampling", params })
      continue
    }
    if (method === "elicitation/create") {
      if (params["mode"] === "url") {
        const decoded = Schema.decodeUnknownOption(UrlElicitationParamsSchema)(params)
        if (decoded._tag === "Some") {
          out.push({
            key,
            kind: "elicitation_url",
            elicitationId: decoded.value.elicitationId,
            url: decoded.value.url,
            message: decoded.value.message
          })
        }
      } else {
        const decoded = Schema.decodeUnknownOption(FormElicitationParamsSchema)(params)
        if (decoded._tag === "Some") {
          out.push({
            key,
            kind: "elicitation_form",
            message: decoded.value.message,
            requestedSchema: decoded.value.requestedSchema
          })
        }
      }
    }
  }
  return out
}

/**
 * Encodes a user's elicitation decision into an MCP `2026-07-28` `inputResponses` entry.
 */
export const buildElicitationInputResponse = (
  requestKey: string,
  response: ElicitationResponse
): Record<string, Record<string, unknown>> => ({
  [requestKey]: {
    action: response.action,
    ...(response.action === "accept" && response.content !== undefined
      ? { content: response.content }
      : {})
  }
})

export const makeElicitationCompleteNotification = (
  elicitationId: string
): ElicitationCompleteNotification => ({
  method: "notifications/elicitation/complete",
  params: { elicitationId }
})

export interface PausedElicitationResult {
  readonly resultType: "input_required"
  readonly inputRequests: Readonly<
    Record<
      string,
      {
        readonly method: "elicitation/create"
        readonly params: ElicitationParams
      }
    >
  >
  readonly requestState: string
  readonly elicitationId?: string | undefined
}

export interface McpElicitationCoordinatorApi {
  readonly pauseForForm: <S>(options: {
    readonly binding: RequestStateBinding
    readonly state: S
    readonly requestKey?: string | undefined
    readonly message: string
    readonly requestedSchema: ElicitationObject
    readonly ttlMs?: number | undefined
  }) => Effect.Effect<PausedElicitationResult, RequestStateError>

  readonly pauseForUrl: <S>(options: {
    readonly binding: RequestStateBinding
    readonly state: S
    readonly requestKey?: string | undefined
    readonly url: string
    readonly message: string
    readonly elicitationId?: string | undefined
    readonly ttlMs?: number | undefined
  }) => Effect.Effect<PausedElicitationResult, RequestStateError | InsecureEndpointError>

  readonly resumeForm: <S>(options: {
    readonly binding: RequestStateBinding
    readonly requestState: string
    readonly stateSchema: RequestStateSchema<S>
    readonly requestedSchema: ElicitationObject
    readonly inputResponses: Readonly<Record<string, unknown>> | undefined
    readonly requestKey?: string | undefined
  }) => Effect.Effect<
    | { readonly action: "accept"; readonly state: S; readonly content: Record<string, string | number | boolean> }
    | { readonly action: "decline" | "cancel"; readonly state: S },
    RequestStateError | ElicitationValidationError
  >

  readonly resumeUrl: <S>(options: {
    readonly binding: RequestStateBinding
    readonly requestState: string
    readonly stateSchema: RequestStateSchema<S>
    readonly inputResponses: Readonly<Record<string, unknown>> | undefined
    readonly requestKey?: string | undefined
  }) => Effect.Effect<
    { readonly action: "accept" | "decline" | "cancel"; readonly state: S },
    RequestStateError | ElicitationValidationError
  >
}

export class McpElicitationCoordinator extends Context.Service<
  McpElicitationCoordinator,
  McpElicitationCoordinatorApi
>()("openagents/mcp/ext/ElicitationCoordinator") {
  static readonly layer = Layer.effect(
    McpElicitationCoordinator,
    Effect.gen(function*() {
      const requestState = yield* McpRequestState

      const decodeInputResponse = (
        inputResponses: Readonly<Record<string, unknown>> | undefined,
        requestKey: string
      ): Effect.Effect<ElicitationResponse, ElicitationValidationError> => {
        const raw = inputResponses?.[requestKey]
        if (!raw) {
          return Effect.fail(
            new ElicitationValidationError({
              message: `Missing inputResponses entry for '${requestKey}'`
            })
          )
        }
        return Schema.decodeUnknownEffect(ElicitationResponseSchema)(raw).pipe(
          Effect.mapError(
            (err) =>
              new ElicitationValidationError({
                message: `Invalid elicitation response for '${requestKey}': ${String(err)}`
              })
          )
        )
      }

      return McpElicitationCoordinator.of({
        pauseForForm: (options) =>
          Effect.gen(function*() {
            const key = options.requestKey ?? "elicitation"
            const token = yield* requestState.seal(options.binding, options.state, {
              ttlMs: options.ttlMs,
              singleUse: true
            })
            return {
              resultType: "input_required" as const,
              inputRequests: {
                [key]: {
                  method: "elicitation/create" as const,
                  params: {
                    mode: "form" as const,
                    message: options.message,
                    requestedSchema: options.requestedSchema
                  }
                }
              },
              requestState: token
            }
          }),

        pauseForUrl: (options) =>
          Effect.gen(function*() {
            const safeUrl = yield* assertSafeElicitationUrl(options.url)
            const key = options.requestKey ?? "elicitation"
            const elicitationId = options.elicitationId?.trim() || `elicit_${randomUUID()}`
            const token = yield* requestState.seal(options.binding, options.state, {
              ttlMs: options.ttlMs,
              singleUse: true
            })
            return {
              resultType: "input_required" as const,
              elicitationId,
              inputRequests: {
                [key]: {
                  method: "elicitation/create" as const,
                  params: {
                    mode: "url" as const,
                    elicitationId,
                    url: safeUrl,
                    message: options.message
                  }
                }
              },
              requestState: token
            }
          }),

        resumeForm: (options) =>
          Effect.gen(function*() {
            const key = options.requestKey ?? "elicitation"
            const decodedState = yield* requestState.consume(
              options.binding,
              options.requestState,
              options.stateSchema
            )
            const resp = yield* decodeInputResponse(options.inputResponses, key)
            if (resp.action !== "accept") {
              return { action: resp.action, state: decodedState.payload }
            }
            const validated = yield* validateElicitationFormContent(
              options.requestedSchema,
              resp.content ?? {}
            )
            return {
              action: "accept" as const,
              state: decodedState.payload,
              content: validated
            }
          }),

        resumeUrl: (options) =>
          Effect.gen(function*() {
            const key = options.requestKey ?? "elicitation"
            const decodedState = yield* requestState.consume(
              options.binding,
              options.requestState,
              options.stateSchema
            )
            const resp = yield* decodeInputResponse(options.inputResponses, key)
            return { action: resp.action, state: decodedState.payload }
          })
      })
    })
  )
}
