import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as ModelRetry from "../../providers/modelRetry.ts"
import { repairPartialJsonObject } from "../../providers/partialJson.ts"
import { normalizeThoughtSignatureModelId } from "@openagentsinc/shared/vertex-thoughts.ts"
import { type Qwen4WorkspaceContextSnippet } from "../../providers/qwen4WorkspaceContext.ts"
import { createQwen4XmlToolCallStreamNormalizer, extractQwen4ToolParamTypes, type Qwen4XmlToolCallStreamDrainResult } from "../../providers/qwen4XmlToolCalls.ts"
import type { ToolWireDefinition as BaseToolWireDefinition } from "../../tools/workspaceTools.ts"
interface ToolWireDefinition extends BaseToolWireDefinition { readonly kind?: "function" | "custom" | undefined; readonly format?: Readonly<Record<string, unknown>> | undefined; readonly strict?: boolean | undefined }
import { createResponsesSseStateMachine, isPsionicWireV2Header, isResponsesPreviousNotFoundError, PsionicWireDecoderFrame, type ResponsesSseStateMachine } from "../responses/index.ts"
import {
  getProviderRuntimeBindings,
  type PsionicHealthGenerateResultLike as PsionicHealthGenerateResult
} from "./runtimeBindings.ts"
import { ChatEndpoint, ChatMessage, ChatTurnEvent, isLocalPsionicMetalEndpoint, getCachedEndpointServerInfo, ChatProviderError, isLocalPsionicQwen4Endpoint, isLocalPsionicGlimmerEndpoint, ChatUsage, ChatHarnessMetrics, ChatExecVmReceipt, ChatDecoderHarnessEvent, ChatToolCall, ChatTurnMetrics } from "./providerPart1.ts"
import { ReasoningEffortProfile, HARD_PROVIDER_MAX_RETRIES, DEFAULT_PROVIDER_MAX_RETRIES, DEFAULT_PROVIDER_BASE_DELAY_MS, DEFAULT_PROVIDER_MAX_DELAY_MS, responsesChainStateCache, responsesStoreRejectedEndpoints, isStrictOrStructuralTagHttp400, markStrictToolsUnsupportedForEndpoint, createThinkTagSplitter, resolveLocalQwen4MaxReasoningChars, detectReasoningRepetitionLoop, detectOutputRepetitionLoop, sanitizeStreamedReasoningChunk, parseSseDataPayload, stripTrailingRepetitionLoop, recordResponsesChainWatermark, type ProviderRetryOptions, type ProviderRetryNotice, type MutableToolCallAccumulator, type ThinkSplitPart } from "./providerPart2.ts"
import { defaultAmbientRunner, sleepAbortable, yieldNonStreamingTurnEvents, createPsionicSseFramer, finalizeToolCallAccumulator, isCompleteJsonObjectArgs, recordProviderCacheTelemetry, type AmbientEffectRunner, type ProviderRecoveryMode, type BuildProviderRequestSpecExtraOptions, type NonStreamingChatTurnResult } from "./providerPart3.ts"
import { abortInFlightPsionicPrewarm, buildProviderRequestSpec, getActivePsionicPrewarm, formatLocalPsionicShortModelName, requestNonStreamingChatTurn, formatActivePrewarmStatusSummary, markPsionicPrefixWarmed, formatCompactStatusTokens, noteActiveAgentToolStreamStart, noteActiveAgentToolStreamEnd } from "./providerPart4.ts"
export async function* iterateSseEvents(
  initialEndpoint: ChatEndpoint,
  messages: ReadonlyArray<ChatMessage>,
  tools: ReadonlyArray<ToolWireDefinition>,
  toolChoice: "auto" | "none" | undefined,
  reasoningEffort: ReasoningEffortProfile | undefined,
  workspaceSnippets: ReadonlyArray<Qwen4WorkspaceContextSnippet> | undefined,
  signal: AbortSignal,
  fetchImpl: typeof fetch,
  retryOptions?: ProviderRetryOptions | undefined,
  sessionId?: string | undefined,
  runEffect: AmbientEffectRunner = defaultAmbientRunner,
  recoveryMode?: ProviderRecoveryMode | undefined,
  extraSpecOptions?: BuildProviderRequestSpecExtraOptions | undefined
): AsyncGenerator<ChatTurnEvent> {
  const maxRetries = Math.max(
    0,
    Math.min(HARD_PROVIDER_MAX_RETRIES, Math.floor(retryOptions?.maxRetries ?? DEFAULT_PROVIDER_MAX_RETRIES))
  )
  const baseDelayMs = retryOptions?.baseDelayMs ?? DEFAULT_PROVIDER_BASE_DELAY_MS
  const maxDelayMs = retryOptions?.maxDelayMs ?? DEFAULT_PROVIDER_MAX_DELAY_MS
  const endpointChain: Array<ChatEndpoint> = [initialEndpoint, ...(retryOptions?.fallbackEndpoints ?? [])]
  for (let idx = 0; idx < endpointChain.length; idx += 1) {
    getProviderRuntimeBindings().assertLocalPsionicEndpointUrl(endpointChain[idx]!.baseUrl, {
      context: idx === 0 ? "inference stream" : "inference stream fallback"
    })
  }
  let endpointIdx = 0
  let endpoint = endpointChain[endpointIdx]!
  let refreshedAuthForEndpoint = false
  let strictFallbackAttempted = false
  let prevRespFallbackAttempted = false
  let zdrStoreFallbackAttempted = false
  let activeExtraSpecOptions: BuildProviderRequestSpecExtraOptions | undefined = extraSpecOptions
  let consecutiveOverloads = 0
  let consecutiveNetworkErrors = 0
  let preHeaderStallRetries = 0
  abortInFlightPsionicPrewarm(
    endpoint.baseUrl,
    isLocalPsionicMetalEndpoint(endpoint)
      ? { preserveSameModelSingleSlot: endpoint.model }
      : undefined
  )
  const rebuildSpec = () =>
    buildProviderRequestSpec(
      endpoint,
      messages,
      tools,
      toolChoice,
      reasoningEffort,
      workspaceSnippets,
      true,
      sessionId,
      recoveryMode,
      undefined,
      activeExtraSpecOptions
    )
  let spec = rebuildSpec()
  let isAnthropic = spec.isAnthropic
  let systemMessages = spec.systemMessages
  const requestAbort = new AbortController()
  let idleTimedOut = false
  const idleTimeoutMs = isLocalPsionicMetalEndpoint(endpoint) ? 120_000 : 65_000
  let idleTimer: ReturnType<typeof setTimeout> | undefined
  const resetIdleTimer = (): void => {
    if (idleTimer !== undefined) clearTimeout(idleTimer)
    idleTimer = setTimeout(() => {
      idleTimedOut = true
      requestAbort.abort()
    }, idleTimeoutMs)
  }
  let ttftWatchdogTimer: ReturnType<typeof setTimeout> | undefined
  let ttftWatchdogSettled = false
  const ttftWatchdogState: {
    wedged?: PsionicHealthGenerateResult | undefined
    pendingNotice?: ChatTurnEvent | undefined
  } = {}
  const readWedgedWatchdog = (): PsionicHealthGenerateResult | undefined =>
    ttftWatchdogState.wedged
  const takePendingWatchdogNotice = (): ChatTurnEvent | undefined => {
    const n = ttftWatchdogState.pendingNotice
    ttftWatchdogState.pendingNotice = undefined
    return n
  }
  let inFlightHealthProbe: Promise<void> | undefined
  const clearTtftWatchdog = (): void => {
    ttftWatchdogSettled = true
    if (ttftWatchdogTimer !== undefined) {
      clearTimeout(ttftWatchdogTimer)
      ttftWatchdogTimer = undefined
    }
  }
  const resolveTtftWatchdogMs = (ep: ChatEndpoint): number => {
    if (ep.protocol === "anthropic" || getProviderRuntimeBindings().isForbiddenCloudEndpointUrl(ep.baseUrl)) {
      return 0
    }
    if (retryOptions?.ttftWatchdogMs !== undefined) {
      return Math.floor(retryOptions.ttftWatchdogMs)
    }
    const cachedSummary = getCachedEndpointServerInfo(ep.baseUrl)
    if (cachedSummary?.capabilities?.healthGenerate === false) return 0
    if (
      isLocalPsionicMetalEndpoint(ep) ||
      cachedSummary?.capabilities?.healthGenerate === true
    ) {
      return 15_000
    }
    return 0
  }
  const armTtftWatchdog = (): void => {
    if (ttftWatchdogSettled || signal.aborted) return
    const watchdogMs = resolveTtftWatchdogMs(endpoint)
    if (watchdogMs <= 0) return
    if (ttftWatchdogTimer !== undefined) clearTimeout(ttftWatchdogTimer)
    ttftWatchdogTimer = setTimeout(() => {
      ttftWatchdogTimer = undefined
      if (ttftWatchdogSettled || signal.aborted || requestAbort.signal.aborted) return
      ttftWatchdogSettled = true
      const probeTimeoutMs = Math.min(5_000, Math.max(120, watchdogMs * 2))
      inFlightHealthProbe = getProviderRuntimeBindings().probePsionicHealthGenerate(endpoint.baseUrl, {
        timeoutMs: probeTimeoutMs,
        fetchImpl,
        apiKey: endpoint.apiKey,
        extraHeaders: endpoint.headers,
        enforceLocalOnly: !getProviderRuntimeBindings().cloud.cloudEnabled
      })
        .then((res) => {
          if (signal.aborted) return
          if (res.state === "wedged") {
            ttftWatchdogState.wedged = res
            requestAbort.abort()
            return
          }
          if (res.state === "busy" || res.state === "healthy") {
            resetIdleTimer()
            if (
              lastPrefillNoticeSummary === "" &&
              getActivePsionicPrewarm(endpoint.baseUrl) === undefined
            ) {
              ttftWatchdogState.pendingNotice = ChatTurnEvent.cases.SystemOneNotice.make({
                component: "engine_status",
                summary: `Processing large prompt on ${formatLocalPsionicShortModelName(endpoint.model)}…`,
                latencyMs: Math.round(res.elapsedMs),
                fallback: false
              })
            }
          }
        })
        .catch(() => {})
    }, watchdogMs)
  }
  const onParentAbort = (): void => requestAbort.abort()
  if (signal.aborted) requestAbort.abort()
  else signal.addEventListener("abort", onParentAbort, { once: true })
  const switchToNextFallbackEndpoint = (
    reasonSummary: string,
    attemptNum: number,
    status?: number
  ): ProviderRetryNotice => {
    endpointIdx += 1
    endpoint = endpointChain[endpointIdx]!
    getProviderRuntimeBindings().assertLocalPsionicEndpointUrl(endpoint.baseUrl, { context: "inference stream fallback" })
    refreshedAuthForEndpoint = false
    consecutiveOverloads = 0
    consecutiveNetworkErrors = 0
    abortInFlightPsionicPrewarm(endpoint.baseUrl)
    spec = rebuildSpec()
    isAnthropic = spec.isAnthropic
    systemMessages = spec.systemMessages
    return {
      attempt: attemptNum,
      maxRetries,
      delayMs: 0,
      ...(status !== undefined ? { status } : {}),
      reason: `${reasonSummary} failover to ${endpoint.model}`,
      model: endpoint.model,
      switchedEndpoint: true
    }
  }
  const runNonStreamingFallback = async (
    targetEndpoints: ReadonlyArray<ChatEndpoint>
  ): Promise<{ readonly endpoint: ChatEndpoint; readonly result: NonStreamingChatTurnResult } | undefined> => {
    for (const candidate of targetEndpoints) {
      if (signal.aborted) return undefined
      const outcome = await runEffect(
        Effect.option(
          requestNonStreamingChatTurn(candidate, messages, {
            tools,
            toolChoice,
            reasoningEffort,
            workspaceSnippets,
            sessionId,
            ...(recoveryMode ? { recoveryMode } : {}),
            signal: requestAbort.signal,
            fetchImpl
          })
        )
      )
      if (Option.isSome(outcome)) {
        return { endpoint: candidate, result: outcome.value }
      }
    }
    return undefined
  }
  const makeEndpointDecider = () =>
    runEffect(
      ModelRetry.makePolicy({
        maxRetries,
        baseDelayMs,
        maxDelayMs,
        maxRetryAfterMs: ModelRetry.RETRY_AFTER_MAX_MS,
        enableUnreachableWindow: false
      })
    )
  let response: Response | undefined
  let endpointAttempt = 0
  let decideRetry = await makeEndpointDecider()
  const tryRetryOrFailover = async (input: {
    readonly cause: ReturnType<typeof ModelRetry.classifyHttpRetryCause>
    readonly failoverPrefix: string
    readonly retryPrefix: string
    readonly reasonLabel: string
    readonly consecutiveStreak: number
    readonly totalAttempt: number
    readonly status?: number | undefined
  }): Promise<ChatTurnEvent | undefined> => {
    if (signal.aborted || !input.cause.isRetryable) return undefined
    if (
      endpointIdx + 1 < endpointChain.length &&
      (input.consecutiveStreak >= 2 || endpointAttempt >= maxRetries)
    ) {
      const notice = switchToNextFallbackEndpoint(
        input.failoverPrefix,
        input.totalAttempt + 1,
        input.status
      )
      endpointAttempt = 0
      decideRetry = await makeEndpointDecider()
      retryOptions?.onRetry?.(notice)
      return ChatTurnEvent.cases.SystemOneNotice.make({
        component: "provider_retry",
        summary: `${input.failoverPrefix}; failing over to fallback model ${endpoint.model}`,
        latencyMs: 0,
        fallback: true
      })
    }
    const decision = await runEffect(decideRetry({ cause: input.cause, retry: true }))
    if (!decision?.retry) return undefined
    endpointAttempt += 1
    const delayMs = decision.delay
    retryOptions?.onRetry?.({
      attempt: endpointAttempt,
      maxRetries,
      delayMs,
      ...(input.status !== undefined ? { status: input.status } : {}),
      reason: input.reasonLabel,
      model: endpoint.model
    })
    if (idleTimer !== undefined) clearTimeout(idleTimer)
    const event = ChatTurnEvent.cases.SystemOneNotice.make({
      component: "provider_retry",
      summary: `${input.retryPrefix}; retrying ${endpointAttempt}/${maxRetries} in ${delayMs}ms`,
      latencyMs: delayMs,
      fallback: false
    })
    await sleepAbortable(delayMs, signal, runEffect)
    return event
  }
  for (let totalAttempt = 0; ; totalAttempt += 1) {
    const isLocalMetal = isLocalPsionicMetalEndpoint(endpoint)
    const modelShort = formatLocalPsionicShortModelName(endpoint.model)
    let lastPreHeaderStatusSummary = ""
    if (totalAttempt === 0 && isLocalMetal) {
      const activePrewarm = getActivePsionicPrewarm(endpoint.baseUrl)
      lastPreHeaderStatusSummary =
        activePrewarm !== undefined
          ? formatActivePrewarmStatusSummary(activePrewarm)
          : `Preparing ${modelShort}…`
      yield ChatTurnEvent.cases.SystemOneNotice.make({
        component: "engine_status",
        summary: lastPreHeaderStatusSummary,
        latencyMs: 0,
        fallback: false
      })
    }
    resetIdleTimer()
    ttftWatchdogSettled = false
    ttftWatchdogState.wedged = undefined
    armTtftWatchdog()
    let preHeaderTimedOut = false
    try {
      if (isLocalMetal) {
        const fetchStartedAtMs = Date.now()
        const fetchPromise = fetchImpl(spec.url, {
          method: "POST",
          headers: spec.headers,
          body: spec.body,
          signal: requestAbort.signal
        })
        fetchPromise.catch(() => {})
        while (true) {
          let tickTimer: ReturnType<typeof setTimeout> | undefined
          const tickPromise = new Promise<{ readonly kind: "tick" }>((resolve) => {
            tickTimer = setTimeout(() => resolve({ kind: "tick" }), 900)
            tickTimer.unref?.()
          })
          let raced:
            | { readonly kind: "response"; readonly response: Response }
            | { readonly kind: "tick" }
          try {
            raced = await Promise.race([
              fetchPromise.then((res) => ({ kind: "response" as const, response: res })),
              tickPromise
            ])
          } finally {
            if (tickTimer !== undefined) clearTimeout(tickTimer)
          }
          if (raced.kind === "response") {
            response = raced.response
            break
          }
          if (signal.aborted || requestAbort.signal.aborted) {
            response = await fetchPromise
            break
          }
          const preWatchdog = takePendingWatchdogNotice()
          if (preWatchdog !== undefined) yield preWatchdog
          const activePrewarm = getActivePsionicPrewarm(endpoint.baseUrl)
          let nextSummary: string
          if (activePrewarm !== undefined) {
            nextSummary = formatActivePrewarmStatusSummary(activePrewarm)
          } else {
            const waitedSec = Math.floor((Date.now() - fetchStartedAtMs) / 1_000)
            nextSummary =
              waitedSec >= 4
                ? `Waiting for ${modelShort} to finish active GPU task…`
                : `Loading prompt into ${modelShort}…`
          }
          if (nextSummary !== lastPreHeaderStatusSummary) {
            lastPreHeaderStatusSummary = nextSummary
            yield ChatTurnEvent.cases.SystemOneNotice.make({
              component: "engine_status",
              summary: nextSummary,
              latencyMs: 0,
              fallback: false
            })
          }
        }
      } else {
        const useHeaderGuard = fetchImpl === fetch
        const headerTimeoutMs = reasoningEffort === "low" || reasoningEffort === "off" ? 10_000 : 25_000
        const headerAbort = new AbortController()
        const onReqAbort = (): void => headerAbort.abort()
        if (requestAbort.signal.aborted) headerAbort.abort()
        else requestAbort.signal.addEventListener("abort", onReqAbort, { once: true })
        const headerTimer = useHeaderGuard
          ? setTimeout(() => {
              preHeaderTimedOut = true
              headerAbort.abort()
            }, headerTimeoutMs)
          : undefined
        try {
          response = await fetchImpl(spec.url, {
            method: "POST",
            headers: spec.headers,
            body: spec.body,
            signal: headerAbort.signal
          })
        } finally {
          if (headerTimer !== undefined) clearTimeout(headerTimer)
        }
      }
    } catch (err) {
      if (idleTimer !== undefined) clearTimeout(idleTimer)
      clearTtftWatchdog()
      if (inFlightHealthProbe) await inFlightHealthProbe
      if (preHeaderTimedOut && !signal.aborted && preHeaderStallRetries < 2) {
        preHeaderStallRetries += 1
        yield ChatTurnEvent.cases.SystemOneNotice.make({
          component: "provider_retry",
          summary: `Upstream connection stalled before response headers; reconnecting (${preHeaderStallRetries}/2)…`,
          latencyMs: 0,
          fallback: false
        })
        continue
      }
      const wedged = readWedgedWatchdog()
      if (wedged && !signal.aborted) {
        signal.removeEventListener("abort", onParentAbort)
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
      if (idleTimedOut && !signal.aborted) {
        signal.removeEventListener("abort", onParentAbort)
        yield ChatTurnEvent.cases.Done.make({ text: "", reasoning: "", truncated: true })
        return
      }
      const netCause = ModelRetry.classifyNetworkRetryCause(err)
      if (netCause.isRetryable) consecutiveNetworkErrors += 1
      const reason = netCause.reason.message
      const prefix = `Network error (${reason.slice(0, 60)})`
      const retryEvent = await tryRetryOrFailover({
        cause: netCause,
        failoverPrefix: prefix,
        retryPrefix: prefix,
        reasonLabel: reason,
        consecutiveStreak: consecutiveNetworkErrors,
        totalAttempt
      })
      if (retryEvent) {
        yield retryEvent
        continue
      }
      signal.removeEventListener("abort", onParentAbort)
      throw new ChatProviderError({
        message: `${err instanceof Error ? err.message : String(err)} (${endpoint.model} @ ${spec.url})`,
        provider: endpoint.provider
      })
    }
    if (response.ok) break
    const status = response.status
    const errorText = await response.text().catch(() => "")
    if (
      status === 404 &&
      !prevRespFallbackAttempted &&
      !signal.aborted &&
      spec.responsesChainAttempt?.usedPreviousResponseId !== undefined &&
      isResponsesPreviousNotFoundError(status, errorText)
    ) {
      prevRespFallbackAttempted = true
      responsesChainStateCache.delete(spec.responsesChainAttempt.chainKey)
      activeExtraSpecOptions = {
        ...activeExtraSpecOptions,
        disablePreviousResponseId: true
      }
      spec = rebuildSpec()
      isAnthropic = spec.isAnthropic
      systemMessages = spec.systemMessages
      continue
    }
    if (
      status === 400 &&
      !zdrStoreFallbackAttempted &&
      !signal.aborted &&
      spec.usedResponsesStore &&
      /zdr_disallows_response_store/i.test(errorText)
    ) {
      zdrStoreFallbackAttempted = true
      responsesStoreRejectedEndpoints.add(getProviderRuntimeBindings().normalizePsionicProbeCacheKey(endpoint.baseUrl))
      if (spec.responsesChainAttempt) {
        responsesChainStateCache.delete(spec.responsesChainAttempt.chainKey)
      }
      activeExtraSpecOptions = {
        ...activeExtraSpecOptions,
        disableResponsesStore: true
      }
      spec = rebuildSpec()
      isAnthropic = spec.isAnthropic
      systemMessages = spec.systemMessages
      continue
    }
    if (
      status === 400 &&
      !strictFallbackAttempted &&
      !signal.aborted &&
      (spec.usedStrictTools || spec.usedStructuralTag) &&
      isStrictOrStructuralTagHttp400(errorText)
    ) {
      strictFallbackAttempted = true
      markStrictToolsUnsupportedForEndpoint(endpoint.baseUrl)
      activeExtraSpecOptions = {
        ...activeExtraSpecOptions,
        strictTools: false,
        structuralTag: undefined
      }
      spec = rebuildSpec()
      isAnthropic = spec.isAnthropic
      systemMessages = spec.systemMessages
      continue
    }
    if (
      status === 401 &&
      !refreshedAuthForEndpoint &&
      !signal.aborted &&
      (retryOptions?.refreshAuth !== undefined ||
        (getProviderRuntimeBindings().cloud.cloudEnabled && endpoint.provider === "openagents"))
    ) {
      refreshedAuthForEndpoint = true
      const nextToken = retryOptions?.refreshAuth
        ? await retryOptions.refreshAuth().catch(() => undefined)
        : await getProviderRuntimeBindings().cloud.refreshOpenAgentsAccessToken(fetchImpl)
      if (nextToken && nextToken !== endpoint.apiKey) {
        endpoint = { ...endpoint, apiKey: nextToken }
        spec = rebuildSpec()
        isAnthropic = spec.isAnthropic
        systemMessages = spec.systemMessages
        continue
      }
    }
    consecutiveNetworkErrors = 0
    consecutiveOverloads = ModelRetry.isOverloadHttpStatus(status) ? consecutiveOverloads + 1 : 0
    const httpCause = ModelRetry.classifyHttpRetryCause({
      status,
      message: `HTTP ${status}`,
      headers: response.headers
    })
    const httpRetryEvent = await tryRetryOrFailover({
      cause: httpCause,
      failoverPrefix: `HTTP ${status}`,
      retryPrefix: `HTTP ${status} from ${endpoint.provider}`,
      reasonLabel: `HTTP ${status}`,
      consecutiveStreak: consecutiveOverloads,
      totalAttempt,
      status
    })
    if (httpRetryEvent) {
      yield httpRetryEvent
      continue
    }
    if (
      status === 529 &&
      !signal.aborted &&
      retryOptions?.nonStreamingFallbackOnOverload === true
    ) {
      if (idleTimer !== undefined) clearTimeout(idleTimer)
      yield ChatTurnEvent.cases.SystemOneNotice.make({
        component: "provider_retry",
        summary: `HTTP 529 overload on stream; attempting non-streaming fallback on ${endpoint.model}`,
        latencyMs: 0,
        fallback: true
      })
      const nonStreamAttempt = await runNonStreamingFallback([endpoint])
      if (nonStreamAttempt) {
        signal.removeEventListener("abort", onParentAbort)
        if (
          isLocalPsionicQwen4Endpoint(nonStreamAttempt.endpoint) ||
          isLocalPsionicGlimmerEndpoint(nonStreamAttempt.endpoint)
        ) {
          markPsionicPrefixWarmed(
            nonStreamAttempt.endpoint.baseUrl,
            nonStreamAttempt.endpoint.model,
            systemMessages,
            tools,
            activeExtraSpecOptions
          )
        }
        yield* yieldNonStreamingTurnEvents(nonStreamAttempt.result)
        return
      }
    }
    if (idleTimer !== undefined) clearTimeout(idleTimer)
    signal.removeEventListener("abort", onParentAbort)
    throw new ChatProviderError({
      provider: endpoint.provider,
      status,
      message: `${endpoint.provider} returned HTTP ${status}${errorText ? `: ${errorText.slice(0, 240)}` : ""}`
    })
  }
  if (!response || !response.body) {
    if (idleTimer !== undefined) clearTimeout(idleTimer)
    signal.removeEventListener("abort", onParentAbort)
    throw new ChatProviderError({
      provider: endpoint.provider,
      message: `${endpoint.provider} returned an empty response body.`
    })
  }
  const isPsionicWireV2 =
    !isAnthropic && isPsionicWireV2Header(response.headers.get("x-psionic-wire"))
  if (!isAnthropic) {
    extraSpecOptions?.onWireNegotiated?.({ wireVersion: isPsionicWireV2 ? 2 : 1 })
  }
  const reader = response.body.getReader()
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
    tools.filter((t) => (t as { readonly kind?: string | undefined }).kind === "custom").map((t) => t.name)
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
  let lastPrefillNoticeSummary = ""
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
          const done = typeof rawFields["done"] === "number" ? Math.max(0, Math.floor(rawFields["done"])) : undefined
          const total = typeof rawFields["total"] === "number" ? Math.max(0, Math.floor(rawFields["total"])) : undefined
          const cached = typeof rawFields["cached"] === "number" ? Math.max(0, Math.floor(rawFields["cached"])) : 0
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
          if (summary !== lastPrefillNoticeSummary) {
            lastPrefillNoticeSummary = summary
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
          if (summary !== lastPrefillNoticeSummary) {
            lastPrefillNoticeSummary = summary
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
    const key = getProviderRuntimeBindings().normalizePsionicProbeCacheKey(endpoint.baseUrl)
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
  function* emitDrainedXmlNormalizerOutput(drained: Qwen4XmlToolCallStreamDrainResult): Generator<ChatTurnEvent> {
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
      const acc: MutableToolCallAccumulator = { id: tc.id, name: tc.name, arguments: tc.argumentsJson }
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
      yield makeToolCallReadyEvent(
        idx,
        finalizeToolCallAccumulator(acc, endpointNormalizedModel)
      )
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
      (latestFinishReason === "stop" || latestFinishReason === "eos" || latestFinishReason === undefined)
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
        if (inFlightHealthProbe) await inFlightHealthProbe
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
        if (idleTimedOut && !signal.aborted) break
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
              dispatchedEvent.eventName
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
          const nextRetractions =
            chunk.usage.numRetractions ?? latestUsage?.numRetractions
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
            turnThoughtSignatureModelId = normalizeThoughtSignatureModelId(endpoint.model) || endpoint.model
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
            const nameJustArrived = prev === undefined || (existing.name.length === 0 && Boolean(tc.name))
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
            const accumulatedDelta = (pendingToolDraftDeltaChars.get(resolvedIndex) ?? 0) + argDeltaLen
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
            : sanitizeStreamedReasoningChunk(
                chunk.reasoningDelta,
                fullReasoning.length === 0
              )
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
    if (idleTimer !== undefined) clearTimeout(idleTimer)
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
        { ...activeExtraSpecOptions, reasoningEffort }
      )
    }
  }
  const hasIncompleteToolCallOnCutoff =
    (!sawTerminalSignal || idleTimedOut) &&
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
    recordProviderCacheTelemetry({
      sessionId,
      baseUrl: endpoint.baseUrl,
      usage: latestUsage
    })
  }
  const truncated =
    (!sawTerminalSignal ||
      idleTimedOut ||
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
