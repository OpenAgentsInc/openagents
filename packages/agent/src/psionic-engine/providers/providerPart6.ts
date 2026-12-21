import { setTimeout as delayTimerMs } from "node:timers/promises"
import * as Effect from "effect/Effect"
import * as FiberSet from "effect/FiberSet"
import * as Scheduler from "effect/Scheduler"
import * as Stream from "effect/Stream"
import { isStrictLoopbackUrl } from "../../protocol/loopback.ts"
import { resolvePsionicQwen4PrefixPrewarmUrl, type Qwen4WorkspaceContextSnippet } from "../../providers/qwen4WorkspaceContext.ts"
import type { ToolWireDefinition as BaseToolWireDefinition } from "../../tools/workspaceTools.ts"
interface ToolWireDefinition extends BaseToolWireDefinition { readonly kind?: "function" | "custom" | undefined; readonly format?: Readonly<Record<string, unknown>> | undefined; readonly strict?: boolean | undefined }
import { createResponsesSseStateMachine, extractServerInfoSummary, type StructuralTagSpec } from "../responses/index.ts"
import { getProviderRuntimeBindings } from "./runtimeBindings.ts"
import { ChatEndpoint, ChatMessage, ChatTurnEvent, ChatProviderError, endpointServerInfoSummaryCache, isLocalPsionicQwen4Endpoint, isLocalPsionicNemochonkEndpoint, isLocalPsionicGlimmerEndpoint, isSupportedLocalPq4aModel, isSupportedLocalMuseGlimmerModel, hasNegativeEndpointServerInfoCache, ChatUsage, normalizeBaseUrl } from "./providerPart1.ts"
import { ReasoningEffortProfile, stripSystemPromptDynamicBoundary, parseSseDataPayload, serializeOpenAiWireTools, type ProviderRetryOptions, type ResolveStrictToolsOptions, type AvailableModelOption } from "./providerPart2.ts"
import { completedPrewarmTtl, parseNonStreamingCompletionResponse, recordProviderCacheTelemetry, inFlightPrewarms, prewarmTimers, supportsStrictToolsEndpoint, prewarmControllers, type ProviderRecoveryMode, type BuildProviderRequestSpecExtraOptions, type AmbientEffectRunner, type PendingPrewarmDebounce, type ActivePsionicPrewarmSnapshot } from "./providerPart3.ts"
import { activeAgentToolStreams, buildPsionicPrewarmKey, buildProviderRequestSpec, markPsionicPrefixWarmed, PREWARM_DEBOUNCE_MS, notifyPrewarmStateListeners } from "./providerPart4.ts"
import { iterateSseEvents } from "./providerPart5.ts"
export function streamChatTurn(
  endpoint: ChatEndpoint,
  messages: ReadonlyArray<ChatMessage>,
  options: {
    readonly tools?: ReadonlyArray<ToolWireDefinition> | undefined
    readonly toolChoice?: "auto" | "none" | undefined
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
    readonly onWireNegotiated?:
      | ((info: { readonly wireVersion: 1 | 2 }) => void)
      | undefined
  } = {}
): Stream.Stream<ChatTurnEvent, ChatProviderError> {
  const fetchImpl = options.fetchImpl ?? fetch
  const tools = options.tools ?? []
  const extraSpecOptions: BuildProviderRequestSpecExtraOptions = {
    strictTools: options.strictTools,
    structuralTag: options.structuralTag,
    env: options.env,
    homeDir: options.homeDir,
    ...(options.onWireNegotiated ? { onWireNegotiated: options.onWireNegotiated } : {})
  }
  return Stream.unwrap(
    Effect.gen(function* () {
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
export async function waitForActiveAgentToolStreamEnd(
  baseUrl: string,
  options: {
    readonly maxWaitMs?: number | undefined
    readonly signal?: AbortSignal | undefined
  } = {}
): Promise<void> {
  const key = getProviderRuntimeBindings().normalizePsionicProbeCacheKey(baseUrl)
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
  } finally {
    bucket.waiters.delete(onDone)
    options.signal?.removeEventListener("abort", onDone)
  }
}
export function isPsionicPrefixWarmed(
  baseUrl: string,
  model: string,
  systemPrompt: string,
  wireTools: ReadonlyArray<ToolWireDefinition>,
  strictOptions?: ResolveStrictToolsOptions | undefined
): boolean {
  const key = buildPsionicPrewarmKey(baseUrl, model, systemPrompt, wireTools, strictOptions)
  const expiresAt = completedPrewarmTtl.get(key)
  if (expiresAt === undefined) return false
  if (Date.now() < expiresAt) return true
  completedPrewarmTtl.delete(key)
  return false
}
export function supportsMaxNewTokensZeroPrefixSeed(
  endpoint: ChatEndpoint,
  catalog?: ReadonlyArray<AvailableModelOption>
): boolean | "unknown" {
  if (endpoint.protocol === "anthropic") return false
  if (getProviderRuntimeBindings().isForbiddenCloudEndpointUrl(endpoint.baseUrl)) return false
  const localProbed = getProviderRuntimeBindings().getCachedPsionicServerInfo(
    endpoint.baseUrl
  )?.info
  if (localProbed?.capabilities?.max_new_tokens_zero !== undefined) {
    return localProbed.capabilities.max_new_tokens_zero
  }
  const cacheKey = getProviderRuntimeBindings().normalizePsionicProbeCacheKey(endpoint.baseUrl)
  const directSummary = endpointServerInfoSummaryCache.get(cacheKey)
  const summary = directSummary ?? (localProbed ? extractServerInfoSummary(localProbed) : undefined)
  if (summary?.capabilities?.maxNewTokensZero !== undefined) {
    return summary.capabilities.maxNewTokensZero
  }
  if (catalog) {
    const matched = catalog.find(
      (c) =>
        getProviderRuntimeBindings().normalizePsionicProbeCacheKey(c.baseUrl) === cacheKey &&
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
  if (directSummary !== undefined || hasNegativeEndpointServerInfoCache(endpoint.baseUrl)) {
    return false
  }
  return "unknown"
}
export interface SeedPsionicPrefixOptions {
  readonly systemPrompt: string
  readonly tools?: ReadonlyArray<ToolWireDefinition> | undefined
  readonly reasoningEffort?: ReasoningEffortProfile | undefined
  readonly sessionId?: string | undefined
  readonly timeoutMs?: number | undefined
  readonly strictTools?: boolean | undefined
  readonly env?: NodeJS.ProcessEnv | undefined
  readonly homeDir?: string | undefined
  readonly signal?: AbortSignal | undefined
  readonly fetchImpl?: typeof fetch | undefined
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
  if (isPsionicPrefixWarmed(endpoint.baseUrl, endpoint.model, normalizedSystem, tools, strictOpts)) {
    return { ok: true, skipped: true, elapsedMs: 0 }
  }
  getProviderRuntimeBindings().assertLocalPsionicEndpointUrl(endpoint.baseUrl, { context: "subagent prefix seed" })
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
    strictOpts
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
        const chunk = sm ? sm.push(data) : parseSseDataPayload(endpoint.protocol, data)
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
          tools
        )
        usage = parsed?.usage
      }
    }
    if (usage) {
      recordProviderCacheTelemetry({
        sessionId: options.sessionId,
        baseUrl: endpoint.baseUrl,
        usage
      })
    }
    markPsionicPrefixWarmed(endpoint.baseUrl, endpoint.model, normalizedSystem, tools, strictOpts)
    return {
      ok: true,
      skipped: false,
      elapsedMs,
      ...(usage !== undefined ? { usage } : {})
    }
  } catch (err) {
    if (getProviderRuntimeBindings().isCloudEndpointBlockedError(err)) throw err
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
  tools: ReadonlyArray<ToolWireDefinition>,
  fetchImpl: typeof fetch = fetch,
  debounceMs: number = PREWARM_DEBOUNCE_MS,
  strictOptions?: ResolveStrictToolsOptions | undefined
): Promise<void> {
  if (!isLocalPsionicQwen4Endpoint(endpoint) && !isLocalPsionicGlimmerEndpoint(endpoint)) return
  const isLocalGlimmer = isLocalPsionicGlimmerEndpoint(endpoint)
  const rawEffort = strictOptions?.reasoningEffort
  const prewarmEffort = isLocalGlimmer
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
  if (normalizedSystemPrompt.trim().length === 0 && tools.length === 0) return
  const baseKey = normalizeBaseUrl(endpoint.baseUrl)
  const key = buildPsionicPrewarmKey(
    endpoint.baseUrl,
    endpoint.model,
    normalizedSystemPrompt,
    tools,
    effectiveStrictOpts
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
  const strictTools = supportsStrictToolsEndpoint(endpoint, effectiveStrictOpts)
  const wireTools = serializeOpenAiWireTools(tools, { strictTools })
  const wireToolsJson = JSON.stringify(wireTools)
  const approxTokens = Math.max(
    256,
    Math.round((normalizedSystemPrompt.length + wireToolsJson.length) / 3.6)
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
      const res = await fetchImpl(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          model: endpoint.model,
          system_only: isLocalGlimmer,
          reasoning_effort: prewarmEffort,
          messages:
            normalizedSystemPrompt.trim().length > 0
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
          effectiveStrictOpts
        )
      }
    } catch {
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
