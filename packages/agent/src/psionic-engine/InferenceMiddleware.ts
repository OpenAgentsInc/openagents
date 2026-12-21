/**
 * Composable Effect `InferenceMiddleware` algebra + built-in middlewares for
 * `PsionicEngine` (`#14923` / `VAI-03`).
 *
 * Brings functional request/stream middleware composition to `InferenceProviderRegistry`
 * and `LayerNode` graphs while staying 100% pure local core (`0` cloud URLs, hosted auth,
 * or third-party provider SDK dependencies).
 */
import * as Arr from "effect/Array"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Pull from "effect/Pull"
import * as Stream from "effect/Stream"
import { ProviderRoundStreamEvent } from "./contracts.ts"
import { PsionicProviderStreamError } from "./errors.ts"
import {
  InferenceProviderRegistry,
  type EngineInferenceStreamRequest,
  type InferenceProviderRegistryShape
} from "./SessionRunner.ts"

export interface InferenceMiddlewareStreamContext {
  readonly req: EngineInferenceStreamRequest
  readonly doStreamRound: (
    nextReq?: EngineInferenceStreamRequest
  ) => Stream.Stream<ProviderRoundStreamEvent, PsionicProviderStreamError>
  readonly doStreamRaw: (
    nextReq?: EngineInferenceStreamRequest
  ) => Stream.Stream<unknown, PsionicProviderStreamError>
}

export interface InferenceMiddleware {
  readonly name: string
  readonly transformRequest?: (
    req: EngineInferenceStreamRequest
  ) => Effect.Effect<EngineInferenceStreamRequest, PsionicProviderStreamError>
  readonly wrapRoundStream?: (
    ctx: InferenceMiddlewareStreamContext
  ) => Stream.Stream<ProviderRoundStreamEvent, PsionicProviderStreamError>
  readonly wrapRawStream?: (
    ctx: InferenceMiddlewareStreamContext
  ) => Stream.Stream<unknown, PsionicProviderStreamError>
}

function defaultStreamRoundFallback(
  base: InferenceProviderRegistryShape,
  req: EngineInferenceStreamRequest
): Stream.Stream<ProviderRoundStreamEvent, PsionicProviderStreamError> {
  if (base.streamRound !== undefined) {
    return base.streamRound(req)
  }
  return Stream.fail(
    new PsionicProviderStreamError({
      provider: req.provider ?? "unknown",
      retryable: false,
      message: `InferenceProviderRegistry for '${req.model}' does not implement streamRound`
    })
  )
}

function wrapSingleInferenceMiddleware(
  inner: InferenceProviderRegistryShape,
  middleware: InferenceMiddleware
): InferenceProviderRegistryShape {
  const applyTransform = (
    req: EngineInferenceStreamRequest
  ): Effect.Effect<EngineInferenceStreamRequest, PsionicProviderStreamError> =>
    middleware.transformRequest !== undefined
      ? middleware.transformRequest(req)
      : Effect.succeed(req)

  const streamRound = (
    initialReq: EngineInferenceStreamRequest
  ): Stream.Stream<ProviderRoundStreamEvent, PsionicProviderStreamError> =>
    Stream.unwrap(
      Effect.map(applyTransform(initialReq), (transformedReq) => {
        const doStreamRound = (nextReq?: EngineInferenceStreamRequest) =>
          defaultStreamRoundFallback(inner, nextReq ?? transformedReq)
        const doStreamRaw = (nextReq?: EngineInferenceStreamRequest) =>
          inner.streamRaw(nextReq ?? transformedReq)
        if (middleware.wrapRoundStream !== undefined) {
          return middleware.wrapRoundStream({
            req: transformedReq,
            doStreamRound,
            doStreamRaw
          })
        }
        return doStreamRound(transformedReq)
      })
    )

  const streamRaw = (
    initialReq: EngineInferenceStreamRequest
  ): Stream.Stream<unknown, PsionicProviderStreamError> =>
    Stream.unwrap(
      Effect.map(applyTransform(initialReq), (transformedReq) => {
        const doStreamRound = (nextReq?: EngineInferenceStreamRequest) =>
          defaultStreamRoundFallback(inner, nextReq ?? transformedReq)
        const doStreamRaw = (nextReq?: EngineInferenceStreamRequest) =>
          inner.streamRaw(nextReq ?? transformedReq)
        if (middleware.wrapRawStream !== undefined) {
          return middleware.wrapRawStream({
            req: transformedReq,
            doStreamRound,
            doStreamRaw
          })
        }
        return doStreamRaw(transformedReq)
      })
    )

  return {
    streamRaw,
    ...(inner.streamRound !== undefined || middleware.wrapRoundStream !== undefined
      ? { streamRound }
      : {}),
    prewarmPrefix: (req) => inner.prewarmPrefix(req),
    ...(inner.seedPrefix !== undefined ? { seedPrefix: (req) => inner.seedPrefix!(req) } : {}),
    abortPrewarm: (baseUrl) => inner.abortPrewarm(baseUrl)
  }
}

/**
 * Wrap a base `InferenceProviderRegistryShape` with an ordered middleware stack.
 *
 * Composition law (`middlewares[0]` is outermost):
 * - `transformRequest` runs top-down (`middlewares[0]` -> `middlewares[1]` -> ... -> `base`).
 * - `wrapRoundStream` / `wrapRawStream` wrap outside-in (`base` -> ... -> `middlewares[1]` -> `middlewares[0]`).
 */
export function wrapInferenceProvider(
  base: InferenceProviderRegistryShape,
  middlewares: ReadonlyArray<InferenceMiddleware>
): InferenceProviderRegistryShape {
  if (middlewares.length === 0) {
    return base
  }
  return middlewares.reduceRight((acc, mw) => wrapSingleInferenceMiddleware(acc, mw), base)
}

/**
 * Effect `Layer` transformer reading an upstream `InferenceProviderRegistry` and
 * re-providing it wrapped with `middlewares`.
 */
export function layerWithInferenceMiddlewares(
  middlewares: ReadonlyArray<InferenceMiddleware>
): Layer.Layer<InferenceProviderRegistry, never, InferenceProviderRegistry> {
  return Layer.effect(
    InferenceProviderRegistry,
    Effect.gen(function* () {
      const base = yield* InferenceProviderRegistry
      return InferenceProviderRegistry.of(wrapInferenceProvider(base, middlewares))
    })
  )
}

/**
 * Self-contained `Layer` helper applying `middlewares` directly onto `baseLayer`
 * (`R = RIn`), suitable for `InferenceProviderRegistryNode.replace(...)`.
 */
export function provideInferenceMiddlewares<E, R>(
  baseLayer: Layer.Layer<InferenceProviderRegistry, E, R>,
  middlewares: ReadonlyArray<InferenceMiddleware>
): Layer.Layer<InferenceProviderRegistry, E, R> {
  if (middlewares.length === 0) {
    return baseLayer
  }
  return Layer.provide(layerWithInferenceMiddlewares(middlewares), baseLayer)
}

// ---------------------------------------------------------------------------
// 1. Built-in: `defaultSettingsMiddleware`
// ---------------------------------------------------------------------------

export interface DefaultInferenceSettingsOptions {
  readonly temperature?: number | undefined
  readonly maxTokens?: number | undefined
  readonly reasoningEffort?: string | undefined
  readonly strictTools?: boolean | undefined
  readonly headers?: Readonly<Record<string, string>> | undefined
}

export function defaultSettingsMiddleware(
  defaults: DefaultInferenceSettingsOptions
): InferenceMiddleware {
  return {
    name: "defaultSettings",
    transformRequest: (req) =>
      Effect.succeed({
        ...req,
        ...(req.temperature === undefined && defaults.temperature !== undefined
          ? { temperature: defaults.temperature }
          : {}),
        ...(req.maxTokens === undefined && defaults.maxTokens !== undefined
          ? { maxTokens: defaults.maxTokens }
          : {}),
        ...(req.reasoningEffort === undefined && defaults.reasoningEffort !== undefined
          ? { reasoningEffort: defaults.reasoningEffort }
          : {}),
        ...(req.strictTools === undefined && defaults.strictTools !== undefined
          ? { strictTools: defaults.strictTools }
          : {}),
        ...(defaults.headers !== undefined || req.headers !== undefined
          ? {
              headers: {
                ...(defaults.headers ?? {}),
                ...(req.headers ?? {})
              }
            }
          : {})
      })
  }
}

// ---------------------------------------------------------------------------
// 2. Built-in: `extractThinkTagReasoningMiddleware`
// ---------------------------------------------------------------------------

export interface ExtractThinkTagReasoningOptions {
  /** Reasoning XML tag name without angle brackets (`"think"` by default). */
  readonly tagName?: string | undefined
  /**
   * Set to `true` when the chat template already injects `<think>` at the end of the
   * prompt so model generation starts inside reasoning mode before `</think>`.
   */
  readonly startWithReasoning?: boolean | undefined
}

export interface StreamingThinkTagSplitter {
  readonly push: (chunk: string) => { readonly reasoning: string; readonly content: string }
  readonly flush: () => { readonly reasoning: string; readonly content: string }
}

export function makeStreamingThinkTagSplitter(
  options?: ExtractThinkTagReasoningOptions
): StreamingThinkTagSplitter {
  const rawTag = (options?.tagName ?? "think").trim() || "think"
  const openTag = `<${rawTag}>`
  const closeTag = `</${rawTag}>`
  let inReasoning = options?.startWithReasoning === true
  let pending = ""

  const drain = (finalFlush: boolean): { readonly reasoning: string; readonly content: string } => {
    let reasoning = ""
    let content = ""

    while (pending.length > 0) {
      if (!inReasoning) {
        const openIdx = pending.indexOf(openTag)
        if (openIdx >= 0) {
          content += pending.slice(0, openIdx)
          pending = pending.slice(openIdx + openTag.length)
          inReasoning = true
          continue
        }
        if (!finalFlush) {
          let hold = 0
          for (let k = Math.min(openTag.length - 1, pending.length); k >= 1; k -= 1) {
            if (openTag.startsWith(pending.slice(-k))) {
              hold = k
              break
            }
          }
          if (hold > 0) {
            content += pending.slice(0, pending.length - hold)
            pending = pending.slice(pending.length - hold)
            break
          }
        }
        content += pending
        pending = ""
      } else {
        const closeIdx = pending.indexOf(closeTag)
        if (closeIdx >= 0) {
          reasoning += pending.slice(0, closeIdx)
          pending = pending.slice(closeIdx + closeTag.length)
          inReasoning = false
          continue
        }
        if (!finalFlush) {
          let hold = 0
          for (let k = Math.min(closeTag.length - 1, pending.length); k >= 1; k -= 1) {
            if (closeTag.startsWith(pending.slice(-k))) {
              hold = k
              break
            }
          }
          if (hold > 0) {
            reasoning += pending.slice(0, pending.length - hold)
            pending = pending.slice(pending.length - hold)
            break
          }
        }
        reasoning += pending
        pending = ""
      }
    }

    return { reasoning, content }
  }

  return {
    push: (chunk: string) => {
      if (chunk.length === 0) {
        return { reasoning: "", content: "" }
      }
      pending += chunk
      return drain(false)
    },
    flush: () => drain(true)
  }
}

export function splitThinkTagText(
  text: string,
  options?: ExtractThinkTagReasoningOptions
): { readonly reasoning: string; readonly content: string } {
  const splitter = makeStreamingThinkTagSplitter(options)
  const step1 = splitter.push(text)
  const step2 = splitter.flush()
  return {
    reasoning: step1.reasoning + step2.reasoning,
    content: step1.content + step2.content
  }
}

export function extractThinkTagReasoningMiddleware(
  options?: ExtractThinkTagReasoningOptions
): InferenceMiddleware {
  return {
    name: "extractThinkTagReasoning",
    wrapRoundStream: ({ doStreamRound }) =>
      Stream.transformPull(doStreamRound(), (pull) =>
        Effect.sync(() => {
          const splitter = makeStreamingThinkTagSplitter(options)
          let sawDelta = false
          let streamedContent = ""
          let streamedReasoning = ""
          let flushed = false

          return Effect.gen(function* () {
            while (true) {
              const exitChunk = yield* Effect.exit(pull)
              if (exitChunk._tag === "Failure") {
                if (!flushed && Pull.isDoneCause(exitChunk.cause)) {
                  flushed = true
                  const tail = splitter.flush()
                  const tailEvents: Array<ProviderRoundStreamEvent> = []
                  if (tail.reasoning.length > 0) {
                    streamedReasoning += tail.reasoning
                    tailEvents.push(
                      ProviderRoundStreamEvent.cases.ReasoningDelta.make({
                        text: tail.reasoning
                      })
                    )
                  }
                  if (tail.content.length > 0) {
                    streamedContent += tail.content
                    tailEvents.push(
                      ProviderRoundStreamEvent.cases.Delta.make({
                        text: tail.content
                      })
                    )
                  }
                  if (Arr.isArrayNonEmpty(tailEvents)) {
                    return tailEvents
                  }
                }
                return yield* Effect.failCause(exitChunk.cause)
              }

              const out: Array<ProviderRoundStreamEvent> = []
              for (const ev of exitChunk.value) {
                if (ev._tag === "Delta") {
                  sawDelta = true
                  const split = splitter.push(ev.text)
                  if (split.reasoning.length > 0) {
                    streamedReasoning += split.reasoning
                    out.push(
                      ProviderRoundStreamEvent.cases.ReasoningDelta.make({
                        text: split.reasoning
                      })
                    )
                  }
                  if (split.content.length > 0) {
                    streamedContent += split.content
                    out.push(
                      ProviderRoundStreamEvent.cases.Delta.make({
                        text: split.content
                      })
                    )
                  }
                } else if (ev._tag === "Done") {
                  if (!flushed) {
                    flushed = true
                    const tail = splitter.flush()
                    if (tail.reasoning.length > 0) {
                      streamedReasoning += tail.reasoning
                      out.push(
                        ProviderRoundStreamEvent.cases.ReasoningDelta.make({
                          text: tail.reasoning
                        })
                      )
                    }
                    if (tail.content.length > 0) {
                      streamedContent += tail.content
                      out.push(
                        ProviderRoundStreamEvent.cases.Delta.make({
                          text: tail.content
                        })
                      )
                    }
                  }

                  const splitDone =
                    ev.text.length > 0
                      ? splitThinkTagText(ev.text, options)
                      : { reasoning: "", content: "" }
                  const cleanText =
                    sawDelta && ev.text.length === 0 ? streamedContent : splitDone.content
                  const extractedReasoning =
                    sawDelta && ev.text.length === 0 ? streamedReasoning : splitDone.reasoning
                  const mergedReasoning =
                    ev.reasoningText !== undefined && ev.reasoningText.length > 0
                      ? extractedReasoning.length > 0 &&
                        !ev.reasoningText.includes(extractedReasoning)
                        ? `${ev.reasoningText}${extractedReasoning}`
                        : ev.reasoningText
                      : extractedReasoning.length > 0
                        ? extractedReasoning
                        : undefined

                  out.push(
                    ProviderRoundStreamEvent.cases.Done.make({
                      ...ev,
                      text: cleanText,
                      ...(mergedReasoning !== undefined ? { reasoningText: mergedReasoning } : {})
                    })
                  )
                } else {
                  if (ev._tag === "ReasoningDelta") {
                    streamedReasoning += ev.text
                  }
                  out.push(ev)
                }
              }

              if (Arr.isArrayNonEmpty(out)) {
                return out
              }
            }
          })
        })
      )
  }
}

// ---------------------------------------------------------------------------
// 3. Built-in: `addToolInputExamplesMiddleware`
// ---------------------------------------------------------------------------

export interface AddToolInputExamplesOptions {
  /** Heading label appended before rendered JSON examples (`"Input examples:"` by default). */
  readonly heading?: string | undefined
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function formatInputExamplesSuffix(examples: ReadonlyArray<unknown>, heading: string): string {
  const lines = examples.map((ex) => `- ${JSON.stringify(ex)}`)
  return `${heading}\n${lines.join("\n")}`
}

function augmentSingleWireTool(tool: unknown, heading: string): unknown {
  if (!isPlainRecord(tool)) {
    return tool
  }

  // Shape A: OpenAI function tool `{ type: "function", function: { name, description, parameters, inputExamples } }`
  const fnValue = Object.hasOwn(tool, "function") ? tool.function : undefined
  if (isPlainRecord(fnValue)) {
    const fnExamples = Object.hasOwn(fnValue, "inputExamples") ? fnValue.inputExamples : undefined
    const topExamples = Object.hasOwn(tool, "inputExamples") ? tool.inputExamples : undefined
    const examples = Array.isArray(fnExamples)
      ? fnExamples
      : Array.isArray(topExamples)
        ? topExamples
        : undefined
    if (examples === undefined || examples.length === 0) {
      if (!Object.hasOwn(fnValue, "inputExamples") && !Object.hasOwn(tool, "inputExamples")) {
        return tool
      }
      const { inputExamples: _dropFn, ...restFn } = fnValue
      const { inputExamples: _dropTop, ...restTool } = tool
      return { ...restTool, function: restFn }
    }
    const existingDesc =
      typeof fnValue.description === "string" ? fnValue.description.trimEnd() : ""
    const suffix = formatInputExamplesSuffix(examples, heading)
    const nextDesc = existingDesc.length > 0 ? `${existingDesc}\n\n${suffix}` : suffix
    const { inputExamples: _dropFn, ...restFn } = fnValue
    const { inputExamples: _dropTop, ...restTool } = tool
    return {
      ...restTool,
      function: {
        ...restFn,
        description: nextDesc
      }
    }
  }

  // Shape B: Flat / Responses wire tool `{ name, description, parameters, inputExamples }`
  if (!Object.hasOwn(tool, "inputExamples")) {
    return tool
  }
  const rawExamples = tool.inputExamples
  const { inputExamples: _dropped, ...rest } = tool
  if (!Array.isArray(rawExamples) || rawExamples.length === 0) {
    return rest
  }
  const existingDesc = typeof rest.description === "string" ? rest.description.trimEnd() : ""
  const suffix = formatInputExamplesSuffix(rawExamples, heading)
  const nextDesc = existingDesc.length > 0 ? `${existingDesc}\n\n${suffix}` : suffix
  return {
    ...rest,
    description: nextDesc
  }
}

export function addToolInputExamplesMiddleware(
  options?: AddToolInputExamplesOptions
): InferenceMiddleware {
  const heading = options?.heading ?? "Input examples:"
  return {
    name: "addToolInputExamples",
    transformRequest: (req) => {
      if (!req.tools || req.tools.length === 0) {
        return Effect.succeed(req)
      }
      const nextTools = req.tools.map((tool) => augmentSingleWireTool(tool, heading))
      return Effect.succeed({
        ...req,
        tools: nextTools
      })
    }
  }
}

// ---------------------------------------------------------------------------
// 4. Built-in: `makeSimulatedInferenceProviderLayer`
// ---------------------------------------------------------------------------

export interface SimulatedInferenceRound {
  readonly events: ReadonlyArray<ProviderRoundStreamEvent>
  /**
   * Optional KV-cache prefix assertion relative to the immediately preceding round:
   * - `false`: asserts `(systemPrompt, tools, priorMessagesPrefix)` stayed byte-identical (no accidental cache break!).
   * - `true`: asserts the prefix intentionally changed (e.g. after full compaction swap).
   */
  readonly expectCacheBreak?: boolean | undefined
  /** Optional custom assertion hook inspecting the incoming request. */
  readonly inspectRequest?: ((req: EngineInferenceStreamRequest) => void) | undefined
}

export interface SimulatedInferenceProviderScript {
  readonly rounds: ReadonlyArray<SimulatedInferenceRound>
  readonly recordedRequests?: Array<EngineInferenceStreamRequest> | undefined
}

interface PrefixSnapshot {
  readonly systemPrompt: string
  readonly toolsJson: string
  readonly messagesJson: ReadonlyArray<string>
}

function capturePrefixSnapshot(req: EngineInferenceStreamRequest): PrefixSnapshot {
  return {
    systemPrompt: req.systemPrompt ?? "",
    toolsJson: JSON.stringify(req.tools ?? []),
    messagesJson: req.messages.map((m) => JSON.stringify(m))
  }
}

function didPrefixBreak(
  prev: PrefixSnapshot,
  next: PrefixSnapshot
): {
  readonly broke: boolean
  readonly reason: string
} {
  if (prev.systemPrompt !== next.systemPrompt) {
    return { broke: true, reason: "systemPrompt mutated across consecutive rounds" }
  }
  if (prev.toolsJson !== next.toolsJson) {
    return { broke: true, reason: "wire tools schema/order mutated across consecutive rounds" }
  }
  if (next.messagesJson.length < prev.messagesJson.length) {
    return {
      broke: true,
      reason: `message count shrank (${prev.messagesJson.length} -> ${next.messagesJson.length})`
    }
  }
  for (let i = 0; i < prev.messagesJson.length; i += 1) {
    if (prev.messagesJson[i] !== next.messagesJson[i]) {
      return {
        broke: true,
        reason: `prior message at index ${i} mutated across rounds`
      }
    }
  }
  return { broke: false, reason: "prefix intact" }
}

export function makeSimulatedInferenceProvider(
  script: SimulatedInferenceProviderScript
): InferenceProviderRegistryShape {
  let cursor = 0
  let previousSnapshot: PrefixSnapshot | undefined

  const streamRound = (
    req: EngineInferenceStreamRequest
  ): Stream.Stream<ProviderRoundStreamEvent, PsionicProviderStreamError> =>
    Stream.unwrap(
      Effect.sync(() => {
        if (script.recordedRequests !== undefined) {
          script.recordedRequests.push(req)
        }
        const idx = cursor
        cursor += 1
        const step = script.rounds[idx]
        if (step === undefined) {
          return Stream.fail(
            new PsionicProviderStreamError({
              provider: "simulated",
              retryable: false,
              message: `Simulated provider script exhausted at round ${idx + 1} (configured ${script.rounds.length} round(s))`
            })
          )
        }

        const currentSnapshot = capturePrefixSnapshot(req)
        if (previousSnapshot !== undefined && step.expectCacheBreak !== undefined) {
          const check = didPrefixBreak(previousSnapshot, currentSnapshot)
          if (step.expectCacheBreak === false && check.broke) {
            previousSnapshot = currentSnapshot
            return Stream.fail(
              new PsionicProviderStreamError({
                provider: "simulated",
                retryable: false,
                message: `Unexpected KV-cache prefix break on round ${idx + 1}: ${check.reason}`
              })
            )
          }
          if (step.expectCacheBreak === true && !check.broke) {
            previousSnapshot = currentSnapshot
            return Stream.fail(
              new PsionicProviderStreamError({
                provider: "simulated",
                retryable: false,
                message: `Expected KV-cache prefix break on round ${idx + 1}, but prefix stayed identical`
              })
            )
          }
        }
        previousSnapshot = currentSnapshot

        if (step.inspectRequest !== undefined) {
          step.inspectRequest(req)
        }

        return Stream.fromIterable(step.events)
      })
    )

  return {
    streamRaw: (req) => streamRound(req),
    streamRound,
    prewarmPrefix: () => Effect.void,
    abortPrewarm: () => Effect.void
  }
}

export function makeSimulatedInferenceProviderLayer(
  script: SimulatedInferenceProviderScript
): Layer.Layer<InferenceProviderRegistry> {
  return Layer.sync(InferenceProviderRegistry, () =>
    InferenceProviderRegistry.of(makeSimulatedInferenceProvider(script))
  )
}
