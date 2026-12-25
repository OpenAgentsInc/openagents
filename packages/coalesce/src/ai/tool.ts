/**
 * Schema-Typed Tool Definitions & Policy Gates (`@openagentsinc/coalesce/ai/tool`, `#15087`).
 *
 * Pure isomorphic Effect v4 module — zero `node:*` imports.
 */
import { Effect, Result, Schema } from "effect"

export class ToolValidationError extends Schema.TaggedError<ToolValidationError>()(
  "ToolValidationError",
  {
    toolName: Schema.String,
    message: Schema.String,
    cause: Schema.optional(Schema.Unknown)
  }
) {}

export class ToolAuthorizationError extends Schema.TaggedError<ToolAuthorizationError>()(
  "ToolAuthorizationError",
  {
    toolName: Schema.String,
    status: Schema.Int,
    message: Schema.String,
    cause: Schema.optional(Schema.Unknown)
  }
) {}

export class ToolExecutionError extends Schema.TaggedError<ToolExecutionError>()(
  "ToolExecutionError",
  {
    toolName: Schema.String,
    message: Schema.String,
    cause: Schema.optional(Schema.Unknown)
  }
) {}

export const ToolInputErrorCode = Schema.Literals([
  "truncated_by_length",
  "invalid_json",
  "schema_mismatch"
])
export type ToolInputErrorCode = typeof ToolInputErrorCode.Type

export class ToolInputError extends Schema.TaggedError<ToolInputError>()("ToolInputError", {
  code: ToolInputErrorCode,
  toolCallId: Schema.String,
  toolName: Schema.String,
  partialArguments: Schema.String,
  finishReason: Schema.optional(Schema.String),
  message: Schema.String
}) {}

export interface ToolExecutionContext<Actor = unknown> {
  readonly actor?: Actor | undefined
  readonly tenantId?: string | undefined
  readonly runId?: string | undefined
  readonly stepIndex?: number | undefined
  readonly toolCallId?: string | undefined
  readonly signal?: AbortSignal | undefined
  readonly metadata?: Readonly<Record<string, unknown>> | undefined
}

export type ToolApprovalPredicate<Input, Actor = unknown> =
  | boolean
  | ((input: Input, ctx: ToolExecutionContext<Actor>) => boolean)

export interface CoalesceToolOptions<
  Name extends string,
  InputSchema extends Schema.Top,
  OutputSchema extends Schema.Top | undefined = undefined,
  Out = OutputSchema extends Schema.Top ? Schema.Schema.Type<OutputSchema> : unknown,
  Err = never,
  AuthErr = unknown,
  R = never,
  AuthR = never,
  Actor = unknown
> {
  readonly name: Name
  readonly description: string
  readonly input: InputSchema
  readonly output?: OutputSchema | undefined
  readonly needsApproval?: ToolApprovalPredicate<Schema.Schema.Type<InputSchema>, Actor> | undefined
  readonly authorize?:
    | ((
        input: Schema.Schema.Type<InputSchema>,
        ctx: ToolExecutionContext<Actor>
      ) => Effect.Effect<void, AuthErr, AuthR>)
    | undefined
  readonly execute: (
    input: Schema.Schema.Type<InputSchema>,
    ctx: ToolExecutionContext<Actor>
  ) => Effect.Effect<Out, Err, R>
}

export interface CoalesceTool<
  Name extends string = string,
  InputSchema extends Schema.Top = Schema.Top,
  OutputSchema extends Schema.Top | undefined = Schema.Top | undefined,
  Out = unknown,
  Err = unknown,
  AuthErr = unknown,
  R = never,
  AuthR = never,
  Actor = unknown
> {
  readonly name: Name
  readonly description: string
  readonly input: InputSchema
  readonly output?: OutputSchema | undefined
  readonly needsApproval?: ToolApprovalPredicate<Schema.Schema.Type<InputSchema>, Actor> | undefined
  readonly authorize?:
    | ((
        input: Schema.Schema.Type<InputSchema>,
        ctx: ToolExecutionContext<Actor>
      ) => Effect.Effect<void, AuthErr, AuthR>)
    | undefined
  readonly execute: (
    input: Schema.Schema.Type<InputSchema>,
    ctx: ToolExecutionContext<Actor>
  ) => Effect.Effect<Out, Err, R>
}

export type AnyCoalesceTool = CoalesceTool<
  string,
  any,
  any,
  any,
  any,
  any,
  never,
  never,
  any
>

export type ToolContextRequirements<T> = T extends CoalesceTool<
  any,
  any,
  any,
  any,
  any,
  any,
  infer R,
  infer AuthR,
  any
>
  ? R | AuthR
  : never

export interface WireFunctionToolDefinition {
  readonly type: "function"
  readonly function: {
    readonly name: string
    readonly description: string
    readonly parameters: Readonly<Record<string, unknown>>
  }
}

export const Tool = {
  make: <
    const Name extends string,
    InputSchema extends Schema.Top,
    OutputSchema extends Schema.Top | undefined = undefined,
    Out = OutputSchema extends Schema.Top ? Schema.Schema.Type<OutputSchema> : unknown,
    Err = never,
    AuthErr = unknown,
    R = never,
    AuthR = never,
    Actor = unknown
  >(
    options: CoalesceToolOptions<Name, InputSchema, OutputSchema, Out, Err, AuthErr, R, AuthR, Actor>
  ): CoalesceTool<Name, InputSchema, OutputSchema, Out, Err, AuthErr, R, AuthR, Actor> => {
    const trimmedName = options.name.trim()
    if (trimmedName.length === 0) {
      throw new Error("Tool.make requires a non-empty tool name.")
    }
    return {
      name: options.name,
      description: options.description,
      input: options.input,
      ...(options.output !== undefined ? { output: options.output } : {}),
      ...(options.needsApproval !== undefined ? { needsApproval: options.needsApproval } : {}),
      ...(options.authorize !== undefined ? { authorize: options.authorize } : {}),
      execute: options.execute
    }
  }
} as const

export function toolToWireDefinition(tool: AnyCoalesceTool): WireFunctionToolDefinition {
  let parameters: Readonly<Record<string, unknown>> = {
    type: "object",
    properties: {},
    additionalProperties: true
  }
  try {
    const doc = Schema.toJsonSchemaDocument(tool.input)
    const baseSchema =
      typeof doc.schema === "object" && doc.schema !== null
        ? (doc.schema as Record<string, unknown>)
        : { type: "object", properties: {} }
    const defs = doc.definitions
    parameters =
      defs && Object.keys(defs).length > 0
        ? { ...baseSchema, $defs: defs }
        : baseSchema
  } catch {
    // Keep permissive object fallback if custom filter lacks JSON Schema projection.
  }
  return {
    type: "function",
    function: {
      name: tool.name,
      description: tool.description,
      parameters
    }
  }
}

export function shouldRequireToolApproval<Input, Actor>(
  predicate: ToolApprovalPredicate<Input, Actor> | undefined,
  input: Input,
  ctx: ToolExecutionContext<Actor>
): boolean {
  if (predicate === undefined) return false
  if (typeof predicate === "boolean") return predicate
  return predicate(input, ctx)
}

export const decodeToolInputJsonEffect = Effect.fn("CoalesceAi.decodeToolInputJson")(function* <
  InputSchema extends Schema.Top
>(toolName: string, toolCallId: string, schema: InputSchema, rawArguments: string) {
  const trimmed = rawArguments.trim()
  let parsed: unknown
  try {
    parsed = trimmed.length === 0 ? {} : JSON.parse(trimmed)
  } catch (cause) {
    return yield* new ToolInputError({
      code: "invalid_json",
      toolCallId,
      toolName,
      partialArguments: rawArguments,
      message: `Malformed JSON arguments for tool "${toolName}": ${cause instanceof Error ? cause.message : String(cause)}`
    })
  }
  const pureSchema = schema as unknown as Schema.Codec<unknown, unknown, never, never>
  const decoded = Schema.decodeUnknownResult(pureSchema)(parsed)
  if (Result.isFailure(decoded)) {
    return yield* new ToolValidationError({
      toolName,
      message: `Invalid arguments for tool "${toolName}": ${String(decoded.failure)}`,
      cause: decoded.failure
    })
  }
  return decoded.success as Schema.Schema.Type<InputSchema>
})

export const decodeToolInputValueEffect = Effect.fn("CoalesceAi.decodeToolInputValue")(function* <
  InputSchema extends Schema.Top
>(toolName: string, schema: InputSchema, rawValue: unknown) {
  const pureSchema = schema as unknown as Schema.Codec<unknown, unknown, never, never>
  const decoded = Schema.decodeUnknownResult(pureSchema)(rawValue)
  if (Result.isFailure(decoded)) {
    return yield* new ToolValidationError({
      toolName,
      message: `Invalid arguments for tool "${toolName}": ${String(decoded.failure)}`,
      cause: decoded.failure
    })
  }
  return decoded.success as Schema.Schema.Type<InputSchema>
})

function extractAuthFailureStatus(err: unknown): number {
  if (typeof err === "object" && err !== null && "status" in err) {
    const st = (err as { readonly status?: unknown }).status
    if (typeof st === "number" && Number.isInteger(st) && st >= 400 && st < 600) {
      return st
    }
  }
  return 403
}

function extractAuthFailureMessage(toolName: string, err: unknown): string {
  if (typeof err === "object" && err !== null && "message" in err) {
    const msg = (err as { readonly message?: unknown }).message
    if (typeof msg === "string" && msg.trim().length > 0) {
      return msg
    }
  }
  if (err instanceof Error && err.message.trim().length > 0) {
    return err.message
  }
  return `Actor is not authorized to invoke tool "${toolName}".`
}

export const authorizeToolCallEffect = Effect.fn("CoalesceAi.authorizeToolCall")(function* <
  Name extends string,
  InputSchema extends Schema.Top,
  OutputSchema extends Schema.Top | undefined,
  Out,
  Err,
  AuthErr,
  R,
  AuthR,
  Actor
>(
  tool: CoalesceTool<Name, InputSchema, OutputSchema, Out, Err, AuthErr, R, AuthR, Actor>,
  input: Schema.Schema.Type<InputSchema>,
  ctx: ToolExecutionContext<Actor>
) {
  if (!tool.authorize) {
    return
  }
  const authRes = yield* Effect.result(tool.authorize(input, ctx))
  if (Result.isFailure(authRes)) {
    const cause = authRes.failure
    if (cause instanceof ToolAuthorizationError) {
      return yield* cause
    }
    return yield* new ToolAuthorizationError({
      toolName: tool.name,
      status: extractAuthFailureStatus(cause),
      message: extractAuthFailureMessage(tool.name, cause),
      cause
    })
  }
})

export const executeAuthorizedToolEffect = Effect.fn("CoalesceAi.executeAuthorizedTool")(function* <
  Name extends string,
  InputSchema extends Schema.Top,
  OutputSchema extends Schema.Top | undefined,
  Out,
  Err,
  AuthErr,
  R,
  AuthR,
  Actor
>(
  tool: CoalesceTool<Name, InputSchema, OutputSchema, Out, Err, AuthErr, R, AuthR, Actor>,
  input: Schema.Schema.Type<InputSchema>,
  ctx: ToolExecutionContext<Actor>
) {
  const execRes = yield* Effect.result(tool.execute(input, ctx))
  if (Result.isFailure(execRes)) {
    const cause = execRes.failure
    if (cause instanceof ToolExecutionError) {
      return yield* cause
    }
    return yield* new ToolExecutionError({
      toolName: tool.name,
      message:
        cause instanceof Error
          ? cause.message
          : `Tool "${tool.name}" failed: ${String(cause)}`,
      cause
    })
  }
  const rawOutput = execRes.success
  if (tool.output !== undefined) {
    const pureOutSchema = tool.output as unknown as Schema.Codec<unknown, unknown, never, never>
    const outCheck = Schema.decodeUnknownResult(pureOutSchema)(rawOutput)
    if (Result.isFailure(outCheck)) {
      return yield* new ToolValidationError({
        toolName: tool.name,
        message: `Output of tool "${tool.name}" failed schema validation: ${String(outCheck.failure)}`,
        cause: outCheck.failure
      })
    }
    return outCheck.success as Out
  }
  return rawOutput
})
