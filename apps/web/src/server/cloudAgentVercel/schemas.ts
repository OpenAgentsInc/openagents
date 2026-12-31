/**
 * Canonical Effect `4.2.0` `effect/Schema` request decoders for the Vercel Cloud Agent
 * control-plane endpoints (`/api/cloud-agents/*` and `/api/*`).
 */
import { Effect, Exit } from "effect"
import * as Schema from "effect/Schema"

export class CloudAgentValidationError extends Schema.TaggedError<CloudAgentValidationError>()(
  "CloudAgentValidationError",
  {
    code: Schema.Literals(["invalid_json", "schema_mismatch"]),
    message: Schema.String
  }
) {}

export const CloudAgentStatusSchema = Schema.Literals([
  "creating",
  "ready",
  "running",
  "stopped",
  "error"
])

export const CloudToolCallKindSchema = Schema.Literals([
  "read",
  "edit",
  "execute",
  "search",
  "fetch",
  "delete",
  "move",
  "other"
])

export const CloudToolCallStatusSchema = Schema.Literals([
  "pending",
  "in_progress",
  "completed",
  "failed",
  "cancelled"
])

export const CloudToolCallInfoSchema = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  kind: CloudToolCallKindSchema,
  title: Schema.String,
  status: CloudToolCallStatusSchema,
  target: Schema.optional(Schema.String),
  command: Schema.optional(Schema.String),
  inputPreview: Schema.optional(Schema.String),
  outputPreview: Schema.optional(Schema.String),
  exitCode: Schema.optional(Schema.Number)
})

export const CloudPlanStepStatusSchema = Schema.Literals([
  "pending",
  "in_progress",
  "completed",
  "skipped",
  "failed"
])

export const CloudPlanStepSchema = Schema.Struct({
  title: Schema.String,
  status: CloudPlanStepStatusSchema,
  priority: Schema.optional(Schema.String)
})

export const CloudAgentGitSummarySchema = Schema.Struct({
  branch: Schema.NullOr(Schema.String),
  statusShort: Schema.String,
  changedFiles: Schema.Number,
  diffPreview: Schema.String,
  updatedAt: Schema.String
})

export const CloudAgentEventKindSchema = Schema.Literals([
  "status",
  "init",
  "thought",
  "delta",
  "activity",
  "tool",
  "result",
  "git_status",
  "error",
  "turn_done",
  "user_message"
])

export const CloudAgentEventInputSchema = Schema.Struct({
  kind: CloudAgentEventKindSchema,
  timestamp: Schema.String,
  text: Schema.optional(Schema.String),
  label: Schema.optional(Schema.String),
  toolName: Schema.optional(Schema.String),
  state: Schema.optional(Schema.String),
  conversationId: Schema.optional(Schema.String),
  messageId: Schema.optional(Schema.String),
  status: Schema.optional(CloudAgentStatusSchema)
})

export const LiftAuthRequestSchema = Schema.Struct({
  tokenPayloadJson: Schema.String.check(Schema.isMinLength(1)),
  configJson: Schema.optional(Schema.NullOr(Schema.String)),
  githubToken: Schema.optional(Schema.NullOr(Schema.String)),
  githubUser: Schema.optional(Schema.NullOr(Schema.String)),
  sourceHost: Schema.optional(Schema.NullOr(Schema.String))
})

export type LiftAuthRequest = Schema.Schema.Type<typeof LiftAuthRequestSchema>

export const CreateCloudAgentRequestSchema = Schema.Struct({
  name: Schema.optional(Schema.String),
  prompt: Schema.String.check(Schema.isMinLength(1)),
  repoUrl: Schema.optional(Schema.String),
  model: Schema.optional(Schema.String)
})

export type CreateCloudAgentRequest = Schema.Schema.Type<typeof CreateCloudAgentRequestSchema>

export const SteerCloudAgentRequestSchema = Schema.Struct({
  prompt: Schema.String.check(Schema.isMinLength(1)),
  interrupt: Schema.optional(Schema.Boolean),
  model: Schema.optional(Schema.String)
})

export type SteerCloudAgentRequest = Schema.Schema.Type<typeof SteerCloudAgentRequestSchema>

export const RunnerAssistantMessageSchema = Schema.Struct({
  id: Schema.String,
  content: Schema.String,
  streaming: Schema.optional(Schema.Boolean),
  model: Schema.optional(Schema.String),
  startedAt: Schema.optional(Schema.Number),
  durationSeconds: Schema.optional(Schema.Number),
  thought: Schema.optional(Schema.String),
  focus: Schema.optional(Schema.String),
  activity: Schema.optional(Schema.String),
  toolCalls: Schema.optional(Schema.Array(CloudToolCallInfoSchema)),
  planSteps: Schema.optional(Schema.Array(CloudPlanStepSchema)),
  error: Schema.optional(Schema.Boolean)
})

export const RunnerSyncPayloadSchema = Schema.Struct({
  action: Schema.optional(Schema.Literals(["sync", "idle-sleep", "keepalive"])),
  status: Schema.optional(CloudAgentStatusSchema),
  agyConversationId: Schema.optional(Schema.NullOr(Schema.String)),
  activeActivity: Schema.optional(Schema.NullOr(Schema.String)),
  lastError: Schema.optional(Schema.NullOr(Schema.String)),
  events: Schema.optional(Schema.Array(CloudAgentEventInputSchema)),
  assistantMessage: Schema.optional(RunnerAssistantMessageSchema),
  gitSummary: Schema.optional(Schema.NullOr(CloudAgentGitSummarySchema))
})

export type DecodedRunnerSyncPayload = Schema.Schema.Type<typeof RunnerSyncPayloadSchema>

function parseJsonObjectText(rawText: string): { readonly ok: true; readonly value: unknown } | {
  readonly ok: false
  readonly error: CloudAgentValidationError
} {
  const trimmed = rawText.trim()
  if (!trimmed) {
    return { ok: true, value: {} }
  }
  try {
    return { ok: true, value: JSON.parse(trimmed) as unknown }
  } catch (err) {
    return {
      ok: false,
      error: new CloudAgentValidationError({
        code: "invalid_json",
        message: err instanceof Error ? `Invalid JSON body: ${err.message}` : "Invalid JSON body."
      })
    }
  }
}

/**
 * Decodes raw JSON request text through an `effect/Schema` and returns an `Exit`.
 */
export function decodeJsonRequestExit<A, I>(
  schema: Schema.Codec<A, I, never, never>,
  rawText: string
): Exit.Exit<A, CloudAgentValidationError> {
  const parsed = parseJsonObjectText(rawText)
  if (!parsed.ok) {
    return Exit.fail(parsed.error)
  }
  const decoded = Schema.decodeUnknownExit(schema)(parsed.value)
  if (Exit.isSuccess(decoded)) {
    return Exit.succeed(decoded.value)
  }
  return Exit.fail(
    new CloudAgentValidationError({
      code: "schema_mismatch",
      message: String(decoded.cause)
    })
  )
}

/**
 * Effectful variant of `decodeJsonRequestExit` for Effect pipelines and `HttpRouter` handlers.
 */
export function decodeJsonRequestEffect<A, I>(
  schema: Schema.Codec<A, I, never, never>,
  rawText: string
): Effect.Effect<A, CloudAgentValidationError> {
  const parsed = parseJsonObjectText(rawText)
  if (!parsed.ok) {
    return Effect.fail(parsed.error)
  }
  return Schema.decodeUnknownEffect(schema)(parsed.value).pipe(
    Effect.mapError(
      (err) =>
        new CloudAgentValidationError({
          code: "schema_mismatch",
          message: String(err)
        })
    )
  )
}
