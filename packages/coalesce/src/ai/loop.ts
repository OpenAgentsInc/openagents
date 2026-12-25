/**
 * Multi-Step Agent Execution Loop, Streaming SSE/AsyncIterable & P0 `FinishReason::Length`
 * Truncated Tool-Call Safety Guard (`@openagentsinc/coalesce/ai/loop`, `#15087`).
 *
 * Ports cross-stack invariants:
 * - `rust#1512` <-> `go#922`: Drop ALL tool calls whenever ANY step finishes with a length-truncated
 *   finish reason (`"length"`, `"max_tokens"`, `"MAX_TOKENS"`, `"model_context_window_exceeded"`),
 *   buffer `ToolCall` emission on streaming paths until step completion, emit `ToolInputError` for
 *   cut-off tool calls, execute `0` tools, and omit dropped tool calls from conversation history.
 * - `rust#1509` <-> `go#920`: Preserve exact raw provider `usage` on every `AgentStepResult`.
 * - `rust#1507` <-> `go#933`: Per-run `timeoutMs` governs outbound provider HTTP calls directly
 *   with ZERO hardcoded 30s inner timeout clamp.
 * - 100% Google/Gemini & Tier C cloud governance via `validateOpenAgentsCloudBaseUrl`.
 *
 * Pure isomorphic Effect v4 module — zero `node:*` imports.
 */
import { Cause, Context, Duration, Effect, Option, Queue, Result, Schema, Stream } from "effect"
import {
  OPENAGENTS_CLOUD_API_V1_BASE,
  type PsionicExecutionTier,
  PsionicService,
  PsionicServiceError,
  validateOpenAgentsCloudBaseUrl
} from "../PsionicService.js"
import {
  type AgentMessage,
  type AgentMiddlewareStepContext,
  type AgentRawModelStep,
  type AgentStepResult,
  type AgentToolCall,
  AgentToolCallSchema,
  type AgentToolExecutionRecord,
  type AgentUsage,
  type DefinedAgent,
  mergeAgentUsage,
  normalizeProviderUsage,
  type StopCondition
} from "./agent.js"
import {
  createInMemoryToolApprovalStore,
  suspendForToolApproval,
  type ToolApprovalError,
  type ToolApprovalRequest,
  type ToolApprovalStore
} from "./approvals.js"
import {
  type AnyCoalesceTool,
  authorizeToolCallEffect,
  decodeToolInputJsonEffect,
  executeAuthorizedToolEffect,
  shouldRequireToolApproval,
  type ToolAuthorizationError,
  type ToolExecutionContext,
  type ToolExecutionError,
  ToolInputError,
  type ToolValidationError,
  toolToWireDefinition,
  type WireFunctionToolDefinition
} from "./tool.js"

/**
 * Canonical cross-provider finish-reason detector (`rust#1512` <-> `go#922`).
 * Matches `"length"`, `"max_tokens"`, `"MAX_TOKENS"`, and `"model_context_window_exceeded"`
 * case-insensitively.
 */
export function isLengthTruncatedFinishReason(
  finishReason: string | null | undefined
): boolean {
  if (typeof finishReason !== "string") return false
  const normalized = finishReason.trim().toLowerCase()
  return (
    normalized === "length" ||
    normalized === "max_tokens" ||
    normalized === "model_context_window_exceeded"
  )
}

/**
 * Drops ALL tool calls emitted in a step whenever `finishReason` indicates output length
 * truncation, even if earlier tool calls in the same response looked syntactically complete
 * or an all-optional tool received `{}`.
 */
export function filterLengthTruncatedToolCalls<T>(
  toolCalls: ReadonlyArray<T>,
  finishReason: string | null | undefined,
  truncated?: boolean | undefined
): ReadonlyArray<T> {
  if (isLengthTruncatedFinishReason(finishReason) || truncated === true) {
    return []
  }
  return toolCalls
}

export const PsionicAiErrorCode = Schema.Literals([
  "provider_timeout",
  "provider_http_error",
  "provider_invalid_json",
  "structured_output_invalid",
  "empty_scripted_queue",
  "invalid_configuration"
])
export type PsionicAiErrorCode = typeof PsionicAiErrorCode.Type

export class PsionicAiError extends Schema.TaggedError<PsionicAiError>()("PsionicAiError", {
  code: PsionicAiErrorCode,
  message: Schema.String,
  status: Schema.optional(Schema.Int),
  cause: Schema.optional(Schema.Unknown)
}) {}

export type AgentLoopError =
  | PsionicAiError
  | PsionicServiceError
  | ToolValidationError
  | ToolAuthorizationError
  | ToolExecutionError
  | ToolApprovalError

export const ProviderModelStreamPart = Schema.TaggedUnion({
  TextDelta: {
    text: Schema.String
  },
  ReasoningDelta: {
    text: Schema.String
  },
  ToolCallDelta: {
    index: Schema.Int,
    id: Schema.optional(Schema.String),
    name: Schema.optional(Schema.String),
    argumentsDelta: Schema.String
  },
  Finish: {
    finishReason: Schema.String,
    tier: Schema.Literals(["LocalOnDevice", "PairedHost", "OpenAgentsCloud"]),
    model: Schema.String,
    rawUsage: Schema.optional(Schema.Record(Schema.String, Schema.Unknown))
  }
})
export type ProviderModelStreamPart = typeof ProviderModelStreamPart.Type

export interface ProviderStepRequest {
  readonly runId: string
  readonly agentName: string
  readonly stepIndex: number
  readonly model: string
  readonly tier?: PsionicExecutionTier | undefined
  readonly apiBaseUrl: string
  readonly allowLocalLoopbackCloud: boolean
  readonly systemInstructions: string
  readonly messages: ReadonlyArray<AgentMessage>
  readonly wireTools: ReadonlyArray<WireFunctionToolDefinition>
  readonly responseJsonSchema?: Readonly<Record<string, unknown>> | undefined
  readonly maxTokens?: number | undefined
  readonly temperature?: number | undefined
  readonly timeoutMs?: number | undefined
  readonly signal?: AbortSignal | undefined
}

export interface ProviderEmbedRequest {
  readonly texts: ReadonlyArray<string>
  readonly model: string
  readonly tier?: PsionicExecutionTier | undefined
  readonly apiBaseUrl: string
  readonly allowLocalLoopbackCloud: boolean
  readonly timeoutMs?: number | undefined
  readonly signal?: AbortSignal | undefined
}

export interface ProviderEmbedResponse {
  readonly tier: PsionicExecutionTier
  readonly model: string
  readonly vectors: ReadonlyArray<ReadonlyArray<number>>
  readonly rawUsage: Readonly<Record<string, unknown>>
  readonly inputTokens: number
}

export interface ProviderClassifyRequest {
  readonly text: string
  readonly candidates: ReadonlyArray<{
    readonly id: string
    readonly label: string
    readonly keywords?: ReadonlyArray<string> | undefined
  }>
  readonly tier?: PsionicExecutionTier | undefined
}

export interface ProviderClassifyResponse {
  readonly selectedId: string
  readonly confidence: number
  readonly scores: ReadonlyArray<{ readonly id: string; readonly score: number }>
  readonly tier: PsionicExecutionTier
  readonly elapsedMs: number
}

export interface PsionicAiProviderApi {
  readonly invokeStep: (
    request: ProviderStepRequest
  ) => Effect.Effect<AgentRawModelStep, PsionicAiError | PsionicServiceError>
  readonly streamStep: (
    request: ProviderStepRequest
  ) => Stream.Stream<ProviderModelStreamPart, PsionicAiError | PsionicServiceError>
  readonly recordToolExecuted?:
    | ((entry: {
        readonly toolName: string
        readonly input: unknown
        readonly output: unknown
      }) => void)
    | undefined
  readonly embedBatch?:
    | ((
        request: ProviderEmbedRequest
      ) => Effect.Effect<ProviderEmbedResponse, PsionicAiError | PsionicServiceError>)
    | undefined
  readonly classifyText?:
    | ((
        request: ProviderClassifyRequest
      ) => Effect.Effect<
        ProviderClassifyResponse | undefined,
        PsionicAiError | PsionicServiceError
      >)
    | undefined
}

export class PsionicAiProvider extends Context.Service<PsionicAiProvider, PsionicAiProviderApi>()(
  "@openagentsinc/coalesce/ai/PsionicAiProvider"
) {}

export const AgentStreamEvent = Schema.TaggedUnion({
  StepStart: {
    runId: Schema.String,
    stepIndex: Schema.Int,
    model: Schema.String,
    tier: Schema.Literals(["LocalOnDevice", "PairedHost", "OpenAgentsCloud"])
  },
  TextDelta: {
    runId: Schema.String,
    stepIndex: Schema.Int,
    text: Schema.String
  },
  ReasoningDelta: {
    runId: Schema.String,
    stepIndex: Schema.Int,
    text: Schema.String
  },
  ToolCallDraft: {
    runId: Schema.String,
    stepIndex: Schema.Int,
    toolCallId: Schema.String,
    toolName: Schema.String,
    argumentsDelta: Schema.String
  },
  ToolCall: {
    runId: Schema.String,
    stepIndex: Schema.Int,
    toolCall: AgentToolCallSchema
  },
  ToolInputError: {
    runId: Schema.String,
    stepIndex: Schema.Int,
    code: Schema.Literals(["truncated_by_length", "invalid_json", "schema_mismatch"]),
    toolCallId: Schema.String,
    toolName: Schema.String,
    partialArguments: Schema.String,
    finishReason: Schema.optional(Schema.String),
    message: Schema.String
  },
  ToolResult: {
    runId: Schema.String,
    stepIndex: Schema.Int,
    toolCallId: Schema.String,
    toolName: Schema.String,
    output: Schema.Unknown,
    durationMs: Schema.Number
  },
  ApprovalRequested: {
    runId: Schema.String,
    stepIndex: Schema.Int,
    approvalId: Schema.String,
    toolCallId: Schema.String,
    toolName: Schema.String,
    input: Schema.Unknown,
    pRisk: Schema.Number,
    combinedVerdict: Schema.Literals(["allow", "prompt", "block"])
  },
  StepFinish: {
    runId: Schema.String,
    stepIndex: Schema.Int,
    finishReason: Schema.String,
    lengthTruncated: Schema.Boolean,
    inputTokens: Schema.Int,
    outputTokens: Schema.Int,
    cachedInputTokens: Schema.Int,
    rawUsage: Schema.Record(Schema.String, Schema.Unknown)
  },
  RunFinish: {
    runId: Schema.String,
    status: Schema.Literals([
      "completed",
      "suspended_for_approval",
      "stopped_length_truncated",
      "max_steps_reached"
    ]),
    text: Schema.String,
    output: Schema.optional(Schema.Unknown),
    stepsCount: Schema.Int,
    inputTokens: Schema.Int,
    outputTokens: Schema.Int,
    cachedInputTokens: Schema.Int,
    rawUsage: Schema.Record(Schema.String, Schema.Unknown)
  }
})
export type AgentStreamEvent = typeof AgentStreamEvent.Type

export interface RunAgentOptions<Actor = unknown> {
  readonly prompt?: string | undefined
  readonly messages?: ReadonlyArray<AgentMessage> | undefined
  readonly actor?: Actor | undefined
  readonly tenantId?: string | undefined
  readonly runId?: string | undefined
  readonly metadata?: Readonly<Record<string, unknown>> | undefined
  readonly apiBaseUrl?: string | undefined
  readonly allowLocalLoopbackCloud?: boolean | undefined
  readonly getCloudBearerToken?: (() => string | null | undefined) | undefined
  readonly geminiApiKey?: string | undefined
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly timeoutMs?: number | undefined
  readonly signal?: AbortSignal | undefined
  readonly approvalStore?: ToolApprovalStore | undefined
}

export type AgentRunStatus =
  | "completed"
  | "suspended_for_approval"
  | "stopped_length_truncated"
  | "max_steps_reached"

export interface AgentRunResult<Output = unknown> {
  readonly runId: string
  readonly status: AgentRunStatus
  readonly text: string
  readonly output: Output
  readonly finishReason: string
  readonly steps: ReadonlyArray<AgentStepResult>
  readonly messages: ReadonlyArray<AgentMessage>
  readonly pendingApprovals: ReadonlyArray<ToolApprovalRequest<unknown>>
  readonly usage: AgentUsage
  readonly rawUsage: Readonly<Record<string, unknown>>
  readonly inputTokens: number
  readonly outputTokens: number
  readonly cachedInputTokens: number
}

export function isGoogleOrGeminiModel(model: string): boolean {
  const lower = model.trim().toLowerCase()
  return lower.startsWith("google/") || lower.startsWith("gemini-") || lower.includes("/gemini-")
}

/**
 * Enforces OpenAgents Cloud governance (`AGENTS.md`, `SPEC.md` §2.3):
 * - 100% of Google/Gemini models (`google/gemini-*`) and `OpenAgentsCloud` tier calls MUST route
 *   through `validateOpenAgentsCloudBaseUrl` (`https://openagents.com/api/v1`,
 *   `https://staging.openagents.com/api/v1`, or loopback when `allowLocalLoopbackCloud: true`).
 * - Direct `generativelanguage.googleapis.com`, Vertex AI, or `GEMINI_API_KEY` usage fails closed!
 */
export function validateAgentCloudGovernance(params: {
  readonly model: string
  readonly tier?: PsionicExecutionTier | undefined
  readonly apiBaseUrl: string
  readonly allowLocalLoopbackCloud: boolean
  readonly geminiApiKey?: string | undefined
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
}): Effect.Effect<void, PsionicServiceError> {
  const googleModel = isGoogleOrGeminiModel(params.model)
  const requiresCloudGovernance = params.tier === "OpenAgentsCloud" || googleModel

  if (
    (params.geminiApiKey !== undefined && params.geminiApiKey.trim().length > 0) ||
    (params.env?.["GEMINI_API_KEY"] !== undefined &&
      params.env["GEMINI_API_KEY"].trim().length > 0 &&
      requiresCloudGovernance)
  ) {
    return Effect.fail(
      new PsionicServiceError({
        code: "cloud_url_forbidden",
        tier: "OpenAgentsCloud",
        message: `Direct GEMINI_API_KEY is forbidden: 100% of Google/Gemini inference must route through ${OPENAGENTS_CLOUD_API_V1_BASE}.`
      })
    )
  }

  if (googleModel && params.tier !== undefined && params.tier !== "OpenAgentsCloud") {
    return Effect.fail(
      new PsionicServiceError({
        code: "cloud_url_forbidden",
        tier: params.tier,
        message: `Model "${params.model}" must execute on OpenAgentsCloud via ${OPENAGENTS_CLOUD_API_V1_BASE}.`
      })
    )
  }

  if (requiresCloudGovernance) {
    const valid = validateOpenAgentsCloudBaseUrl(params.apiBaseUrl, {
      allowLocalLoopback: params.allowLocalLoopbackCloud
    })
    if (!valid) {
      return Effect.fail(
        new PsionicServiceError({
          code: "cloud_url_forbidden",
          tier: "OpenAgentsCloud",
          message: `Forbidden apiBaseUrl "${params.apiBaseUrl}" for model "${params.model}": must route strictly through ${OPENAGENTS_CLOUD_API_V1_BASE}.`
        })
      )
    }
  }

  return Effect.void
}

/**
 * Builds the outbound HTTP `AbortSignal` from `timeoutMs` and optional caller `signal` with
 * ZERO hardcoded 30s inner clamp (`rust#1507` <-> `go#933`).
 */
export function buildOutboundProviderTimeoutSignal(options: {
  readonly timeoutMs?: number | undefined
  readonly signal?: AbortSignal | undefined
}): {
  readonly signal: AbortSignal | undefined
  readonly effectiveTimeoutMs: number | undefined
} {
  const effectiveTimeoutMs =
    options.timeoutMs !== undefined && Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
      ? Math.trunc(options.timeoutMs)
      : undefined

  if (effectiveTimeoutMs === undefined) {
    return { signal: options.signal, effectiveTimeoutMs: undefined }
  }

  const timeoutSignal = AbortSignal.timeout(effectiveTimeoutMs)
  const combined = options.signal
    ? AbortSignal.any([options.signal, timeoutSignal])
    : timeoutSignal
  return { signal: combined, effectiveTimeoutMs }
}

function serializeWireMessages(
  systemInstructions: string,
  messages: ReadonlyArray<AgentMessage>
): ReadonlyArray<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = []
  if (systemInstructions.trim().length > 0) {
    out.push({ role: "system", content: systemInstructions })
  }
  for (const m of messages) {
    if (m.role === "assistant" && m.toolCalls && m.toolCalls.length > 0) {
      out.push({
        role: "assistant",
        content: m.content,
        tool_calls: m.toolCalls.map((tc) => ({
          id: tc.id,
          type: "function",
          function: {
            name: tc.name,
            arguments: tc.arguments
          }
        }))
      })
    } else if (m.role === "tool") {
      out.push({
        role: "tool",
        tool_call_id: m.toolCallId ?? "",
        name: m.toolName ?? "",
        content: m.content
      })
    } else {
      out.push({
        role: m.role,
        content: m.content
      })
    }
  }
  return out
}

function invokeHttpOrPsionicStep(
  request: ProviderStepRequest,
  runOpts: RunAgentOptions<unknown>,
  scrubOutboundSecrets: boolean
): Effect.Effect<AgentRawModelStep, PsionicAiError | PsionicServiceError, PsionicService> {
  return Effect.gen(function* () {
    yield* validateAgentCloudGovernance({
      model: request.model,
      tier: request.tier,
      apiBaseUrl: request.apiBaseUrl,
      allowLocalLoopbackCloud: request.allowLocalLoopbackCloud,
      geminiApiKey: runOpts.geminiApiKey,
      env: runOpts.env
    })

    const psionicOpt = yield* Effect.serviceOption(PsionicService)
    const effectiveTier: PsionicExecutionTier =
      request.tier ??
      (isGoogleOrGeminiModel(request.model)
        ? "OpenAgentsCloud"
        : Option.isSome(psionicOpt)
          ? yield* psionicOpt.value.activeTier
          : "OpenAgentsCloud")

    if (effectiveTier !== "OpenAgentsCloud" && request.wireTools.length === 0 && Option.isSome(psionicOpt)) {
      const promptText = [
        request.systemInstructions,
        ...request.messages.map((m) => `${m.role}: ${m.content}`)
      ]
        .filter((s) => s.trim().length > 0)
        .join("\n\n")

      const localOrPaired = yield* psionicOpt.value.complete({
        prompt: promptText,
        model: request.model,
        preferTier: effectiveTier,
        scrubOutboundSecrets,
        ...(request.maxTokens !== undefined ? { requestedCtxTokens: request.maxTokens } : {})
      })
      return {
        tier: localOrPaired.tier,
        model: localOrPaired.model,
        text: localOrPaired.text,
        finishReason: "stop",
        toolCalls: [],
        rawUsage: {
          input_tokens: Math.max(1, Math.ceil(promptText.length / 4)),
          output_tokens: Math.max(1, Math.ceil(localOrPaired.text.length / 4))
        }
      } satisfies AgentRawModelStep
    }

    // Cloud / HTTP /api/v1 chat completions path (governed by validateOpenAgentsCloudBaseUrl).
    yield* validateAgentCloudGovernance({
      model: request.model,
      tier: "OpenAgentsCloud",
      apiBaseUrl: request.apiBaseUrl,
      allowLocalLoopbackCloud: request.allowLocalLoopbackCloud,
      geminiApiKey: runOpts.geminiApiKey,
      env: runOpts.env
    })

    const token = runOpts.getCloudBearerToken?.()?.trim()
    if (!token) {
      return yield* new PsionicServiceError({
        code: "cloud_auth_missing",
        tier: "OpenAgentsCloud",
        message: `OpenAgents Cloud Bearer auth is required for ${request.apiBaseUrl}; refusing unauthenticated call.`
      })
    }

    const scrubbedMessages: Array<AgentMessage> = []
    if (scrubOutboundSecrets && Option.isSome(psionicOpt)) {
      for (const msg of request.messages) {
        if (msg.role === "user" && msg.content.length > 0) {
          const red = yield* psionicOpt.value.redact(msg.content)
          scrubbedMessages.push({ ...msg, content: red.scrubbedText })
        } else {
          scrubbedMessages.push(msg)
        }
      }
    } else {
      scrubbedMessages.push(...request.messages)
    }

    const { signal: outboundSignal, effectiveTimeoutMs } = buildOutboundProviderTimeoutSignal({
      timeoutMs: request.timeoutMs,
      signal: request.signal
    })

    const endpoint = `${request.apiBaseUrl.replace(/\/+$/, "")}/chat/completions`
    const doFetch = runOpts.fetchImpl ?? globalThis.fetch
    const payload: Record<string, unknown> = {
      model: request.model,
      messages: serializeWireMessages(request.systemInstructions, scrubbedMessages),
      ...(request.wireTools.length > 0 ? { tools: request.wireTools } : {}),
      ...(request.maxTokens !== undefined ? { max_tokens: request.maxTokens } : {}),
      ...(request.temperature !== undefined ? { temperature: request.temperature } : {}),
      ...(request.responseJsonSchema !== undefined
        ? {
            response_format: {
              type: "json_schema",
              json_schema: {
                name: `${request.agentName}_output`,
                schema: request.responseJsonSchema
              }
            }
          }
        : {})
    }

    const fetchEffect = Effect.tryPromise({
      try: () =>
        doFetch(endpoint, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`
          },
          body: JSON.stringify(payload),
          ...(outboundSignal !== undefined ? { signal: outboundSignal } : {})
        }),
      catch: (cause) => {
        const isTimeout =
          (cause instanceof Error &&
            (cause.name === "TimeoutError" ||
              cause.name === "AbortError" ||
              /timeout|timed out/i.test(cause.message))) ||
          outboundSignal?.aborted === true
        if (isTimeout) {
          return new PsionicAiError({
            code: "provider_timeout",
            message: `Provider HTTP call timed out after ${effectiveTimeoutMs ?? 0}ms (${endpoint}).`,
            cause
          })
        }
        return new PsionicServiceError({
          code: "cloud_unreachable",
          tier: "OpenAgentsCloud",
          message: `OpenAgents Cloud request failed for ${endpoint}`,
          cause
        })
      }
    })

    const response =
      effectiveTimeoutMs !== undefined
        ? yield* Effect.gen(function* () {
            const timed = yield* Effect.timeoutOption(
              fetchEffect,
              Duration.millis(effectiveTimeoutMs)
            )
            if (Option.isNone(timed)) {
              return yield* new PsionicAiError({
                code: "provider_timeout",
                message: `Provider HTTP call exceeded timeoutMs=${effectiveTimeoutMs}ms (${endpoint}).`
              })
            }
            return timed.value
          })
        : yield* fetchEffect

    if (!response.ok) {
      if (response.status === 401 || response.status === 403) {
        return yield* new PsionicServiceError({
          code: "cloud_auth_missing",
          tier: "OpenAgentsCloud",
          message: `OpenAgents Cloud HTTP ${response.status} from ${endpoint}`
        })
      }
      return yield* new PsionicAiError({
        code: "provider_http_error",
        status: response.status,
        message: `OpenAgents Cloud HTTP ${response.status} from ${endpoint}`
      })
    }

    const body = yield* Effect.tryPromise({
      try: () => response.json() as Promise<Record<string, unknown>>,
      catch: (cause) =>
        new PsionicAiError({
          code: "provider_invalid_json",
          message: `Malformed JSON response from ${endpoint}`,
          cause
        })
    })

    const choices = Array.isArray(body["choices"]) ? body["choices"] : []
    const firstChoice =
      typeof choices[0] === "object" && choices[0] !== null
        ? (choices[0] as Record<string, unknown>)
        : {}
    const msgObj =
      typeof firstChoice["message"] === "object" && firstChoice["message"] !== null
        ? (firstChoice["message"] as Record<string, unknown>)
        : {}
    const finishReason =
      typeof firstChoice["finish_reason"] === "string" && firstChoice["finish_reason"].length > 0
        ? firstChoice["finish_reason"]
        : "stop"
    const text = typeof msgObj["content"] === "string" ? msgObj["content"] : ""
    const reasoningText =
      typeof msgObj["reasoning_content"] === "string"
        ? msgObj["reasoning_content"]
        : typeof msgObj["reasoning"] === "string"
          ? msgObj["reasoning"]
          : ""
    const rawCalls = Array.isArray(msgObj["tool_calls"]) ? msgObj["tool_calls"] : []
    const parsedCalls: Array<AgentToolCall> = []
    for (let i = 0; i < rawCalls.length; i++) {
      const item = rawCalls[i]
      if (typeof item !== "object" || item === null) continue
      const rec = item as Record<string, unknown>
      const fnObj =
        typeof rec["function"] === "object" && rec["function"] !== null
          ? (rec["function"] as Record<string, unknown>)
          : {}
      const name = typeof fnObj["name"] === "string" ? fnObj["name"] : ""
      if (name.length === 0) continue
      const id = typeof rec["id"] === "string" && rec["id"].length > 0 ? rec["id"] : `call_${i}`
      const args = typeof fnObj["arguments"] === "string" ? fnObj["arguments"] : "{}"
      parsedCalls.push({ id, name, arguments: args })
    }

    const rawUsage =
      typeof body["usage"] === "object" && body["usage"] !== null && !Array.isArray(body["usage"])
        ? (body["usage"] as Record<string, unknown>)
        : {}

    return {
      tier: "OpenAgentsCloud",
      model: typeof body["model"] === "string" ? body["model"] : request.model,
      text,
      reasoningText,
      finishReason,
      toolCalls: parsedCalls,
      rawUsage
    } satisfies AgentRawModelStep
  })
}

function evaluateStopConditions(
  stopWhen: StopCondition | ReadonlyArray<StopCondition> | undefined,
  steps: ReadonlyArray<AgentStepResult>,
  lastStep: AgentStepResult
): boolean {
  if (!stopWhen) return false
  const conditions = Array.isArray(stopWhen) ? stopWhen : [stopWhen]
  return conditions.some((cond) => cond({ steps, lastStep }))
}

function decodeStructuredAgentOutput<OutputSchema extends Schema.Top | undefined>(
  outputSchema: OutputSchema,
  finalText: string
): Effect.Effect<
  OutputSchema extends Schema.Top ? Schema.Schema.Type<OutputSchema> : undefined,
  PsionicAiError
> {
  if (outputSchema === undefined) {
    return Effect.succeed(
      undefined as OutputSchema extends Schema.Top ? Schema.Schema.Type<OutputSchema> : undefined
    )
  }
  return Effect.gen(function* () {
    const trimmed = finalText.trim()
    let parsed: unknown
    try {
      parsed = JSON.parse(trimmed)
    } catch (cause) {
      return yield* new PsionicAiError({
        code: "structured_output_invalid",
        message: `Agent structured output is not valid JSON: ${cause instanceof Error ? cause.message : String(cause)}`,
        cause
      })
    }
    const pureSchema = outputSchema as unknown as Schema.Codec<unknown, unknown, never, never>
    const decoded = Schema.decodeUnknownResult(pureSchema)(parsed)
    if (Result.isFailure(decoded)) {
      return yield* new PsionicAiError({
        code: "structured_output_invalid",
        message: `Agent structured output failed schema decoding: ${String(decoded.failure)}`,
        cause: decoded.failure
      })
    }
    return decoded.success as OutputSchema extends Schema.Top
      ? Schema.Schema.Type<OutputSchema>
      : undefined
  })
}

function resolveResponseJsonSchema(
  schema: Schema.Top | undefined
): Readonly<Record<string, unknown>> | undefined {
  if (!schema) return undefined
  try {
    const doc = Schema.toJsonSchemaDocument(schema)
    const base =
      typeof doc.schema === "object" && doc.schema !== null
        ? (doc.schema as Record<string, unknown>)
        : undefined
    if (!base) return undefined
    return Object.keys(doc.definitions).length > 0
      ? { ...base, $defs: doc.definitions }
      : base
  } catch {
    return undefined
  }
}

function composeMiddleware<E, R>(
  middleware: ReadonlyArray<
    <Err, Req>(
      ctx: AgentMiddlewareStepContext,
      next: (ctx: AgentMiddlewareStepContext) => Effect.Effect<AgentRawModelStep, Err, Req>
    ) => Effect.Effect<AgentRawModelStep, Err, Req>
  >,
  terminal: (ctx: AgentMiddlewareStepContext) => Effect.Effect<AgentRawModelStep, E, R>
): (ctx: AgentMiddlewareStepContext) => Effect.Effect<AgentRawModelStep, E, R> {
  return middleware.reduceRight<
    (ctx: AgentMiddlewareStepContext) => Effect.Effect<AgentRawModelStep, E, R>
  >(
    (nextFn, mw) => (ctx) => mw(ctx, nextFn),
    terminal
  )
}

function buildInitialMessages(options: RunAgentOptions<unknown>): Array<AgentMessage> {
  const msgs: Array<AgentMessage> = options.messages ? [...options.messages] : []
  if (options.prompt !== undefined && options.prompt.length > 0) {
    msgs.push({
      role: "user",
      content: options.prompt
    })
  }
  return msgs
}

/**
 * Executes a multi-step Coalesce AI agent loop (`runAgent` / `runAgentLoop`).
 */
export const runAgent = Effect.fn("CoalesceAi.runAgent")(function* <
  Tools extends ReadonlyArray<AnyCoalesceTool>,
  OutputSchema extends Schema.Top | undefined = undefined,
  Actor = unknown
>(
  agent: DefinedAgent<Tools, OutputSchema>,
  options: RunAgentOptions<Actor> = {}
) {
  const runId = options.runId ?? `run_${agent.name}_1`
  const apiBaseUrl = (
    options.apiBaseUrl ??
    agent.apiBaseUrl ??
    OPENAGENTS_CLOUD_API_V1_BASE
  ).trim()
  const allowLocalLoopbackCloud =
    options.allowLocalLoopbackCloud ?? agent.allowLocalLoopbackCloud ?? false
  const effectiveTimeoutMs = options.timeoutMs ?? agent.timeoutMs
  const approvalStore = options.approvalStore ?? createInMemoryToolApprovalStore()

  // Fail closed upfront if model/tier/baseUrl violates OpenAgents Cloud governance.
  yield* validateAgentCloudGovernance({
    model: agent.model,
    tier: agent.tier,
    apiBaseUrl,
    allowLocalLoopbackCloud,
    geminiApiKey: options.geminiApiKey,
    env: options.env
  })

  const providerOpt = yield* Effect.serviceOption(PsionicAiProvider)
  const baseSystemInstructions =
    typeof agent.instructions === "function"
      ? agent.instructions({ actor: options.actor, metadata: options.metadata })
      : (agent.instructions ?? "")

  const conversation: Array<AgentMessage> = buildInitialMessages(
    options as RunAgentOptions<unknown>
  )
  const steps: Array<AgentStepResult> = []
  const pendingApprovals: Array<ToolApprovalRequest<unknown>> = []
  let totalUsage: AgentUsage = normalizeProviderUsage({})
  let finalStatus: AgentRunStatus = "max_steps_reached"
  let finalText = ""
  let lastFinishReason = "stop"

  for (let stepIndex = 0; stepIndex < agent.maxSteps; stepIndex++) {
    const prunedMessages = agent.pruneMessages
      ? [...agent.pruneMessages(conversation, stepIndex)]
      : [...conversation]

    let stepModel = agent.model
    let stepTier = agent.tier
    let stepInstructions = baseSystemInstructions
    let stepMessages: ReadonlyArray<AgentMessage> = prunedMessages
    let stepTools: ReadonlyArray<AnyCoalesceTool> = agent.tools
    let stepMaxTokens = agent.maxTokens

    if (agent.prepareStep) {
      const maybeEffect = agent.prepareStep({
        stepIndex,
        model: stepModel,
        tier: stepTier,
        systemInstructions: stepInstructions,
        messages: stepMessages,
        tools: stepTools,
        steps
      })
      const prep = Effect.isEffect(maybeEffect) ? yield* maybeEffect : maybeEffect
      if (prep.model !== undefined) stepModel = prep.model
      if (prep.tier !== undefined) stepTier = prep.tier
      if (prep.systemInstructions !== undefined) stepInstructions = prep.systemInstructions
      if (prep.messages !== undefined) stepMessages = prep.messages
      if (prep.tools !== undefined) stepTools = prep.tools
      if (prep.maxTokens !== undefined) stepMaxTokens = prep.maxTokens
    }

    // Re-validate governance if `prepareStep` dynamically switched models or tiers.
    yield* validateAgentCloudGovernance({
      model: stepModel,
      tier: stepTier,
      apiBaseUrl,
      allowLocalLoopbackCloud,
      geminiApiKey: options.geminiApiKey,
      env: options.env
    })

    const toolMap = new Map<string, AnyCoalesceTool>(stepTools.map((t) => [t.name, t]))
    const responseJsonSchema = resolveResponseJsonSchema(agent.schema)

    const invokeCore = (mwCtx: AgentMiddlewareStepContext) => {
      const stepReq: ProviderStepRequest = {
        runId,
        agentName: agent.name,
        stepIndex: mwCtx.stepIndex,
        model: mwCtx.model,
        tier: mwCtx.tier,
        apiBaseUrl,
        allowLocalLoopbackCloud,
        systemInstructions: mwCtx.systemInstructions,
        messages: mwCtx.messages,
        wireTools: mwCtx.tools.map((t) => toolToWireDefinition(t)),
        ...(responseJsonSchema !== undefined ? { responseJsonSchema } : {}),
        ...(mwCtx.maxTokens !== undefined ? { maxTokens: mwCtx.maxTokens } : {}),
        ...(agent.temperature !== undefined ? { temperature: agent.temperature } : {}),
        ...(mwCtx.timeoutMs !== undefined ? { timeoutMs: mwCtx.timeoutMs } : {}),
        ...(options.signal !== undefined ? { signal: options.signal } : {})
      }
      if (Option.isSome(providerOpt)) {
        return providerOpt.value.invokeStep(stepReq)
      }
      return invokeHttpOrPsionicStep(
        stepReq,
        options as RunAgentOptions<unknown>,
        agent.scrubOutboundSecrets !== false
      )
    }

    const pipeline = composeMiddleware(agent.middleware ?? [], invokeCore)
    const rawStep = yield* pipeline({
      runId,
      agentName: agent.name,
      stepIndex,
      model: stepModel,
      tier: stepTier,
      systemInstructions: stepInstructions,
      messages: stepMessages,
      tools: stepTools,
      maxTokens: stepMaxTokens,
      timeoutMs: effectiveTimeoutMs,
      actor: options.actor,
      metadata: options.metadata
    })

    const stepUsage = normalizeProviderUsage(rawStep.rawUsage ?? rawStep.usage ?? {})
    totalUsage = mergeAgentUsage(totalUsage, stepUsage)
    lastFinishReason = rawStep.finishReason
    const lengthTruncated = isLengthTruncatedFinishReason(rawStep.finishReason)

    // P0 SAFETY INVARIANT (`rust#1512` <-> `go#922`):
    // When ANY step ends with a length-truncated finish reason, drop ALL tool calls emitted in that step!
    const admittedToolCalls = filterLengthTruncatedToolCalls(
      rawStep.toolCalls,
      rawStep.finishReason
    )
    const droppedToolCalls = lengthTruncated ? [...rawStep.toolCalls] : []
    const toolInputErrors: Array<ToolInputError> = droppedToolCalls.map(
      (tc) =>
        new ToolInputError({
          code: "truncated_by_length",
          toolCallId: tc.id,
          toolName: tc.name,
          partialArguments: tc.arguments,
          finishReason: rawStep.finishReason,
          message: `Dropped tool call "${tc.name}" (${tc.id}) because model step finished with "${rawStep.finishReason}".`
        })
    )

    if (lengthTruncated) {
      // Omit ALL dropped toolCalls from conversation history so subsequent steps/turns have 0 orphaned tool_calls!
      conversation.push({
        role: "assistant",
        content: rawStep.text
      })
      finalText = rawStep.text
      const stepRecord: AgentStepResult = {
        stepIndex,
        tier: rawStep.tier,
        model: rawStep.model,
        text: rawStep.text,
        reasoningText: rawStep.reasoningText ?? "",
        finishReason: rawStep.finishReason,
        lengthTruncated: true,
        toolCalls: [],
        droppedToolCalls,
        toolInputErrors,
        toolResults: [],
        rawUsage: stepUsage.rawUsage,
        inputTokens: stepUsage.inputTokens,
        outputTokens: stepUsage.outputTokens,
        cachedInputTokens: stepUsage.cachedInputTokens,
        usage: stepUsage
      }
      steps.push(stepRecord)
      finalStatus = "stopped_length_truncated"
      break
    }

    if (admittedToolCalls.length === 0) {
      conversation.push({
        role: "assistant",
        content: rawStep.text
      })
      finalText = rawStep.text
      const stepRecord: AgentStepResult = {
        stepIndex,
        tier: rawStep.tier,
        model: rawStep.model,
        text: rawStep.text,
        reasoningText: rawStep.reasoningText ?? "",
        finishReason: rawStep.finishReason,
        lengthTruncated: false,
        toolCalls: [],
        droppedToolCalls: [],
        toolInputErrors: [],
        toolResults: [],
        rawUsage: stepUsage.rawUsage,
        inputTokens: stepUsage.inputTokens,
        outputTokens: stepUsage.outputTokens,
        cachedInputTokens: stepUsage.cachedInputTokens,
        usage: stepUsage
      }
      steps.push(stepRecord)
      finalStatus = "completed"
      break
    }

    // Admitted tool calls path: execute or suspend for approval.
    const toolResults: Array<AgentToolExecutionRecord> = []
    const executedCallsForHistory: Array<AgentToolCall> = []

    for (const tc of admittedToolCalls) {
      const tool = toolMap.get(tc.name)
      if (!tool) {
        toolInputErrors.push(
          new ToolInputError({
            code: "schema_mismatch",
            toolCallId: tc.id,
            toolName: tc.name,
            partialArguments: tc.arguments,
            message: `Model requested unknown tool "${tc.name}".`
          })
        )
        continue
      }

      const decodedRes = yield* Effect.result(
        decodeToolInputJsonEffect(tool.name, tc.id, tool.input, tc.arguments)
      )
      if (Result.isFailure(decodedRes)) {
        const err = decodedRes.failure
        if (err instanceof ToolInputError) {
          toolInputErrors.push(err)
          continue
        }
        return yield* err
      }
      const decodedInput = decodedRes.success
      const toolCtx: ToolExecutionContext<Actor> = {
        actor: options.actor,
        tenantId: options.tenantId,
        runId,
        stepIndex,
        toolCallId: tc.id,
        signal: options.signal,
        metadata: options.metadata
      }

      if (shouldRequireToolApproval(tool.needsApproval, decodedInput, toolCtx)) {
        const approvalReq = yield* suspendForToolApproval({
          tool,
          input: decodedInput,
          rawArguments: tc.arguments,
          ctx: toolCtx,
          store: approvalStore
        })
        pendingApprovals.push(approvalReq)
        continue
      }

      yield* authorizeToolCallEffect(tool, decodedInput, toolCtx)
      const t0 = performance.now()
      const output = yield* executeAuthorizedToolEffect(tool, decodedInput, toolCtx)
      const durationMs = Math.max(0.01, performance.now() - t0)
      if (Option.isSome(providerOpt)) {
        providerOpt.value.recordToolExecuted?.({
          toolName: tool.name,
          input: decodedInput,
          output
        })
      }
      const serializedOutput =
        typeof output === "string" ? output : JSON.stringify(output ?? null)
      executedCallsForHistory.push(tc)
      toolResults.push({
        toolCallId: tc.id,
        toolName: tool.name,
        input: decodedInput,
        output,
        serializedOutput,
        durationMs
      })
    }

    if (executedCallsForHistory.length > 0) {
      conversation.push({
        role: "assistant",
        content: rawStep.text,
        toolCalls: executedCallsForHistory
      })
      for (const tr of toolResults) {
        conversation.push({
          role: "tool",
          toolCallId: tr.toolCallId,
          toolName: tr.toolName,
          content: tr.serializedOutput
        })
      }
    } else if (rawStep.text.length > 0) {
      conversation.push({
        role: "assistant",
        content: rawStep.text
      })
    }

    finalText = rawStep.text
    const stepRecord: AgentStepResult = {
      stepIndex,
      tier: rawStep.tier,
      model: rawStep.model,
      text: rawStep.text,
      reasoningText: rawStep.reasoningText ?? "",
      finishReason: rawStep.finishReason,
      lengthTruncated: false,
      toolCalls: executedCallsForHistory,
      droppedToolCalls: [],
      toolInputErrors,
      toolResults,
      rawUsage: stepUsage.rawUsage,
      inputTokens: stepUsage.inputTokens,
      outputTokens: stepUsage.outputTokens,
      cachedInputTokens: stepUsage.cachedInputTokens,
      usage: stepUsage
    }
    steps.push(stepRecord)

    if (pendingApprovals.length > 0) {
      finalStatus = "suspended_for_approval"
      break
    }

    if (evaluateStopConditions(agent.stopWhen, steps, stepRecord)) {
      finalStatus = "completed"
      break
    }
  }

  type DecodedOut = OutputSchema extends Schema.Top
    ? Schema.Schema.Type<OutputSchema> | undefined
    : undefined

  const decodedOutput: DecodedOut =
    finalStatus === "completed"
      ? ((yield* decodeStructuredAgentOutput(agent.schema, finalText)) as DecodedOut)
      : (undefined as DecodedOut)

  return {
    runId,
    status: finalStatus,
    text: finalText,
    output: decodedOutput,
    finishReason: lastFinishReason,
    steps,
    messages: conversation,
    pendingApprovals,
    usage: totalUsage,
    rawUsage: totalUsage.rawUsage,
    inputTokens: totalUsage.inputTokens,
    outputTokens: totalUsage.outputTokens,
    cachedInputTokens: totalUsage.cachedInputTokens
  } satisfies AgentRunResult<DecodedOut>
})

export const runAgentLoop = runAgent

interface BufferedStreamingToolDraft {
  id: string
  name: string
  arguments: string
}

/**
 * Streams multi-step Coalesce AI agent execution events (`AgentStreamEvent`), buffering
 * `ToolCall` emission until step completion so `FinishReason::Length`-truncated tool calls
 * emit `ToolInputError("truncated_by_length")` instead of `ToolCall`, execute `0` tools,
 * and omit dropped tool calls from conversation history (`rust#1512` <-> `go#922`).
 */
export function streamAgent<
  Tools extends ReadonlyArray<AnyCoalesceTool>,
  OutputSchema extends Schema.Top | undefined = undefined,
  Actor = unknown
>(
  agent: DefinedAgent<Tools, OutputSchema>,
  options: RunAgentOptions<Actor> = {}
): Stream.Stream<AgentStreamEvent, AgentLoopError, PsionicService> {
  return Stream.scoped(
    Stream.unwrap(
      Effect.gen(function* () {
        const queue = yield* Queue.unbounded<AgentStreamEvent, AgentLoopError | Cause.Done>()

        const producer = Effect.gen(function* () {
        const runId = options.runId ?? `stream_${agent.name}_1`
        const apiBaseUrl = (
          options.apiBaseUrl ??
          agent.apiBaseUrl ??
          OPENAGENTS_CLOUD_API_V1_BASE
        ).trim()
        const allowLocalLoopbackCloud =
          options.allowLocalLoopbackCloud ?? agent.allowLocalLoopbackCloud ?? false
        const effectiveTimeoutMs = options.timeoutMs ?? agent.timeoutMs
        const approvalStore = options.approvalStore ?? createInMemoryToolApprovalStore()

        yield* validateAgentCloudGovernance({
          model: agent.model,
          tier: agent.tier,
          apiBaseUrl,
          allowLocalLoopbackCloud,
          geminiApiKey: options.geminiApiKey,
          env: options.env
        })

        const providerOpt = yield* Effect.serviceOption(PsionicAiProvider)
        const baseSystemInstructions =
          typeof agent.instructions === "function"
            ? agent.instructions({ actor: options.actor, metadata: options.metadata })
            : (agent.instructions ?? "")

        const conversation: Array<AgentMessage> = buildInitialMessages(
          options as RunAgentOptions<unknown>
        )
        const steps: Array<AgentStepResult> = []
        let totalUsage: AgentUsage = normalizeProviderUsage({})
        let finalStatus: AgentRunStatus = "max_steps_reached"
        let finalText = ""

        for (let stepIndex = 0; stepIndex < agent.maxSteps; stepIndex++) {
          const prunedMessages = agent.pruneMessages
            ? [...agent.pruneMessages(conversation, stepIndex)]
            : [...conversation]

          let stepModel = agent.model
          let stepTier = agent.tier
          let stepInstructions = baseSystemInstructions
          let stepMessages: ReadonlyArray<AgentMessage> = prunedMessages
          let stepTools: ReadonlyArray<AnyCoalesceTool> = agent.tools
          let stepMaxTokens = agent.maxTokens

          if (agent.prepareStep) {
            const maybeEffect = agent.prepareStep({
              stepIndex,
              model: stepModel,
              tier: stepTier,
              systemInstructions: stepInstructions,
              messages: stepMessages,
              tools: stepTools,
              steps
            })
            const prep = Effect.isEffect(maybeEffect) ? yield* maybeEffect : maybeEffect
            if (prep.model !== undefined) stepModel = prep.model
            if (prep.tier !== undefined) stepTier = prep.tier
            if (prep.systemInstructions !== undefined) stepInstructions = prep.systemInstructions
            if (prep.messages !== undefined) stepMessages = prep.messages
            if (prep.tools !== undefined) stepTools = prep.tools
            if (prep.maxTokens !== undefined) stepMaxTokens = prep.maxTokens
          }

          yield* validateAgentCloudGovernance({
            model: stepModel,
            tier: stepTier,
            apiBaseUrl,
            allowLocalLoopbackCloud,
            geminiApiKey: options.geminiApiKey,
            env: options.env
          })

          const toolMap = new Map<string, AnyCoalesceTool>(stepTools.map((t) => [t.name, t]))
          const wireTools = stepTools.map((t) => toolToWireDefinition(t))
          const responseJsonSchema = resolveResponseJsonSchema(agent.schema)
          const initialTier: PsionicExecutionTier =
            stepTier ?? (isGoogleOrGeminiModel(stepModel) ? "OpenAgentsCloud" : "LocalOnDevice")

          yield* Queue.offer(
            queue,
            AgentStreamEvent.cases.StepStart.make({
              runId,
              stepIndex,
              model: stepModel,
              tier: initialTier
            })
          )

          const stepReq: ProviderStepRequest = {
            runId,
            agentName: agent.name,
            stepIndex,
            model: stepModel,
            tier: stepTier,
            apiBaseUrl,
            allowLocalLoopbackCloud,
            systemInstructions: stepInstructions,
            messages: stepMessages,
            wireTools,
            ...(responseJsonSchema !== undefined ? { responseJsonSchema } : {}),
            ...(stepMaxTokens !== undefined ? { maxTokens: stepMaxTokens } : {}),
            ...(agent.temperature !== undefined ? { temperature: agent.temperature } : {}),
            ...(effectiveTimeoutMs !== undefined ? { timeoutMs: effectiveTimeoutMs } : {}),
            ...(options.signal !== undefined ? { signal: options.signal } : {})
          }

          let accumulatedText = ""
          let accumulatedReasoning = ""
          let finishReason = "stop"
          let resolvedTier: PsionicExecutionTier = initialTier
          let resolvedModel = stepModel
          let rawUsageRecord: Readonly<Record<string, unknown>> = {}
          const bufferedDrafts = new Map<number, BufferedStreamingToolDraft>()

          if (Option.isSome(providerOpt)) {
            yield* Stream.runForEach(providerOpt.value.streamStep(stepReq), (part) =>
              ProviderModelStreamPart.match(part, {
                TextDelta: (d) =>
                  Effect.gen(function* () {
                    accumulatedText += d.text
                    yield* Queue.offer(
                      queue,
                      AgentStreamEvent.cases.TextDelta.make({
                        runId,
                        stepIndex,
                        text: d.text
                      })
                    )
                  }),
                ReasoningDelta: (d) =>
                  Effect.gen(function* () {
                    accumulatedReasoning += d.text
                    yield* Queue.offer(
                      queue,
                      AgentStreamEvent.cases.ReasoningDelta.make({
                        runId,
                        stepIndex,
                        text: d.text
                      })
                    )
                  }),
                ToolCallDelta: (d) =>
                  Effect.gen(function* () {
                    const prev = bufferedDrafts.get(d.index) ?? {
                      id: d.id ?? `call_${stepIndex}_${d.index}`,
                      name: d.name ?? "",
                      arguments: ""
                    }
                    if (d.id !== undefined && d.id.length > 0) prev.id = d.id
                    if (d.name !== undefined && d.name.length > 0) prev.name = d.name
                    prev.arguments += d.argumentsDelta
                    bufferedDrafts.set(d.index, prev)
                    if (prev.name.length > 0) {
                      yield* Queue.offer(
                        queue,
                        AgentStreamEvent.cases.ToolCallDraft.make({
                          runId,
                          stepIndex,
                          toolCallId: prev.id,
                          toolName: prev.name,
                          argumentsDelta: d.argumentsDelta
                        })
                      )
                    }
                  }),
                Finish: (fin) =>
                  Effect.sync(() => {
                    finishReason = fin.finishReason
                    resolvedTier = fin.tier
                    resolvedModel = fin.model
                    rawUsageRecord = fin.rawUsage ?? {}
                  })
              })
            )
          } else {
            const single = yield* invokeHttpOrPsionicStep(
              stepReq,
              options as RunAgentOptions<unknown>,
              agent.scrubOutboundSecrets !== false
            )
            accumulatedText = single.text
            accumulatedReasoning = single.reasoningText ?? ""
            finishReason = single.finishReason
            resolvedTier = single.tier
            resolvedModel = single.model
            rawUsageRecord = single.rawUsage ?? {}
            if (accumulatedText.length > 0) {
              yield* Queue.offer(
                queue,
                AgentStreamEvent.cases.TextDelta.make({
                  runId,
                  stepIndex,
                  text: accumulatedText
                })
              )
            }
            single.toolCalls.forEach((tc, idx) => {
              bufferedDrafts.set(idx, {
                id: tc.id,
                name: tc.name,
                arguments: tc.arguments
              })
            })
          }

          const candidateCalls: ReadonlyArray<AgentToolCall> = [...bufferedDrafts.entries()]
            .sort((a, b) => a[0] - b[0])
            .map(([, draft]) => ({
              id: draft.id,
              name: draft.name,
              arguments: draft.arguments
            }))
            .filter((tc) => tc.name.length > 0)

          const stepUsage = normalizeProviderUsage(rawUsageRecord)
          totalUsage = mergeAgentUsage(totalUsage, stepUsage)
          const lengthTruncated = isLengthTruncatedFinishReason(finishReason)

          if (lengthTruncated) {
            // P0 STREAMING SAFETY INVARIANT (`rust#1512` <-> `go#922`):
            // Buffer ToolCall until step finish; on FinishReason::Length, emit ToolInputError
            // INSTEAD of ToolCall, execute 0 tools, and omit dropped toolCalls from history!
            const droppedErrors: Array<ToolInputError> = []
            for (const cutCall of candidateCalls) {
              const msg = `Dropped streaming tool call "${cutCall.name}" (${cutCall.id}) because step finished with "${finishReason}".`
              droppedErrors.push(
                new ToolInputError({
                  code: "truncated_by_length",
                  toolCallId: cutCall.id,
                  toolName: cutCall.name,
                  partialArguments: cutCall.arguments,
                  finishReason,
                  message: msg
                })
              )
              yield* Queue.offer(
                queue,
                AgentStreamEvent.cases.ToolInputError.make({
                  runId,
                  stepIndex,
                  code: "truncated_by_length",
                  toolCallId: cutCall.id,
                  toolName: cutCall.name,
                  partialArguments: cutCall.arguments,
                  finishReason,
                  message: msg
                })
              )
            }

            conversation.push({
              role: "assistant",
              content: accumulatedText
            })
            finalText = accumulatedText

            const stepRecord: AgentStepResult = {
              stepIndex,
              tier: resolvedTier,
              model: resolvedModel,
              text: accumulatedText,
              reasoningText: accumulatedReasoning,
              finishReason,
              lengthTruncated: true,
              toolCalls: [],
              droppedToolCalls: candidateCalls,
              toolInputErrors: droppedErrors,
              toolResults: [],
              rawUsage: stepUsage.rawUsage,
              inputTokens: stepUsage.inputTokens,
              outputTokens: stepUsage.outputTokens,
              cachedInputTokens: stepUsage.cachedInputTokens,
              usage: stepUsage
            }
            steps.push(stepRecord)

            yield* Queue.offer(
              queue,
              AgentStreamEvent.cases.StepFinish.make({
                runId,
                stepIndex,
                finishReason,
                lengthTruncated: true,
                inputTokens: stepUsage.inputTokens,
                outputTokens: stepUsage.outputTokens,
                cachedInputTokens: stepUsage.cachedInputTokens,
                rawUsage: stepUsage.rawUsage
              })
            )
            finalStatus = "stopped_length_truncated"
            break
          }

          if (candidateCalls.length === 0) {
            conversation.push({
              role: "assistant",
              content: accumulatedText
            })
            finalText = accumulatedText
            const stepRecord: AgentStepResult = {
              stepIndex,
              tier: resolvedTier,
              model: resolvedModel,
              text: accumulatedText,
              reasoningText: accumulatedReasoning,
              finishReason,
              lengthTruncated: false,
              toolCalls: [],
              droppedToolCalls: [],
              toolInputErrors: [],
              toolResults: [],
              rawUsage: stepUsage.rawUsage,
              inputTokens: stepUsage.inputTokens,
              outputTokens: stepUsage.outputTokens,
              cachedInputTokens: stepUsage.cachedInputTokens,
              usage: stepUsage
            }
            steps.push(stepRecord)
            yield* Queue.offer(
              queue,
              AgentStreamEvent.cases.StepFinish.make({
                runId,
                stepIndex,
                finishReason,
                lengthTruncated: false,
                inputTokens: stepUsage.inputTokens,
                outputTokens: stepUsage.outputTokens,
                cachedInputTokens: stepUsage.cachedInputTokens,
                rawUsage: stepUsage.rawUsage
              })
            )
            finalStatus = "completed"
            break
          }

          // Non-truncated tool calls: now safe to emit `ToolCall` and execute!
          const toolResults: Array<AgentToolExecutionRecord> = []
          const executedCallsForHistory: Array<AgentToolCall> = []
          const toolInputErrors: Array<ToolInputError> = []
          let suspended = false

          for (const tc of candidateCalls) {
            yield* Queue.offer(
              queue,
              AgentStreamEvent.cases.ToolCall.make({
                runId,
                stepIndex,
                toolCall: tc
              })
            )

            const tool = toolMap.get(tc.name)
            if (!tool) {
              const errMsg = `Model requested unknown tool "${tc.name}".`
              toolInputErrors.push(
                new ToolInputError({
                  code: "schema_mismatch",
                  toolCallId: tc.id,
                  toolName: tc.name,
                  partialArguments: tc.arguments,
                  message: errMsg
                })
              )
              yield* Queue.offer(
                queue,
                AgentStreamEvent.cases.ToolInputError.make({
                  runId,
                  stepIndex,
                  code: "schema_mismatch",
                  toolCallId: tc.id,
                  toolName: tc.name,
                  partialArguments: tc.arguments,
                  message: errMsg
                })
              )
              continue
            }

            const decodedRes = yield* Effect.result(
              decodeToolInputJsonEffect(tool.name, tc.id, tool.input, tc.arguments)
            )
            if (Result.isFailure(decodedRes)) {
              const err = decodedRes.failure
              if (err instanceof ToolInputError) {
                toolInputErrors.push(err)
                yield* Queue.offer(
                  queue,
                  AgentStreamEvent.cases.ToolInputError.make({
                    runId,
                    stepIndex,
                    code: err.code,
                    toolCallId: tc.id,
                    toolName: tc.name,
                    partialArguments: tc.arguments,
                    message: err.message
                  })
                )
                continue
              }
              return yield* err
            }
            const decodedInput = decodedRes.success
            const toolCtx: ToolExecutionContext<Actor> = {
              actor: options.actor,
              tenantId: options.tenantId,
              runId,
              stepIndex,
              toolCallId: tc.id,
              signal: options.signal,
              metadata: options.metadata
            }

            if (shouldRequireToolApproval(tool.needsApproval, decodedInput, toolCtx)) {
              const req = yield* suspendForToolApproval({
                tool,
                input: decodedInput,
                rawArguments: tc.arguments,
                ctx: toolCtx,
                store: approvalStore
              })
              suspended = true
              yield* Queue.offer(
                queue,
                AgentStreamEvent.cases.ApprovalRequested.make({
                  runId,
                  stepIndex,
                  approvalId: req.approvalId,
                  toolCallId: tc.id,
                  toolName: tool.name,
                  input: decodedInput,
                  pRisk: req.zealotGateOutcome.pRisk,
                  combinedVerdict: req.zealotGateOutcome.combinedVerdict
                })
              )
              continue
            }

            yield* authorizeToolCallEffect(tool, decodedInput, toolCtx)
            const t0 = performance.now()
            const output = yield* executeAuthorizedToolEffect(tool, decodedInput, toolCtx)
            const durationMs = Math.max(0.01, performance.now() - t0)
            if (Option.isSome(providerOpt)) {
              providerOpt.value.recordToolExecuted?.({
                toolName: tool.name,
                input: decodedInput,
                output
              })
            }
            const serializedOutput =
              typeof output === "string" ? output : JSON.stringify(output ?? null)
            executedCallsForHistory.push(tc)
            toolResults.push({
              toolCallId: tc.id,
              toolName: tool.name,
              input: decodedInput,
              output,
              serializedOutput,
              durationMs
            })

            yield* Queue.offer(
              queue,
              AgentStreamEvent.cases.ToolResult.make({
                runId,
                stepIndex,
                toolCallId: tc.id,
                toolName: tool.name,
                output,
                durationMs
              })
            )
          }

          if (executedCallsForHistory.length > 0) {
            conversation.push({
              role: "assistant",
              content: accumulatedText,
              toolCalls: executedCallsForHistory
            })
            for (const tr of toolResults) {
              conversation.push({
                role: "tool",
                toolCallId: tr.toolCallId,
                toolName: tr.toolName,
                content: tr.serializedOutput
              })
            }
          }

          finalText = accumulatedText
          const stepRecord: AgentStepResult = {
            stepIndex,
            tier: resolvedTier,
            model: resolvedModel,
            text: accumulatedText,
            reasoningText: accumulatedReasoning,
            finishReason,
            lengthTruncated: false,
            toolCalls: executedCallsForHistory,
            droppedToolCalls: [],
            toolInputErrors,
            toolResults,
            rawUsage: stepUsage.rawUsage,
            inputTokens: stepUsage.inputTokens,
            outputTokens: stepUsage.outputTokens,
            cachedInputTokens: stepUsage.cachedInputTokens,
            usage: stepUsage
          }
          steps.push(stepRecord)

          yield* Queue.offer(
            queue,
            AgentStreamEvent.cases.StepFinish.make({
              runId,
              stepIndex,
              finishReason,
              lengthTruncated: false,
              inputTokens: stepUsage.inputTokens,
              outputTokens: stepUsage.outputTokens,
              cachedInputTokens: stepUsage.cachedInputTokens,
              rawUsage: stepUsage.rawUsage
            })
          )

          if (suspended) {
            finalStatus = "suspended_for_approval"
            break
          }

          if (evaluateStopConditions(agent.stopWhen, steps, stepRecord)) {
            finalStatus = "completed"
            break
          }
        }

        const decodedOutput =
          finalStatus === "completed"
            ? yield* decodeStructuredAgentOutput(agent.schema, finalText)
            : undefined

        yield* Queue.offer(
          queue,
          AgentStreamEvent.cases.RunFinish.make({
            runId,
            status: finalStatus,
            text: finalText,
            ...(decodedOutput !== undefined ? { output: decodedOutput } : {}),
            stepsCount: steps.length,
            inputTokens: totalUsage.inputTokens,
            outputTokens: totalUsage.outputTokens,
            cachedInputTokens: totalUsage.cachedInputTokens,
            rawUsage: totalUsage.rawUsage
          })
        )
      })

        yield* Effect.forkScoped(producer.pipe(Queue.into(queue)))
        return Stream.fromQueue(queue)
      })
    )
  )
}

export const streamAgentLoop = streamAgent

export function formatAgentEventSse(event: AgentStreamEvent): string {
  const eventType = AgentStreamEvent.match(event, {
    StepStart: () => "step_start",
    TextDelta: () => "text_delta",
    ReasoningDelta: () => "reasoning_delta",
    ToolCallDraft: () => "tool_call_draft",
    ToolCall: () => "tool_call",
    ToolInputError: () => "tool_input_error",
    ToolResult: () => "tool_result",
    ApprovalRequested: () => "approval_requested",
    StepFinish: () => "step_finish",
    RunFinish: () => "run_finish"
  })
  return `event: ${eventType}\ndata: ${JSON.stringify(event)}\n\n`
}

export function streamAgentSse<
  Tools extends ReadonlyArray<AnyCoalesceTool>,
  OutputSchema extends Schema.Top | undefined = undefined,
  Actor = unknown
>(
  agent: DefinedAgent<Tools, OutputSchema>,
  options: RunAgentOptions<Actor> = {}
): Stream.Stream<Uint8Array, AgentLoopError, PsionicService> {
  const encoder = new TextEncoder()
  return streamAgent(agent, options).pipe(
    Stream.map((event) => encoder.encode(formatAgentEventSse(event)))
  )
}

export function streamAgentAsyncIterable<
  Tools extends ReadonlyArray<AnyCoalesceTool>,
  OutputSchema extends Schema.Top | undefined = undefined,
  Actor = unknown
>(
  agent: DefinedAgent<Tools, OutputSchema>,
  options: RunAgentOptions<Actor> = {}
): Effect.Effect<AsyncIterable<AgentStreamEvent>, never, PsionicService> {
  return Stream.toAsyncIterableEffect(streamAgent(agent, options))
}
