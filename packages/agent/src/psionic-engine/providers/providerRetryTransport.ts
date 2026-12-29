import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as ModelRetry from "../../providers/modelRetry.ts"
import { type Qwen4WorkspaceContextSnippet } from "../../providers/qwen4WorkspaceContext.ts"
import { isResponsesPreviousNotFoundError } from "../responses/index.ts"
import {
  ChatEndpoint,
  ChatMessage,
  ChatProviderError,
  ChatTurnEvent,
  getCachedEndpointServerInfo,
  isLocalPsionicGlimmerEndpoint,
  isLocalPsionicMetalEndpoint,
  isLocalPsionicQwen4Endpoint
} from "./chatProviderTypesAndProbes.ts"
import {
  sleepAbortable,
  yieldNonStreamingTurnEvents,
  type AmbientEffectRunner,
  type BuildProviderRequestSpecExtraOptions,
  type NonStreamingChatTurnResult,
  type ProviderRecoveryMode
} from "./openaiChatWire.ts"
import {
  abortInFlightPsionicPrewarm,
  buildProviderRequestSpec,
  formatActivePrewarmStatusSummary,
  formatLocalPsionicShortModelName,
  getActivePsionicPrewarm,
  markPsionicPrefixWarmed,
  requestNonStreamingChatTurn,
  requestNonStreamingChatTurnAsync,
  type BuiltProviderRequestSpec
} from "./providerRequestBuilder.ts"
import {
  LOCAL_ONLY_PROVIDER_RUNTIME_ADAPTER,
  type ProviderRuntimeAdapter,
  type PsionicHealthGenerateResultLike
} from "./providerRuntimeService.ts"
import {
  DEFAULT_PROVIDER_BASE_DELAY_MS,
  DEFAULT_PROVIDER_MAX_DELAY_MS,
  DEFAULT_PROVIDER_MAX_RETRIES,
  HARD_PROVIDER_MAX_RETRIES,
  ReasoningEffortProfile,
  type WireToolChoice,
  formatProviderHttpErrorMessage,
  isStrictOrStructuralTagHttp400,
  markStrictToolsUnsupportedForEndpoint,
  responsesChainStateCache,
  responsesStoreRejectedEndpoints,
  type ProviderRetryNotice,
  type ProviderRetryOptions,
  type ProviderToolWireDefinition
} from "./systemPromptAndWireConfig.ts"

export const MAX_PRE_HEADER_STALL_RETRIES = 2

export function resolvePreHeaderTimeoutMs(input: {
  readonly reasoningEffort: ReasoningEffortProfile | undefined
  readonly serializedBodyBytes: number
  readonly configuredHeaderTimeoutMs?: number | undefined
}): number {
  if (
    input.configuredHeaderTimeoutMs !== undefined &&
    Number.isFinite(input.configuredHeaderTimeoutMs) &&
    input.configuredHeaderTimeoutMs > 0
  ) {
    return Math.max(10, Math.floor(input.configuredHeaderTimeoutMs))
  }
  const baseMs =
    input.reasoningEffort === "low" || input.reasoningEffort === "off"
      ? 15_000
      : input.reasoningEffort === "xhigh"
        ? 120_000
        : input.reasoningEffort === "high"
          ? 90_000
          : 45_000
  const approxPromptTokens = Math.max(0, Math.ceil(input.serializedBodyBytes / 4))
  const contextAllowanceMs = Math.min(90_000, Math.floor(approxPromptTokens / 100_000) * 15_000)
  return Math.min(240_000, baseMs + contextAllowanceMs)
}

export type OpenedProviderStreamOutcome =
  | { readonly completedEarly: true }
  | {
      readonly completedEarly: false
      readonly response: Response
      readonly endpoint: ChatEndpoint
      readonly endpointChain: ReadonlyArray<ChatEndpoint>
      readonly endpointIdx: number
      readonly spec: BuiltProviderRequestSpec
      readonly isAnthropic: boolean
      readonly systemMessages: string
      readonly activeExtraSpecOptions: BuildProviderRequestSpecExtraOptions | undefined
      readonly requestAbort: AbortController
      readonly onParentAbort: () => void
      readonly isIdleTimedOut: () => boolean
      readonly resetIdleTimer: () => void
      readonly clearIdleTimer: () => void
      readonly clearTtftWatchdog: () => void
      readonly awaitInFlightHealthProbe: () => Promise<void>
      readonly readWedgedWatchdog: () => PsionicHealthGenerateResultLike | undefined
      readonly takePendingWatchdogNotice: () => ChatTurnEvent | undefined
      readonly getLastPrefillNoticeSummary: () => string
      readonly setLastPrefillNoticeSummary: (summary: string) => void
      readonly runNonStreamingFallback: (
        targetEndpoints: ReadonlyArray<ChatEndpoint>
      ) => Promise<
        { readonly endpoint: ChatEndpoint; readonly result: NonStreamingChatTurnResult } | undefined
      >
    }

export async function* openProviderStreamingResponse(input: {
  readonly initialEndpoint: ChatEndpoint
  readonly messages: ReadonlyArray<ChatMessage>
  readonly tools: ReadonlyArray<ProviderToolWireDefinition>
  readonly toolChoice: WireToolChoice | undefined
  readonly reasoningEffort: ReasoningEffortProfile | undefined
  readonly workspaceSnippets: ReadonlyArray<Qwen4WorkspaceContextSnippet> | undefined
  readonly signal: AbortSignal
  readonly fetchImpl: typeof fetch
  readonly retryOptions?: ProviderRetryOptions | undefined
  readonly sessionId?: string | undefined
  readonly runEffect?: AmbientEffectRunner | undefined
  readonly recoveryMode?: ProviderRecoveryMode | undefined
  readonly extraSpecOptions?: BuildProviderRequestSpecExtraOptions | undefined
}): AsyncGenerator<ChatTurnEvent, OpenedProviderStreamOutcome> {
  const {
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
  } = input
  const runtimeAdapter: ProviderRuntimeAdapter =
    extraSpecOptions?.runtimeAdapter ?? LOCAL_ONLY_PROVIDER_RUNTIME_ADAPTER

  const maxRetries = Math.max(
    0,
    Math.min(
      HARD_PROVIDER_MAX_RETRIES,
      Math.floor(retryOptions?.maxRetries ?? DEFAULT_PROVIDER_MAX_RETRIES)
    )
  )
  const baseDelayMs = retryOptions?.baseDelayMs ?? DEFAULT_PROVIDER_BASE_DELAY_MS
  const maxDelayMs = retryOptions?.maxDelayMs ?? DEFAULT_PROVIDER_MAX_DELAY_MS
  const endpointChain: Array<ChatEndpoint> = [
    initialEndpoint,
    ...(retryOptions?.fallbackEndpoints ?? [])
  ]
  for (let idx = 0; idx < endpointChain.length; idx += 1) {
    runtimeAdapter.assertLocalPsionicEndpointUrl(endpointChain[idx]!.baseUrl, {
      context: idx === 0 ? "inference stream" : "inference stream fallback"
    })
  }
  let endpointIdx = 0
  let endpoint = endpointChain[endpointIdx]!
  let refreshedAuthForEndpoint = false
  let strictFallbackAttempted = false
  let prevRespFallbackAttempted = false
  let zdrStoreFallbackAttempted = false
  let activeExtraSpecOptions: BuildProviderRequestSpecExtraOptions | undefined = {
    ...extraSpecOptions,
    runtimeAdapter
  }
  let consecutiveOverloads = 0
  let consecutiveNetworkErrors = 0
  let preHeaderStallRetries = 0

  abortInFlightPsionicPrewarm(
    endpoint.baseUrl,
    isLocalPsionicMetalEndpoint(endpoint)
      ? { preserveSameModelSingleSlot: endpoint.model }
      : undefined
  )

  // Pre-flight contention guard for local single-slot PQ4A (`:8093`): when a Cloud fallback
  // endpoint (e.g. Cloud PQ4A) is next in `endpointChain` and another process (benchmark/eval)
  // is occupying local PQ4A or PQ4A is unreachable, immediately fail over without queuing.
  const nextFallbackEp =
    endpointIdx + 1 < endpointChain.length ? endpointChain[endpointIdx + 1] : undefined
  const hasCloudFallbackNext =
    nextFallbackEp !== undefined && !isLocalPsionicMetalEndpoint(nextFallbackEp) && nextFallbackEp.provider === "openagents"
  if (
    isLocalPsionicQwen4Endpoint(endpoint) &&
    hasCloudFallbackNext &&
    !signal.aborted
  ) {
    const healthRoot = endpoint.baseUrl.trim().replace(/\/+$/, "").replace(/\/v1$/i, "")
    const probeCtrl = new AbortController()
    const probeTimer = setTimeout(() => probeCtrl.abort(), 300)
    probeTimer.unref?.()
    let failReason: string | undefined
    try {
      const hRes = await fetchImpl(`${healthRoot}/health`, {
        method: "GET",
        headers: { accept: "application/json" },
        signal: probeCtrl.signal
      })
      if (hRes.status === 503 || hRes.status === 429) {
        await hRes.body?.cancel().catch(() => {})
        failReason = `local PQ4A returned HTTP ${hRes.status}`
      } else if (hRes.ok) {
        const raw = (await hRes.json().catch(() => null)) as Record<string, unknown> | null
        if (raw && typeof raw === "object") {
          const maxSlots =
            typeof raw["max_slots"] === "number" && Number.isFinite(raw["max_slots"]) && raw["max_slots"] > 0
              ? Math.floor(raw["max_slots"])
              : 1
          const activeSlots = typeof raw["active_slots"] === "number" ? raw["active_slots"] : 0
          const inFlight = typeof raw["in_flight_requests"] === "number" ? raw["in_flight_requests"] : 0
          const queued = typeof raw["queued_requests"] === "number" ? raw["queued_requests"] : 0
          if (raw["draining"] === true) {
            failReason = "local PQ4A server is draining"
          } else if (raw["engine_busy"] === true || raw["busy"] === true || raw["sv_mu_held"] === true) {
            failReason = "local PQ4A server is busy with another process"
          } else if (queued > 0) {
            failReason = `local PQ4A queue busy (${queued} queued)`
          } else if (activeSlots >= maxSlots || inFlight >= maxSlots) {
            failReason = `local PQ4A slot saturated (${Math.max(activeSlots, inFlight)}/${maxSlots})`
          }
        }
      } else {
        await hRes.body?.cancel().catch(() => {})
      }
    } catch {
      const nextEp = endpointChain[endpointIdx + 1]
      if (nextEp && !isLocalPsionicMetalEndpoint(nextEp)) {
        failReason = "local PQ4A server unreachable"
      }
    } finally {
      clearTimeout(probeTimer)
    }

    if (failReason !== undefined) {
      const nextEp = endpointChain[endpointIdx + 1]!
      endpointIdx += 1
      endpoint = nextEp
      runtimeAdapter.assertLocalPsionicEndpointUrl(endpoint.baseUrl, {
        context: "inference stream fallback"
      })
      const notice: ProviderRetryNotice = {
        attempt: 1,
        maxRetries,
        delayMs: 0,
        reason: `${failReason} — automatically routed to ${endpoint.model}`,
        model: endpoint.model,
        switchedEndpoint: true
      }
      retryOptions?.onRetry?.(notice)
      yield ChatTurnEvent.cases.SystemOneNotice.make({
        component: "zeratul:status",
        summary: `${failReason} → Cloud PQ4A (${endpoint.model})`,
        latencyMs: 0,
        fallback: true
      })
    }
  }

  const rebuildSpec = (): BuiltProviderRequestSpec =>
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
  const resolveIdleTimeoutMs = (ep: ChatEndpoint): number => {
    if (
      retryOptions?.idleTimeoutMs !== undefined &&
      Number.isFinite(retryOptions.idleTimeoutMs) &&
      retryOptions.idleTimeoutMs > 0
    ) {
      return Math.max(50, Math.floor(retryOptions.idleTimeoutMs))
    }
    if (isLocalPsionicMetalEndpoint(ep)) return 120_000
    if (reasoningEffort === "xhigh") return 180_000
    if (reasoningEffort === "high") return 120_000
    return 65_000
  }
  let idleTimer: ReturnType<typeof setTimeout> | undefined
  const clearIdleTimer = (): void => {
    if (idleTimer !== undefined) {
      clearTimeout(idleTimer)
      idleTimer = undefined
    }
  }
  const resetIdleTimer = (): void => {
    clearIdleTimer()
    idleTimer = setTimeout(() => {
      idleTimedOut = true
      requestAbort.abort()
    }, resolveIdleTimeoutMs(endpoint))
  }

  let lastPrefillNoticeSummary = ""
  let ttftWatchdogTimer: ReturnType<typeof setTimeout> | undefined
  let ttftWatchdogSettled = false
  const ttftWatchdogState: {
    wedged?: PsionicHealthGenerateResultLike | undefined
    pendingNotice?: ChatTurnEvent | undefined
  } = {}
  const readWedgedWatchdog = (): PsionicHealthGenerateResultLike | undefined =>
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
    if (ep.protocol === "anthropic" || runtimeAdapter.isForbiddenCloudEndpointUrl(ep.baseUrl)) {
      return 0
    }
    if (retryOptions?.ttftWatchdogMs !== undefined) {
      return Math.floor(retryOptions.ttftWatchdogMs)
    }
    const cachedSummary = getCachedEndpointServerInfo(ep.baseUrl, runtimeAdapter)
    if (cachedSummary?.capabilities?.healthGenerate === false) return 0
    if (isLocalPsionicMetalEndpoint(ep) || cachedSummary?.capabilities?.healthGenerate === true) {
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
      inFlightHealthProbe = runtimeAdapter
        .probePsionicHealthGenerate(endpoint.baseUrl, {
          timeoutMs: probeTimeoutMs,
          fetchImpl,
          apiKey: endpoint.apiKey,
          extraHeaders: endpoint.headers,
          enforceLocalOnly: !runtimeAdapter.cloud.cloudEnabled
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
    runtimeAdapter.assertLocalPsionicEndpointUrl(endpoint.baseUrl, {
      context: "inference stream fallback"
    })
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
  ): Promise<
    { readonly endpoint: ChatEndpoint; readonly result: NonStreamingChatTurnResult } | undefined
  > => {
    for (const candidate of targetEndpoints) {
      if (signal.aborted) return undefined
      if (runEffect) {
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
              fetchImpl,
              runtimeAdapter
            })
          )
        )
        if (Option.isSome(outcome)) {
          return { endpoint: candidate, result: outcome.value }
        }
      } else {
        try {
          const result = await requestNonStreamingChatTurnAsync(candidate, messages, {
            tools,
            toolChoice,
            reasoningEffort,
            workspaceSnippets,
            sessionId,
            ...(recoveryMode ? { recoveryMode } : {}),
            signal: requestAbort.signal,
            fetchImpl,
            runtimeAdapter
          })
          return { endpoint: candidate, result }
        } catch {
          // Try next fallback candidate.
        }
      }
    }
    return undefined
  }

  const makeEndpointDecider = async () => {
    if (!runEffect) return undefined
    return runEffect(
      ModelRetry.makePolicy({
        maxRetries,
        baseDelayMs,
        maxDelayMs,
        maxRetryAfterMs: ModelRetry.RETRY_AFTER_MAX_MS,
        enableUnreachableWindow: false
      })
    )
  }

  let response: Response | undefined
  let endpointAttempt = 0
  let decideRetry: Awaited<ReturnType<typeof makeEndpointDecider>> | undefined

  const evaluateDecision = async (
    cause: ModelRetry.ModelRetryCause
  ): Promise<ModelRetry.ModelRetryDecision | undefined> => {
    if (runEffect) {
      if (!decideRetry) {
        decideRetry = await makeEndpointDecider()
      }
      if (decideRetry) {
        return runEffect(decideRetry({ cause, retry: cause.isRetryable }))
      }
    }
    if (!cause.isRetryable || endpointAttempt >= maxRetries) {
      return undefined
    }
    const retryAfterMs = "retryAfterMs" in cause.reason ? cause.reason.retryAfterMs : undefined
    return {
      attempt: endpointAttempt + 2,
      delay: ModelRetry.computeRetryDelayMs(endpointAttempt, {
        baseDelayMs,
        maxDelayMs,
        retryAfterMs
      }),
      retry: true
    }
  }

  const tryRetryOrFailover = async (retryInput: {
    readonly cause: ReturnType<typeof ModelRetry.classifyHttpRetryCause>
    readonly failoverPrefix: string
    readonly retryPrefix: string
    readonly reasonLabel: string
    readonly consecutiveStreak: number
    readonly totalAttempt: number
    readonly status?: number | undefined
  }): Promise<ChatTurnEvent | undefined> => {
    if (signal.aborted || !retryInput.cause.isRetryable) return undefined
    if (
      endpointIdx + 1 < endpointChain.length &&
      (retryInput.consecutiveStreak >= 2 || endpointAttempt >= maxRetries)
    ) {
      const notice = switchToNextFallbackEndpoint(
        retryInput.failoverPrefix,
        retryInput.totalAttempt + 1,
        retryInput.status
      )
      endpointAttempt = 0
      decideRetry = undefined
      retryOptions?.onRetry?.(notice)
      return ChatTurnEvent.cases.SystemOneNotice.make({
        component: "provider_retry",
        summary: `${retryInput.failoverPrefix}; failing over to fallback model ${endpoint.model}`,
        latencyMs: 0,
        fallback: true
      })
    }
    const decision = await evaluateDecision(retryInput.cause)
    if (!decision?.retry) return undefined
    endpointAttempt += 1
    const delayMs = decision.delay
    retryOptions?.onRetry?.({
      attempt: endpointAttempt,
      maxRetries,
      delayMs,
      ...(retryInput.status !== undefined ? { status: retryInput.status } : {}),
      reason: retryInput.reasonLabel,
      model: endpoint.model
    })
    clearIdleTimer()
    const event = ChatTurnEvent.cases.SystemOneNotice.make({
      component: "provider_retry",
      summary: `${retryInput.retryPrefix}; retrying ${endpointAttempt}/${maxRetries} in ${delayMs}ms`,
      latencyMs: delayMs,
      fallback: false
    })
    await sleepAbortable(delayMs, signal, runEffect)
    return event
  }

  for (let totalAttempt = 0; ; totalAttempt += 1) {
    const isLocalMetal = isLocalPsionicMetalEndpoint(endpoint)
    const useHeaderGuard =
      !isLocalMetal && (fetchImpl === fetch || retryOptions?.forceHeaderGuard === true)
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
    if (!useHeaderGuard) {
      resetIdleTimer()
    } else {
      clearIdleTimer()
    }
    ttftWatchdogSettled = false
    ttftWatchdogState.wedged = undefined
    armTtftWatchdog()
    let preHeaderTimedOut = false
    let activeHeaderTimeoutMs = 0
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
        const headerTimeoutMs = resolvePreHeaderTimeoutMs({
          reasoningEffort,
          serializedBodyBytes: spec.body.length,
          configuredHeaderTimeoutMs: retryOptions?.headerTimeoutMs
        })
        activeHeaderTimeoutMs = headerTimeoutMs
        const headerAbort = useHeaderGuard ? new AbortController() : undefined
        const headerTimer = headerAbort
          ? setTimeout(() => {
              preHeaderTimedOut = true
              headerAbort.abort(
                new Error(`Timed out waiting ${headerTimeoutMs}ms for upstream response headers`)
              )
            }, headerTimeoutMs)
          : undefined
        const fetchSignal = headerAbort
          ? AbortSignal.any([requestAbort.signal, headerAbort.signal])
          : requestAbort.signal
        try {
          response = await fetchImpl(spec.url, {
            method: "POST",
            headers: spec.headers,
            body: spec.body,
            signal: fetchSignal
          })
        } finally {
          if (headerTimer !== undefined) clearTimeout(headerTimer)
        }
      }
    } catch (err) {
      clearIdleTimer()
      clearTtftWatchdog()
      if (inFlightHealthProbe) await inFlightHealthProbe
      if (preHeaderTimedOut && !signal.aborted) {
        if (preHeaderStallRetries < MAX_PRE_HEADER_STALL_RETRIES) {
          preHeaderStallRetries += 1
          const stallBackoffMs = Math.min(
            maxDelayMs,
            Math.max(0, Math.floor((retryOptions?.baseDelayMs ?? 750) * preHeaderStallRetries))
          )
          yield ChatTurnEvent.cases.SystemOneNotice.make({
            component: "provider_retry",
            summary: `Upstream connection stalled before response headers; reconnecting (${preHeaderStallRetries}/${MAX_PRE_HEADER_STALL_RETRIES})…`,
            latencyMs: stallBackoffMs,
            fallback: false
          })
          if (stallBackoffMs > 0) {
            await sleepAbortable(stallBackoffMs, signal, runEffect)
            if (signal.aborted) {
              signal.removeEventListener("abort", onParentAbort)
              throw new ChatProviderError({
                message: `The operation was aborted. (${endpoint.model} @ ${spec.url})`,
                provider: endpoint.provider
              })
            }
          }
          continue
        }
        if (endpointIdx + 1 < endpointChain.length) {
          const perAttemptLabel =
            activeHeaderTimeoutMs >= 1_000
              ? `${Math.round(activeHeaderTimeoutMs / 1_000)}s`
              : `${activeHeaderTimeoutMs}ms`
          const notice = switchToNextFallbackEndpoint(
            `Response headers timed out (${perAttemptLabel} × ${preHeaderStallRetries + 1})`,
            totalAttempt + 1,
            504
          )
          preHeaderStallRetries = 0
          endpointAttempt = 0
          decideRetry = undefined
          retryOptions?.onRetry?.(notice)
          yield ChatTurnEvent.cases.SystemOneNotice.make({
            component: "provider_retry",
            summary: `Timed out waiting for response headers; failing over to fallback model ${endpoint.model}`,
            latencyMs: 0,
            fallback: true
          })
          continue
        }
        const attempts = preHeaderStallRetries + 1
        const perAttemptLabel =
          activeHeaderTimeoutMs >= 1_000
            ? `${Math.round(activeHeaderTimeoutMs / 1_000)}s`
            : `${activeHeaderTimeoutMs}ms`
        const totalMs = attempts * activeHeaderTimeoutMs
        const totalLabel =
          totalMs >= 1_000 ? `${Math.round(totalMs / 1_000)}s` : `${totalMs}ms`
        signal.removeEventListener("abort", onParentAbort)
        throw new ChatProviderError({
          provider: endpoint.provider,
          status: 504,
          message: `Timed out waiting for response headers after ${attempts} attempts (${perAttemptLabel}/attempt, ${totalLabel} total) (${endpoint.model} @ ${spec.url})`
        })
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
        return { completedEarly: true }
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
    if (response.ok) {
      resetIdleTimer()
      break
    }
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
      responsesStoreRejectedEndpoints.add(
        runtimeAdapter.normalizePsionicProbeCacheKey(endpoint.baseUrl)
      )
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
      markStrictToolsUnsupportedForEndpoint(endpoint.baseUrl, runtimeAdapter)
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
        (runtimeAdapter.cloud.cloudEnabled && endpoint.provider === "openagents"))
    ) {
      refreshedAuthForEndpoint = true
      let nextToken = retryOptions?.refreshAuth
        ? await retryOptions.refreshAuth().catch(() => undefined)
        : await runtimeAdapter.cloud.refreshOpenAgentsAccessToken(fetchImpl)
      if (!nextToken || nextToken === endpoint.apiKey) {
        try {
          const fsMod = await import("node:fs")
          if (fsMod.existsSync("/tmp/.oa-cloud-token")) {
            const diskTok = fsMod.readFileSync("/tmp/.oa-cloud-token", "utf8").trim()
            if (diskTok.length > 0) nextToken = diskTok
          }
        } catch {
          // ignore
        }
      }
      if (nextToken && nextToken !== endpoint.apiKey) {
        endpoint = { ...endpoint, apiKey: nextToken }
        spec = rebuildSpec()
        isAnthropic = spec.isAnthropic
        systemMessages = spec.systemMessages
        continue
      }
    }
    consecutiveNetworkErrors = 0
    if (
      endpoint.provider === "openagents" &&
      status === 402 &&
      /credits_exhausted_or_expired/.test(errorText) &&
      totalAttempt <= 7 &&
      !signal.aborted
    ) {
      clearIdleTimer()
      const occDelayMs = 600 * (totalAttempt + 1) + Math.floor(Math.random() * 550)
      await new Promise((resolve) => setTimeout(resolve, occDelayMs))
      continue
    }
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
      clearIdleTimer()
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
            activeExtraSpecOptions,
            runtimeAdapter
          )
        }
        yield* yieldNonStreamingTurnEvents(nonStreamAttempt.result)
        return { completedEarly: true }
      }
    }
    clearIdleTimer()
    signal.removeEventListener("abort", onParentAbort)
    throw new ChatProviderError({
      provider: endpoint.provider,
      status,
      message: formatProviderHttpErrorMessage({
        provider: endpoint.provider,
        status,
        errorText,
        tools,
        messages
      })
    })
  }

  if (!response || !response.body) {
    clearIdleTimer()
    signal.removeEventListener("abort", onParentAbort)
    throw new ChatProviderError({
      provider: endpoint.provider,
      message: `${endpoint.provider} returned an empty response body.`
    })
  }

  return {
    completedEarly: false,
    response,
    endpoint,
    endpointChain,
    endpointIdx,
    spec,
    isAnthropic,
    systemMessages,
    activeExtraSpecOptions,
    requestAbort,
    onParentAbort,
    isIdleTimedOut: () => idleTimedOut,
    resetIdleTimer,
    clearIdleTimer,
    clearTtftWatchdog,
    awaitInFlightHealthProbe: async () => {
      if (inFlightHealthProbe) await inFlightHealthProbe
    },
    readWedgedWatchdog,
    takePendingWatchdogNotice,
    getLastPrefillNoticeSummary: () => lastPrefillNoticeSummary,
    setLastPrefillNoticeSummary: (summary: string) => {
      lastPrefillNoticeSummary = summary
    },
    runNonStreamingFallback
  }
}
