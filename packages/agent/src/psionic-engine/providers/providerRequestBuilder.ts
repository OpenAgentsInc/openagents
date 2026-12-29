import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import {
  buildPsionicCoaxSymbols,
  type Qwen4WorkspaceContextSnippet
} from "../../providers/qwen4WorkspaceContext.ts"
import { isZeratulStrategyModelId } from "../contracts.ts"
import { stripImagesOutsideActiveWindow } from "../compaction/sharedHelpers.ts"
import {
  PSIONIC_WIRE_HEADER,
  PSIONIC_WIRE_V2,
  buildResponsesRequestBody,
  isPsionicWireV2Header,
  isResponsesPreviousNotFoundError,
  isValidStructuralTagSpec,
  type StructuralTagSpec
} from "../responses/index.ts"
import {
  ChatEndpoint,
  ChatMessage,
  ChatProviderError,
  assertEndpointRoutingConsistency,
  isCloudPq4aModelId,
  isGeminiThoughtSignatureEndpoint,
  isLocalPsionicGlimmerEndpoint,
  isLocalPsionicNemochonkEndpoint,
  isLocalPsionicQwen4Endpoint,
  isSupportedLocalMuseGlimmerModel,
  normalizeBaseUrl,
  shouldNegotiatePsionicWireV2
} from "./chatProviderTypesAndProbes.ts"
import {
  DEFAULT_OPENCODE_SESSION_ID,
  completedPrewarmTtl,
  inFlightPrewarms,
  parseNonStreamingCompletionResponse,
  prewarmControllers,
  prewarmStateListeners,
  prewarmTimers,
  recordProviderCacheTelemetry,
  serializeOpenAiMessages,
  serializeOpenAiToolChoice,
  supportsStrictToolsEndpoint,
  supportsStructuralTagEndpoint,
  type ActivePsionicPrewarmSnapshot,
  type BuildProviderRequestSpecExtraOptions,
  type NonStreamingChatTurnResult,
  type ProviderRecoveryMode
} from "./openaiChatWire.ts"
import {
  LOCAL_ONLY_PROVIDER_RUNTIME_ADAPTER,
  ProviderRuntimeService,
  type ProviderRuntimeAdapter
} from "./providerRuntimeService.ts"
import {
  DEFAULT_ACTIVE_IMAGE_WINDOW_MESSAGES,
  DEFAULT_MAX_ACTIVE_IMAGES,
  DEFAULT_REASONING_EFFORT,
  ReasoningEffortProfile,
  buildResponsesChainCacheKey,
  computeMessagesChainDigest,
  formatProviderHttpErrorMessage,
  isStrictOrStructuralTagHttp400,
  isVisionCapableEndpoint,
  isWireNamedToolChoice,
  markStrictToolsUnsupportedForEndpoint,
  recordResponsesChainWatermark,
  responsesChainStateCache,
  responsesStoreRejectedEndpoints,
  serializeOpenAiWireTools,
  stripSystemPromptDynamicBoundary,
  supportsResponsesStoreEndpoint,
  type OpenAiRequestBody,
  type ProviderToolWireDefinition,
  type ResolveStrictToolsOptions,
  type ResponsesChainAttemptMeta,
  type WireToolChoice
} from "./systemPromptAndWireConfig.ts"

export interface BuiltProviderRequestSpec {
  readonly isAnthropic: boolean
  readonly url: string
  readonly headers: Headers
  readonly body: string
  readonly systemMessages: string
  readonly usedStrictTools: boolean
  readonly usedStructuralTag: boolean
  readonly usedResponsesStore?: boolean | undefined
  readonly responsesChainAttempt?: ResponsesChainAttemptMeta | undefined
}

export function buildProviderRequestSpec(
  endpoint: ChatEndpoint,
  messages: ReadonlyArray<ChatMessage>,
  tools: ReadonlyArray<ProviderToolWireDefinition>,
  toolChoice: WireToolChoice | undefined,
  reasoningEffort: ReasoningEffortProfile | undefined,
  workspaceSnippets: ReadonlyArray<Qwen4WorkspaceContextSnippet> | undefined,
  stream: boolean = true,
  sessionId?: string | undefined,
  recoveryMode?: ProviderRecoveryMode | undefined,
  maxOutputTokens?: number | undefined,
  extraOptions?: BuildProviderRequestSpecExtraOptions | undefined
): BuiltProviderRequestSpec {
  const runtimeAdapter = extraOptions?.runtimeAdapter ?? LOCAL_ONLY_PROVIDER_RUNTIME_ADAPTER
  assertEndpointRoutingConsistency(endpoint)
  const isAnthropic = endpoint.protocol === "anthropic"
  const isResponses = endpoint.protocol === "openai-responses"
  const normalizedBaseUrl = normalizeBaseUrl(endpoint.baseUrl)
  const url = isAnthropic
    ? `${normalizedBaseUrl}/messages`
    : isResponses
      ? `${normalizedBaseUrl}/responses`
      : `${normalizedBaseUrl}/chat/completions`
  const headers = new Headers({
    "content-type": "application/json",
    accept: stream ? "text/event-stream" : "application/json"
  })
  if (endpoint.headers) {
    for (const [key, value] of Object.entries(endpoint.headers)) {
      headers.set(key, value)
    }
  }
  const sessionHeaderName =
    endpoint.sessionHeader ??
    (runtimeAdapter.cloud.isOpenCodeInferenceUrl(normalizedBaseUrl)
      ? "x-opencode-session"
      : undefined)
  if (sessionHeaderName) {
    headers.set(sessionHeaderName, sessionId?.trim() || DEFAULT_OPENCODE_SESSION_ID)
  }
  const systemMessages = messages
    .filter((m) => m.role === "system")
    .map((m) => m.content)
    .join("\n\n")
  if (isAnthropic) {
    const anthropicSpec = runtimeAdapter.cloud.buildAnthropicRequestSpec({
      endpoint,
      normalizedBaseUrl,
      headers,
      messages,
      systemMessages,
      tools,
      toolChoice,
      reasoningEffort,
      stream
    })
    return {
      ...anthropicSpec,
      usedStrictTools: false,
      usedStructuralTag: false
    }
  }
  if (endpoint.apiKey) {
    headers.set("authorization", `Bearer ${endpoint.apiKey}`)
  }
  runtimeAdapter.cloud.applyCloudPsionicWireHeaders(headers, endpoint)
  if (shouldNegotiatePsionicWireV2(endpoint, runtimeAdapter) && !headers.has(PSIONIC_WIRE_HEADER)) {
    headers.set(PSIONIC_WIRE_HEADER, PSIONIC_WIRE_V2)
  }
  const isLocalQwen4 = isLocalPsionicQwen4Endpoint(endpoint)
  const isLocalNemochonk = isLocalPsionicNemochonkEndpoint(endpoint)
  const isLocalGlimmer = isLocalPsionicGlimmerEndpoint(endpoint)
  const isLocalMetal = isLocalQwen4 || isLocalNemochonk || isLocalGlimmer
  const localMaxOut = isLocalGlimmer ? 16384 : 8192
  const isDeepSeek = endpoint.model.toLowerCase().includes("deepseek")
  const effectiveStructuralTag =
    extraOptions?.structuralTag !== undefined &&
    supportsStructuralTagEndpoint(endpoint, extraOptions, runtimeAdapter) &&
    isValidStructuralTagSpec(extraOptions.structuralTag)
      ? extraOptions.structuralTag
      : undefined
  const strictToolsEnabled =
    effectiveStructuralTag !== undefined
      ? false
      : supportsStrictToolsEndpoint(endpoint, extraOptions, runtimeAdapter)
  if (isResponses) {
    const includeImages = isVisionCapableEndpoint(endpoint, runtimeAdapter)
    const preparedMessages = stripImagesOutsideActiveWindow(
      messages,
      includeImages
        ? {
            maxRecentMessages: DEFAULT_ACTIVE_IMAGE_WINDOW_MESSAGES,
            maxActiveImages: DEFAULT_MAX_ACTIVE_IMAGES,
            reason: "stale_window"
          }
        : {
            maxRecentMessages: 0,
            maxActiveImages: 0,
            reason: "text_only_model"
          }
    )
    const responsesEffort = isLocalQwen4
      ? (reasoningEffort ?? DEFAULT_REASONING_EFFORT) === "auto"
        ? "medium"
        : (reasoningEffort ?? DEFAULT_REASONING_EFFORT)
      : isLocalNemochonk
        ? (reasoningEffort ?? DEFAULT_REASONING_EFFORT) === "auto" ||
          reasoningEffort === "low" ||
          reasoningEffort === "off"
          ? "low"
          : reasoningEffort === "xhigh"
            ? "max"
            : "high"
        : isLocalGlimmer
          ? (reasoningEffort ?? DEFAULT_REASONING_EFFORT) === "auto"
            ? "medium"
            : reasoningEffort === "off"
              ? "low"
              : (reasoningEffort ?? DEFAULT_REASONING_EFFORT)
          : runtimeAdapter.cloud.resolveCloudOpenAiReasoningEffort(
              normalizedBaseUrl,
              isDeepSeek,
              reasoningEffort
            )
    const resolvedMaxOut = maxOutputTokens ?? (isLocalMetal ? localMaxOut : undefined)
    const isZeratulCrafted =
      endpoint.executionStrategy === "zeratul-crafted" ||
      isZeratulStrategyModelId(endpoint.model)
    const wireModel =
      isLocalQwen4 && isZeratulStrategyModelId(endpoint.model)
        ? "local/pq4a"
        : endpoint.model
    const storeEnabled =
      !isZeratulCrafted &&
      extraOptions?.disableResponsesStore !== true &&
      recoveryMode !== "fresh-prefill" &&
      maxOutputTokens !== 0 &&
      supportsResponsesStoreEndpoint(endpoint, runtimeAdapter)
    let previousResponseId: string | undefined
    let deltaFromIndex: number | undefined
    let responsesChainAttempt: ResponsesChainAttemptMeta | undefined
    if (storeEnabled) {
      const chainKey = buildResponsesChainCacheKey(endpoint, sessionId, runtimeAdapter)
      const preparedDigest = computeMessagesChainDigest(preparedMessages)
      if (extraOptions?.disablePreviousResponseId !== true) {
        const prev = responsesChainStateCache.get(chainKey)
        const watermark = prev ? prev.sentMessageCount + 1 : 0
        if (prev && preparedMessages.length > watermark) {
          const prefixDigest = computeMessagesChainDigest(
            preparedMessages.slice(0, prev.sentMessageCount)
          )
          const boundaryAsst = preparedMessages[prev.sentMessageCount]
          const boundaryToolIds = (boundaryAsst?.toolCalls ?? []).map((tc) => tc.id).join("\x1f")
          const expectedToolIds = prev.assistantToolCallIds.join("\x1f")
          const deltaHasSystem = preparedMessages.slice(watermark).some((m) => m.role === "system")
          if (
            prefixDigest === prev.sentDigest &&
            boundaryAsst?.role === "assistant" &&
            boundaryToolIds === expectedToolIds &&
            !deltaHasSystem
          ) {
            previousResponseId = prev.responseId
            deltaFromIndex = watermark
          }
        }
      }
      responsesChainAttempt = {
        chainKey,
        ...(previousResponseId !== undefined ? { usedPreviousResponseId: previousResponseId } : {}),
        preparedCount: preparedMessages.length,
        preparedDigest
      }
    }
    const responsesPayload = buildResponsesRequestBody({
      model: wireModel,
      messages: preparedMessages,
      tools,
      toolChoice,
      reasoningEffort: responsesEffort,
      stream,
      store: storeEnabled,
      ...(previousResponseId !== undefined ? { previousResponseId } : {}),
      ...(deltaFromIndex !== undefined ? { deltaFromIndex } : {}),
      preserveReasoning: true,
      includeImages,
      strictTools: strictToolsEnabled,
      ...(effectiveStructuralTag !== undefined ? { structuralTag: effectiveStructuralTag } : {}),
      ...(resolvedMaxOut !== undefined ? { maxOutputTokens: resolvedMaxOut } : {}),
      ...(isLocalMetal
        ? {
            temperature: recoveryMode !== undefined ? 0.35 : 0,
            topP: 0.95
          }
        : {})
    })
    const usedStrictTools =
      responsesPayload.tools?.some((t) => t.type === "function" && t.strict === true) ?? false
    return {
      isAnthropic: false,
      url,
      headers,
      body: JSON.stringify(responsesPayload),
      systemMessages,
      usedStrictTools,
      usedStructuralTag: responsesPayload.structural_tag !== undefined,
      usedResponsesStore: storeEnabled,
      ...(responsesChainAttempt !== undefined ? { responsesChainAttempt } : {})
    }
  }
  const isGeminiEndpoint = isGeminiThoughtSignatureEndpoint(endpoint)
  const isZeratulCloudPq4a =
    endpoint.executionStrategy === "zeratul-crafted" && isCloudPq4aModelId(endpoint.model)
  const cloudMaxTokens = isGeminiEndpoint
    ? reasoningEffort === "high" || reasoningEffort === "xhigh"
      ? 65536
      : 32768
    : isZeratulCloudPq4a
      ? tools.length === 0
        ? 2048
        : reasoningEffort === "high" || reasoningEffort === "xhigh"
          ? 8192
          : 4096
      : reasoningEffort === "high" || reasoningEffort === "xhigh"
        ? 32768
        : 16384
  const resolvedOpenAiMaxTokens = maxOutputTokens ?? (isLocalMetal ? localMaxOut : cloudMaxTokens)
  const wireOpenAiModel =
    isLocalQwen4 && isZeratulStrategyModelId(endpoint.model)
      ? "local/pq4a"
      : endpoint.model
  const openAiPayload: OpenAiRequestBody = {
    model: wireOpenAiModel,
    max_tokens: resolvedOpenAiMaxTokens,
    ...(maxOutputTokens === 0 ? { max_new_tokens: 0 } : {}),
    stream,
    ...(stream ? { stream_options: { include_usage: true } } : {}),
    messages: serializeOpenAiMessages(
      messages,
      isLocalMetal || isDeepSeek,
      endpoint,
      undefined,
      runtimeAdapter
    )
  }
  let usedStrictTools = false
  let effectiveOpenAiToolChoice: WireToolChoice | undefined
  if (tools.length > 0) {
    const serializedTools = serializeOpenAiWireTools(tools, { strictTools: strictToolsEnabled })
    openAiPayload.tools = serializedTools
    usedStrictTools = serializedTools.some((t) => t.function.strict === true)
    effectiveOpenAiToolChoice = serializeOpenAiToolChoice(toolChoice, serializedTools)
    if (effectiveOpenAiToolChoice !== undefined) {
      openAiPayload.tool_choice = effectiveOpenAiToolChoice
    }
  }
  if (effectiveStructuralTag !== undefined) {
    openAiPayload.structural_tag = effectiveStructuralTag
  }
  if (isLocalQwen4) {
    if (tools.length > 0 && effectiveOpenAiToolChoice !== "none") {
      openAiPayload.parallel_tool_calls = !isWireNamedToolChoice(effectiveOpenAiToolChoice)
    } else {
      // Zone-1 `FORCE_ANSWER` (`tools: []` or `toolChoice: "none"`): sampler-level stop guard
      // prevents `:8093` PQ4A from ever spilling raw `<tool_call>` / `<function=...>` XML.
      openAiPayload.stop = ["<tool_call>", "<function="]
    }
    openAiPayload.cache_prompt = recoveryMode === "fresh-prefill" ? false : true
    openAiPayload.preserve_thinking = true
    openAiPayload.decoder_harness = "balanced"
    openAiPayload.temperature = recoveryMode !== undefined ? 0.35 : 0
    openAiPayload.top_k = 40
    openAiPayload.top_p = 0.95
    openAiPayload.repeat_penalty = recoveryMode !== undefined ? 1.08 : 1.0
    openAiPayload.presence_penalty = recoveryMode !== undefined ? 0.35 : 0
    openAiPayload.frequency_penalty = recoveryMode !== undefined ? 0.15 : 0
    const wireEffort = reasoningEffort ?? DEFAULT_REASONING_EFFORT
    const resolvedLocalEffort = wireEffort === "auto" ? "medium" : wireEffort
    openAiPayload.reasoning_effort = resolvedLocalEffort
    if (
      resolvedLocalEffort === "medium" ||
      resolvedLocalEffort === "high" ||
      resolvedLocalEffort === "xhigh"
    ) {
      openAiPayload.in_place_effort = true
      openAiPayload.anchor_effort = "medium"
    }
    if (workspaceSnippets && workspaceSnippets.length > 0) {
      const coaxSymbols = buildPsionicCoaxSymbols(workspaceSnippets)
      if (coaxSymbols !== undefined) {
        openAiPayload.coax_symbols = coaxSymbols
      }
    }
  } else if (isLocalNemochonk) {
    openAiPayload.temperature = recoveryMode !== undefined ? 0.35 : 0
    openAiPayload.top_p = 0.95
    const wireEffort = reasoningEffort ?? DEFAULT_REASONING_EFFORT
    openAiPayload.reasoning_effort =
      wireEffort === "auto" || wireEffort === "low" || wireEffort === "off"
        ? "low"
        : wireEffort === "xhigh"
          ? "max"
          : "high"
  } else if (isLocalGlimmer) {
    openAiPayload.cache_prompt = recoveryMode === "fresh-prefill" ? false : true
    openAiPayload.temperature = recoveryMode !== undefined ? 0.35 : 0
    openAiPayload.top_p = 0.95
    const wireEffort = reasoningEffort ?? DEFAULT_REASONING_EFFORT
    openAiPayload.reasoning_effort =
      wireEffort === "auto" ? "medium" : wireEffort === "off" ? "low" : wireEffort
  } else {
    if (isCloudPq4aModelId(endpoint.model)) {
      openAiPayload.preserve_thinking = true
      if (isZeratulCloudPq4a) {
        // Zeratul System-One fast contract on Cloud TEE PQ4A: cap per-round thinking budget
        // at <= 1024 tokens so rounds never devolve into 4096-token hand-simulation walls.
        openAiPayload.thinking_budget = 1024
      }
    }
    const effectiveCloudReasoningEffort = isCloudPq4aModelId(endpoint.model)
      ? reasoningEffort === "off"
        ? "off"
        : isZeratulCloudPq4a
          ? tools.length > 0
            ? "medium"
            : "low"
          : reasoningEffort === undefined || reasoningEffort === "auto" || reasoningEffort === "low"
            ? tools.length > 0
              ? "medium"
              : "low"
            : reasoningEffort
      : reasoningEffort
    const cloudEffort = runtimeAdapter.cloud.resolveCloudOpenAiReasoningEffort(
      normalizedBaseUrl,
      isDeepSeek,
      effectiveCloudReasoningEffort
    )
    if (cloudEffort !== undefined) {
      openAiPayload.reasoning_effort = cloudEffort
    }
  }
  return {
    isAnthropic,
    url,
    headers,
    body: JSON.stringify(openAiPayload),
    systemMessages,
    usedStrictTools,
    usedStructuralTag: openAiPayload.structural_tag !== undefined
  }
}

export const PREWARM_DEBOUNCE_MS = 350
const PREWARM_COMPLETED_TTL_MS = 60_000

export function formatLocalPsionicShortModelName(model: string): string {
  const trimmed = model.trim()
  if (trimmed === "local/muse-glimmer-1.5" || trimmed === "openagents/muse-glimmer-1.5") {
    return "Muse Glimmer 1.5"
  }
  if (trimmed === "local/mistral-5-nano") return "Mistral 5 Nano"
  if (trimmed === "local/pq4a") return "PQ4A"
  return trimmed.startsWith("local/") ? trimmed.slice("local/".length) : trimmed
}

export function formatCompactStatusTokens(tokens: number): string {
  const safe = Math.max(0, Math.floor(tokens))
  if (safe >= 1_000) {
    return `${(safe / 1_000).toFixed(1)}k`
  }
  return String(safe)
}

export function formatActivePrewarmStatusSummary(
  snap: ActivePsionicPrewarmSnapshot,
  nowMs: number = Date.now()
): string {
  const modelShort = formatLocalPsionicShortModelName(snap.model)
  const tokLabel = formatCompactStatusTokens(snap.approxTokens)
  const elapsedMs = Math.max(0, nowMs - snap.startedAtMs)
  if (elapsedMs < 700) {
    return `Warming ${modelShort} system prompt (${tokLabel} tokens)…`
  }
  const rawPct = Math.round((elapsedMs / Math.max(1_000, snap.expectedDurationMs)) * 100)
  if (rawPct >= 95) {
    return `Finishing ${modelShort} system prompt warmup (${tokLabel} tokens)…`
  }
  const pct = Math.max(2, Math.min(94, rawPct))
  return `Warming ${modelShort} system prompt · ${pct}% (${tokLabel} tokens)`
}

export function notifyPrewarmStateListeners(
  baseKey: string,
  active: ActivePsionicPrewarmSnapshot | undefined
): void {
  for (const listener of prewarmStateListeners) {
    try {
      listener(baseKey, active)
    } catch {
      // Listener errors must never disrupt provider execution.
    }
  }
}

export function getActivePsionicPrewarm(baseUrl: string): ActivePsionicPrewarmSnapshot | undefined {
  const active = inFlightPrewarms.get(normalizeBaseUrl(baseUrl))
  if (!active) return undefined
  return {
    baseUrl: active.baseUrl,
    key: active.key,
    model: active.model,
    startedAtMs: active.startedAtMs,
    approxTokens: active.approxTokens,
    expectedDurationMs: active.expectedDurationMs
  }
}

export function subscribePsionicPrewarmState(
  listener: (baseUrl: string, active: ActivePsionicPrewarmSnapshot | undefined) => void
): () => void {
  prewarmStateListeners.add(listener)
  return () => {
    prewarmStateListeners.delete(listener)
  }
}

function resolveCanonicalPrewarmStrictTools(
  baseUrl: string,
  strictOptions?: ResolveStrictToolsOptions | undefined,
  runtimeAdapter: ProviderRuntimeAdapter = LOCAL_ONLY_PROVIDER_RUNTIME_ADAPTER
): boolean {
  return supportsStrictToolsEndpoint({ protocol: "openai", baseUrl }, strictOptions, runtimeAdapter)
}

export function buildPsionicPrewarmKey(
  baseUrl: string,
  model: string,
  systemPrompt: string,
  tools: ReadonlyArray<ProviderToolWireDefinition>,
  strictOptions?: ResolveStrictToolsOptions | undefined,
  runtimeAdapter: ProviderRuntimeAdapter = LOCAL_ONLY_PROVIDER_RUNTIME_ADAPTER
): string {
  const strictTools = resolveCanonicalPrewarmStrictTools(baseUrl, strictOptions, runtimeAdapter)
  const wireTools = serializeOpenAiWireTools(tools, { strictTools })
  const effectiveModel = isZeratulStrategyModelId(model) ? "local/pq4a" : model
  const effortSuffix =
    (isSupportedLocalMuseGlimmerModel(model) || isZeratulStrategyModelId(model)) &&
    strictOptions?.reasoningEffort !== undefined
      ? `|effort=${strictOptions.reasoningEffort === "auto" ? "medium" : strictOptions.reasoningEffort === "off" ? "low" : strictOptions.reasoningEffort}`
      : ""
  const sysOnlySuffix = strictOptions?.systemOnly === true ? "|sysonly=1" : ""
  const userPrefixSuffix =
    strictOptions?.userPrefixMessage !== undefined && strictOptions.userPrefixMessage.length > 0
      ? `|u=${strictOptions.userPrefixMessage}`
      : ""
  return `${normalizeBaseUrl(baseUrl)}|${effectiveModel}|${stripSystemPromptDynamicBoundary(systemPrompt)}|${JSON.stringify(wireTools)}${effortSuffix}${sysOnlySuffix}${userPrefixSuffix}`
}

export function invalidatePsionicPrewarmKey(
  baseUrl: string,
  model: string,
  systemPrompt: string,
  wireTools: ReadonlyArray<ProviderToolWireDefinition>,
  strictOptions?: ResolveStrictToolsOptions | undefined,
  runtimeAdapter: ProviderRuntimeAdapter = LOCAL_ONLY_PROVIDER_RUNTIME_ADAPTER
): void {
  completedPrewarmTtl.delete(
    buildPsionicPrewarmKey(baseUrl, model, systemPrompt, wireTools, strictOptions, runtimeAdapter)
  )
}

export function abortInFlightPsionicPrewarm(
  baseUrl: string,
  options?: { readonly preserveSameModelSingleSlot?: string | undefined }
): void {
  const key = normalizeBaseUrl(baseUrl)
  const pending = prewarmTimers.get(key)
  if (pending !== undefined) {
    prewarmTimers.delete(key)
    pending.cancel()
  }
  const active = inFlightPrewarms.get(key)
  if (
    options?.preserveSameModelSingleSlot !== undefined &&
    active !== undefined &&
    active.model === options.preserveSameModelSingleSlot
  ) {
    return
  }
  const controller = prewarmControllers.get(key)
  if (controller !== undefined && !controller.signal.aborted) {
    controller.abort()
    prewarmControllers.delete(key)
  }
  if (active !== undefined) {
    inFlightPrewarms.delete(key)
    notifyPrewarmStateListeners(key, undefined)
  }
}

export function markPsionicPrefixWarmed(
  baseUrl: string,
  model: string,
  systemPrompt: string,
  wireTools: ReadonlyArray<ProviderToolWireDefinition>,
  strictOptions?: ResolveStrictToolsOptions | undefined,
  runtimeAdapter: ProviderRuntimeAdapter = LOCAL_ONLY_PROVIDER_RUNTIME_ADAPTER
): void {
  completedPrewarmTtl.set(
    buildPsionicPrewarmKey(baseUrl, model, systemPrompt, wireTools, strictOptions, runtimeAdapter),
    Date.now() + PREWARM_COMPLETED_TTL_MS
  )
}

export interface NonStreamingChatTurnOptions {
  readonly tools?: ReadonlyArray<ProviderToolWireDefinition> | undefined
  readonly toolChoice?: WireToolChoice | undefined
  readonly reasoningEffort?: ReasoningEffortProfile | undefined
  readonly workspaceSnippets?: ReadonlyArray<Qwen4WorkspaceContextSnippet> | undefined
  readonly sessionId?: string | undefined
  readonly recoveryMode?: ProviderRecoveryMode | undefined
  readonly maxOutputTokens?: number | undefined
  readonly strictTools?: boolean | undefined
  readonly structuralTag?: StructuralTagSpec | undefined
  readonly env?: NodeJS.ProcessEnv | undefined
  readonly homeDir?: string | undefined
  readonly signal?: AbortSignal | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly runtimeAdapter?: ProviderRuntimeAdapter | undefined
}

export async function requestNonStreamingChatTurnAsync(
  endpoint: ChatEndpoint,
  messages: ReadonlyArray<ChatMessage>,
  options: NonStreamingChatTurnOptions = {}
): Promise<NonStreamingChatTurnResult> {
  const runtimeAdapter = options.runtimeAdapter ?? LOCAL_ONLY_PROVIDER_RUNTIME_ADAPTER
  runtimeAdapter.assertLocalPsionicEndpointUrl(endpoint.baseUrl, {
    context: "non-streaming completion"
  })
  const fetchImpl = options.fetchImpl ?? fetch
  const tools = options.tools ?? []
  const strictOpts: ResolveStrictToolsOptions = {
    strictTools: options.strictTools,
    env: options.env,
    homeDir: options.homeDir
  }
  let spec = buildProviderRequestSpec(
    endpoint,
    messages,
    tools,
    options.toolChoice,
    options.reasoningEffort,
    options.workspaceSnippets,
    false,
    options.sessionId,
    options.recoveryMode,
    options.maxOutputTokens,
    {
      ...strictOpts,
      structuralTag: options.structuralTag,
      runtimeAdapter
    }
  )
  const startedAt = performance.now()
  let res = await fetchImpl(spec.url, {
    method: "POST",
    headers: spec.headers,
    body: spec.body,
    ...(options.signal ? { signal: options.signal } : {})
  })
  if (!res.ok) {
    const errorText = await res.text().catch(() => "")
    if (
      res.status === 404 &&
      spec.responsesChainAttempt?.usedPreviousResponseId !== undefined &&
      isResponsesPreviousNotFoundError(res.status, errorText) &&
      !options.signal?.aborted
    ) {
      responsesChainStateCache.delete(spec.responsesChainAttempt.chainKey)
      spec = buildProviderRequestSpec(
        endpoint,
        messages,
        tools,
        options.toolChoice,
        options.reasoningEffort,
        options.workspaceSnippets,
        false,
        options.sessionId,
        options.recoveryMode,
        options.maxOutputTokens,
        {
          ...strictOpts,
          structuralTag: options.structuralTag,
          disablePreviousResponseId: true,
          runtimeAdapter
        }
      )
      res = await fetchImpl(spec.url, {
        method: "POST",
        headers: spec.headers,
        body: spec.body,
        ...(options.signal ? { signal: options.signal } : {})
      })
      if (!res.ok) {
        const retryErrText = await res.text().catch(() => "")
        throw new ChatProviderError({
          provider: endpoint.provider,
          status: res.status,
          message: formatProviderHttpErrorMessage({
            provider: endpoint.provider,
            status: res.status,
            errorText: retryErrText,
            tools,
            messages
          })
        })
      }
    } else if (
      res.status === 400 &&
      spec.usedResponsesStore &&
      /zdr_disallows_response_store/i.test(errorText) &&
      !options.signal?.aborted
    ) {
      responsesStoreRejectedEndpoints.add(
        runtimeAdapter.normalizePsionicProbeCacheKey(endpoint.baseUrl)
      )
      if (spec.responsesChainAttempt) {
        responsesChainStateCache.delete(spec.responsesChainAttempt.chainKey)
      }
      spec = buildProviderRequestSpec(
        endpoint,
        messages,
        tools,
        options.toolChoice,
        options.reasoningEffort,
        options.workspaceSnippets,
        false,
        options.sessionId,
        options.recoveryMode,
        options.maxOutputTokens,
        {
          ...strictOpts,
          structuralTag: options.structuralTag,
          disableResponsesStore: true,
          runtimeAdapter
        }
      )
      res = await fetchImpl(spec.url, {
        method: "POST",
        headers: spec.headers,
        body: spec.body,
        ...(options.signal ? { signal: options.signal } : {})
      })
      if (!res.ok) {
        const retryErrText = await res.text().catch(() => "")
        throw new ChatProviderError({
          provider: endpoint.provider,
          status: res.status,
          message: formatProviderHttpErrorMessage({
            provider: endpoint.provider,
            status: res.status,
            errorText: retryErrText,
            tools,
            messages
          })
        })
      }
    } else if (
      res.status === 400 &&
      (spec.usedStrictTools || spec.usedStructuralTag) &&
      isStrictOrStructuralTagHttp400(errorText) &&
      !options.signal?.aborted
    ) {
      markStrictToolsUnsupportedForEndpoint(endpoint.baseUrl, runtimeAdapter)
      spec = buildProviderRequestSpec(
        endpoint,
        messages,
        tools,
        options.toolChoice,
        options.reasoningEffort,
        options.workspaceSnippets,
        false,
        options.sessionId,
        options.recoveryMode,
        options.maxOutputTokens,
        { strictTools: false, runtimeAdapter }
      )
      res = await fetchImpl(spec.url, {
        method: "POST",
        headers: spec.headers,
        body: spec.body,
        ...(options.signal ? { signal: options.signal } : {})
      })
      if (!res.ok) {
        const retryErrText = await res.text().catch(() => "")
        throw new ChatProviderError({
          provider: endpoint.provider,
          status: res.status,
          message: formatProviderHttpErrorMessage({
            provider: endpoint.provider,
            status: res.status,
            errorText: retryErrText,
            tools,
            messages
          })
        })
      }
    } else {
      throw new ChatProviderError({
        provider: endpoint.provider,
        status: res.status,
        message: formatProviderHttpErrorMessage({
          provider: endpoint.provider,
          status: res.status,
          errorText,
          tools,
          messages
        })
      })
    }
  }
  const parsed = parseNonStreamingCompletionResponse(
    endpoint.protocol,
    await res.json(),
    endpoint.model,
    performance.now() - startedAt,
    options.tools,
    { isPsionicWireV2: isPsionicWireV2Header(res.headers.get("x-psionic-wire")) },
    runtimeAdapter
  )
  if (!parsed) {
    throw new ChatProviderError({
      provider: endpoint.provider,
      message: `${endpoint.provider} returned an unparseable non-streaming completion payload.`
    })
  }
  if (parsed.responseId && spec.responsesChainAttempt && !options.signal?.aborted) {
    recordResponsesChainWatermark(
      spec.responsesChainAttempt,
      parsed.responseId,
      parsed.toolCalls.map((tc) => tc.id)
    )
  }
  recordProviderCacheTelemetry(
    {
      sessionId: options.sessionId,
      baseUrl: endpoint.baseUrl,
      usage: parsed.usage
    },
    runtimeAdapter
  )
  if (
    isLocalPsionicQwen4Endpoint(endpoint) ||
    isLocalPsionicGlimmerEndpoint(endpoint) ||
    options.maxOutputTokens === 0
  ) {
    markPsionicPrefixWarmed(
      endpoint.baseUrl,
      endpoint.model,
      spec.systemMessages,
      tools,
      { ...strictOpts, reasoningEffort: options.reasoningEffort },
      runtimeAdapter
    )
  }
  return parsed
}

export function requestNonStreamingChatTurn(
  endpoint: ChatEndpoint,
  messages: ReadonlyArray<ChatMessage>,
  options: NonStreamingChatTurnOptions = {}
): Effect.Effect<NonStreamingChatTurnResult, ChatProviderError> {
  return Effect.gen(function* () {
    const serviceOpt = options.runtimeAdapter
      ? Option.none<ProviderRuntimeAdapter>()
      : yield* Effect.serviceOption(ProviderRuntimeService)
    const runtimeAdapter =
      options.runtimeAdapter ??
      Option.getOrElse(serviceOpt, () => LOCAL_ONLY_PROVIDER_RUNTIME_ADAPTER)
    return yield* Effect.tryPromise({
      try: () =>
        requestNonStreamingChatTurnAsync(endpoint, messages, { ...options, runtimeAdapter }),
      catch: (error) =>
        error instanceof ChatProviderError
          ? error
          : new ChatProviderError({
              provider: endpoint.provider,
              message: error instanceof Error ? error.message : String(error)
            })
    })
  })
}

interface ActiveAgentStreamBucket {
  count: number
  readonly waiters: Set<() => void>
}

export const activeAgentToolStreams = new Map<string, ActiveAgentStreamBucket>()

export function noteActiveAgentToolStreamStart(endpointKey: string): void {
  const existing = activeAgentToolStreams.get(endpointKey)
  if (existing) {
    existing.count += 1
    return
  }
  activeAgentToolStreams.set(endpointKey, { count: 1, waiters: new Set() })
}

export function noteActiveAgentToolStreamEnd(endpointKey: string): void {
  const existing = activeAgentToolStreams.get(endpointKey)
  if (!existing) return
  existing.count -= 1
  if (existing.count > 0) return
  activeAgentToolStreams.delete(endpointKey)
  for (const resolve of existing.waiters) {
    resolve()
  }
  existing.waiters.clear()
}
