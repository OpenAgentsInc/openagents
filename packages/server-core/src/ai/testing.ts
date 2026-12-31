/**
 * First-Party Deterministic `AiTestLayer` & `EffuseAiFake` (`@openagentsinc/server-core/ai/testing`).
 *
 * Supplies a deterministic queue of scripted model steps (text, structured JSON, tool calls,
 * streaming chunks, `FinishReason::Length` truncation simulations, and embeddings) plus
 * `assertPrompted`, `assertToolExecuted`, and `assertToolNotExecuted` assertions.
 *
 * Pure isomorphic Effect v4 module — zero `node:*` imports.
 */
import { Effect, Layer, Stream } from "effect"
import type { AgentRawModelStep, AgentToolCall } from "./agent.js"
import {
  EffuseAiError,
  EffuseAiProvider,
  type ProviderEmbedRequest,
  ProviderModelStreamPart,
  type ProviderStepRequest
} from "./loop.js"
import { computeDeterministicLocalEmbedding, DEFAULT_EMBEDDING_DIMENSIONS } from "./vector.js"

export type ScriptedStreamChunk =
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "reasoning"; readonly text: string }
  | {
      readonly kind: "toolCallDelta"
      readonly index: number
      readonly id?: string | undefined
      readonly name?: string | undefined
      readonly argumentsDelta: string
    }

export type ScriptedAiStep =
  | {
      readonly kind: "text"
      readonly text: string
      readonly reasoningText?: string | undefined
      readonly finishReason?: string | undefined
      readonly provider?: string | undefined
      readonly model?: string | undefined
      readonly rawUsage?: Readonly<Record<string, unknown>> | undefined
    }
  | {
      readonly kind: "json"
      readonly value: unknown
      readonly finishReason?: string | undefined
      readonly provider?: string | undefined
      readonly model?: string | undefined
      readonly rawUsage?: Readonly<Record<string, unknown>> | undefined
    }
  | {
      readonly kind: "toolCalls"
      readonly text?: string | undefined
      readonly toolCalls: ReadonlyArray<AgentToolCall>
      readonly finishReason?: string | undefined
      readonly provider?: string | undefined
      readonly model?: string | undefined
      readonly rawUsage?: Readonly<Record<string, unknown>> | undefined
    }
  | {
      readonly kind: "stream"
      readonly chunks: ReadonlyArray<ScriptedStreamChunk>
      readonly finishReason: string
      readonly provider?: string | undefined
      readonly model?: string | undefined
      readonly rawUsage?: Readonly<Record<string, unknown>> | undefined
    }

export interface EffuseAiFakeOptions {
  readonly steps?: ReadonlyArray<ScriptedAiStep> | undefined
  readonly embeddings?: ReadonlyArray<ReadonlyArray<number>> | undefined
}

export interface RecordedToolExecution {
  readonly toolName: string
  readonly input: unknown
  readonly output: unknown
}

export interface EffuseAiFake {
  readonly layer: Layer.Layer<EffuseAiProvider>
  readonly enqueueStep: (step: ScriptedAiStep) => void
  readonly enqueueEmbedding: (vector: ReadonlyArray<number>) => void
  readonly recordedRequests: () => ReadonlyArray<ProviderStepRequest>
  readonly recordedEmbeddings: () => ReadonlyArray<ProviderEmbedRequest>
  readonly executedTools: () => ReadonlyArray<RecordedToolExecution>
  readonly assertPrompted: (
    expected: string | ((request: ProviderStepRequest) => boolean)
  ) => void
  readonly assertToolExecuted: (
    toolName: string,
    predicate?: ((input: unknown, output: unknown) => boolean) | undefined
  ) => void
  readonly assertToolNotExecuted: (toolName?: string | undefined) => void
}

function materializeScriptedStepAsRaw(
  scripted: ScriptedAiStep,
  req: ProviderStepRequest
): AgentRawModelStep {
  if (scripted.kind === "text") {
    return {
      provider: scripted.provider ?? req.provider ?? "fake",
      model: scripted.model ?? req.model,
      text: scripted.text,
      reasoningText: scripted.reasoningText ?? "",
      finishReason: scripted.finishReason ?? "stop",
      toolCalls: [],
      rawUsage: scripted.rawUsage ?? { input_tokens: 16, output_tokens: 8 }
    }
  }
  if (scripted.kind === "json") {
    return {
      provider: scripted.provider ?? req.provider ?? "fake",
      model: scripted.model ?? req.model,
      text: JSON.stringify(scripted.value),
      reasoningText: "",
      finishReason: scripted.finishReason ?? "stop",
      toolCalls: [],
      rawUsage: scripted.rawUsage ?? { input_tokens: 20, output_tokens: 12 }
    }
  }
  if (scripted.kind === "toolCalls") {
    return {
      provider: scripted.provider ?? req.provider ?? "fake",
      model: scripted.model ?? req.model,
      text: scripted.text ?? "",
      reasoningText: "",
      finishReason: scripted.finishReason ?? "tool_calls",
      toolCalls: scripted.toolCalls,
      rawUsage: scripted.rawUsage ?? { input_tokens: 24, output_tokens: 16 }
    }
  }
  let text = ""
  let reasoningText = ""
  const drafts = new Map<number, { id: string; name: string; arguments: string }>()
  for (const ch of scripted.chunks) {
    if (ch.kind === "text") {
      text += ch.text
    } else if (ch.kind === "reasoning") {
      reasoningText += ch.text
    } else {
      const prev = drafts.get(ch.index) ?? {
        id: ch.id ?? `call_${ch.index}`,
        name: ch.name ?? "",
        arguments: ""
      }
      if (ch.id !== undefined) prev.id = ch.id
      if (ch.name !== undefined) prev.name = ch.name
      prev.arguments += ch.argumentsDelta
      drafts.set(ch.index, prev)
    }
  }
  const calls: Array<AgentToolCall> = [...drafts.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([, d]) => ({ id: d.id, name: d.name, arguments: d.arguments }))
    .filter((d) => d.name.length > 0)
  return {
    provider: scripted.provider ?? req.provider ?? "fake",
    model: scripted.model ?? req.model,
    text,
    reasoningText,
    finishReason: scripted.finishReason,
    toolCalls: calls,
    rawUsage: scripted.rawUsage ?? { input_tokens: 24, output_tokens: 16 }
  }
}

function materializeScriptedStepAsStreamParts(
  scripted: ScriptedAiStep,
  req: ProviderStepRequest
): ReadonlyArray<ProviderModelStreamPart> {
  const provider = scripted.provider ?? req.provider ?? "fake"
  const model = scripted.model ?? req.model
  const parts: Array<ProviderModelStreamPart> = []

  if (scripted.kind === "stream") {
    for (const ch of scripted.chunks) {
      if (ch.kind === "text") {
        parts.push(ProviderModelStreamPart.cases.TextDelta.make({ text: ch.text }))
      } else if (ch.kind === "reasoning") {
        parts.push(ProviderModelStreamPart.cases.ReasoningDelta.make({ text: ch.text }))
      } else {
        parts.push(
          ProviderModelStreamPart.cases.ToolCallDelta.make({
            index: ch.index,
            ...(ch.id !== undefined ? { id: ch.id } : {}),
            ...(ch.name !== undefined ? { name: ch.name } : {}),
            argumentsDelta: ch.argumentsDelta
          })
        )
      }
    }
    parts.push(
      ProviderModelStreamPart.cases.Finish.make({
        finishReason: scripted.finishReason,
        provider,
        model,
        rawUsage: scripted.rawUsage ?? { input_tokens: 24, output_tokens: 16 }
      })
    )
    return parts
  }

  const raw = materializeScriptedStepAsRaw(scripted, req)
  if (raw.reasoningText && raw.reasoningText.length > 0) {
    parts.push(ProviderModelStreamPart.cases.ReasoningDelta.make({ text: raw.reasoningText }))
  }
  if (raw.text.length > 0) {
    parts.push(ProviderModelStreamPart.cases.TextDelta.make({ text: raw.text }))
  }
  raw.toolCalls.forEach((tc, index) => {
    parts.push(
      ProviderModelStreamPart.cases.ToolCallDelta.make({
        index,
        id: tc.id,
        name: tc.name,
        argumentsDelta: tc.arguments
      })
    )
  })
  parts.push(
    ProviderModelStreamPart.cases.Finish.make({
      finishReason: raw.finishReason,
      provider: raw.provider ?? provider,
      model: raw.model,
      rawUsage: raw.rawUsage ?? { input_tokens: 16, output_tokens: 8 }
    })
  )
  return parts
}

export function createEffuseAiFake(options: EffuseAiFakeOptions = {}): EffuseAiFake {
  const stepQueue: Array<ScriptedAiStep> = [...(options.steps ?? [])]
  const embeddingQueue: Array<ReadonlyArray<number>> = [...(options.embeddings ?? [])]
  const requests: Array<ProviderStepRequest> = []
  const embedRequests: Array<ProviderEmbedRequest> = []
  const toolExecutions: Array<RecordedToolExecution> = []

  const providerLayer = Layer.succeed(
    EffuseAiProvider,
    EffuseAiProvider.of({
      invokeStep: Effect.fn("EffuseAiFake.invokeStep")(function* (req) {
        requests.push(req)
        const next = stepQueue.shift()
        if (!next) {
          return yield* new EffuseAiError({
            code: "empty_scripted_queue",
            message: `EffuseAiFake step queue exhausted at stepIndex=${req.stepIndex} for agent "${req.agentName}".`
          })
        }
        return materializeScriptedStepAsRaw(next, req)
      }),
      streamStep: (req) =>
        Stream.unwrap(
          Effect.gen(function* () {
            requests.push(req)
            const next = stepQueue.shift()
            if (!next) {
              return yield* new EffuseAiError({
                code: "empty_scripted_queue",
                message: `EffuseAiFake stream queue exhausted at stepIndex=${req.stepIndex} for agent "${req.agentName}".`
              })
            }
            return Stream.fromIterable(materializeScriptedStepAsStreamParts(next, req))
          })
        ),
      recordToolExecuted: (entry) => {
        toolExecutions.push(entry)
      },
      embedBatch: Effect.fn("EffuseAiFake.embedBatch")(function* (req) {
        embedRequests.push(req)
        const vectors = req.texts.map((t) => {
          const queued = embeddingQueue.shift()
          return queued ?? computeDeterministicLocalEmbedding(t, DEFAULT_EMBEDDING_DIMENSIONS)
        })
        const inputTokens = req.texts.reduce(
          (sum, t) => sum + Math.max(1, Math.ceil(t.length / 4)),
          0
        )
        return {
          provider: req.provider ?? "fake",
          model: req.model,
          vectors,
          inputTokens,
          rawUsage: { input_tokens: inputTokens, fake: true }
        }
      })
    })
  )

  return {
    layer: providerLayer,
    enqueueStep: (step) => {
      stepQueue.push(step)
    },
    enqueueEmbedding: (vector) => {
      embeddingQueue.push(vector)
    },
    recordedRequests: () => [...requests],
    recordedEmbeddings: () => [...embedRequests],
    executedTools: () => [...toolExecutions],
    assertPrompted: (expected) => {
      const matched = requests.some((req) => {
        if (typeof expected === "function") return expected(req)
        return (
          req.systemInstructions.includes(expected) ||
          req.messages.some((m) => m.content.includes(expected))
        )
      })
      if (!matched) {
        throw new Error(
          `Expected EffuseAiFake to receive prompt matching ${typeof expected === "string" ? JSON.stringify(expected) : "<predicate>"}, but recorded ${requests.length} request(s).`
        )
      }
    },
    assertToolExecuted: (toolName, predicate) => {
      const matches = toolExecutions.filter((e) => e.toolName === toolName)
      if (matches.length === 0) {
        throw new Error(
          `Expected tool "${toolName}" to be executed, but executed tools were: [${toolExecutions.map((e) => e.toolName).join(", ")}].`
        )
      }
      if (predicate && !matches.some((m) => predicate(m.input, m.output))) {
        throw new Error(
          `Tool "${toolName}" executed ${matches.length}x, but none matched the expected input/output predicate.`
        )
      }
    },
    assertToolNotExecuted: (toolName) => {
      if (toolName === undefined) {
        if (toolExecutions.length > 0) {
          throw new Error(
            `Expected 0 tools to execute, but executed: [${toolExecutions.map((e) => e.toolName).join(", ")}].`
          )
        }
        return
      }
      const found = toolExecutions.find((e) => e.toolName === toolName)
      if (found) {
        throw new Error(
          `Expected tool "${toolName}" NOT to execute, but it executed with input=${JSON.stringify(found.input)}.`
        )
      }
    }
  }
}

export const AiTestLayer = (
  options?: EffuseAiFakeOptions | undefined
): Layer.Layer<EffuseAiProvider> => createEffuseAiFake(options).layer
