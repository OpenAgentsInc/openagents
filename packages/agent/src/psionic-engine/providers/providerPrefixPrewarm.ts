import { setTimeout as delayTimerMs } from "node:timers/promises"
import { isStrictLoopbackUrl } from "../../protocol/loopback.ts"
import { isZeratulStrategyModelId } from "../contracts.ts"
import {
  resolvePsionicQwen4PrefixPrewarmUrl,
  type Qwen4WorkspaceContextSnippet
} from "../../providers/qwen4WorkspaceContext.ts"
import { createResponsesSseStateMachine, extractServerInfoSummary } from "../responses/index.ts"
import {
  ChatEndpoint,
  ChatMessage,
  ChatUsage,
  ChatWireProtocol,
  endpointServerInfoSummaryCache,
  getCachedEndpointServerInfo,
  hasNegativeEndpointServerInfoCache,
  isLocalPsionicGlimmerEndpoint,
  isLocalPsionicNemochonkEndpoint,
  isLocalPsionicQwen4Endpoint,
  isSupportedLocalMuseGlimmerModel,
  isSupportedLocalPq4aModel,
  normalizeBaseUrl,
  probeEndpointServerInfo,
  probeOpenAiModels,
  shouldNegotiatePsionicWireV2
} from "./chatProviderTypesAndProbes.ts"
import {
  buildSessionRetryOptions,
  completedPrewarmTtl,
  getEndpointCacheTelemetry,
  inFlightPrewarms,
  isPsionicStrictToolsOptedOut,
  parseNonStreamingCompletionResponse,
  prewarmControllers,
  prewarmTimers,
  recordProviderCacheTelemetry,
  serializeOpenAiMessages,
  supportsStrictToolsEndpoint,
  supportsStructuralTagEndpoint,
  type ActivePsionicPrewarmSnapshot,
  type AmbientEffectRunner,
  type BuildProviderRequestSpecExtraOptions,
  type PendingPrewarmDebounce,
  type ProviderRecoveryMode
} from "./openaiChatWire.ts"
import {
  PREWARM_DEBOUNCE_MS,
  activeAgentToolStreams,
  buildProviderRequestSpec,
  buildPsionicPrewarmKey,
  markPsionicPrefixWarmed,
  notifyPrewarmStateListeners,
  requestNonStreamingChatTurn,
  requestNonStreamingChatTurnAsync,
  type NonStreamingChatTurnOptions
} from "./providerRequestBuilder.ts"
import {
  LOCAL_ONLY_PROVIDER_RUNTIME_ADAPTER,
  type ProviderRuntimeAdapter
} from "./providerRuntimeService.ts"
import {
  iterateSseEvents,
  streamChatTurn,
  type StreamChatTurnOptions
} from "./providerStreaming.ts"
import {
  ReasoningEffortProfile,
  buildDefaultSystemPrompt,
  buildOpenAgentsCloudEndpoint,
  buildResponsesChainCacheKey,
  clearResponsesChainStateForSession,
  isVisionCapableEndpoint,
  markStrictToolsUnsupportedForEndpoint,
  parseSseDataPayload,
  resolveLocalPsionicFallbackEndpoints,
  serializeAnthropicMessages,
  serializeAnthropicSystemBlocks,
  serializeOpenAiWireTools,
  stripSystemPromptDynamicBoundary,
  supportsResponsesCompactEndpoint,
  type WireToolChoice,
  supportsResponsesStoreEndpoint,
  type AvailableModelOption,
  type ProviderRetryNotice,
  type ProviderRetryOptions,
  type ProviderToolWireDefinition,
  type ResolveStrictToolsOptions,
  type RuntimeIdentityContext,
  type SerializeMultimodalOptions
} from "./systemPromptAndWireConfig.ts"

export async function waitForActiveAgentToolStreamEnd(
  baseUrl: string,
  options: {
    readonly maxWaitMs?: number | undefined
    readonly signal?: AbortSignal | undefined
    readonly runtimeAdapter?: ProviderRuntimeAdapter | undefined
  } = {}
): Promise<void> {
  const runtimeAdapter = options.runtimeAdapter ?? LOCAL_ONLY_PROVIDER_RUNTIME_ADAPTER
  const key = runtimeAdapter.normalizePsionicProbeCacheKey(baseUrl)
  const bucket = activeAgentToolStreams.get(key)
  if (!bucket || bucket.count <= 0 || options.signal?.aborted) {
    return
  }
  const maxWaitMs = Math.max(50, Math.min(5_000, Math.floor(options.maxWaitMs ?? 2_500)))
  const waitAbort = new AbortController()
  const onDone = (): void => {
    if (!waitAbort.signal.aborted) waitAbort.abort()
  }
  bucket.waiters.add(onDone)
  options.signal?.addEventListener("abort", onDone, { once: true })
  try {
    await delayTimerMs(maxWaitMs, undefined, { signal: waitAbort.signal })
  } catch {
    // Aborted or timed out.
  } finally {
    bucket.waiters.delete(onDone)
    options.signal?.removeEventListener("abort", onDone)
  }
}

export function isPsionicPrefixWarmed(
  baseUrl: string,
  model: string,
  systemPrompt: string,
  wireTools: ReadonlyArray<ProviderToolWireDefinition>,
  strictOptions?: ResolveStrictToolsOptions | undefined,
  runtimeAdapter: ProviderRuntimeAdapter = LOCAL_ONLY_PROVIDER_RUNTIME_ADAPTER
): boolean {
  const key = buildPsionicPrewarmKey(
    baseUrl,
    model,
    systemPrompt,
    wireTools,
    strictOptions,
    runtimeAdapter
  )
  const expiresAt = completedPrewarmTtl.get(key)
  if (expiresAt === undefined) return false
  if (Date.now() < expiresAt) return true
  completedPrewarmTtl.delete(key)
  return false
}

export function supportsMaxNewTokensZeroPrefixSeed(
  endpoint: ChatEndpoint,
  catalog?: ReadonlyArray<AvailableModelOption>,
  runtimeAdapter: ProviderRuntimeAdapter = LOCAL_ONLY_PROVIDER_RUNTIME_ADAPTER
): boolean | "unknown" {
  if (endpoint.protocol === "anthropic") return false
  if (runtimeAdapter.isForbiddenCloudEndpointUrl(endpoint.baseUrl)) return false
  const localProbed = runtimeAdapter.getCachedPsionicServerInfo(endpoint.baseUrl)?.info
  if (localProbed?.capabilities?.max_new_tokens_zero !== undefined) {
    return localProbed.capabilities.max_new_tokens_zero
  }
  const cacheKey = runtimeAdapter.normalizePsionicProbeCacheKey(endpoint.baseUrl)
  const directSummary = endpointServerInfoSummaryCache.get(cacheKey)
  const summary = directSummary ?? (localProbed ? extractServerInfoSummary(localProbed) : undefined)
  if (summary?.capabilities?.maxNewTokensZero !== undefined) {
    return summary.capabilities.maxNewTokensZero
  }
  if (catalog) {
    const matched = catalog.find(
      (c) =>
        runtimeAdapter.normalizePsionicProbeCacheKey(c.baseUrl) === cacheKey &&
        (c.id === endpoint.model || (c.aliases?.includes(endpoint.model) ?? false))
    )
    if (matched?.capabilities?.maxNewTokensZero !== undefined) {
      return matched.capabilities.maxNewTokensZero
    }
  }
  if (
    isStrictLoopbackUrl(endpoint.baseUrl) &&
    (isLocalPsionicQwen4Endpoint(endpoint) ||
      isLocalPsionicNemochonkEndpoint(endpoint) ||
      isLocalPsionicGlimmerEndpoint(endpoint) ||
      isSupportedLocalPq4aModel(endpoint.model) ||
      isSupportedLocalMuseGlimmerModel(endpoint.model) ||
      endpoint.model.trim().toLowerCase() === "openagents/pq4a")
  ) {
    return true
  }
  if (
    directSummary !== undefined ||
    hasNegativeEndpointServerInfoCache(endpoint.baseUrl, runtimeAdapter)
  ) {
    return false
  }
  return "unknown"
}

export interface SeedPsionicPrefixOptions {
  readonly systemPrompt: string
  readonly tools?: ReadonlyArray<ProviderToolWireDefinition> | undefined
  readonly reasoningEffort?: ReasoningEffortProfile | undefined
  readonly sessionId?: string | undefined
  readonly timeoutMs?: number | undefined
  readonly strictTools?: boolean | undefined
  readonly env?: NodeJS.ProcessEnv | undefined
  readonly homeDir?: string | undefined
  readonly signal?: AbortSignal | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly runtimeAdapter?: ProviderRuntimeAdapter | undefined
}

export interface SeedPsionicPrefixResult {
  readonly ok: boolean
  readonly skipped: boolean
  readonly elapsedMs: number
  readonly usage?: ChatUsage | undefined
  readonly error?: string | undefined
}

export async function seedPsionicPromptPrefix(
  endpoint: ChatEndpoint,
  options: SeedPsionicPrefixOptions
): Promise<SeedPsionicPrefixResult> {
  const runtimeAdapter = options.runtimeAdapter ?? LOCAL_ONLY_PROVIDER_RUNTIME_ADAPTER
  const tools = options.tools ?? []
  const strictOpts: ResolveStrictToolsOptions = {
    strictTools: options.strictTools,
    env: options.env,
    homeDir: options.homeDir
  }
  const normalizedSystem = stripSystemPromptDynamicBoundary(options.systemPrompt)
  if (normalizedSystem.trim().length === 0 && tools.length === 0) {
    return { ok: true, skipped: true, elapsedMs: 0 }
  }
  if (
    isPsionicPrefixWarmed(
      endpoint.baseUrl,
      endpoint.model,
      normalizedSystem,
      tools,
      strictOpts,
      runtimeAdapter
    )
  ) {
    return { ok: true, skipped: true, elapsedMs: 0 }
  }
  runtimeAdapter.assertLocalPsionicEndpointUrl(endpoint.baseUrl, {
    context: "subagent prefix seed"
  })
  const fetchImpl = options.fetchImpl ?? fetch
  const timeoutMs = Math.max(200, Math.min(30_000, Math.floor(options.timeoutMs ?? 10_000)))
  const spec = buildProviderRequestSpec(
    endpoint,
    [{ role: "system", content: options.systemPrompt }],
    tools,
    undefined,
    options.reasoningEffort,
    undefined,
    false,
    options.sessionId,
    undefined,
    0,
    { ...strictOpts, runtimeAdapter }
  )
  const controller = new AbortController()
  const onAbort = (): void => controller.abort()
  if (options.signal) {
    if (options.signal.aborted) {
      return { ok: false, skipped: true, elapsedMs: 0, error: "aborted" }
    }
    options.signal.addEventListener("abort", onAbort, { once: true })
  }
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  const startedAt = performance.now()
  try {
    const res = await fetchImpl(spec.url, {
      method: "POST",
      headers: spec.headers,
      body: spec.body,
      signal: controller.signal
    })
    const elapsedMs = Math.max(1, Math.round(performance.now() - startedAt))
    if (!res.ok) {
      const errText = await res.text().catch(() => "")
      return {
        ok: false,
        skipped: false,
        elapsedMs,
        error: `HTTP ${res.status}${errText ? `: ${errText.slice(0, 120)}` : ""}`
      }
    }
    const contentType = res.headers.get("content-type")?.toLowerCase() ?? ""
    let usage: ChatUsage | undefined
    if (contentType.includes("text/event-stream")) {
      const rawSse = await res.text().catch(() => "")
      const sm =
        endpoint.protocol === "openai-responses" ? createResponsesSseStateMachine() : undefined
      for (const line of rawSse.split(/\r?\n/)) {
        const trimmed = line.trim()
        if (!trimmed.startsWith("data:")) continue
        const data = trimmed.slice(5).trim()
        const chunk = sm
          ? sm.push(data)
          : parseSseDataPayload(endpoint.protocol, data, undefined, runtimeAdapter)
        if (chunk?.usage) usage = chunk.usage
      }
    } else {
      const rawJson = await res.json().catch(() => undefined)
      if (rawJson !== undefined) {
        const parsed = parseNonStreamingCompletionResponse(
          endpoint.protocol,
          rawJson,
          endpoint.model,
          elapsedMs,
          tools,
          undefined,
          runtimeAdapter
        )
        usage = parsed?.usage
      }
    }
    if (usage) {
      recordProviderCacheTelemetry(
        {
          sessionId: options.sessionId,
          baseUrl: endpoint.baseUrl,
          usage
        },
        runtimeAdapter
      )
    }
    markPsionicPrefixWarmed(
      endpoint.baseUrl,
      endpoint.model,
      normalizedSystem,
      tools,
      strictOpts,
      runtimeAdapter
    )
    return {
      ok: true,
      skipped: false,
      elapsedMs,
      ...(usage !== undefined ? { usage } : {})
    }
  } catch (err) {
    if (runtimeAdapter.isCloudEndpointBlockedError(err)) throw err
    return {
      ok: false,
      skipped: false,
      elapsedMs: Math.max(1, Math.round(performance.now() - startedAt)),
      error: err instanceof Error ? err.message : String(err)
    }
  } finally {
    clearTimeout(timer)
    options.signal?.removeEventListener("abort", onAbort)
  }
}

export async function prewarmPsionicQwen4Prefix(
  endpoint: ChatEndpoint,
  systemPrompt: string,
  tools: ReadonlyArray<ProviderToolWireDefinition>,
  fetchImpl: typeof fetch = fetch,
  debounceMs: number = PREWARM_DEBOUNCE_MS,
  strictOptions?: ResolveStrictToolsOptions | undefined,
  runtimeAdapter: ProviderRuntimeAdapter = LOCAL_ONLY_PROVIDER_RUNTIME_ADAPTER
): Promise<void> {
  if (!isLocalPsionicQwen4Endpoint(endpoint) && !isLocalPsionicGlimmerEndpoint(endpoint)) return
  const isLocalQwen4 = isLocalPsionicQwen4Endpoint(endpoint)
  const isLocalGlimmer = isLocalPsionicGlimmerEndpoint(endpoint)
  const isZeratulModel = isZeratulStrategyModelId(endpoint.model)
  const wireModel = isLocalQwen4 && isZeratulModel ? "local/pq4a" : endpoint.model
  const rawEffort = strictOptions?.reasoningEffort
  const prewarmEffort =
    isLocalGlimmer || isZeratulModel
      ? rawEffort === undefined || rawEffort === "auto"
        ? "medium"
        : rawEffort === "off"
          ? "low"
          : rawEffort
      : "medium"
  let url: string
  try {
    url = resolvePsionicQwen4PrefixPrewarmUrl(endpoint.baseUrl)
  } catch {
    return
  }
  const effectiveStrictOpts: ResolveStrictToolsOptions | undefined =
    strictOptions ??
    (endpoint.strictTools !== undefined ? { strictTools: endpoint.strictTools } : undefined)
  const normalizedSystemPrompt = stripSystemPromptDynamicBoundary(systemPrompt)
  const userPrefix =
    effectiveStrictOpts?.userPrefixMessage !== undefined &&
    effectiveStrictOpts.userPrefixMessage.trim().length > 0
      ? effectiveStrictOpts.userPrefixMessage
      : undefined
  if (normalizedSystemPrompt.trim().length === 0 && userPrefix === undefined && tools.length === 0) {
    return
  }
  const baseKey = normalizeBaseUrl(endpoint.baseUrl)
  const key = buildPsionicPrewarmKey(
    endpoint.baseUrl,
    endpoint.model,
    normalizedSystemPrompt,
    tools,
    effectiveStrictOpts,
    runtimeAdapter
  )
  const now = Date.now()
  const expiresAt = completedPrewarmTtl.get(key)
  if (expiresAt !== undefined) {
    if (now < expiresAt) return
    completedPrewarmTtl.delete(key)
  }
  for (const [k, exp] of completedPrewarmTtl) {
    if (now >= exp) completedPrewarmTtl.delete(k)
  }
  const existingInFlight = inFlightPrewarms.get(baseKey)
  if (existingInFlight?.key === key) {
    return existingInFlight.promise
  }
  const existing = prewarmTimers.get(baseKey)
  if (existing !== undefined) {
    prewarmTimers.delete(baseKey)
    existing.cancel()
  }
  if (debounceMs > 0) {
    const debounceAbort = new AbortController()
    const entry: PendingPrewarmDebounce = {
      cancel: () => {
        if (!debounceAbort.signal.aborted) debounceAbort.abort()
      }
    }
    prewarmTimers.set(baseKey, entry)
    let cancelled = false
    try {
      await delayTimerMs(debounceMs, undefined, { signal: debounceAbort.signal })
    } catch {
      cancelled = true
    } finally {
      if (prewarmTimers.get(baseKey) === entry) {
        prewarmTimers.delete(baseKey)
      }
    }
    if (cancelled) return
  }
  const postDebounceInFlight = inFlightPrewarms.get(baseKey)
  if (postDebounceInFlight?.key === key) {
    return postDebounceInFlight.promise
  }
  const freshExpiresAt = completedPrewarmTtl.get(key)
  if (freshExpiresAt !== undefined && Date.now() < freshExpiresAt) {
    return
  }
  const strictTools = supportsStrictToolsEndpoint(endpoint, effectiveStrictOpts, runtimeAdapter)
  const wireTools = serializeOpenAiWireTools(tools, { strictTools })
  const wireToolsJson = JSON.stringify(wireTools)
  const approxTokens = Math.max(
    256,
    Math.round(
      (normalizedSystemPrompt.length + (userPrefix?.length ?? 0) + wireToolsJson.length) / 3.6
    )
  )
  const expectedDurationMs = isLocalGlimmer
    ? Math.max(4_500, Math.round((approxTokens / 820) * 1_000))
    : Math.max(1_500, Math.round((approxTokens / 3_500) * 1_000))
  const controller = new AbortController()
  prewarmControllers.set(baseKey, controller)
  const timeoutMs = isLocalGlimmer ? 45_000 : 15_000
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  timer.unref?.()
  const startedAtMs = Date.now()
  const snapshot: ActivePsionicPrewarmSnapshot = {
    baseUrl: baseKey,
    key,
    model: endpoint.model,
    startedAtMs,
    approxTokens,
    expectedDurationMs
  }
  let runPromise: Promise<void> | undefined
  runPromise = (async () => {
    try {
      const prewarmHeaders: Record<string, string> = { "content-type": "application/json" }
      if (endpoint.headers) {
        for (const [hk, hv] of Object.entries(endpoint.headers)) {
          prewarmHeaders[hk] = hv
        }
      }
      if (endpoint.apiKey && prewarmHeaders["authorization"] === undefined) {
        prewarmHeaders["authorization"] = `Bearer ${endpoint.apiKey}`
      }
      const res = await fetchImpl(url, {
        method: "POST",
        headers: prewarmHeaders,
        body: JSON.stringify({
          model: wireModel,
          system_only:
            userPrefix !== undefined ? false : (effectiveStrictOpts?.systemOnly ?? isLocalGlimmer),
          reasoning_effort: prewarmEffort,
          messages:
            userPrefix !== undefined
              ? normalizedSystemPrompt.trim().length > 0
                ? [
                    { role: "system", content: normalizedSystemPrompt },
                    { role: "user", content: userPrefix }
                  ]
                : [{ role: "user", content: userPrefix }]
              : normalizedSystemPrompt.trim().length > 0
                ? [{ role: "system", content: normalizedSystemPrompt }]
                : [],
          ...(wireTools.length > 0 ? { tools: wireTools } : {})
        }),
        signal: controller.signal
      })
      if (res.ok) {
        markPsionicPrefixWarmed(
          endpoint.baseUrl,
          endpoint.model,
          normalizedSystemPrompt,
          tools,
          effectiveStrictOpts,
          runtimeAdapter
        )
      }
    } catch {
      // Prewarm failure is best-effort.
    } finally {
      clearTimeout(timer)
      if (prewarmControllers.get(baseKey) === controller) prewarmControllers.delete(baseKey)
      if (runPromise !== undefined && inFlightPrewarms.get(baseKey)?.promise === runPromise) {
        inFlightPrewarms.delete(baseKey)
        notifyPrewarmStateListeners(baseKey, undefined)
      }
    }
  })()
  inFlightPrewarms.set(baseKey, { ...snapshot, promise: runPromise })
  notifyPrewarmStateListeners(baseKey, snapshot)
  await runPromise
}

export function bindProviderRuntime(adapter: ProviderRuntimeAdapter) {
  return Object.freeze({
    shouldNegotiatePsionicWireV2: (
      endpoint: Pick<ChatEndpoint, "provider" | "protocol" | "baseUrl">
    ) => shouldNegotiatePsionicWireV2(endpoint, adapter),
    probeOpenAiModels: (
      baseUrl: string,
      apiKey: string | undefined,
      fetchImpl: typeof fetch,
      timeoutMs = 1500,
      extraHeaders?: Readonly<Record<string, string>> | undefined
    ) => probeOpenAiModels(baseUrl, apiKey, fetchImpl, timeoutMs, extraHeaders, adapter),
    hasNegativeEndpointServerInfoCache: (baseUrl: string) =>
      hasNegativeEndpointServerInfoCache(baseUrl, adapter),
    getCachedEndpointServerInfo: (baseUrl: string) => getCachedEndpointServerInfo(baseUrl, adapter),
    probeEndpointServerInfo: (
      baseUrl: string,
      apiKey: string | undefined,
      fetchImpl: typeof fetch = fetch,
      timeoutMs = 1000,
      extraHeaders?: Readonly<Record<string, string>> | undefined
    ) => probeEndpointServerInfo(baseUrl, apiKey, fetchImpl, timeoutMs, extraHeaders, adapter),
    parseSseDataPayload: (protocol: ChatWireProtocol, rawData: string, sseEventType?: string) =>
      parseSseDataPayload(protocol, rawData, sseEventType, adapter),
    isVisionCapableEndpoint: (ep: {
      readonly model: string
      readonly baseUrl?: string | undefined
      readonly provider?: string | undefined
      readonly protocol?: string | undefined
    }) => isVisionCapableEndpoint(ep, adapter),
    buildDefaultSystemPrompt: (cwd?: string, identity?: RuntimeIdentityContext) =>
      buildDefaultSystemPrompt(cwd, identity, adapter),
    buildOpenAgentsCloudEndpoint: (
      cloudAuth:
        | {
            readonly accessToken?: string | undefined
            readonly origin?: string | undefined
            readonly email?: string | undefined
            readonly isAdmin?: boolean | undefined
          }
        | undefined,
      modelId: string,
      env?: Readonly<Record<string, string | undefined>>
    ) => buildOpenAgentsCloudEndpoint(cloudAuth, modelId, env, adapter),
    markStrictToolsUnsupportedForEndpoint: (baseUrl: string) =>
      markStrictToolsUnsupportedForEndpoint(baseUrl, adapter),
    buildResponsesChainCacheKey: (
      endpoint: Pick<ChatEndpoint, "baseUrl" | "model" | "apiKey" | "headers">,
      sessionId?: string | undefined
    ) => buildResponsesChainCacheKey(endpoint, sessionId, adapter),
    clearResponsesChainStateForSession: (
      endpoint: Pick<ChatEndpoint, "baseUrl" | "model" | "apiKey" | "headers">,
      sessionId?: string | undefined
    ) => clearResponsesChainStateForSession(endpoint, sessionId, adapter),
    supportsResponsesStoreEndpoint: (endpoint: Pick<ChatEndpoint, "protocol" | "baseUrl">) =>
      supportsResponsesStoreEndpoint(endpoint, adapter),
    supportsResponsesCompactEndpoint: (endpoint: Pick<ChatEndpoint, "protocol" | "baseUrl">) =>
      supportsResponsesCompactEndpoint(endpoint, adapter),
    serializeAnthropicSystemBlocks: (systemPrompt: string) =>
      serializeAnthropicSystemBlocks(systemPrompt, adapter),
    serializeAnthropicMessages: (
      messages: ReadonlyArray<ChatMessage>,
      targetModel?: string | undefined,
      multimodalOptions?: SerializeMultimodalOptions
    ) => serializeAnthropicMessages(messages, targetModel, multimodalOptions, adapter),
    resolveLocalPsionicFallbackEndpoints: (
      primary: ChatEndpoint,
      catalog: ReadonlyArray<AvailableModelOption>,
      options?: {
        readonly explicitFallbackModel?: string | undefined
        readonly maxFallbacks?: number | undefined
        readonly includeInstalled?: boolean | undefined
      }
    ) => resolveLocalPsionicFallbackEndpoints(primary, catalog, options, adapter),
    buildSessionRetryOptions: (input: {
      readonly primaryEndpoint: ChatEndpoint
      readonly catalog?: ReadonlyArray<AvailableModelOption> | undefined
      readonly explicitFallbackModel?: string | undefined
      readonly explicitFallbackEndpoints?: ReadonlyArray<ChatEndpoint> | undefined
      readonly maxRetries?: number | undefined
      readonly baseDelayMs?: number | undefined
      readonly maxDelayMs?: number | undefined
      readonly nonStreamingFallbackOnOverload?: boolean | undefined
      readonly onRetry?: ((info: ProviderRetryNotice) => void) | undefined
    }) => buildSessionRetryOptions(input, adapter),
    parseNonStreamingCompletionResponse: (
      protocol: ChatWireProtocol,
      rawJson: unknown,
      endpointModel: string,
      elapsedMs = 1,
      tools?: ReadonlyArray<ProviderToolWireDefinition> | undefined,
      wireOptions?: { readonly isPsionicWireV2?: boolean | undefined }
    ) =>
      parseNonStreamingCompletionResponse(
        protocol,
        rawJson,
        endpointModel,
        elapsedMs,
        tools,
        wireOptions,
        adapter
      ),
    recordProviderCacheTelemetry: (input: {
      readonly sessionId?: string | undefined
      readonly baseUrl?: string | undefined
      readonly usage?: ChatUsage | undefined
    }) => recordProviderCacheTelemetry(input, adapter),
    getEndpointCacheTelemetry: (baseUrl: string | undefined) =>
      getEndpointCacheTelemetry(baseUrl, adapter),
    serializeOpenAiMessages: (
      messages: ReadonlyArray<ChatMessage>,
      preserveReasoning: boolean,
      targetEndpoint?: Pick<ChatEndpoint, "model" | "baseUrl"> & {
        readonly provider?: string | undefined
        readonly protocol?: ChatWireProtocol | undefined
      },
      multimodalOptions?: SerializeMultimodalOptions
    ) =>
      serializeOpenAiMessages(
        messages,
        preserveReasoning,
        targetEndpoint,
        multimodalOptions,
        adapter
      ),
    isPsionicStrictToolsOptedOut: (options?: ResolveStrictToolsOptions) =>
      isPsionicStrictToolsOptedOut(options, adapter),
    supportsStrictToolsEndpoint: (
      endpoint: Pick<ChatEndpoint, "protocol" | "baseUrl"> & {
        readonly strictTools?: boolean | undefined
      },
      options?: ResolveStrictToolsOptions
    ) => supportsStrictToolsEndpoint(endpoint, options, adapter),
    supportsStructuralTagEndpoint: (
      endpoint: Pick<ChatEndpoint, "protocol" | "baseUrl">,
      options?: ResolveStrictToolsOptions
    ) => supportsStructuralTagEndpoint(endpoint, options, adapter),
    buildProviderRequestSpec: (
      endpoint: ChatEndpoint,
      messages: ReadonlyArray<ChatMessage>,
      tools: ReadonlyArray<ProviderToolWireDefinition>,
      toolChoice: WireToolChoice | undefined,
      reasoningEffort: ReasoningEffortProfile | undefined,
      workspaceSnippets: ReadonlyArray<Qwen4WorkspaceContextSnippet> | undefined,
      stream = true,
      sessionId?: string | undefined,
      recoveryMode?: ProviderRecoveryMode | undefined,
      maxOutputTokens?: number | undefined,
      extraOptions?: BuildProviderRequestSpecExtraOptions | undefined
    ) =>
      buildProviderRequestSpec(
        endpoint,
        messages,
        tools,
        toolChoice,
        reasoningEffort,
        workspaceSnippets,
        stream,
        sessionId,
        recoveryMode,
        maxOutputTokens,
        { ...extraOptions, runtimeAdapter: extraOptions?.runtimeAdapter ?? adapter }
      ),
    buildPsionicPrewarmKey: (
      baseUrl: string,
      model: string,
      systemPrompt: string,
      tools: ReadonlyArray<ProviderToolWireDefinition>,
      strictOptions?: ResolveStrictToolsOptions | undefined
    ) => buildPsionicPrewarmKey(baseUrl, model, systemPrompt, tools, strictOptions, adapter),
    markPsionicPrefixWarmed: (
      baseUrl: string,
      model: string,
      systemPrompt: string,
      wireTools: ReadonlyArray<ProviderToolWireDefinition>,
      strictOptions?: ResolveStrictToolsOptions | undefined
    ) => markPsionicPrefixWarmed(baseUrl, model, systemPrompt, wireTools, strictOptions, adapter),
    requestNonStreamingChatTurnAsync: (
      endpoint: ChatEndpoint,
      messages: ReadonlyArray<ChatMessage>,
      options: NonStreamingChatTurnOptions = {}
    ) =>
      requestNonStreamingChatTurnAsync(endpoint, messages, {
        ...options,
        runtimeAdapter: options.runtimeAdapter ?? adapter
      }),
    requestNonStreamingChatTurn: (
      endpoint: ChatEndpoint,
      messages: ReadonlyArray<ChatMessage>,
      options: NonStreamingChatTurnOptions = {}
    ) =>
      requestNonStreamingChatTurn(endpoint, messages, {
        ...options,
        runtimeAdapter: options.runtimeAdapter ?? adapter
      }),
    iterateSseEvents: (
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
    ) =>
      iterateSseEvents(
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
        { ...extraSpecOptions, runtimeAdapter: extraSpecOptions?.runtimeAdapter ?? adapter }
      ),
    streamChatTurn: (
      endpoint: ChatEndpoint,
      messages: ReadonlyArray<ChatMessage>,
      options: StreamChatTurnOptions = {}
    ) =>
      streamChatTurn(endpoint, messages, {
        ...options,
        runtimeAdapter: options.runtimeAdapter ?? adapter
      }),
    waitForActiveAgentToolStreamEnd: (
      baseUrl: string,
      options: {
        readonly maxWaitMs?: number | undefined
        readonly signal?: AbortSignal | undefined
        readonly runtimeAdapter?: ProviderRuntimeAdapter | undefined
      } = {}
    ) =>
      waitForActiveAgentToolStreamEnd(baseUrl, {
        ...options,
        runtimeAdapter: options.runtimeAdapter ?? adapter
      }),
    isPsionicPrefixWarmed: (
      baseUrl: string,
      model: string,
      systemPrompt: string,
      wireTools: ReadonlyArray<ProviderToolWireDefinition>,
      strictOptions?: ResolveStrictToolsOptions | undefined
    ) => isPsionicPrefixWarmed(baseUrl, model, systemPrompt, wireTools, strictOptions, adapter),
    supportsMaxNewTokensZeroPrefixSeed: (
      endpoint: ChatEndpoint,
      catalog?: ReadonlyArray<AvailableModelOption>
    ) => supportsMaxNewTokensZeroPrefixSeed(endpoint, catalog, adapter),
    seedPsionicPromptPrefix: (endpoint: ChatEndpoint, options: SeedPsionicPrefixOptions) =>
      seedPsionicPromptPrefix(endpoint, {
        ...options,
        runtimeAdapter: options.runtimeAdapter ?? adapter
      }),
    prewarmPsionicQwen4Prefix: (
      endpoint: ChatEndpoint,
      systemPrompt: string,
      tools: ReadonlyArray<ProviderToolWireDefinition>,
      fetchImpl: typeof fetch = fetch,
      debounceMs: number = PREWARM_DEBOUNCE_MS,
      strictOptions?: ResolveStrictToolsOptions | undefined
    ) =>
      prewarmPsionicQwen4Prefix(
        endpoint,
        systemPrompt,
        tools,
        fetchImpl,
        debounceMs,
        strictOptions,
        adapter
      )
  })
}
