/**
 * Ergonomic Structured Agent Definitions & Usage Preservation (`@openagentsinc/coalesce/ai/agent`, `#15087`).
 *
 * Pure isomorphic Effect v4 module — zero `node:*` imports.
 */
import { Effect, Schema } from "effect"
import type { PsionicExecutionTier } from "../PsionicService.js"
import type { AnyCoalesceTool, ToolInputError } from "./tool.js"

export const AgentToolCallSchema = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  arguments: Schema.String
})
export interface AgentToolCall extends Schema.Schema.Type<typeof AgentToolCallSchema> {}

export const AgentMessageRole = Schema.Literals(["system", "user", "assistant", "tool"])
export type AgentMessageRole = typeof AgentMessageRole.Type

export interface AgentMessage {
  readonly role: AgentMessageRole
  readonly content: string
  readonly toolCalls?: ReadonlyArray<AgentToolCall> | undefined
  readonly toolCallId?: string | undefined
  readonly toolName?: string | undefined
}

export interface AgentUsage {
  readonly inputTokens: number
  readonly outputTokens: number
  readonly cachedInputTokens: number
  readonly totalTokens: number
  readonly rawUsage: Readonly<Record<string, unknown>>
}

function readNonNegativeInt(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) {
    return Math.trunc(value)
  }
  return undefined
}

/**
 * Preserves the exact raw provider `usage` dictionary (`rust#1509` <-> `go#920`) while extracting
 * canonical token counters across OpenAI-compatible (`/api/v1`), Psionic, and Gemini wire shapes.
 */
export function normalizeProviderUsage(raw: unknown): AgentUsage {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return {
      inputTokens: 0,
      outputTokens: 0,
      cachedInputTokens: 0,
      totalTokens: 0,
      rawUsage: {}
    }
  }
  const rec = raw as Record<string, unknown>
  const promptDetails =
    typeof rec["prompt_tokens_details"] === "object" && rec["prompt_tokens_details"] !== null
      ? (rec["prompt_tokens_details"] as Record<string, unknown>)
      : undefined
  const inputDetails =
    typeof rec["input_tokens_details"] === "object" && rec["input_tokens_details"] !== null
      ? (rec["input_tokens_details"] as Record<string, unknown>)
      : undefined

  const inputTokens =
    readNonNegativeInt(rec["inputTokens"]) ??
    readNonNegativeInt(rec["input_tokens"]) ??
    readNonNegativeInt(rec["prompt_tokens"]) ??
    readNonNegativeInt(rec["promptTokenCount"]) ??
    0

  const outputTokens =
    readNonNegativeInt(rec["outputTokens"]) ??
    readNonNegativeInt(rec["output_tokens"]) ??
    readNonNegativeInt(rec["completion_tokens"]) ??
    readNonNegativeInt(rec["candidatesTokenCount"]) ??
    0

  const cachedInputTokens =
    readNonNegativeInt(rec["cachedInputTokens"]) ??
    readNonNegativeInt(rec["cached_input_tokens"]) ??
    readNonNegativeInt(rec["cache_read_input_tokens"]) ??
    readNonNegativeInt(rec["cachedContentTokenCount"]) ??
    readNonNegativeInt(promptDetails?.["cached_tokens"]) ??
    readNonNegativeInt(inputDetails?.["cached_tokens"]) ??
    0

  const totalTokens =
    readNonNegativeInt(rec["totalTokens"]) ??
    readNonNegativeInt(rec["total_tokens"]) ??
    readNonNegativeInt(rec["totalTokenCount"]) ??
    inputTokens + outputTokens

  return {
    inputTokens,
    outputTokens,
    cachedInputTokens,
    totalTokens,
    rawUsage: { ...rec }
  }
}

export function mergeAgentUsage(left: AgentUsage, right: AgentUsage): AgentUsage {
  const stepsRaw = Array.isArray(left.rawUsage["steps"])
    ? [...(left.rawUsage["steps"] as ReadonlyArray<unknown>), right.rawUsage]
    : Object.keys(left.rawUsage).length > 0
      ? [left.rawUsage, right.rawUsage]
      : [right.rawUsage]

  return {
    inputTokens: left.inputTokens + right.inputTokens,
    outputTokens: left.outputTokens + right.outputTokens,
    cachedInputTokens: left.cachedInputTokens + right.cachedInputTokens,
    totalTokens: left.totalTokens + right.totalTokens,
    rawUsage: {
      inputTokens: left.inputTokens + right.inputTokens,
      outputTokens: left.outputTokens + right.outputTokens,
      cachedInputTokens: left.cachedInputTokens + right.cachedInputTokens,
      steps: stepsRaw
    }
  }
}

export interface AgentToolExecutionRecord {
  readonly toolCallId: string
  readonly toolName: string
  readonly input: unknown
  readonly output: unknown
  readonly serializedOutput: string
  readonly durationMs: number
}

export interface AgentStepResult {
  readonly stepIndex: number
  readonly tier: PsionicExecutionTier
  readonly model: string
  readonly text: string
  readonly reasoningText: string
  readonly finishReason: string
  readonly lengthTruncated: boolean
  readonly toolCalls: ReadonlyArray<AgentToolCall>
  readonly droppedToolCalls: ReadonlyArray<AgentToolCall>
  readonly toolInputErrors: ReadonlyArray<ToolInputError>
  readonly toolResults: ReadonlyArray<AgentToolExecutionRecord>
  readonly rawUsage: Readonly<Record<string, unknown>>
  readonly inputTokens: number
  readonly outputTokens: number
  readonly cachedInputTokens: number
  readonly usage: AgentUsage
}

export interface AgentPrepareStepInput {
  readonly stepIndex: number
  readonly model: string
  readonly tier?: PsionicExecutionTier | undefined
  readonly systemInstructions: string
  readonly messages: ReadonlyArray<AgentMessage>
  readonly tools: ReadonlyArray<AnyCoalesceTool>
  readonly steps: ReadonlyArray<AgentStepResult>
}

export interface PrepareStepResult {
  readonly model?: string | undefined
  readonly tier?: PsionicExecutionTier | undefined
  readonly systemInstructions?: string | undefined
  readonly messages?: ReadonlyArray<AgentMessage> | undefined
  readonly tools?: ReadonlyArray<AnyCoalesceTool> | undefined
  readonly maxTokens?: number | undefined
}

export type StopCondition = (context: {
  readonly steps: ReadonlyArray<AgentStepResult>
  readonly lastStep: AgentStepResult
}) => boolean

export const stepCountIs =
  (count: number): StopCondition =>
  ({ steps }) =>
    steps.length >= Math.max(1, Math.trunc(count))

export const hasToolCall =
  (toolName: string): StopCondition =>
  ({ lastStep }) =>
    lastStep.toolCalls.some((call) => call.name === toolName)

export interface AgentRawModelStep {
  readonly tier: PsionicExecutionTier
  readonly model: string
  readonly text: string
  readonly reasoningText?: string | undefined
  readonly finishReason: string
  readonly toolCalls: ReadonlyArray<AgentToolCall>
  readonly rawUsage?: Readonly<Record<string, unknown>> | undefined
  readonly usage?: Partial<AgentUsage> | undefined
}

export interface AgentMiddlewareStepContext {
  readonly runId: string
  readonly agentName: string
  readonly stepIndex: number
  readonly model: string
  readonly tier?: PsionicExecutionTier | undefined
  readonly systemInstructions: string
  readonly messages: ReadonlyArray<AgentMessage>
  readonly tools: ReadonlyArray<AnyCoalesceTool>
  readonly maxTokens?: number | undefined
  readonly timeoutMs?: number | undefined
  readonly actor?: unknown
  readonly metadata?: Readonly<Record<string, unknown>> | undefined
}

export type AgentStepMiddleware = <E, R>(
  ctx: AgentMiddlewareStepContext,
  next: (ctx: AgentMiddlewareStepContext) => Effect.Effect<AgentRawModelStep, E, R>
) => Effect.Effect<AgentRawModelStep, E, R>

export interface AgentInstructionsContext {
  readonly actor?: unknown
  readonly metadata?: Readonly<Record<string, unknown>> | undefined
}

export interface AgentOptions<
  Tools extends ReadonlyArray<AnyCoalesceTool> = ReadonlyArray<AnyCoalesceTool>,
  OutputSchema extends Schema.Top | undefined = undefined
> {
  readonly name: string
  readonly model: string
  readonly tier?: PsionicExecutionTier | undefined
  readonly apiBaseUrl?: string | undefined
  readonly allowLocalLoopbackCloud?: boolean | undefined
  readonly instructions?: string | ((ctx: AgentInstructionsContext) => string) | undefined
  readonly tools?: Tools | undefined
  readonly schema?: OutputSchema | undefined
  readonly maxSteps?: number | undefined
  readonly maxTokens?: number | undefined
  readonly temperature?: number | undefined
  readonly timeoutMs?: number | undefined
  readonly scrubOutboundSecrets?: boolean | undefined
  readonly prepareStep?:
    | ((
        input: AgentPrepareStepInput
      ) => PrepareStepResult | Effect.Effect<PrepareStepResult>)
    | undefined
  readonly stopWhen?: StopCondition | ReadonlyArray<StopCondition> | undefined
  readonly pruneMessages?:
    | ((
        messages: ReadonlyArray<AgentMessage>,
        stepIndex: number
      ) => ReadonlyArray<AgentMessage>)
    | undefined
  readonly middleware?: ReadonlyArray<AgentStepMiddleware> | undefined
}

export interface DefinedAgent<
  Tools extends ReadonlyArray<AnyCoalesceTool> = ReadonlyArray<AnyCoalesceTool>,
  OutputSchema extends Schema.Top | undefined = undefined
> extends AgentOptions<Tools, OutputSchema> {
  readonly maxSteps: number
  readonly tools: Tools
}

export const DEFAULT_AGENT_MAX_STEPS = 8 as const

export const Agent = {
  define: <
    const Tools extends ReadonlyArray<AnyCoalesceTool> = readonly [],
    OutputSchema extends Schema.Top | undefined = undefined
  >(
    options: AgentOptions<Tools, OutputSchema>
  ): DefinedAgent<Tools, OutputSchema> => {
    const trimmedName = options.name.trim()
    if (trimmedName.length === 0) {
      throw new Error("Agent.define requires a non-empty agent name.")
    }
    const trimmedModel = options.model.trim()
    if (trimmedModel.length === 0) {
      throw new Error("Agent.define requires a non-empty model identifier.")
    }
    const maxSteps =
      options.maxSteps !== undefined && Number.isFinite(options.maxSteps) && options.maxSteps >= 1
        ? Math.trunc(options.maxSteps)
        : DEFAULT_AGENT_MAX_STEPS
    return {
      ...options,
      name: trimmedName,
      model: trimmedModel,
      maxSteps,
      tools: (options.tools ?? ([] as unknown as Tools))
    }
  }
} as const
