import os from "node:os"
import { setTimeout as delayTimerMs } from "node:timers/promises"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Sse from "effect/encoding/Sse"
import { normalizeThoughtSignatureModelId } from "@openagentsinc/shared/vertex-thoughts.ts"
import * as ModelRetry from "../../providers/modelRetry.ts"
import {
  extractQwen4ToolParamTypes,
  parsePsionicQwen4SseStatusLine,
  parsePsionicQwen4XmlToolCalls,
  type PsionicQwen4SseStatus
} from "../../providers/qwen4XmlToolCalls.ts"
import { stripImagesOutsideActiveWindow } from "../compaction/sharedHelpers.ts"
import {
  CachedTokensDetails,
  PsionicWireDecoderFrame,
  clearResponsesServerInfoCache,
  extractUsageWithCacheTelemetry,
  parsePsionicWireDecoderLine,
  parseResponsesNonStreamingPayload,
  type StructuralTagSpec
} from "../responses/index.ts"
import {
  ChatEndpoint,
  ChatImageAttachment,
  ChatMessage,
  ChatProviderError,
  ChatToolCall,
  ChatTurnEvent,
  ChatTurnMetrics,
  ChatUsage,
  ChatWireProtocol,
  decodeJsonRecordString,
  endpointServerInfoNegativeCache,
  endpointServerInfoSummaryCache,
  getCachedEndpointServerInfo,
  isCloudPq4aModelId,
  isGeminiThoughtSignatureEndpoint
} from "./chatProviderTypesAndProbes.ts"
import {
  LOCAL_ONLY_PROVIDER_RUNTIME_ADAPTER,
  type ProviderRuntimeAdapter
} from "./providerRuntimeService.ts"
import {
  DEFAULT_ACTIVE_IMAGE_WINDOW_MESSAGES,
  DEFAULT_MAX_ACTIVE_IMAGES,
  THINK_ANY_TAG_RE,
  createThinkTagSplitter,
  detectReasoningRepetitionLoop,
  endpointDedupeKey,
  isLocalVisionCapableEndpoint,
  isVisionCapableEndpoint,
  isWireNamedToolChoice,
  legalizeOpenAiToolCallArgumentsJson,
  parseStrictToolsEnvOverride,
  resolveLocalPsionicFallbackEndpoints,
  responsesChainStateCache,
  responsesStoreRejectedEndpoints,
  sanitizeStreamedReasoningChunk,
  shouldReplayThoughtSignature,
  strictToolsRejectedEndpoints,
  stripSystemPromptDynamicBoundary,
  stripTrailingRepetitionLoop,
  type AvailableModelOption,
  type MutableToolCallAccumulator,
  type OpenAiAssistantToolCallMessage,
  type OpenAiWireTool,
  type OpenAiWireToolCall,
  type ProviderRetryNotice,
  type ProviderRetryOptions,
  type ProviderToolWireDefinition,
  type ResolveStrictToolsOptions,
  type SerializeMultimodalOptions,
  type WireToolChoice
} from "./systemPromptAndWireConfig.ts"

export function serializeOpenAiToolChoice(
  toolChoice: WireToolChoice | undefined,
  serializedTools: ReadonlyArray<OpenAiWireTool> | undefined
): WireToolChoice | undefined {
  if (toolChoice === undefined || !serializedTools || serializedTools.length === 0) {
    return undefined
  }
  if (toolChoice === "auto" || toolChoice === "none" || toolChoice === "required") {
    return toolChoice
  }
  if (isWireNamedToolChoice(toolChoice)) {
    const requestedName = toolChoice.function.name.trim()
    const exists = serializedTools.some((t) => t.function.name === requestedName)
    return exists
      ? { type: "function", function: { name: requestedName } }
      : "auto"
  }
  return undefined
}

export function buildSessionRetryOptions(
  input: {
    readonly primaryEndpoint: ChatEndpoint
    readonly catalog?: ReadonlyArray<AvailableModelOption> | undefined
    readonly explicitFallbackModel?: string | undefined
    readonly explicitFallbackEndpoints?: ReadonlyArray<ChatEndpoint> | undefined
    readonly maxRetries?: number | undefined
    readonly baseDelayMs?: number | undefined
    readonly maxDelayMs?: number | undefined
    readonly headerTimeoutMs?: number | undefined
    readonly idleTimeoutMs?: number | undefined
    readonly forceHeaderGuard?: boolean | undefined
    readonly nonStreamingFallbackOnOverload?: boolean | undefined
    readonly onRetry?: ((info: ProviderRetryNotice) => void) | undefined
  },
  runtimeAdapter: ProviderRuntimeAdapter = LOCAL_ONLY_PROVIDER_RUNTIME_ADAPTER
): ProviderRetryOptions {
  const fallbacks: Array<ChatEndpoint> = []
  const seen = new Set<string>([
    endpointDedupeKey(input.primaryEndpoint.baseUrl, input.primaryEndpoint.model)
  ])
  const pushUnique = (ep: ChatEndpoint): void => {
    const key = endpointDedupeKey(ep.baseUrl, ep.model)
    if (!seen.has(key)) {
      seen.add(key)
      fallbacks.push(ep)
    }
  }
  for (const ep of input.explicitFallbackEndpoints ?? []) {
    runtimeAdapter.assertLocalPsionicEndpointUrl(ep.baseUrl, {
      context: "explicit fallback endpoint"
    })
    pushUnique(ep)
  }
  if (input.catalog && input.catalog.length > 0) {
    for (const ep of resolveLocalPsionicFallbackEndpoints(
      input.primaryEndpoint,
      input.catalog,
      { explicitFallbackModel: input.explicitFallbackModel },
      runtimeAdapter
    )) {
      pushUnique(ep)
    }
  }
  return {
    ...(input.maxRetries !== undefined ? { maxRetries: input.maxRetries } : {}),
    ...(input.baseDelayMs !== undefined ? { baseDelayMs: input.baseDelayMs } : {}),
    ...(input.maxDelayMs !== undefined ? { maxDelayMs: input.maxDelayMs } : {}),
    ...(input.headerTimeoutMs !== undefined ? { headerTimeoutMs: input.headerTimeoutMs } : {}),
    ...(input.idleTimeoutMs !== undefined ? { idleTimeoutMs: input.idleTimeoutMs } : {}),
    ...(input.forceHeaderGuard !== undefined ? { forceHeaderGuard: input.forceHeaderGuard } : {}),
    ...(fallbacks.length > 0 ? { fallbackEndpoints: fallbacks } : {}),
    nonStreamingFallbackOnOverload: input.nonStreamingFallbackOnOverload ?? true,
    ...(input.onRetry ? { onRetry: input.onRetry } : {})
  }
}

export interface NonStreamingChatTurnResult {
  readonly responseId?: string | undefined
  readonly text: string
  readonly reasoning: string
  readonly reasoningEncryptedContent?: string | undefined
  readonly reasoningItemId?: string | undefined
  readonly toolCalls: ReadonlyArray<ChatToolCall>
  readonly usage?: ChatUsage | undefined
  readonly metrics?: ChatTurnMetrics | undefined
  readonly finishReason?: string | undefined
  readonly thoughtSignature?: string | undefined
  readonly thoughtSignatureModelId?: string | undefined
}

export function parseNonStreamingCompletionResponse(
  protocol: ChatWireProtocol,
  rawJson: unknown,
  endpointModel: string,
  elapsedMs: number = 1,
  tools?: ReadonlyArray<ProviderToolWireDefinition> | undefined,
  wireOptions?: { readonly isPsionicWireV2?: boolean | undefined },
  runtimeAdapter: ProviderRuntimeAdapter = LOCAL_ONLY_PROVIDER_RUNTIME_ADAPTER
): NonStreamingChatTurnResult | undefined {
  const isPsionicWireV2 = wireOptions?.isPsionicWireV2 === true
  if (typeof rawJson !== "object" || rawJson === null || Array.isArray(rawJson)) return undefined
  const rec = rawJson as Record<string, unknown>
  if (protocol === "anthropic") {
    return runtimeAdapter.cloud.parseAnthropicNonStreamingResponse(rec, endpointModel, elapsedMs)
  }
  if (protocol === "openai-responses") {
    const parsed = parseResponsesNonStreamingPayload(rec, tools)
    if (!parsed) return undefined
    let rawText = parsed.text
    let reasoning = parsed.reasoning
    if (!isPsionicWireV2 && THINK_ANY_TAG_RE.test(rawText)) {
      const splitter = createThinkTagSplitter()
      let splitText = ""
      let splitReasoning = ""
      for (const part of [...splitter.push(rawText), ...splitter.flush()]) {
        if (part.kind === "reasoning") splitReasoning += part.text
        else splitText += part.text
      }
      rawText = splitText
      if (splitReasoning.length > 0) {
        reasoning = reasoning.length > 0 ? `${reasoning}\n${splitReasoning}` : splitReasoning
      }
    }
    if (!isPsionicWireV2 && reasoning.length > 0) {
      reasoning = sanitizeStreamedReasoningChunk(reasoning, true)
    }
    const toolCalls: Array<ChatToolCall> = parsed.toolCalls.map((tc) => ({
      id: tc.id,
      name: tc.name,
      arguments: tc.arguments,
      ...(tc.kind !== undefined ? { kind: tc.kind } : {})
    }))
    let finishReason = parsed.finishReason
    if (!isPsionicWireV2 && toolCalls.length === 0 && rawText.includes("<tool_call>")) {
      const parsedXml = parsePsionicQwen4XmlToolCalls(
        rawText,
        tools && tools.length > 0 ? extractQwen4ToolParamTypes(tools) : undefined
      )
      if (parsedXml.mutated) {
        rawText = parsedXml.cleanedContent
        for (const tc of parsedXml.toolCalls) {
          toolCalls.push({ id: tc.id, name: tc.name, arguments: tc.argumentsJson })
        }
        if (finishReason === "stop" || finishReason === "eos" || finishReason === undefined) {
          finishReason = "tool_calls"
        }
      }
    }
    const safeElapsed = Math.max(1, Math.round(elapsedMs))
    const outTok =
      parsed.usage?.outputTokens ?? Math.max(1, Math.round((rawText.length + reasoning.length) / 4))
    const tps =
      parsed.serverTokPerSec !== undefined && parsed.serverTokPerSec > 0
        ? parsed.serverTokPerSec
        : outTok / Math.max(0.01, safeElapsed / 1000)
    return {
      ...(parsed.responseId !== undefined ? { responseId: parsed.responseId } : {}),
      text: rawText,
      reasoning,
      ...(parsed.reasoningEncryptedContent !== undefined
        ? { reasoningEncryptedContent: parsed.reasoningEncryptedContent }
        : {}),
      ...(parsed.reasoningItemId !== undefined ? { reasoningItemId: parsed.reasoningItemId } : {}),
      toolCalls,
      ...(parsed.usage !== undefined ? { usage: parsed.usage } : {}),
      metrics: {
        tokensPerSecond: Math.round(tps * 10) / 10,
        outputTokens: outTok,
        elapsedMs: safeElapsed,
        estimated: parsed.usage === undefined && parsed.serverTokPerSec === undefined,
        ...(parsed.serverTtftMs !== undefined ? { ttftMs: Math.round(parsed.serverTtftMs) } : {}),
        ...(parsed.serverAvgAccept !== undefined
          ? { avgAccept: Math.round(parsed.serverAvgAccept * 100) / 100 }
          : {}),
        ...(parsed.harness !== undefined ? { harness: parsed.harness } : {}),
        ...(wireOptions?.isPsionicWireV2 !== undefined
          ? { wireVersion: isPsionicWireV2 ? 2 : 1 }
          : {}),
        ...(parsed.stopDetail !== undefined ? { stopDetail: parsed.stopDetail } : {}),
        ...(parsed.usage?.numRetractions !== undefined
          ? { numRetractions: parsed.usage.numRetractions }
          : {}),
        ...(parsed.stopDetail === "grammar_eos_fallback" ? { eosFallback: true } : {})
      },
      ...(finishReason !== undefined ? { finishReason } : {})
    }
  }
  const choices = Array.isArray(rec.choices) ? rec.choices : []
  const choice0 =
    choices.length > 0 && typeof choices[0] === "object" && choices[0] !== null
      ? (choices[0] as Record<string, unknown>)
      : undefined
  const message =
    choice0 && typeof choice0.message === "object" && choice0.message !== null
      ? (choice0.message as Record<string, unknown>)
      : undefined
  if (!message) return undefined
  let rawText = typeof message.content === "string" ? message.content : ""
  let reasoning =
    typeof message.reasoning_content === "string"
      ? message.reasoning_content
      : typeof message.reasoning === "string"
        ? message.reasoning
        : ""
  if (!isPsionicWireV2 && THINK_ANY_TAG_RE.test(rawText)) {
    const splitter = createThinkTagSplitter()
    let splitText = ""
    let splitReasoning = ""
    for (const part of [...splitter.push(rawText), ...splitter.flush()]) {
      if (part.kind === "reasoning") splitReasoning += part.text
      else splitText += part.text
    }
    rawText = splitText
    if (splitReasoning.length > 0) {
      reasoning = reasoning.length > 0 ? `${reasoning}\n${splitReasoning}` : splitReasoning
    }
  }
  if (!isPsionicWireV2 && reasoning.length > 0) {
    reasoning = sanitizeStreamedReasoningChunk(reasoning, true)
  }
  const toolCalls: Array<ChatToolCall> = []
  if (Array.isArray(message.tool_calls)) {
    for (let i = 0; i < message.tool_calls.length; i += 1) {
      const rawTc = message.tool_calls[i]
      if (typeof rawTc !== "object" || rawTc === null) continue
      const tc = rawTc as Record<string, unknown>
      const fn =
        typeof tc.function === "object" && tc.function !== null
          ? (tc.function as Record<string, unknown>)
          : undefined
      const name = typeof fn?.name === "string" ? fn.name.trim() : ""
      if (!name) continue
      const id = typeof tc.id === "string" && tc.id.length > 0 ? tc.id : `call_${i}`
      const args =
        typeof fn?.arguments === "string" && fn.arguments.trim().length > 0 ? fn.arguments : "{}"
      toolCalls.push({ id, name, arguments: args })
    }
  }
  const usage: ChatUsage | undefined = extractUsageWithCacheTelemetry(rec.usage, rec.meta_info)
  let finishReason = typeof choice0?.finish_reason === "string" ? choice0.finish_reason : undefined
  const stopDetail =
    typeof choice0?.stop_detail === "string" && choice0.stop_detail.length > 0
      ? choice0.stop_detail
      : typeof rec.stop_detail === "string" && rec.stop_detail.length > 0
        ? rec.stop_detail
        : undefined
  if (!isPsionicWireV2 && toolCalls.length === 0 && rawText.includes("<tool_call>")) {
    const parsedXml = parsePsionicQwen4XmlToolCalls(
      rawText,
      tools && tools.length > 0 ? extractQwen4ToolParamTypes(tools) : undefined
    )
    if (parsedXml.mutated) {
      rawText = parsedXml.cleanedContent
      for (const tc of parsedXml.toolCalls) {
        toolCalls.push({ id: tc.id, name: tc.name, arguments: tc.argumentsJson })
      }
      if (finishReason === "stop" || finishReason === "eos" || finishReason === undefined) {
        finishReason = "tool_calls"
      }
    }
  }
  const safeElapsed = Math.max(1, Math.round(elapsedMs))
  const outTok =
    usage?.outputTokens !== undefined
      ? usage.outputTokens
      : rawText.length + reasoning.length === 0
        ? 0
        : Math.max(1, Math.round((rawText.length + reasoning.length) / 4))
  return {
    text: rawText,
    reasoning,
    toolCalls,
    ...(usage !== undefined ? { usage } : {}),
    metrics: {
      tokensPerSecond: Math.round((outTok / Math.max(0.01, safeElapsed / 1000)) * 10) / 10,
      outputTokens: outTok,
      elapsedMs: safeElapsed,
      estimated: usage === undefined,
      ...(wireOptions?.isPsionicWireV2 !== undefined
        ? { wireVersion: isPsionicWireV2 ? 2 : 1 }
        : {}),
      ...(stopDetail !== undefined ? { stopDetail } : {}),
      ...(usage?.numRetractions !== undefined ? { numRetractions: usage.numRetractions } : {}),
      ...(stopDetail === "grammar_eos_fallback" ? { eosFallback: true } : {})
    },
    ...(finishReason !== undefined ? { finishReason } : {})
  }
}

export interface SessionCacheTelemetrySnapshot {
  readonly rounds: number
  readonly cachedInputTokens: number
  readonly deviceTokens: number
  readonly hostTokens: number
  readonly l3Tokens: number
  readonly sawTieredDetails: boolean
  readonly numRetractions: number
  readonly lastTurnRetractions?: number | undefined
  readonly lastTurnCachedDetails?: CachedTokensDetails | undefined
  readonly sawRetractions: boolean
}

interface MutableSessionCacheTelemetry {
  rounds: number
  cachedInputTokens: number
  deviceTokens: number
  hostTokens: number
  l3Tokens: number
  sawTieredDetails: boolean
  numRetractions: number
  lastTurnRetractions?: number | undefined
  lastTurnCachedDetails?: CachedTokensDetails | undefined
  sawRetractions: boolean
}

const MAX_SESSION_TELEMETRY_ENTRIES = 128
const MAX_ENDPOINT_TELEMETRY_ENTRIES = 64
const sessionCacheTelemetryMap = new Map<string, MutableSessionCacheTelemetry>()
const endpointCacheTelemetryMap = new Map<string, MutableSessionCacheTelemetry>()

function touchTelemetryBucket(
  map: Map<string, MutableSessionCacheTelemetry>,
  key: string,
  limit: number
): MutableSessionCacheTelemetry {
  let rec = map.get(key)
  if (rec) {
    map.delete(key)
    map.set(key, rec)
    return rec
  }
  rec = {
    rounds: 0,
    cachedInputTokens: 0,
    deviceTokens: 0,
    hostTokens: 0,
    l3Tokens: 0,
    sawTieredDetails: false,
    numRetractions: 0,
    sawRetractions: false
  }
  map.set(key, rec)
  while (map.size > limit) {
    const oldest = map.keys().next().value
    if (oldest === undefined) break
    map.delete(oldest)
  }
  return rec
}

function toTelemetrySnapshot(rec: MutableSessionCacheTelemetry): SessionCacheTelemetrySnapshot {
  return {
    rounds: rec.rounds,
    cachedInputTokens: rec.cachedInputTokens,
    deviceTokens: rec.deviceTokens,
    hostTokens: rec.hostTokens,
    l3Tokens: rec.l3Tokens,
    sawTieredDetails: rec.sawTieredDetails,
    numRetractions: rec.numRetractions,
    ...(rec.lastTurnRetractions !== undefined
      ? { lastTurnRetractions: rec.lastTurnRetractions }
      : {}),
    ...(rec.lastTurnCachedDetails !== undefined
      ? { lastTurnCachedDetails: rec.lastTurnCachedDetails }
      : {}),
    sawRetractions: rec.sawRetractions
  }
}

export function recordProviderCacheTelemetry(
  input: {
    readonly sessionId?: string | undefined
    readonly baseUrl?: string | undefined
    readonly usage?: ChatUsage | undefined
  },
  runtimeAdapter: ProviderRuntimeAdapter = LOCAL_ONLY_PROVIDER_RUNTIME_ADAPTER
): void {
  const usage = input.usage
  if (!usage) return
  if (
    usage.cachedInputTokens === undefined &&
    usage.cachedTokensDetails === undefined &&
    usage.numRetractions === undefined
  ) {
    return
  }
  const applyTo = (rec: MutableSessionCacheTelemetry): void => {
    rec.rounds += 1
    if (usage.cachedInputTokens !== undefined) {
      rec.cachedInputTokens += Math.max(0, usage.cachedInputTokens)
    } else if (usage.cachedTokensDetails !== undefined) {
      rec.cachedInputTokens +=
        Math.max(0, usage.cachedTokensDetails.device) +
        Math.max(0, usage.cachedTokensDetails.host) +
        Math.max(0, usage.cachedTokensDetails.l3)
    }
    if (usage.cachedTokensDetails !== undefined) {
      rec.sawTieredDetails = true
      rec.deviceTokens += Math.max(0, usage.cachedTokensDetails.device)
      rec.hostTokens += Math.max(0, usage.cachedTokensDetails.host)
      rec.l3Tokens += Math.max(0, usage.cachedTokensDetails.l3)
      rec.lastTurnCachedDetails = { ...usage.cachedTokensDetails }
    }
    if (usage.numRetractions !== undefined) {
      rec.sawRetractions = true
      rec.numRetractions += Math.max(0, usage.numRetractions)
      rec.lastTurnRetractions = Math.max(0, usage.numRetractions)
    }
  }
  const sid = input.sessionId?.trim()
  if (sid && sid.length > 0) {
    applyTo(touchTelemetryBucket(sessionCacheTelemetryMap, sid, MAX_SESSION_TELEMETRY_ENTRIES))
  }
  if (input.baseUrl && input.baseUrl.trim().length > 0) {
    applyTo(
      touchTelemetryBucket(
        endpointCacheTelemetryMap,
        runtimeAdapter.normalizePsionicProbeCacheKey(input.baseUrl),
        MAX_ENDPOINT_TELEMETRY_ENTRIES
      )
    )
  }
}

export function getSessionCacheTelemetry(
  sessionId: string | undefined
): SessionCacheTelemetrySnapshot | undefined {
  const sid = sessionId?.trim()
  if (!sid) return undefined
  const rec = sessionCacheTelemetryMap.get(sid)
  return rec ? toTelemetrySnapshot(rec) : undefined
}

export function getEndpointCacheTelemetry(
  baseUrl: string | undefined,
  runtimeAdapter: ProviderRuntimeAdapter = LOCAL_ONLY_PROVIDER_RUNTIME_ADAPTER
): SessionCacheTelemetrySnapshot | undefined {
  if (!baseUrl || baseUrl.trim().length === 0) return undefined
  const rec = endpointCacheTelemetryMap.get(runtimeAdapter.normalizePsionicProbeCacheKey(baseUrl))
  return rec ? toTelemetrySnapshot(rec) : undefined
}

export function clearSessionCacheTelemetry(sessionId: string | undefined): void {
  const sid = sessionId?.trim()
  if (sid) sessionCacheTelemetryMap.delete(sid)
}

export function resetAllSessionCacheTelemetryForTests(): void {
  sessionCacheTelemetryMap.clear()
  endpointCacheTelemetryMap.clear()
}

export type ProviderRecoveryMode = "escape-attractor" | "fresh-prefill"
export const INTERRUPTED_TOOL_RESULT_CONTENT = "[Request interrupted by user for tool use]"
export const USER_INTERRUPTED_TURN_NOTE = "[Request interrupted by user]"

export function serializeOpenAiMessages(
  messages: ReadonlyArray<ChatMessage>,
  preserveReasoning: boolean,
  targetEndpoint?: Pick<ChatEndpoint, "model" | "baseUrl"> & {
    readonly provider?: string | undefined
    readonly protocol?: ChatWireProtocol | undefined
    readonly supportsVision?: boolean | undefined
  },
  multimodalOptions?: SerializeMultimodalOptions,
  runtimeAdapter: ProviderRuntimeAdapter = LOCAL_ONLY_PROVIDER_RUNTIME_ADAPTER
): ReadonlyArray<object> {
  const targetSupportsVision =
    runtimeAdapter.cloud.cloudEnabled &&
    (targetEndpoint === undefined || isVisionCapableEndpoint(targetEndpoint, runtimeAdapter))
  if (targetSupportsVision) {
    return runtimeAdapter.cloud.serializeVisionOpenAiMessages(
      messages,
      preserveReasoning,
      targetEndpoint,
      multimodalOptions
    )
  }
  const localVisionSupported =
    targetEndpoint !== undefined && isLocalVisionCapableEndpoint(targetEndpoint)
  const isGeminiTarget =
    targetEndpoint !== undefined && isGeminiThoughtSignatureEndpoint(targetEndpoint)
  const targetModelId = targetEndpoint ? normalizeThoughtSignatureModelId(targetEndpoint.model) : ""
  const preparedMessages = stripImagesOutsideActiveWindow(
    messages,
    localVisionSupported
      ? {
          maxRecentMessages:
            multimodalOptions?.maxActiveImageMessages ?? DEFAULT_ACTIVE_IMAGE_WINDOW_MESSAGES,
          maxActiveImages: multimodalOptions?.maxActiveImages ?? DEFAULT_MAX_ACTIVE_IMAGES,
          reason: "stale_window"
        }
      : {
          maxRecentMessages: 0,
          maxActiveImages: 0,
          reason: "text_only_model"
        }
  )
  if (localVisionSupported && preparedMessages.some((m) => m.images && m.images.length > 0)) {
    const out: Array<object> = []
    let pendingToolImages: Array<{
      readonly toolName: string
      readonly image: ChatImageAttachment
    }> = []
    const flushToolImages = (): void => {
      if (pendingToolImages.length === 0) return
      const parts: Array<object> = []
      for (const entry of pendingToolImages) {
        const label = entry.image.label?.trim() || entry.toolName
        parts.push({ type: "text", text: `[Attached image from ${entry.toolName}: ${label}]` })
        parts.push({
          type: "image_url",
          image_url: { url: `data:${entry.image.mediaType};base64,${entry.image.dataBase64}` }
        })
      }
      out.push({ role: "user", content: parts })
      pendingToolImages = []
    }
    for (const m of preparedMessages) {
      if (m.role !== "tool" && m.role !== "user" && pendingToolImages.length > 0) {
        flushToolImages()
      }
      if (m.role === "assistant" && m.toolCalls && m.toolCalls.length > 0) {
        out.push({
          role: "assistant",
          content: m.content.length > 0 ? m.content : null,
          ...(preserveReasoning && m.reasoningContent
            ? { reasoning_content: m.reasoningContent }
            : {}),
          tool_calls: m.toolCalls.map((tc) => ({
            id: tc.id,
            type: "function" as const,
            function: {
              name: tc.name,
              arguments: legalizeOpenAiToolCallArgumentsJson(tc.arguments)
            }
          }))
        })
        continue
      }
      if (m.role === "assistant") {
        const cleanedContent =
          m.content.length >= 36 ? stripTrailingRepetitionLoop(m.content) : m.content
        const contentWasPureLoop = m.content.trim().length > 0 && cleanedContent.trim().length === 0
        const cleanedReasoning =
          preserveReasoning && m.reasoningContent && !contentWasPureLoop
            ? stripTrailingRepetitionLoop(m.reasoningContent)
            : ""
        const hasReasoning =
          preserveReasoning &&
          cleanedReasoning.trim().length > 0 &&
          !detectReasoningRepetitionLoop(cleanedReasoning)
        out.push({
          role: "assistant",
          content: contentWasPureLoop ? USER_INTERRUPTED_TURN_NOTE : cleanedContent,
          ...(hasReasoning ? { reasoning_content: cleanedReasoning } : {})
        })
        continue
      }
      if (m.role === "tool") {
        out.push({ role: "tool", tool_call_id: m.toolCallId ?? "call_0", content: m.content })
        if (m.images && m.images.length > 0) {
          for (const image of m.images) {
            pendingToolImages.push({ toolName: m.toolName ?? "read", image })
          }
        }
        continue
      }
      if (m.role === "system") {
        const cleanedSys = stripSystemPromptDynamicBoundary(m.content)
        if (cleanedSys.trim().length > 0) out.push({ role: "system", content: cleanedSys })
        continue
      }
      if (
        m.role === "user" &&
        ((m.images && m.images.length > 0) || pendingToolImages.length > 0)
      ) {
        const parts: Array<object> = []
        for (const entry of pendingToolImages) {
          const label = entry.image.label?.trim() || entry.toolName
          parts.push({ type: "text", text: `[Attached image from ${entry.toolName}: ${label}]` })
          parts.push({
            type: "image_url",
            image_url: { url: `data:${entry.image.mediaType};base64,${entry.image.dataBase64}` }
          })
        }
        pendingToolImages = []
        if (m.content.length > 0) parts.push({ type: "text", text: m.content })
        for (const img of m.images ?? []) {
          parts.push({
            type: "image_url",
            image_url: { url: `data:${img.mediaType};base64,${img.dataBase64}` }
          })
        }
        out.push({ role: "user", content: parts })
        continue
      }
      out.push({ role: m.role, content: m.content })
    }
    flushToolImages()
    return out
  }
  return preparedMessages.flatMap((m): ReadonlyArray<object> => {
    if (m.role === "system") {
      const cleanedSys = stripSystemPromptDynamicBoundary(m.content)
      return cleanedSys.trim().length > 0 ? [{ role: "system", content: cleanedSys }] : []
    }
    if (m.role === "assistant" && m.toolCalls && m.toolCalls.length > 0) {
      const wireToolCalls: ReadonlyArray<OpenAiWireToolCall> = m.toolCalls.map((tc) => ({
        id: tc.id,
        type: "function",
        function: {
          name: tc.name,
          arguments: legalizeOpenAiToolCallArgumentsJson(tc.arguments)
        },
        ...(shouldReplayThoughtSignature(
          tc.thoughtSignature,
          tc.thoughtSignatureModelId,
          isGeminiTarget,
          targetModelId
        )
          ? { extra_content: { google: { thought_signature: tc.thoughtSignature } } }
          : {})
      }))
      return [
        {
          role: "assistant",
          content: m.content.length > 0 ? m.content : null,
          ...(preserveReasoning && m.reasoningContent
            ? { reasoning_content: m.reasoningContent }
            : {}),
          ...(shouldReplayThoughtSignature(
            m.thoughtSignature,
            m.thoughtSignatureModelId,
            isGeminiTarget,
            targetModelId
          )
            ? { extra_content: { google: { thought_signature: m.thoughtSignature } } }
            : {}),
          tool_calls: wireToolCalls
        } satisfies OpenAiAssistantToolCallMessage
      ]
    }
    if (m.role === "assistant") {
      const cleanedContent =
        m.content.length >= 36 ? stripTrailingRepetitionLoop(m.content) : m.content
      const contentWasPureLoop = m.content.trim().length > 0 && cleanedContent.trim().length === 0
      const cleanedReasoning =
        preserveReasoning && m.reasoningContent && !contentWasPureLoop
          ? stripTrailingRepetitionLoop(m.reasoningContent)
          : ""
      const hasReasoning =
        preserveReasoning &&
        cleanedReasoning.trim().length > 0 &&
        !detectReasoningRepetitionLoop(cleanedReasoning)
      const hasSig = shouldReplayThoughtSignature(
        m.thoughtSignature,
        m.thoughtSignatureModelId,
        isGeminiTarget,
        targetModelId
      )
      return [
        {
          role: "assistant",
          content: contentWasPureLoop ? USER_INTERRUPTED_TURN_NOTE : cleanedContent,
          ...(hasReasoning ? { reasoning_content: cleanedReasoning } : {}),
          ...(hasSig
            ? { extra_content: { google: { thought_signature: m.thoughtSignature } } }
            : {})
        }
      ]
    }
    if (m.role === "tool") {
      return [{ role: "tool", tool_call_id: m.toolCallId ?? "call_0", content: m.content }]
    }
    return [{ role: m.role, content: m.content }]
  })
}

export interface AbortedTurnCommitInput {
  readonly turnEntries: ReadonlyArray<ChatMessage>
  readonly partialAssistantText?: string | undefined
  readonly partialAssistantReasoning?: string | undefined
  readonly partialToolCalls?: ReadonlyArray<ChatToolCall> | undefined
  readonly interruptedResultText?: string | undefined
  readonly includeUserInterruptNote?: boolean | undefined
}

export interface AbortedTurnCommitResult {
  readonly committedMessages: ReadonlyArray<ChatMessage>
  readonly synthesizedToolCallIds: ReadonlyArray<string>
  readonly preservedToolResultCount: number
  readonly preservedPartialAssistant: boolean
}

export function buildAbortedTurnHistoryCommit(
  input: AbortedTurnCommitInput
): AbortedTurnCommitResult {
  const interruptedText = input.interruptedResultText?.trim() || INTERRUPTED_TOOL_RESULT_CONTENT
  const working: Array<ChatMessage> = input.turnEntries
    .filter((m) => m.role !== "system")
    .map((m) => ({ ...m }))
  const rawPartialText = input.partialAssistantText ?? ""
  const rawPartialReasoning = input.partialAssistantReasoning ?? ""
  const partialCalls = input.partialToolCalls ?? []
  const partialText =
    rawPartialText.length >= 36 ? stripTrailingRepetitionLoop(rawPartialText) : rawPartialText
  const cleanedPartialReasoning =
    rawPartialReasoning.length >= 36
      ? stripTrailingRepetitionLoop(rawPartialReasoning)
      : rawPartialReasoning
  const partialReasoning =
    partialText.trim().length > 0 || partialCalls.length > 0
      ? detectReasoningRepetitionLoop(cleanedPartialReasoning)
        ? ""
        : cleanedPartialReasoning
      : ""
  const hasPartial =
    partialText.trim().length > 0 || partialReasoning.length > 0 || partialCalls.length > 0
  let preservedPartialAssistant = false
  if (hasPartial) {
    const tail = working[working.length - 1]
    const alreadyHasSameCalls =
      tail?.role === "assistant" &&
      partialCalls.length > 0 &&
      tail.toolCalls !== undefined &&
      partialCalls.every((pc) => tail.toolCalls!.some((tc) => tc.id === pc.id))
    const alreadyHasSameText =
      tail?.role === "assistant" &&
      partialCalls.length === 0 &&
      partialText.length > 0 &&
      tail.content === partialText
    if (!alreadyHasSameCalls && !alreadyHasSameText) {
      working.push({
        role: "assistant",
        content: partialText,
        ...(partialReasoning.length > 0 ? { reasoningContent: partialReasoning } : {}),
        ...(partialCalls.length > 0 ? { toolCalls: [...partialCalls] } : {})
      })
    }
    preservedPartialAssistant = true
  } else {
    preservedPartialAssistant = working.some((m) => m.role === "assistant")
  }
  const committed: Array<ChatMessage> = []
  const synthesizedToolCallIds: Array<string> = []
  let preservedToolResultCount = 0
  for (let i = 0; i < working.length;) {
    const msg = working[i]!
    if (msg.role === "assistant" && msg.toolCalls && msg.toolCalls.length > 0) {
      let j = i + 1
      const realResultsById = new Map<string, ChatMessage>()
      while (j < working.length && working[j]!.role === "tool") {
        const toolMsg = working[j]!
        if (toolMsg.toolCallId && !realResultsById.has(toolMsg.toolCallId)) {
          realResultsById.set(toolMsg.toolCallId, toolMsg)
        }
        j += 1
      }
      committed.push(msg)
      for (const call of msg.toolCalls) {
        const existingResult = realResultsById.get(call.id)
        if (existingResult) {
          committed.push(existingResult)
          preservedToolResultCount += 1
        } else {
          committed.push({
            role: "tool",
            toolCallId: call.id,
            toolName: call.name,
            content: interruptedText
          })
          synthesizedToolCallIds.push(call.id)
        }
      }
      i = j
      continue
    }
    if (msg.role !== "tool") committed.push(msg)
    i += 1
  }
  if (
    input.includeUserInterruptNote &&
    committed.length > 0 &&
    committed[committed.length - 1]!.role === "user"
  ) {
    committed.push({ role: "assistant", content: USER_INTERRUPTED_TURN_NOTE })
  }
  return {
    committedMessages: committed,
    synthesizedToolCallIds,
    preservedToolResultCount,
    preservedPartialAssistant
  }
}

export const isRetryableHttpStatus = ModelRetry.isRetryableHttpStatus
export const isRetryableNetworkError = ModelRetry.isRetryableNetworkError
export const parseRetryAfterMs = ModelRetry.parseRetryAfterMs
export const computeRetryDelayMs = ModelRetry.computeRetryDelayMs
export const makeProviderRetrySchedule = ModelRetry.makeProviderRetrySchedule

export type AmbientEffectRunner = <A, E>(
  effect: Effect.Effect<A, E>,
  options?: { readonly signal?: AbortSignal | undefined }
) => Promise<A>

export function sleepAbortable(
  ms: number,
  signal: AbortSignal,
  runEffect?: AmbientEffectRunner
): Promise<void> {
  if (signal.aborted) {
    return Promise.reject(new DOMException("Aborted", "AbortError"))
  }
  if (ms <= 0) return Promise.resolve()
  if (runEffect) {
    return runEffect(Effect.sleep(Duration.millis(ms)), { signal })
  }
  return delayTimerMs(ms, undefined, { signal })
}

export const DEFAULT_OPENCODE_SESSION_ID = `ses_psi_${process.pid}`

export interface BuildProviderRequestSpecExtraOptions extends ResolveStrictToolsOptions {
  readonly structuralTag?: StructuralTagSpec | undefined
  readonly disablePreviousResponseId?: boolean | undefined
  readonly disableResponsesStore?: boolean | undefined
  readonly onWireNegotiated?: ((info: { readonly wireVersion: 1 | 2 }) => void) | undefined
  readonly runtimeAdapter?: ProviderRuntimeAdapter | undefined
}

export function isCompleteJsonObjectArgs(raw: string): boolean {
  const trimmed = raw.trim()
  return trimmed.length > 0 && Option.isSome(decodeJsonRecordString(trimmed))
}

export type DispatchedSseItem =
  | {
      readonly kind: "data"
      readonly eventName?: string | undefined
      readonly data: string
    }
  | {
      readonly kind: "oa_decoder"
      readonly frame: PsionicWireDecoderFrame
    }

export function createPsionicSseFramer(options: {
  readonly provider: string
  readonly isAnthropic: boolean
  readonly enableOaDecoder?: boolean | undefined
  readonly onOaStatus: (
    status: PsionicQwen4SseStatus,
    rawFields?: Readonly<Record<string, unknown>>
  ) => void
}) {
  const dispatched: Array<DispatchedSseItem> = []
  let lineBuffer = ""
  const parser = Sse.makeParser((event) => {
    if (
      event._tag === "Event" &&
      event.data.length > 0 &&
      event.data !== "null" &&
      event.data !== ": keepalive"
    ) {
      dispatched.push({
        kind: "data",
        ...(event.event && event.event !== "message" ? { eventName: event.event } : {}),
        data: event.data
      })
    }
  })
  const feedRaw = (text: string): void => {
    const sseError = parser.feed(text)
    if (sseError !== undefined) {
      throw new ChatProviderError({ provider: options.provider, message: sseError.message })
    }
  }
  const processCompleteLine = (line: string): void => {
    if (!options.isAnthropic && line.startsWith(": oa-status ")) {
      const status = parsePsionicQwen4SseStatusLine(line)
      if (status !== null) {
        const jsonBody = line.slice(": oa-status ".length).trim()
        const rawRec = Option.getOrUndefined(decodeJsonRecordString(jsonBody))
        options.onOaStatus(status, rawRec)
      }
      return
    }
    if (!options.isAnthropic && line.startsWith(": oa-decoder ")) {
      if (options.enableOaDecoder) {
        const frame = parsePsionicWireDecoderLine(line)
        if (frame !== undefined) {
          dispatched.push({ kind: "oa_decoder", frame })
        }
      }
      return
    }
    if (line.length === 0) {
      feedRaw("\n")
      return
    }
    if (line.startsWith("data:")) {
      const payload = line.slice(5).trim()
      const completeSingleLine =
        payload === "[DONE]" || (payload.startsWith("{") && payload.endsWith("}"))
      feedRaw(completeSingleLine ? `${line}\n\n` : `${line}\n`)
      return
    }
    feedRaw(`${line}\n`)
  }
  return {
    push(chunkText: string): ReadonlyArray<DispatchedSseItem> {
      lineBuffer += chunkText
      let nl = lineBuffer.indexOf("\n")
      while (nl !== -1) {
        const line = lineBuffer.slice(0, nl).replace(/\r$/, "")
        lineBuffer = lineBuffer.slice(nl + 1)
        nl = lineBuffer.indexOf("\n")
        processCompleteLine(line)
      }
      return dispatched.splice(0)
    },
    flush(): ReadonlyArray<DispatchedSseItem> {
      if (lineBuffer.length > 0) {
        const tail = lineBuffer.replace(/\r$/, "")
        lineBuffer = ""
        processCompleteLine(tail)
      }
      feedRaw("\n")
      return dispatched.splice(0)
    }
  }
}

export function finalizeToolCallAccumulator(
  acc: MutableToolCallAccumulator,
  endpointNormalizedModel: string
): ChatToolCall {
  return {
    id: acc.id,
    name: acc.name,
    arguments: acc.arguments.trim().length > 0 ? acc.arguments : "{}",
    ...(acc.kind ? { kind: acc.kind } : {}),
    ...(acc.thoughtSignature
      ? {
          thoughtSignature: acc.thoughtSignature,
          thoughtSignatureModelId: acc.thoughtSignatureModelId ?? endpointNormalizedModel
        }
      : {})
  }
}

export function* yieldNonStreamingTurnEvents(
  result: NonStreamingChatTurnResult
): Generator<ChatTurnEvent> {
  if (result.reasoning.length > 0) {
    yield ChatTurnEvent.cases.ReasoningDelta.make({ text: result.reasoning })
  }
  if (result.text.length > 0) {
    yield ChatTurnEvent.cases.Delta.make({ text: result.text })
  }
  for (let i = 0; i < result.toolCalls.length; i += 1) {
    yield ChatTurnEvent.cases.ToolCallReady.make({ index: i, call: result.toolCalls[i]! })
  }
  yield ChatTurnEvent.cases.Done.make({
    text: result.text,
    reasoning: result.reasoning,
    ...(result.reasoningEncryptedContent !== undefined
      ? { reasoningEncryptedContent: result.reasoningEncryptedContent }
      : {}),
    ...(result.reasoningItemId !== undefined ? { reasoningItemId: result.reasoningItemId } : {}),
    ...(result.usage !== undefined ? { usage: result.usage } : {}),
    ...(result.metrics !== undefined ? { metrics: result.metrics } : {}),
    ...(result.toolCalls.length > 0 ? { toolCalls: [...result.toolCalls] } : {}),
    ...(result.thoughtSignature !== undefined ? { thoughtSignature: result.thoughtSignature } : {}),
    ...(result.thoughtSignatureModelId !== undefined
      ? { thoughtSignatureModelId: result.thoughtSignatureModelId }
      : {}),
    ...(result.finishReason !== undefined ? { finishReason: result.finishReason } : {})
  })
}

export interface PendingPrewarmDebounce {
  readonly cancel: () => void
}

export interface ActivePsionicPrewarmSnapshot {
  readonly baseUrl: string
  readonly key: string
  readonly model: string
  readonly startedAtMs: number
  readonly approxTokens: number
  readonly expectedDurationMs: number
}

interface InFlightPsionicPrewarm extends ActivePsionicPrewarmSnapshot {
  readonly promise: Promise<void>
}

export const prewarmTimers = new Map<string, PendingPrewarmDebounce>()
export const prewarmControllers = new Map<string, AbortController>()
export const inFlightPrewarms = new Map<string, InFlightPsionicPrewarm>()
export const prewarmStateListeners = new Set<
  (baseUrl: string, active: ActivePsionicPrewarmSnapshot | undefined) => void
>()
export const completedPrewarmTtl = new Map<string, number>()

let cachedPreferenceStrictTools:
  | {
      readonly adapter: ProviderRuntimeAdapter
      readonly homeDir: string
      readonly value: boolean | undefined
      readonly expiresAt: number
    }
  | undefined

function readCachedStrictToolsPreference(
  homeDir: string | undefined,
  runtimeAdapter: ProviderRuntimeAdapter
): boolean | undefined {
  const targetHome = homeDir ?? os.homedir()
  const now = Date.now()
  if (
    cachedPreferenceStrictTools &&
    cachedPreferenceStrictTools.adapter === runtimeAdapter &&
    cachedPreferenceStrictTools.homeDir === targetHome &&
    now < cachedPreferenceStrictTools.expiresAt
  ) {
    return cachedPreferenceStrictTools.value
  }
  const value = runtimeAdapter.readStoredStrictToolsPreference(targetHome)
  cachedPreferenceStrictTools = {
    adapter: runtimeAdapter,
    homeDir: targetHome,
    value,
    expiresAt: now + 2_000
  }
  return value
}

export function clearPsionicPrefixSeedCacheForTests(): void {
  completedPrewarmTtl.clear()
  endpointServerInfoSummaryCache.clear()
  endpointServerInfoNegativeCache.clear()
  clearResponsesServerInfoCache()
  strictToolsRejectedEndpoints.clear()
  responsesStoreRejectedEndpoints.clear()
  responsesChainStateCache.clear()
  cachedPreferenceStrictTools = undefined
}

export function isPsionicStrictToolsOptedOut(
  options?: ResolveStrictToolsOptions,
  runtimeAdapter: ProviderRuntimeAdapter = LOCAL_ONLY_PROVIDER_RUNTIME_ADAPTER
): boolean {
  if (options?.strictTools !== undefined) {
    return options.strictTools === false
  }
  const envOverride = parseStrictToolsEnvOverride(options?.env)
  if (envOverride !== undefined) {
    return envOverride === false
  }
  return readCachedStrictToolsPreference(options?.homeDir, runtimeAdapter) === false
}

export function supportsStrictToolsEndpoint(
  endpoint: Pick<ChatEndpoint, "protocol" | "baseUrl"> & {
    readonly model?: string | undefined
    readonly strictTools?: boolean | undefined
  },
  options?: ResolveStrictToolsOptions,
  runtimeAdapter: ProviderRuntimeAdapter = LOCAL_ONLY_PROVIDER_RUNTIME_ADAPTER
): boolean {
  if (endpoint.protocol === "anthropic") return false
  if (isPsionicStrictToolsOptedOut(options, runtimeAdapter)) return false
  if (endpoint.strictTools === false) return false
  const key = runtimeAdapter.normalizePsionicProbeCacheKey(endpoint.baseUrl)
  if (strictToolsRejectedEndpoints.has(key)) return false
  if (options?.strictTools === true || endpoint.strictTools === true) return true
  if (endpoint.model !== undefined && isCloudPq4aModelId(endpoint.model)) return true
  const localProbed = runtimeAdapter.getCachedPsionicServerInfo(endpoint.baseUrl)?.info
  if (localProbed?.capabilities?.strict_tools !== undefined) {
    return localProbed.capabilities.strict_tools === true
  }
  const summary = getCachedEndpointServerInfo(endpoint.baseUrl, runtimeAdapter)
  if (summary?.capabilities?.strictTools !== undefined) {
    return summary.capabilities.strictTools === true
  }
  return false
}

export function supportsStructuralTagEndpoint(
  endpoint: Pick<ChatEndpoint, "protocol" | "baseUrl">,
  options?: ResolveStrictToolsOptions,
  runtimeAdapter: ProviderRuntimeAdapter = LOCAL_ONLY_PROVIDER_RUNTIME_ADAPTER
): boolean {
  if (endpoint.protocol === "anthropic") return false
  if (isPsionicStrictToolsOptedOut(options, runtimeAdapter)) return false
  const key = runtimeAdapter.normalizePsionicProbeCacheKey(endpoint.baseUrl)
  if (strictToolsRejectedEndpoints.has(key)) return false
  const localProbed = runtimeAdapter.getCachedPsionicServerInfo(endpoint.baseUrl)?.info
  if (localProbed?.capabilities?.structural_tag !== undefined) {
    return localProbed.capabilities.structural_tag === true
  }
  const summary = getCachedEndpointServerInfo(endpoint.baseUrl, runtimeAdapter)
  if (summary?.capabilities?.structuralTag !== undefined) {
    return summary.capabilities.structuralTag === true
  }
  return false
}
