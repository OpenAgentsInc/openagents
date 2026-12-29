import * as Effect from "effect/Effect"
import * as FiberSet from "effect/FiberSet"
import * as Option from "effect/Option"
import * as Scheduler from "effect/Scheduler"
import * as Stream from "effect/Stream"
import { normalizeThoughtSignatureModelId } from "@openagentsinc/shared/vertex-thoughts.ts"
import { repairPartialJsonObject } from "../../providers/partialJson.ts"
import { type Qwen4WorkspaceContextSnippet } from "../../providers/qwen4WorkspaceContext.ts"
import {
  createQwen4XmlToolCallStreamNormalizer,
  extractQwen4ToolParamTypes,
  type Qwen4XmlToolCallStreamDrainResult
} from "../../providers/qwen4XmlToolCalls.ts"
import {
  PsionicWireDecoderFrame,
  createResponsesSseStateMachine,
  isPsionicWireV2Header,
  type ResponsesSseStateMachine,
  type StructuralTagSpec
} from "../responses/index.ts"
import {
  ChatDecoderHarnessEvent,
  ChatEndpoint,
  ChatExecVmReceipt,
  ChatHarnessMetrics,
  ChatMessage,
  ChatProviderError,
  ChatToolCall,
  ChatTurnEvent,
  ChatTurnMetrics,
  ChatUsage,
  isLocalPsionicGlimmerEndpoint,
  isLocalPsionicQwen4Endpoint
} from "./chatProviderTypesAndProbes.ts"
import {
  createPsionicSseFramer,
  finalizeToolCallAccumulator,
  isCompleteJsonObjectArgs,
  recordProviderCacheTelemetry,
  yieldNonStreamingTurnEvents,
  type AmbientEffectRunner,
  type BuildProviderRequestSpecExtraOptions,
  type ProviderRecoveryMode
} from "./openaiChatWire.ts"
import {
  formatCompactStatusTokens,
  markPsionicPrefixWarmed,
  noteActiveAgentToolStreamEnd,
  noteActiveAgentToolStreamStart
} from "./providerRequestBuilder.ts"
import { openProviderStreamingResponse } from "./providerRetryTransport.ts"
import {
  LOCAL_ONLY_PROVIDER_RUNTIME_ADAPTER,
  ProviderRuntimeService,
  type ProviderRuntimeAdapter
} from "./providerRuntimeService.ts"
import {
  ReasoningEffortProfile,
  createThinkTagSplitter,
  detectOutputRepetitionLoop,
  detectReasoningRepetitionLoop,
  parseSseDataPayload,
  recordResponsesChainWatermark,
  resolveLocalQwen4MaxReasoningChars,
  sanitizeStreamedReasoningChunk,
  stripTrailingRepetitionLoop,
  type MutableToolCallAccumulator,
  type ProviderRetryOptions,
  type ProviderToolWireDefinition,
  type ThinkSplitPart,
  type WireToolChoice
} from "./systemPromptAndWireConfig.ts"

export async function* iterateSseEvents(
  initialEndpoint: ChatEndpoint,
  messages: ReadonlyArray<ChatMessage>,
  tools: ReadonlyArray<ProviderToolWireDefinition>,
  toolChoice: WireToolChoice | undefined,
  reasoningEffort: ReasoningEffortProfile | undefined,
  workspaceSnippets: ReadonlyArray<Qwen4WorkspaceContextSnippet> | undefined,
  signal: AbortSignal,
  fetchImpl: typeof fetch,
  retryOptions?: ProviderRetryOptions | undefined,
  sessionId?: string | undefined,
  runEffect?: AmbientEffectRunner | undefined,
  recoveryMode?: ProviderRecoveryMode | undefined,
  extraSpecOptions?: BuildProviderRequestSpecExtraOptions | undefined
): AsyncGenerator<ChatTurnEvent> {
  const runtimeAdapter: ProviderRuntimeAdapter =
    extraSpecOptions?.runtimeAdapter ?? LOCAL_ONLY_PROVIDER_RUNTIME_ADAPTER

  const opened = yield* openProviderStreamingResponse({
    initialEndpoint,
    messages,
    tools,
    toolChoice,
    reasoningEffort,
    workspaceSnippets,
    signal,
    fetchImpl,
    retryOptions,
    sessionId,
    runEffect,
    recoveryMode,
    extraSpecOptions
  })
  if (opened.completedEarly) {
    return
  }

  const {
    response,
    endpoint,
    endpointChain,
    endpointIdx,
    spec,
    isAnthropic,
    systemMessages,
    activeExtraSpecOptions,
    onParentAbort,
    isIdleTimedOut,
    resetIdleTimer,
    clearIdleTimer,
    clearTtftWatchdog,
    awaitInFlightHealthProbe,
    readWedgedWatchdog,
    takePendingWatchdogNotice,
    getLastPrefillNoticeSummary,
    setLastPrefillNoticeSummary,
    runNonStreamingFallback
  } = opened

  const isPsionicWireV2 =
    !isAnthropic && isPsionicWireV2Header(response.headers.get("x-psionic-wire"))
  if (!isAnthropic) {
    extraSpecOptions?.onWireNegotiated?.({ wireVersion: isPsionicWireV2 ? 2 : 1 })
  }
  const reader = response.body!.getReader()
  const decoder = new TextDecoder()
  const thinkSplitter = isPsionicWireV2 ? undefined : createThinkTagSplitter()
  const qwen4ToolParamTypes =
    !isAnthropic && !isPsionicWireV2 && tools.length > 0
      ? extractQwen4ToolParamTypes(tools)
      : undefined
  const xmlToolNormalizer =
    !isAnthropic && !isPsionicWireV2 && tools.length > 0
      ? createQwen4XmlToolCallStreamNormalizer(qwen4ToolParamTypes)
      : undefined
  const toolCallAccumulators = new Map<number, MutableToolCallAccumulator>()
  const toolCallIndexById = new Map<string, number>()
  const emittedReadyIndices = new Set<number>()
  const endpointNormalizedModel = normalizeThoughtSignatureModelId(endpoint.model) || endpoint.model
  const lastToolDraftEmitAt = new Map<number, number>()
  const pendingToolDraftDeltaChars = new Map<number, number>()
  const startedAt = performance.now()
  const customToolNames = new Set(
    tools
      .filter((t) => (t as { readonly kind?: string | undefined }).kind === "custom")
      .map((t) => t.name)
  )
  const responsesStateMachine: ResponsesSseStateMachine | undefined =
    endpoint.protocol === "openai-responses"
      ? createResponsesSseStateMachine({ customToolNames })
      : undefined
  let firstTokenAt: number | undefined
  let fullText = ""
  let fullReasoning = ""
  let turnReasoningEncryptedContent: string | undefined
  let turnReasoningItemId: string | undefined
  let turnThoughtSignature: string | undefined
  let turnThoughtSignatureModelId: string | undefined
  let latestUsage: ChatUsage | undefined
  let serverTokPerSec: number | undefined
  let serverTtftMs: number | undefined
  let serverAvgAccept: number | undefined
  let latestHarness: ChatHarnessMetrics | undefined
  let latestFinishReason: string | undefined
  let latestStopDetail: string | undefined
  let decoderRetractions = 0
  let decoderRetractedTokens = 0
  let decoderLoopsCaught = 0
  let decoderRewinds = 0
  let sawGrammarMetrics = false
  let jumpForwardTokensTotal = 0
  let eosFallbackTriggered = false
  const execVmReceipts: Array<ChatExecVmReceipt> = []
  const decoderHarnessEvents: Array<ChatDecoderHarnessEvent> = []
  let sawTerminalSignal = false
  let thinkingLoopBroken = false
  let outputLoopBroken = false
  let lastReasoningLoopCheckLen = 0
  let lastOutputLoopCheckLen = 0
  const isLocalQwen4 = isLocalPsionicQwen4Endpoint(endpoint)
  const localReasoningCapChars = isLocalQwen4
    ? resolveLocalQwen4MaxReasoningChars(reasoningEffort)
    : undefined

  const shouldBreakRunawayThinking = (): boolean => {
    if (isPsionicWireV2) return false
    if (fullText.length > 0 || toolCallAccumulators.size > 0) return false
    if (localReasoningCapChars !== undefined && fullReasoning.length >= localReasoningCapChars) {
      return true
    }
    const stride = fullReasoning.length < 600 ? 24 : 120
    if (fullReasoning.length >= 36 && fullReasoning.length - lastReasoningLoopCheckLen >= stride) {
      lastReasoningLoopCheckLen = fullReasoning.length
      if (detectReasoningRepetitionLoop(fullReasoning)) {
        return true
      }
    }
    return false
  }

  const shouldBreakRunawayOutput = (): boolean => {
    if (isPsionicWireV2) return false
    if (fullText.length < 36 || toolCallAccumulators.size > 0) return false
    const stride = fullText.length < 600 ? 24 : 96
    if (fullText.length - lastOutputLoopCheckLen < stride) return false
    lastOutputLoopCheckLen = fullText.length
    return detectOutputRepetitionLoop(fullText)
  }

  const pendingEngineStatusEvents: Array<ChatTurnEvent> = []
  const sseFramer = createPsionicSseFramer({
    provider: endpoint.provider,
    isAnthropic,
    enableOaDecoder: isPsionicWireV2,
    onOaStatus: (_status, rawFields) => {
      resetIdleTimer()
      clearTtftWatchdog()
      if (!rawFields) return
      const rawAvg = rawFields["avg_accept"] ?? rawFields["avgAccept"]
      if (typeof rawAvg === "number" && Number.isFinite(rawAvg) && rawAvg > 0) {
        serverAvgAccept = rawAvg
      }
      const rawTps =
        rawFields["decode_tps"] ?? rawFields["tok_per_sec"] ?? rawFields["decodeTokPerSec"]
      if (typeof rawTps === "number" && Number.isFinite(rawTps) && rawTps > 0) {
        serverTokPerSec = rawTps
      }
      const rawTtft = rawFields["ttft_ms"] ?? rawFields["ttftMs"]
      if (typeof rawTtft === "number" && Number.isFinite(rawTtft) && rawTtft >= 0) {
        serverTtftMs = rawTtft
      }
      if (firstTokenAt === undefined) {
        const phase = typeof rawFields["phase"] === "string" ? rawFields["phase"] : undefined
        const decodeVerb = reasoningEffort === "off" ? "Writing response…" : "Thinking…"
        if (phase === "prefill") {
          const done =
            typeof rawFields["done"] === "number"
              ? Math.max(0, Math.floor(rawFields["done"]))
              : undefined
          const total =
            typeof rawFields["total"] === "number"
              ? Math.max(0, Math.floor(rawFields["total"]))
              : undefined
          const cached =
            typeof rawFields["cached"] === "number"
              ? Math.max(0, Math.floor(rawFields["cached"]))
              : 0
          let summary = "Reading prompt…"
          if (total !== undefined && total > 0 && done !== undefined) {
            if (done >= total) {
              summary = decodeVerb
            } else if (total <= 768 && cached > 0) {
              summary = `Reading prompt (${formatCompactStatusTokens(cached)} cached)…`
            } else if (done === 0) {
              summary =
                cached > 0
                  ? `Reading new context · ${formatCompactStatusTokens(total)} tokens (${formatCompactStatusTokens(cached)} cached)…`
                  : `Loading prompt · ${formatCompactStatusTokens(total)} tokens…`
            } else {
              const pct = Math.min(99, Math.max(1, Math.round((done / total) * 100)))
              summary =
                cached > 0
                  ? `Reading new context · ${pct}% (${formatCompactStatusTokens(done)} / ${formatCompactStatusTokens(total)} tokens, ${formatCompactStatusTokens(cached)} cached)`
                  : `Reading prompt · ${pct}% (${formatCompactStatusTokens(done)} / ${formatCompactStatusTokens(total)} tokens)`
            }
          }
          if (summary !== getLastPrefillNoticeSummary()) {
            setLastPrefillNoticeSummary(summary)
            pendingEngineStatusEvents.push(
              ChatTurnEvent.cases.SystemOneNotice.make({
                component: "engine_status",
                summary,
                latencyMs: 0,
                fallback: false
              })
            )
          }
        } else if (phase === "decode") {
          const summary = decodeVerb
          if (summary !== getLastPrefillNoticeSummary()) {
            setLastPrefillNoticeSummary(summary)
            pendingEngineStatusEvents.push(
              ChatTurnEvent.cases.SystemOneNotice.make({
                component: "engine_status",
                summary,
                latencyMs: 0,
                fallback: false
              })
            )
          }
        }
      }
    }
  })

  let registeredAgentStreamKey: string | undefined
  const registerActiveAgentStream = (): void => {
    if (registeredAgentStreamKey !== undefined) return
    const key = runtimeAdapter.normalizePsionicProbeCacheKey(endpoint.baseUrl)
    registeredAgentStreamKey = key
    noteActiveAgentToolStreamStart(key)
  }
  const releaseActiveAgentStream = (): void => {
    if (registeredAgentStreamKey === undefined) return
    const key = registeredAgentStreamKey
    registeredAgentStreamKey = undefined
    noteActiveAgentToolStreamEnd(key)
  }
  const makeToolCallReadyEvent = (index: number, call: ChatToolCall): ChatTurnEvent => {
    if (call.name === "agent") registerActiveAgentStream()
    return ChatTurnEvent.cases.ToolCallReady.make({ index, call })
  }
  const markFirstToken = (): void => {
    clearTtftWatchdog()
    if (firstTokenAt === undefined) firstTokenAt = performance.now()
  }
  const nextRecoveredXmlToolIndex = (): number =>
    toolCallAccumulators.size === 0 ? 0 : Math.max(...toolCallAccumulators.keys()) + 1

  function* emitDrainedXmlNormalizerOutput(
    drained: Qwen4XmlToolCallStreamDrainResult
  ): Generator<ChatTurnEvent> {
    const safeOut =
      drained.extractedCalls.length > 0
        ? drained.safeText.trim().length === 0
          ? ""
          : drained.safeText.replace(/\s+$/, "")
        : drained.safeText
    if (safeOut.length > 0) {
      markFirstToken()
      fullText += safeOut
      yield ChatTurnEvent.cases.Delta.make({ text: safeOut })
    }
    for (const tc of drained.extractedCalls) {
      markFirstToken()
      const idx = nextRecoveredXmlToolIndex()
      const acc: MutableToolCallAccumulator = {
        id: tc.id,
        name: tc.name,
        arguments: tc.argumentsJson
      }
      toolCallAccumulators.set(idx, acc)
      emittedReadyIndices.add(idx)
      const xmlPartialArgs = repairPartialJsonObject(tc.argumentsJson)
      yield ChatTurnEvent.cases.ToolCallDraft.make({
        index: idx,
        name: tc.name,
        argChars: tc.argumentsJson.length,
        deltaChars: tc.argumentsJson.length,
        ...(xmlPartialArgs !== undefined ? { partialArgs: xmlPartialArgs } : {})
      })
      yield makeToolCallReadyEvent(idx, finalizeToolCallAccumulator(acc, endpointNormalizedModel))
    }
  }

  function* emitVisibleTextPart(text: string): Generator<ChatTurnEvent> {
    if (text.length === 0) return
    if (!xmlToolNormalizer) {
      markFirstToken()
      fullText += text
      yield ChatTurnEvent.cases.Delta.make({ text })
      return
    }
    yield* emitDrainedXmlNormalizerOutput(xmlToolNormalizer.push(text, false))
  }

  function* emitThinkParts(parts: ReadonlyArray<ThinkSplitPart>): Generator<ChatTurnEvent> {
    for (const part of parts) {
      if (part.kind === "reasoning") {
        const cleaned = sanitizeStreamedReasoningChunk(part.text, fullReasoning.length === 0)
        if (cleaned.length === 0) continue
        markFirstToken()
        fullReasoning += cleaned
        yield ChatTurnEvent.cases.ReasoningDelta.make({ text: cleaned })
      } else {
        yield* emitVisibleTextPart(part.text)
      }
    }
  }

  function* flushXmlToolNormalizerAtEnd(flushThinkFirst: boolean): Generator<ChatTurnEvent> {
    if (!xmlToolNormalizer || xmlToolNormalizer.sawNativeToolCalls()) return
    if (xmlToolNormalizer.hasPendingContent()) {
      if (flushThinkFirst && thinkSplitter) yield* emitThinkParts(thinkSplitter.flush())
      yield* emitDrainedXmlNormalizerOutput(xmlToolNormalizer.flush())
    }
    if (
      xmlToolNormalizer.emittedXmlToolCallsCount() > 0 &&
      (latestFinishReason === "stop" ||
        latestFinishReason === "eos" ||
        latestFinishReason === undefined)
    ) {
      latestFinishReason = "tool_calls"
    }
  }

  function* handleOaDecoderFrame(frame: PsionicWireDecoderFrame): Generator<ChatTurnEvent> {
    resetIdleTimer()
    clearTtftWatchdog()
    switch (frame.type) {
      case "phase": {
        if (frame.to === "stop") {
          sawTerminalSignal = true
        } else {
          markFirstToken()
        }
        return
      }
      case "tool_call": {
        markFirstToken()
        let resolvedIndex = frame.index >= 0 ? frame.index : nextRecoveredXmlToolIndex()
        if (frame.id.length > 0) {
          const byId = toolCallIndexById.get(frame.id)
          if (byId !== undefined) {
            resolvedIndex = byId
          }
        }
        const priorIndices = [...toolCallAccumulators.keys()]
          .filter((idx) => idx < resolvedIndex)
          .sort((a, b) => a - b)
        for (const prevIdx of priorIndices) {
          if (emittedReadyIndices.has(prevIdx)) continue
          const prevAcc = toolCallAccumulators.get(prevIdx)
          if (
            !prevAcc ||
            prevAcc.name.length === 0 ||
            !isCompleteJsonObjectArgs(prevAcc.arguments)
          ) {
            break
          }
          emittedReadyIndices.add(prevIdx)
          yield makeToolCallReadyEvent(
            prevIdx,
            finalizeToolCallAccumulator(prevAcc, endpointNormalizedModel)
          )
        }
        const prev = toolCallAccumulators.get(resolvedIndex)
        const repairedObj = repairPartialJsonObject(frame.arguments_json)
        const repairedArgs =
          repairedObj !== undefined
            ? JSON.stringify(repairedObj)
            : frame.arguments_json.trim() || "{}"
        const canonicalId = frame.id || prev?.id || `call_${resolvedIndex}`
        const acc: MutableToolCallAccumulator = {
          id: canonicalId,
          name: frame.name,
          arguments: repairedArgs,
          ...(prev?.kind !== undefined ? { kind: prev.kind } : {}),
          ...(prev?.thoughtSignature !== undefined
            ? {
                thoughtSignature: prev.thoughtSignature,
                ...(prev.thoughtSignatureModelId !== undefined
                  ? { thoughtSignatureModelId: prev.thoughtSignatureModelId }
                  : {})
              }
            : {}),
          authenticated: true
        }
        toolCallAccumulators.set(resolvedIndex, acc)
        toolCallIndexById.set(canonicalId, resolvedIndex)
        if (!emittedReadyIndices.has(resolvedIndex)) {
          if (!lastToolDraftEmitAt.has(resolvedIndex)) {
            lastToolDraftEmitAt.set(resolvedIndex, performance.now())
            yield ChatTurnEvent.cases.ToolCallDraft.make({
              index: resolvedIndex,
              name: acc.name,
              argChars: acc.arguments.length,
              deltaChars: acc.arguments.length,
              ...(repairedObj !== undefined ? { partialArgs: repairedObj } : {})
            })
          }
          emittedReadyIndices.add(resolvedIndex)
          yield makeToolCallReadyEvent(
            resolvedIndex,
            finalizeToolCallAccumulator(acc, endpointNormalizedModel)
          )
        }
        return
      }
      case "harness": {
        decoderHarnessEvents.push({
          tier: frame.tier,
          action: frame.action,
          retractedTokens: frame.retracted_tokens,
          reason: frame.reason
        })
        if (frame.action === "gdn_rollback" || frame.retracted_tokens > 0) {
          decoderRetractions += 1
        }
        decoderRetractedTokens += Math.max(0, frame.retracted_tokens)
        if (frame.action === "loop_detected") decoderLoopsCaught += 1
        if (frame.action === "gdn_rollback") decoderRewinds += 1
        return
      }
      case "exec_vm": {
        execVmReceipts.push({
          receiptId: frame.receipt_id,
          ok: frame.ok
        })
        return
      }
      case "grammar": {
        sawGrammarMetrics = true
        jumpForwardTokensTotal += Math.max(0, frame.jump_forward_tokens)
        if (frame.eos_fallback) {
          eosFallbackTriggered = true
          latestStopDetail ??= "grammar_eos_fallback"
        }
        return
      }
    }
  }

  let streamFinishedCleanly = false
  try {
    while (true) {
      const preNotice = takePendingWatchdogNotice()
      if (preNotice !== undefined) yield preNotice
      resetIdleTimer()
      let readRes: { readonly value?: Uint8Array | undefined; readonly done: boolean }
      try {
        readRes = await reader.read()
      } catch (err) {
        await awaitInFlightHealthProbe()
        const wedged = readWedgedWatchdog()
        if (wedged && !signal.aborted) {
          yield ChatTurnEvent.cases.SystemOneNotice.make({
            component: "health_generate",
            summary: wedged.guidance,
            latencyMs: Math.round(wedged.elapsedMs),
            fallback: true
          })
          throw new ChatProviderError({
            provider: endpoint.provider,
            status: wedged.httpStatus ?? 504,
            message: wedged.guidance
          })
        }
        if (isIdleTimedOut() && !signal.aborted) break
        throw err
      }
      const postNotice = takePendingWatchdogNotice()
      if (postNotice !== undefined) yield postNotice
      const { value, done } = readRes
      const dataPayloads = done
        ? sseFramer.flush()
        : value
          ? sseFramer.push(decoder.decode(value, { stream: true }))
          : []
      while (pendingEngineStatusEvents.length > 0) {
        const stEv = pendingEngineStatusEvents.shift()
        if (stEv !== undefined) yield stEv
      }
      for (const dispatchedItem of dataPayloads) {
        if (dispatchedItem.kind === "oa_decoder") {
          yield* handleOaDecoderFrame(dispatchedItem.frame)
          continue
        }
        const dispatchedEvent = dispatchedItem
        const chunk = responsesStateMachine
          ? responsesStateMachine.push(dispatchedEvent.data, dispatchedEvent.eventName)
          : parseSseDataPayload(
              endpoint.protocol,
              dispatchedEvent.data,
              dispatchedEvent.eventName,
              runtimeAdapter
            )
        if (!chunk) continue
        if (chunk.streamError) {
          const noOutputYet =
            fullText.length === 0 && fullReasoning.length === 0 && toolCallAccumulators.size === 0
          if (
            chunk.streamError.overloaded &&
            noOutputYet &&
            !signal.aborted &&
            retryOptions?.nonStreamingFallbackOnOverload !== false
          ) {
            yield ChatTurnEvent.cases.SystemOneNotice.make({
              component: "provider_retry",
              summary: `Mid-stream overload (${chunk.streamError.status ?? 529}); falling back to non-streaming completion`,
              latencyMs: 0,
              fallback: true
            })
            const candidates = endpointChain.slice(endpointIdx)
            const recovered = await runNonStreamingFallback(candidates)
            if (recovered) {
              streamFinishedCleanly = true
              yield* yieldNonStreamingTurnEvents(recovered.result)
              return
            }
          }
          throw new ChatProviderError({
            provider: endpoint.provider,
            ...(chunk.streamError.status !== undefined ? { status: chunk.streamError.status } : {}),
            ...(chunk.streamError.code !== undefined ? { code: chunk.streamError.code } : {}),
            message: `${endpoint.provider} stream error: ${chunk.streamError.message}`
          })
        }
        if (chunk.usage) {
          const prevInput = latestUsage?.inputTokens ?? 0
          const prevOutput = latestUsage?.outputTokens ?? 0
          const prevCached = latestUsage?.cachedInputTokens
          const nextInput = chunk.usage.inputTokens > 0 ? chunk.usage.inputTokens : prevInput
          const nextOutput = chunk.usage.outputTokens > 0 ? chunk.usage.outputTokens : prevOutput
          const nextCached =
            chunk.usage.cachedInputTokens !== undefined &&
            (chunk.usage.cachedInputTokens > 0 || prevCached === undefined)
              ? chunk.usage.cachedInputTokens
              : prevCached
          const nextCachedDetails =
            chunk.usage.cachedTokensDetails ?? latestUsage?.cachedTokensDetails
          const nextRetractions = chunk.usage.numRetractions ?? latestUsage?.numRetractions
          latestUsage = {
            inputTokens: nextInput,
            outputTokens: nextOutput,
            ...(nextCached !== undefined ? { cachedInputTokens: nextCached } : {}),
            ...(nextCachedDetails !== undefined ? { cachedTokensDetails: nextCachedDetails } : {}),
            ...(nextRetractions !== undefined ? { numRetractions: nextRetractions } : {})
          }
        }
        if (chunk.reasoningEncryptedContent) {
          turnReasoningEncryptedContent = chunk.reasoningEncryptedContent
        }
        if (chunk.reasoningItemId) {
          turnReasoningItemId = chunk.reasoningItemId
        }
        if (chunk.finishReason) {
          latestFinishReason = chunk.finishReason
          sawTerminalSignal = true
        }
        if (chunk.stopDetail) {
          latestStopDetail = chunk.stopDetail
        }
        if (chunk.done) {
          sawTerminalSignal = true
        }
        if (chunk.thoughtSignature) {
          turnThoughtSignature =
            isAnthropic && turnThoughtSignature !== undefined
              ? `${turnThoughtSignature}${chunk.thoughtSignature}`
              : chunk.thoughtSignature
          if (chunk.thoughtSignatureModelId) {
            turnThoughtSignatureModelId = chunk.thoughtSignatureModelId
          } else if (isAnthropic) {
            turnThoughtSignatureModelId =
              normalizeThoughtSignatureModelId(endpoint.model) || endpoint.model
          }
        }
        if (chunk.serverTokPerSec !== undefined) serverTokPerSec = chunk.serverTokPerSec
        if (chunk.serverTtftMs !== undefined) serverTtftMs = chunk.serverTtftMs
        if (chunk.serverAvgAccept !== undefined) serverAvgAccept = chunk.serverAvgAccept
        if (chunk.harness !== undefined) latestHarness = chunk.harness
        if (chunk.toolCallDeltas) {
          if (thinkSplitter) yield* emitThinkParts(thinkSplitter.flush())
          if (xmlToolNormalizer) {
            const heldPrefix = xmlToolNormalizer.markNativeToolCalls()
            if (heldPrefix.length > 0) {
              markFirstToken()
              fullText += heldPrefix
              yield ChatTurnEvent.cases.Delta.make({ text: heldPrefix })
            }
          }
          const nowMs = performance.now()
          for (const tc of chunk.toolCallDeltas) {
            markFirstToken()
            let resolvedIndex = tc.index
            if (!isAnthropic) {
              const mappedById = tc.id ? toolCallIndexById.get(tc.id) : undefined
              const mappedAcc =
                mappedById !== undefined ? toolCallAccumulators.get(mappedById) : undefined
              const mappedIsNewParallelCall =
                endpoint.protocol === "openai" &&
                mappedAcc !== undefined &&
                !mappedAcc.authenticated &&
                tc.argumentsReplace === undefined &&
                ((tc.index !== mappedById && !toolCallAccumulators.has(tc.index)) ||
                  (tc.name !== undefined &&
                    mappedAcc.name.length > 0 &&
                    isCompleteJsonObjectArgs(mappedAcc.arguments)))
              if (mappedById !== undefined && !mappedIsNewParallelCall) {
                resolvedIndex = mappedById
              } else {
                const existingAtIndex = toolCallAccumulators.get(tc.index)
                const collidesWithDifferentCall =
                  existingAtIndex !== undefined &&
                  !existingAtIndex.authenticated &&
                  ((tc.id !== undefined && existingAtIndex.id !== tc.id) ||
                    (tc.name !== undefined &&
                      existingAtIndex.name.length > 0 &&
                      isCompleteJsonObjectArgs(existingAtIndex.arguments)))
                if (collidesWithDifferentCall) {
                  resolvedIndex = nextRecoveredXmlToolIndex()
                }
              }
              if (tc.id) {
                toolCallIndexById.set(tc.id, resolvedIndex)
              }
            }
            const prev = toolCallAccumulators.get(resolvedIndex)
            if (prev?.authenticated) {
              if (tc.thoughtSignature) prev.thoughtSignature = tc.thoughtSignature
              if (tc.thoughtSignatureModelId) {
                prev.thoughtSignatureModelId = tc.thoughtSignatureModelId
              }
              continue
            }
            if (!isAnthropic && prev === undefined) {
              const priorIndices = [...toolCallAccumulators.keys()]
                .filter((idx) => idx < resolvedIndex)
                .sort((a, b) => a - b)
              for (const prevIdx of priorIndices) {
                if (emittedReadyIndices.has(prevIdx)) continue
                const prevAcc = toolCallAccumulators.get(prevIdx)
                if (
                  !prevAcc ||
                  prevAcc.name.length === 0 ||
                  !isCompleteJsonObjectArgs(prevAcc.arguments)
                ) {
                  break
                }
                emittedReadyIndices.add(prevIdx)
                yield makeToolCallReadyEvent(
                  prevIdx,
                  finalizeToolCallAccumulator(prevAcc, endpointNormalizedModel)
                )
              }
            }
            const existing = prev ?? {
              id: tc.id ?? `call_${resolvedIndex}`,
              name: tc.name ?? "",
              arguments: ""
            }
            const nameJustArrived =
              prev === undefined || (existing.name.length === 0 && Boolean(tc.name))
            if (tc.id) existing.id = tc.id
            if (tc.name) existing.name = tc.name
            if (tc.kind) existing.kind = tc.kind
            if (tc.thoughtSignature) existing.thoughtSignature = tc.thoughtSignature
            if (tc.thoughtSignatureModelId) {
              existing.thoughtSignatureModelId = tc.thoughtSignatureModelId
            }
            const argDeltaLen =
              tc.argumentsReplace !== undefined
                ? tc.argumentsReplace.length
                : tc.argumentsDelta
                  ? tc.argumentsDelta.length
                  : 0
            if (tc.argumentsReplace !== undefined) {
              existing.arguments = tc.argumentsReplace
            } else if (tc.argumentsDelta) {
              existing.arguments += tc.argumentsDelta
            }
            toolCallAccumulators.set(resolvedIndex, existing)
            const accumulatedDelta =
              (pendingToolDraftDeltaChars.get(resolvedIndex) ?? 0) + argDeltaLen
            const lastEmit = lastToolDraftEmitAt.get(resolvedIndex) ?? 0
            if (
              existing.name.length > 0 &&
              (nameJustArrived || (accumulatedDelta > 0 && nowMs - lastEmit >= 75))
            ) {
              lastToolDraftEmitAt.set(resolvedIndex, nowMs)
              pendingToolDraftDeltaChars.set(resolvedIndex, 0)
              const draftPartialArgs = repairPartialJsonObject(existing.arguments)
              yield ChatTurnEvent.cases.ToolCallDraft.make({
                index: resolvedIndex,
                name: existing.name,
                argChars: existing.arguments.length,
                deltaChars: accumulatedDelta,
                ...(draftPartialArgs !== undefined ? { partialArgs: draftPartialArgs } : {})
              })
            } else {
              pendingToolDraftDeltaChars.set(resolvedIndex, accumulatedDelta)
            }
          }
        }
        if (chunk.toolCallBlockStoppedIndex !== undefined) {
          const stoppedIndices = [
            chunk.toolCallBlockStoppedIndex,
            ...(chunk.additionalStoppedToolIndices ?? [])
          ]
          for (const stopIdx of stoppedIndices) {
            if (!emittedReadyIndices.has(stopIdx)) {
              const acc = toolCallAccumulators.get(stopIdx)
              if (acc && acc.name.length > 0) {
                emittedReadyIndices.add(stopIdx)
                yield makeToolCallReadyEvent(
                  stopIdx,
                  finalizeToolCallAccumulator(acc, endpointNormalizedModel)
                )
              }
            }
          }
        }
        if (chunk.finishReason === "tool_calls" || chunk.finishReason === "tool_use") {
          const remainingIndices = [...toolCallAccumulators.keys()].sort((a, b) => a - b)
          for (const idx of remainingIndices) {
            if (emittedReadyIndices.has(idx)) continue
            const acc = toolCallAccumulators.get(idx)
            if (!acc || acc.name.length === 0) continue
            emittedReadyIndices.add(idx)
            yield makeToolCallReadyEvent(
              idx,
              finalizeToolCallAccumulator(acc, endpointNormalizedModel)
            )
          }
        }
        if (chunk.reasoningDelta && chunk.reasoningDelta.length > 0) {
          const cleanedReasoning = isPsionicWireV2
            ? chunk.reasoningDelta
            : sanitizeStreamedReasoningChunk(chunk.reasoningDelta, fullReasoning.length === 0)
          if (cleanedReasoning.length > 0) {
            markFirstToken()
            fullReasoning += cleanedReasoning
            yield ChatTurnEvent.cases.ReasoningDelta.make({ text: cleanedReasoning })
          }
          if (shouldBreakRunawayThinking()) {
            thinkingLoopBroken = true
            fullReasoning = stripTrailingRepetitionLoop(fullReasoning)
            latestFinishReason = "thinking_loop"
            break
          }
        }
        if (chunk.delta && chunk.delta.length > 0) {
          if (thinkSplitter) {
            yield* emitThinkParts(thinkSplitter.push(chunk.delta))
          } else {
            yield* emitVisibleTextPart(chunk.delta)
          }
          if (shouldBreakRunawayThinking()) {
            thinkingLoopBroken = true
            fullReasoning = stripTrailingRepetitionLoop(fullReasoning)
            latestFinishReason = "thinking_loop"
            break
          }
          if (shouldBreakRunawayOutput()) {
            outputLoopBroken = true
            fullText = stripTrailingRepetitionLoop(fullText)
            latestFinishReason = "output_loop"
            break
          }
        }
        if (chunk.finishReason !== undefined || chunk.done) {
          yield* flushXmlToolNormalizerAtEnd(true)
        }
        if (chunk.done) {
          streamFinishedCleanly = true
          break
        }
      }
      if (thinkingLoopBroken || outputLoopBroken) {
        break
      }
      if (done || streamFinishedCleanly) {
        if (responsesStateMachine?.hasCompletedItems() && !sawTerminalSignal) {
          sawTerminalSignal = true
          latestFinishReason ??= toolCallAccumulators.size > 0 ? "tool_calls" : "stop"
          const remainingIndices = [...toolCallAccumulators.keys()].sort((a, b) => a - b)
          for (const idx of remainingIndices) {
            if (emittedReadyIndices.has(idx)) continue
            const acc = toolCallAccumulators.get(idx)
            if (!acc || acc.name.length === 0) continue
            emittedReadyIndices.add(idx)
            yield makeToolCallReadyEvent(
              idx,
              finalizeToolCallAccumulator(acc, endpointNormalizedModel)
            )
          }
        }
        streamFinishedCleanly = true
        break
      }
    }
    if (!thinkingLoopBroken && !outputLoopBroken) {
      if (thinkSplitter) yield* emitThinkParts(thinkSplitter.flush())
      yield* flushXmlToolNormalizerAtEnd(false)
    }
  } finally {
    clearIdleTimer()
    clearTtftWatchdog()
    releaseActiveAgentStream()
    signal.removeEventListener("abort", onParentAbort)
    if (!streamFinishedCleanly) {
      void reader.cancel().catch(() => {})
    }
    reader.releaseLock()
    if (isLocalPsionicQwen4Endpoint(endpoint) || isLocalPsionicGlimmerEndpoint(endpoint)) {
      markPsionicPrefixWarmed(
        endpoint.baseUrl,
        endpoint.model,
        systemMessages,
        tools,
        { ...activeExtraSpecOptions, reasoningEffort },
        runtimeAdapter
      )
    }
  }

  const hasIncompleteToolCallOnCutoff =
    (!sawTerminalSignal || isIdleTimedOut()) &&
    !signal.aborted &&
    [...toolCallAccumulators.values()].some(
      (acc) =>
        acc.name.length > 0 &&
        acc.arguments.trim().length > 0 &&
        !isCompleteJsonObjectArgs(acc.arguments)
    )
  if (hasIncompleteToolCallOnCutoff) {
    throw new ChatProviderError({
      provider: endpoint.provider,
      code: "stream_interrupted",
      message: `${endpoint.provider} stream error: Upstream inference stream interrupted before completion (timeout or connection reset).`
    })
  }
  const collectedToolCalls: ReadonlyArray<ChatToolCall> = [...toolCallAccumulators.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([, acc]) => finalizeToolCallAccumulator(acc, endpointNormalizedModel))
    .filter((tc) => tc.name.length > 0)
  const effectiveNumRetractions =
    latestUsage?.numRetractions !== undefined || decoderRetractions > 0
      ? Math.max(latestUsage?.numRetractions ?? 0, decoderRetractions)
      : undefined
  if (effectiveNumRetractions !== undefined) {
    latestUsage = latestUsage
      ? { ...latestUsage, numRetractions: effectiveNumRetractions }
      : { inputTokens: 0, outputTokens: 0, numRetractions: effectiveNumRetractions }
  }
  if (decoderLoopsCaught > 0 || decoderRewinds > 0) {
    latestHarness = latestHarness
      ? {
          ...latestHarness,
          loopsCaught: Math.max(latestHarness.loopsCaught, decoderLoopsCaught),
          rewinds: Math.max(latestHarness.rewinds, decoderRewinds)
        }
      : {
          profile: "psionic-wire-v2",
          loopsCaught: decoderLoopsCaught,
          rewinds: decoderRewinds,
          indentMasks: 0,
          closeNudges: 0
        }
  }
  if (latestStopDetail === "grammar_eos_fallback" && !eosFallbackTriggered) {
    eosFallbackTriggered = true
    sawGrammarMetrics = true
  }
  const endedAt = performance.now()
  const elapsedMs = Math.max(1, endedAt - startedAt)
  const decodeMs = Math.max(10, endedAt - (firstTokenAt ?? startedAt))
  const totalChars = fullText.length + fullReasoning.length
  const hasDecoderTelemetry =
    isPsionicWireV2 ||
    latestStopDetail !== undefined ||
    effectiveNumRetractions !== undefined ||
    sawGrammarMetrics ||
    execVmReceipts.length > 0 ||
    decoderHarnessEvents.length > 0
  const hasOutput =
    totalChars > 0 || (latestUsage?.outputTokens ?? 0) > 0 || collectedToolCalls.length > 0
  const exactOutputTokens =
    latestUsage && latestUsage.outputTokens > 0 ? latestUsage.outputTokens : undefined
  const outputTokens =
    exactOutputTokens ?? (totalChars > 0 ? Math.max(1, Math.round(totalChars / 4)) : 0)
  const estimated = serverTokPerSec === undefined && exactOutputTokens === undefined
  const computedTps =
    serverTokPerSec !== undefined && serverTokPerSec > 0
      ? serverTokPerSec
      : outputTokens / Math.max(0.01, decodeMs / 1000)
  const ttftMs = serverTtftMs ?? (firstTokenAt !== undefined ? firstTokenAt - startedAt : undefined)
  const metrics: ChatTurnMetrics | undefined =
    hasOutput || latestHarness !== undefined || hasDecoderTelemetry
      ? {
          tokensPerSecond: Math.round(computedTps * 10) / 10,
          outputTokens,
          elapsedMs: Math.round(elapsedMs),
          estimated,
          ...(ttftMs !== undefined ? { ttftMs: Math.round(ttftMs) } : {}),
          ...(serverAvgAccept !== undefined
            ? { avgAccept: Math.round(serverAvgAccept * 100) / 100 }
            : {}),
          ...(latestHarness !== undefined ? { harness: latestHarness } : {}),
          ...(!isAnthropic ? { wireVersion: isPsionicWireV2 ? 2 : 1 } : {}),
          ...(latestStopDetail !== undefined ? { stopDetail: latestStopDetail } : {}),
          ...(effectiveNumRetractions !== undefined
            ? { numRetractions: effectiveNumRetractions }
            : {}),
          ...(decoderRetractedTokens > 0 ? { retractedTokens: decoderRetractedTokens } : {}),
          ...(sawGrammarMetrics
            ? {
                jumpForwardTokens: jumpForwardTokensTotal,
                eosFallback: eosFallbackTriggered
              }
            : {}),
          ...(execVmReceipts.length > 0 ? { execVmReceipts } : {}),
          ...(decoderHarnessEvents.length > 0 ? { decoderHarnessEvents } : {})
        }
      : undefined
  const finalVisibleText =
    xmlToolNormalizer && xmlToolNormalizer.emittedXmlToolCallsCount() > 0
      ? fullText.replace(/\s+$/, "")
      : fullText
  if (latestUsage) {
    recordProviderCacheTelemetry(
      {
        sessionId,
        baseUrl: endpoint.baseUrl,
        usage: latestUsage
      },
      runtimeAdapter
    )
  }
  const truncated =
    (!sawTerminalSignal ||
      isIdleTimedOut() ||
      thinkingLoopBroken ||
      outputLoopBroken ||
      (latestFinishReason === "length" &&
        fullText.trim().length === 0 &&
        collectedToolCalls.length === 0)) &&
    !signal.aborted
  const completedResponseId = responsesStateMachine?.getResponseId()
  if (!truncated && !signal.aborted && completedResponseId && spec.responsesChainAttempt) {
    recordResponsesChainWatermark(
      spec.responsesChainAttempt,
      completedResponseId,
      collectedToolCalls.map((tc) => tc.id)
    )
  }
  yield ChatTurnEvent.cases.Done.make({
    text: finalVisibleText,
    reasoning: fullReasoning,
    ...(turnReasoningEncryptedContent
      ? { reasoningEncryptedContent: turnReasoningEncryptedContent }
      : {}),
    ...(turnReasoningItemId ? { reasoningItemId: turnReasoningItemId } : {}),
    ...(latestUsage ? { usage: latestUsage } : {}),
    ...(metrics ? { metrics } : {}),
    ...(collectedToolCalls.length > 0 ? { toolCalls: collectedToolCalls } : {}),
    ...(turnThoughtSignature
      ? {
          thoughtSignature: turnThoughtSignature,
          thoughtSignatureModelId: turnThoughtSignatureModelId ?? endpointNormalizedModel
        }
      : {}),
    ...(latestFinishReason ? { finishReason: latestFinishReason } : {}),
    ...(truncated ? { truncated: true } : {})
  })
}

export interface StreamChatTurnOptions {
  readonly tools?: ReadonlyArray<ProviderToolWireDefinition> | undefined
  readonly toolChoice?: WireToolChoice | undefined
  readonly reasoningEffort?: ReasoningEffortProfile | undefined
  readonly workspaceSnippets?: ReadonlyArray<Qwen4WorkspaceContextSnippet> | undefined
  readonly sessionId?: string | undefined
  readonly recoveryMode?: ProviderRecoveryMode | undefined
  readonly strictTools?: boolean | undefined
  readonly structuralTag?: StructuralTagSpec | undefined
  readonly env?: NodeJS.ProcessEnv | undefined
  readonly homeDir?: string | undefined
  readonly signal?: AbortSignal | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly retry?: ProviderRetryOptions | undefined
  readonly onWireNegotiated?: ((info: { readonly wireVersion: 1 | 2 }) => void) | undefined
  readonly runtimeAdapter?: ProviderRuntimeAdapter | undefined
}

export function streamChatTurn(
  endpoint: ChatEndpoint,
  messages: ReadonlyArray<ChatMessage>,
  options: StreamChatTurnOptions = {}
): Stream.Stream<ChatTurnEvent, ChatProviderError> {
  const fetchImpl = options.fetchImpl ?? fetch
  const tools = options.tools ?? []
  return Stream.unwrap(
    Effect.gen(function* () {
      const serviceOpt = options.runtimeAdapter
        ? Option.none<ProviderRuntimeAdapter>()
        : yield* Effect.serviceOption(ProviderRuntimeService)
      const runtimeAdapter =
        options.runtimeAdapter ??
        Option.getOrElse(serviceOpt, () => LOCAL_ONLY_PROVIDER_RUNTIME_ADAPTER)
      const extraSpecOptions: BuildProviderRequestSpecExtraOptions = {
        strictTools: options.strictTools,
        structuralTag: options.structuralTag,
        env: options.env,
        homeDir: options.homeDir,
        runtimeAdapter,
        ...(options.onWireNegotiated ? { onWireNegotiated: options.onWireNegotiated } : {})
      }
      const runtimeRunner = yield* FiberSet.makeRuntimePromise<never, any, any>().pipe(
        Effect.provideService(Scheduler.PreventSchedulerYield, true)
      )
      const runEffect: AmbientEffectRunner = (eff, opts) =>
        runtimeRunner(eff, opts?.signal ? { signal: opts.signal } : undefined)
      const controller = new AbortController()
      if (options.signal) {
        if (options.signal.aborted) controller.abort()
        else options.signal.addEventListener("abort", () => controller.abort(), { once: true })
      }
      return Stream.fromAsyncIterable(
        iterateSseEvents(
          endpoint,
          messages,
          tools,
          options.toolChoice,
          options.reasoningEffort,
          options.workspaceSnippets,
          controller.signal,
          fetchImpl,
          options.retry,
          options.sessionId,
          runEffect,
          options.recoveryMode,
          extraSpecOptions
        ),
        (error) =>
          error instanceof ChatProviderError
            ? error
            : new ChatProviderError({
                provider: endpoint.provider,
                message: error instanceof Error ? error.message : String(error)
              })
      ).pipe(
        Stream.ensuring(
          Effect.sync(() => {
            if (!controller.signal.aborted) controller.abort()
          })
        )
      )
    })
  )
}
