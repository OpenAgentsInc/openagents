import { OpenCode } from "@opencode/sdk/effect"
import { Context, Deferred, Duration, Effect, Exit, Layer, Scope, Stream } from "effect"
import { AgentEngineBootError } from "./agentRuntimeErrors.ts"
import { canonicalDir } from "./sessionContextParsers.ts"
import {
  AGENT_Q_MODEL_ID,
  AGENT_Q_PROVIDER_ID
} from "../agentQProviderPlugin.ts"
import {
  FIREWORKS_PROVIDER_ID,
  type FireworksProviderPluginOptions
} from "../fireworksProviderPlugin.ts"
import {
  OPENAGENTS_PROVIDER_ID,
  resolveInferenceEndpointUrl
} from "../neonProviderPlugin.ts"
import {
  type CanonicalOpenAiFunctionTool
} from "../oaHarnessCore.ts"
import { buildStaticLocalQwenSystemPrompt } from "../plugin/promptAndContextHooks.ts"
import {
  isPsionicQwen4ModelId,
  mapPsionicQwen4ReasoningEffort,
  PSIONIC_PROVIDER_ID,
  PSIONIC_QWEN4_MODEL_ID,
  resolvePsionicQwen4ChatCompletionsUrl,
  type PsionicProviderPluginOptions,
  type PsionicTurnStatusUpdate
} from "../psionicProviderPlugin.ts"
import {
  SUBQ_PROVIDER_ID,
  type SubqProviderPluginOptions
} from "../subqProviderPlugin.ts"
import type { OpenAgentsEngineContext } from "./engineInternals.ts"
import {
  DEFAULT_INFERENCE_PREWARM_COOLDOWN_MS,
  type InferencePrewarmResult
} from "./engineTypes.ts"
import { handleOpenCodeEvent } from "./eventProjector.ts"
import { makeOpenAgentsOpenCodeLayer } from "./openCodeLayer.ts"
import { syncManagedMcpServers } from "./sessionOperations.ts"

const activeQwen4PrewarmByCtx = new WeakMap<OpenAgentsEngineContext, AbortController>()

export interface LocalQwen4PrewarmPayload {
  readonly providerID: string
  readonly modelID: string
  readonly reasoningEffort: string
  readonly systemPrompt: string
  readonly tools: ReadonlyArray<CanonicalOpenAiFunctionTool>
}

export async function buildLocalQwen4PrewarmPayload(
  ctx: OpenAgentsEngineContext,
  opts?: {
    readonly providerID?: string | undefined
    readonly cwd?: string | undefined
    readonly contextTokens?: number | undefined
  }
): Promise<LocalQwen4PrewarmPayload> {
  const active = ctx.resolveActiveProviderAndContext(ctx.activeSessionId ?? undefined)
  const providerID =
    opts?.providerID ??
    (active.providerID === AGENT_Q_PROVIDER_ID ? AGENT_Q_PROVIDER_ID : PSIONIC_PROVIDER_ID)
  const isAgentQ = providerID === AGENT_Q_PROVIDER_ID
  const modelID = isAgentQ ? AGENT_Q_MODEL_ID : PSIONIC_QWEN4_MODEL_ID
  const cwd = canonicalDir(opts?.cwd?.trim() || ctx.cwd)
  const contextTokens = opts?.contextTokens ?? active.contextTokens
  const reasoningEffort = isAgentQ
    ? (ctx.options.agentQ?.getReasoningEffort?.() ?? "low")
    : mapPsionicQwen4ReasoningEffort(ctx.options.psionic?.getReasoningEffort?.() ?? "medium")

  if (!ctx.localQwenPrewarmBuilder && ctx.bootPromise) {
    await ctx.bootPromise.catch(() => null)
  }
  if (ctx.localQwenPrewarmBuilder) {
    try {
      const built = await ctx.localQwenPrewarmBuilder({
        providerID,
        modelID,
        cwd,
        contextTokens
      })
      return {
        providerID,
        modelID,
        reasoningEffort,
        systemPrompt: built.systemPrompt,
        tools: built.tools
      }
    } catch {
      // Fall back to static prompt below if OpenCode context closed mid-query.
    }
  }
  return {
    providerID,
    modelID,
    reasoningEffort,
    systemPrompt: buildStaticLocalQwenSystemPrompt({
      cwd,
      providerID,
      modelID,
      contextTokens
    }),
    tools: []
  }
}
function abortActiveQwen4Prewarm(ctx: OpenAgentsEngineContext): void {
  const controller = activeQwen4PrewarmByCtx.get(ctx)
  if (controller) {
    activeQwen4PrewarmByCtx.delete(ctx)
    controller.abort(new Error("qwen4_prewarm_preempted_by_user_turn"))
  }
}

async function prewarmLocalQwen4Prefix(
  ctx: OpenAgentsEngineContext,
  contextTokens: number,
  opts?: {
    readonly force?: boolean | undefined
    readonly timeoutMs?: number | undefined
    readonly providerId?: string | undefined
  }
): Promise<InferencePrewarmResult> {
  if (ctx.activeSessions.size > 0) {
    return { warmed: false, skippedReason: "in_flight", elapsedMs: 0 }
  }
  const ensureBase =
    ctx.options.agentQ?.ensureQwen4ServerBaseUrl ??
    ctx.options.psionic?.ensureQwen4ServerBaseUrl
  if (!ensureBase) {
    return { warmed: false, skippedReason: "local_model", elapsedMs: 0 }
  }

  const t0 = performance.now()
  let rawBaseUrl: string
  try {
    rawBaseUrl = await ensureBase()
  } catch {
    const elapsedMs = Math.max(0, Math.round((performance.now() - t0) * 100) / 100)
    return { warmed: false, skippedReason: "offline", elapsedMs }
  }

  if (ctx.closed) {
    const elapsedMs = Math.max(0, Math.round((performance.now() - t0) * 100) / 100)
    return { warmed: false, skippedReason: "closed", elapsedMs }
  }
  if (ctx.activeSessions.size > 0) {
    const elapsedMs = Math.max(0, Math.round((performance.now() - t0) * 100) / 100)
    return { warmed: false, skippedReason: "in_flight", elapsedMs }
  }

  let chatUrl: string
  try {
    chatUrl = resolvePsionicQwen4ChatCompletionsUrl(rawBaseUrl)
  } catch {
    const elapsedMs = Math.max(0, Math.round((performance.now() - t0) * 100) / 100)
    return { warmed: false, skippedReason: "offline", elapsedMs }
  }
  const parsed = new URL(chatUrl)
  const stripped = parsed.pathname
    .replace(/\/v1\/chat\/completions$/, "")
    .replace(/\/chat\/completions$/, "")
    .replace(/\/+$/, "")
  const prewarmUrl = `${parsed.origin}${stripped}/v1/prefix/prewarm`

  const inFlight = ctx.inFlightPrewarmByEndpoint.get(prewarmUrl)
  if (inFlight) {
    return inFlight
  }

  const cooldownMs = Math.max(
    0,
    Math.floor(ctx.options.prewarmCooldownMs ?? DEFAULT_INFERENCE_PREWARM_COOLDOWN_MS)
  )
  const now = Date.now()
  const lastAt = ctx.lastPrewarmAtByEndpoint.get(prewarmUrl)
  if (!opts?.force && lastAt !== undefined && now - lastAt < cooldownMs) {
    return { warmed: false, skippedReason: "cooldown", elapsedMs: 0 }
  }

  const fetchFn = ctx.options.prewarmFetchImpl ?? globalThis.fetch
  const timeoutMs = Math.max(250, Math.min(60_000, Math.floor(opts?.timeoutMs ?? 30_000)))
  const prewarmController = new AbortController()
  activeQwen4PrewarmByCtx.set(ctx, prewarmController)

  const isAgentQ = opts?.providerId === AGENT_Q_PROVIDER_ID
  const prewarmPayload = await buildLocalQwen4PrewarmPayload(ctx, {
    providerID: isAgentQ ? AGENT_Q_PROVIDER_ID : PSIONIC_PROVIDER_ID,
    cwd: ctx.cwd,
    contextTokens
  })
  const systemPrompt = prewarmPayload.systemPrompt
  const reasoningEffort = prewarmPayload.reasoningEffort
  const prewarmTools = prewarmPayload.tools

  const run = (async (): Promise<InferencePrewarmResult> => {
    try {
      const signal = AbortSignal.any([prewarmController.signal, AbortSignal.timeout(timeoutMs)])
      const resp = await fetchFn(prewarmUrl, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-openagents-client": "opencode-v2-effect",
          "x-openagents-prewarm": "1"
        },
        body: JSON.stringify({
          model: PSIONIC_QWEN4_MODEL_ID,
          reasoning_effort: reasoningEffort,
          system_only: true,
          messages: [{ role: "system", content: systemPrompt }],
          ...(prewarmTools.length > 0 ? { tools: prewarmTools } : {})
        }),
        signal
      })
      await resp.body?.cancel().catch(() => undefined)

      if (resp.ok) {
        const elapsedMs = Math.max(0, Math.round((performance.now() - t0) * 100) / 100)
        ctx.lastPrewarmAtByEndpoint.set(prewarmUrl, Date.now())
        return { warmed: true, status: resp.status, elapsedMs }
      }

      if (
        (resp.status === 404 || resp.status === 405 || resp.status === 501) &&
        !prewarmController.signal.aborted &&
        !ctx.closed &&
        ctx.activeSessions.size === 0
      ) {
        const fallbackSignal = AbortSignal.any([
          prewarmController.signal,
          AbortSignal.timeout(timeoutMs)
        ])
        const fallbackResp = await fetchFn(chatUrl, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-openagents-client": "opencode-v2-effect",
            "x-openagents-prewarm": "1"
          },
          body: JSON.stringify({
            model: PSIONIC_QWEN4_MODEL_ID,
            messages: [
              { role: "system", content: systemPrompt },
              { role: "user", content: "Ready." }
            ],
            ...(prewarmTools.length > 0 ? { tools: prewarmTools } : {}),
            max_tokens: 1,
            temperature: 0,
            repeat_penalty: 1.0,
            presence_penalty: 0,
            frequency_penalty: 0,
            reasoning_effort: reasoningEffort,
            cache_prompt: true,
            stream: true
          }),
          signal: fallbackSignal
        })
        if (fallbackResp.body) {
          const reader = fallbackResp.body.getReader()
          try {
            await reader.read()
          } finally {
            await reader.cancel().catch(() => undefined)
          }
        }
        const elapsedMs = Math.max(0, Math.round((performance.now() - t0) * 100) / 100)
        if (prewarmController.signal.aborted || ctx.activeSessions.size > 0) {
          return { warmed: false, skippedReason: "in_flight", elapsedMs }
        }
        if (fallbackResp.ok) {
          ctx.lastPrewarmAtByEndpoint.set(prewarmUrl, Date.now())
          return { warmed: true, status: fallbackResp.status, elapsedMs }
        }
        return { warmed: false, status: fallbackResp.status, skippedReason: "offline", elapsedMs }
      }

      const elapsedMs = Math.max(0, Math.round((performance.now() - t0) * 100) / 100)
      return { warmed: false, status: resp.status, skippedReason: "offline", elapsedMs }
    } catch {
      const elapsedMs = Math.max(0, Math.round((performance.now() - t0) * 100) / 100)
      if (prewarmController.signal.aborted) {
        return {
          warmed: false,
          skippedReason: ctx.closed ? "closed" : "in_flight",
          elapsedMs
        }
      }
      return { warmed: false, skippedReason: "offline", elapsedMs }
    } finally {
      if (activeQwen4PrewarmByCtx.get(ctx) === prewarmController) {
        activeQwen4PrewarmByCtx.delete(ctx)
      }
      ctx.inFlightPrewarmByEndpoint.delete(prewarmUrl)
    }
  })()

  ctx.inFlightPrewarmByEndpoint.set(prewarmUrl, run)
  return run
}

export async function prewarmInferenceConnection(
  ctx: OpenAgentsEngineContext,
  opts?: {
    readonly force?: boolean | undefined
    readonly model?: string | undefined
    readonly timeoutMs?: number | undefined
  }
): Promise<InferencePrewarmResult> {
  if (ctx.closed) {
    return { warmed: false, skippedReason: "closed", elapsedMs: 0 }
  }
  const active = ctx.resolveActiveProviderAndContext(ctx.activeSessionId ?? undefined)
  if (active.providerID !== OPENAGENTS_PROVIDER_ID) {
    const candidateModel = opts?.model ?? ctx.selectedModel
    if (
      active.providerID === AGENT_Q_PROVIDER_ID &&
      typeof (
        ctx.options.agentQ?.ensureQwen4ServerBaseUrl ??
        ctx.options.psionic?.ensureQwen4ServerBaseUrl
      ) === "function"
    ) {
      return prewarmLocalQwen4Prefix(ctx, active.contextTokens, {
        ...opts,
        providerId: AGENT_Q_PROVIDER_ID
      })
    }
    if (
      active.providerID === PSIONIC_PROVIDER_ID &&
      isPsionicQwen4ModelId(candidateModel) &&
      typeof ctx.options.psionic?.ensureQwen4ServerBaseUrl === "function"
    ) {
      return prewarmLocalQwen4Prefix(ctx, active.contextTokens, {
        ...opts,
        providerId: PSIONIC_PROVIDER_ID
      })
    }
    return { warmed: false, skippedReason: "local_model", elapsedMs: 0 }
  }
  let authHeader = ctx.authHeader?.trim() ?? ""
  if (authHeader.length === 0 && ctx.options.refreshAuthHeader) {
    const refreshed = await Promise.resolve(ctx.options.refreshAuthHeader({ force: false })).catch(
      () => null
    )
    if (typeof refreshed === "string" && refreshed.trim().length > 0) {
      authHeader = refreshed.trim()
      ctx.setAuthHeader(authHeader)
    }
  }
  if (ctx.requireAuth && authHeader.length === 0) {
    return { warmed: false, skippedReason: "unauthenticated", elapsedMs: 0 }
  }

  const endpointUrl = resolveInferenceEndpointUrl(ctx.apiOrigin, ctx.options.inferenceUrl)
  const inFlight = ctx.inFlightPrewarmByEndpoint.get(endpointUrl)
  if (inFlight) {
    return inFlight
  }

  const cooldownMs = Math.max(
    0,
    Math.floor(ctx.options.prewarmCooldownMs ?? DEFAULT_INFERENCE_PREWARM_COOLDOWN_MS)
  )
  const now = Date.now()
  const lastAt = ctx.lastPrewarmAtByEndpoint.get(endpointUrl)
  if (!opts?.force && lastAt !== undefined && now - lastAt < cooldownMs) {
    return { warmed: false, skippedReason: "cooldown", elapsedMs: 0 }
  }

  const fetchFn = ctx.options.prewarmFetchImpl ?? globalThis.fetch
  const timeoutMs = Math.max(250, Math.min(15_000, Math.floor(opts?.timeoutMs ?? 5_000)))
  const t0 = performance.now()

  const run = (async (): Promise<InferencePrewarmResult> => {
    try {
      const headers: Record<string, string> = {
        "x-openagents-client": "opencode-v2-effect",
        "x-openagents-prewarm": "1"
      }
      if (authHeader.length > 0) {
        headers["authorization"] = authHeader
      }
      const resp = await fetchFn(endpointUrl, {
        method: "OPTIONS",
        headers,
        signal: AbortSignal.timeout(timeoutMs)
      })
      await resp.body?.cancel().catch(() => undefined)
      const elapsedMs = Math.max(0, Math.round((performance.now() - t0) * 100) / 100)
      ctx.lastPrewarmAtByEndpoint.set(endpointUrl, Date.now())
      return {
        warmed: true,
        status: resp.status,
        elapsedMs
      }
    } catch {
      const elapsedMs = Math.max(0, Math.round((performance.now() - t0) * 100) / 100)
      return {
        warmed: false,
        skippedReason: "offline",
        elapsedMs
      }
    } finally {
      ctx.inFlightPrewarmByEndpoint.delete(endpointUrl)
    }
  })()

  ctx.inFlightPrewarmByEndpoint.set(endpointUrl, run)
  return run
}

export function bootEffect(
  ctx: OpenAgentsEngineContext
): Effect.Effect<OpenCode.Interface, AgentEngineBootError> {
  return Effect.gen(function* () {
    const scope = yield* Scope.make()
    ctx.hostScope = scope

    const emitScopedTurnStatus = (
      status: PsionicTurnStatusUpdate,
      notifyPsionicHook: boolean
    ): void => {
      let conversationId: string | undefined
      if (status.sessionId) {
        const mapped = ctx.sessionToConv.get(status.sessionId)
        if (mapped) {
          conversationId = mapped
        } else if (status.sessionId === ctx.activeSessionId && ctx.activeConversationId) {
          conversationId = ctx.activeConversationId
        } else {
          // Never bleed a background/unmapped session's prefill progress onto the active chat.
          return
        }
      } else {
        conversationId = ctx.activeConversationId || undefined
      }
      ctx.emit({
        kind: "turn_status",
        phase: status.phase,
        ...(status.detail !== undefined ? { detail: status.detail } : {}),
        ...(status.sessionId !== undefined ? { sessionId: status.sessionId } : {}),
        ...(conversationId ? { conversationId } : {})
      })
      if (notifyPsionicHook) {
        ctx.options.psionic?.onTurnStatus?.(status)
      }
    }

    const psionicOptions: PsionicProviderPluginOptions | undefined = ctx.options.psionic
      ? {
          ...ctx.options.psionic,
          onBeforeQwen4Request: () => {
            abortActiveQwen4Prewarm(ctx)
            ctx.options.psionic?.onBeforeQwen4Request?.()
          },
          shouldBumpSampling: (sessionID) => {
            const harnessLevel = sessionID ? (ctx.samplingRepeatBumpLevelBySession.get(sessionID) ?? 0) : 0
            const ext = ctx.options.psionic?.shouldBumpSampling?.(sessionID)
            const extLevel = ext === 2 ? 2 : ext === true || ext === 1 ? 1 : 0
            return Math.max(harnessLevel, extLevel) as 0 | 1 | 2
          },
          onTelemetry: (telemetry) => {
            ctx.localTelemetry = telemetry
            ctx.recordHttpTurnTelemetry(telemetry)
            ctx.options.psionic?.onTelemetry?.(telemetry)
          },
          onTurnStatus: (status) => {
            emitScopedTurnStatus(status, true)
          }
        }
      : undefined

    const subqOptions: SubqProviderPluginOptions | undefined = ctx.options.subq
      ? {
          ...ctx.options.subq,
          onTelemetry: (telemetry) => {
            ctx.recordHttpTurnTelemetry(telemetry)
            ctx.options.subq?.onTelemetry?.(telemetry)
          }
        }
      : undefined

    const fireworksOptions: FireworksProviderPluginOptions | undefined = ctx.options.fireworks
      ? {
          ...ctx.options.fireworks,
          onTelemetry: (telemetry) => {
            ctx.recordHttpTurnTelemetry(telemetry)
            ctx.options.fireworks?.onTelemetry?.(telemetry)
          }
        }
      : undefined

    const layer = makeOpenAgentsOpenCodeLayer({
      ...ctx.options,
      ...(psionicOptions !== undefined ? { psionic: psionicOptions } : {}),
      ...(subqOptions !== undefined ? { subq: subqOptions } : {}),
      ...(fireworksOptions !== undefined ? { fireworks: fireworksOptions } : {}),
      onNeonTelemetry: (telemetry) => {
        ctx.recordHttpTurnTelemetry(telemetry)
        ctx.options.onNeonTelemetry?.(telemetry)
      },
      onNeonTurnStatus: (status) => {
        emitScopedTurnStatus(status, false)
      },
      onStreamLoopAborted: () => {
        ctx.harnessDiagnostics.streamLoopsAborted += 1
      },
      onStreamPhaseChange: (sessionId, phase) => {
        if (sessionId) {
          ctx.activeStreamPhaseBySession.set(sessionId, phase)
        }
      },
      registerActiveStreamCanceller: (sessionId, cancel) => {
        if (!sessionId) return
        if (cancel) {
          ctx.activeStreamCancellerBySession.set(sessionId, cancel)
        } else {
          ctx.activeStreamCancellerBySession.delete(sessionId)
          ctx.activeStreamPhaseBySession.delete(sessionId)
        }
      },
      onAuthLost: (info) => {
        if (info.sessionId) {
          ctx.authLostSessions.add(info.sessionId)
        }
        let conversationId: string | undefined
        if (info.sessionId) {
          const mapped = ctx.sessionToConv.get(info.sessionId)
          if (mapped) {
            conversationId = mapped
          } else if (info.sessionId === ctx.activeSessionId && ctx.activeConversationId) {
            conversationId = ctx.activeConversationId
          }
        } else {
          conversationId = ctx.activeConversationId || undefined
        }
        ctx.emit({
          kind: "auth_lost",
          status: info.status,
          reason: info.reason,
          ...(info.sessionId ? { sessionId: info.sessionId } : {}),
          ...(conversationId ? { conversationId } : {})
        })
      },
      consumeLatestStepReasoningTokens: (sessionID) => {
        const val = ctx.latestStepReasoningTokensBySession.get(sessionID)
        if (val !== undefined) {
          ctx.latestStepReasoningTokensBySession.delete(sessionID)
        }
        return val
      },
      apiOrigin: ctx.apiOrigin,
      getApiOrigin: () => ctx.apiOrigin,
      databasePath: ctx.databasePath,
      configDir: ctx.configDir,
      requireAuth: ctx.requireAuth,
      resolveConversationId: (sessionId) => ctx.sessionToConv.get(sessionId) ?? null,
      getAuthHeader: () => ctx.authHeader,
      getBillingTeamId: () => ctx.billingTeamId,
      ...(ctx.options.refreshAuthHeader !== undefined
        ? {
            refreshAuthHeader: async (opts: { readonly force: boolean }) => {
              const header = await Promise.resolve(ctx.options.refreshAuthHeader!(opts))
              if (typeof header === "string" && header.trim().length > 0) {
                ctx.setAuthHeader(header)
              }
              return header
            }
          }
        : {}),
      getCwd: (sessionID) => (sessionID ? (ctx.sessionCwd.get(sessionID) ?? ctx.cwd) : ctx.cwd),
      getPinnedContext: () => ctx.pinnedContext,
      getTimezone: () => ctx.timezoneOverride,
      getActiveProviderAndContext: (sessionID) => ctx.resolveActiveProviderAndContext(sessionID),
      getSovereignDelegateOrchestrator: () => ctx.sovereignDelegateOrchestrator,
      getEnabledExternalDelegates: (sessionID) =>
        ctx.enabledExternalDelegatesGetter ? ctx.enabledExternalDelegatesGetter(sessionID) : [],
      getGitHubAuth: (sessionID) =>
        ctx.gitHubAuthGetter ? ctx.gitHubAuthGetter(sessionID) : ctx.gitHubAuth,
      ...(ctx.gitHubFetchImpl !== undefined ? { githubFetchImpl: ctx.gitHubFetchImpl } : {}),
      harnessDiagnostics: ctx.harnessDiagnostics,
      isManualCompactionInFlight: (sessionID) => !!sessionID && ctx.manualCompactionSessions.has(sessionID),
      onCompactionCompleted: (sessionID) => {
        const waiter = ctx.manualCompactionWaiters.get(sessionID)
        if (waiter) {
          ctx.manualCompactionWaiters.delete(sessionID)
          waiter()
        }
      },
      onSamplingRepeatBumpChange: (sessionID, active, level) => {
        if (!sessionID) return
        if (active) {
          ctx.samplingRepeatBumpLevelBySession.set(sessionID, level === 2 ? 2 : 1)
        } else {
          ctx.samplingRepeatBumpLevelBySession.delete(sessionID)
        }
      },
      isAutonomousTurn: (sessionID) => !!sessionID && ctx.autonomousSessions.has(sessionID),
      hasPendingSessionApproval: (sessionID) =>
        !!sessionID && ctx.pendingApprovalSessions.has(String(sessionID)),
      onTurnAcknowledged: (sessionID) => {
        if (sessionID) {
          ctx.acknowledgedSessions.add(sessionID)
        }
      },
      dynamicToolRegistry: ctx.dynamicToolRegistry,
      lspWorkspaceManager: ctx.lspWorkspaceManager,
      sidecarCoordinator: ctx.sidecarCoordinator,
      getSessionContainer: (sessionID) => {
        if (!sessionID) return null
        const convId = ctx.sessionToConv.get(sessionID) ?? (sessionID === ctx.activeSessionId ? ctx.activeConversationId : "")
        if (!convId) return ctx.containerByConv.get("__default__") ?? null
        return ctx.containerByConv.get(convId) ?? null
      },
      getSessionRemoteExecution: (sessionID) => {
        if (!sessionID) return null
        const convId = ctx.sessionToConv.get(sessionID) ?? (sessionID === ctx.activeSessionId ? ctx.activeConversationId : "")
        if (!convId) return ctx.remoteExecutionByConv.get("__default__") ?? null
        return ctx.remoteExecutionByConv.get(convId) ?? ctx.remoteExecutionByConv.get("__default__") ?? null
      },
      registerWorkspaceContextClearer: (clearer) => {
        ctx.clearAgentQWorkspaceContext = clearer
      },
      registerLocalQwenPrewarmBuilder: (builder) => {
        ctx.localQwenPrewarmBuilder = builder
      }
    })

    const services = yield* Layer.buildWithScope(layer, scope).pipe(
      Effect.mapError((err) =>
        err instanceof AgentEngineBootError
          ? err
          : new AgentEngineBootError({
              message: err instanceof Error ? err.message : String(err),
              cause: err
            })
      )
    )
    const oc = Context.get(services, OpenCode.Service)

    yield* waitForProviderReady(ctx, oc)

    // Subscribe to OpenCode's Effect Stream of live server events in the host Scope,
    // and wait for the initial `server.connected` handshake before accepting prompts.
    const streamConnected = yield* Deferred.make<void>()
    yield* oc.events.subscribe().pipe(
      Stream.runForEach((event) =>
        Effect.gen(function* () {
          const ev = event as { readonly type: string; readonly data: unknown }
          if (ev.type === "server.connected") {
            yield* Deferred.succeed(streamConnected, undefined)
            return
          }
          handleOpenCodeEvent(ctx, ev)
        })
      ),
      Effect.ignore,
      Effect.forkIn(scope)
    )
    yield* Deferred.await(streamConnected).pipe(
      Effect.timeoutOption(Duration.seconds(5))
    )

    if (ctx.managedMcpDeclarations.length > 0) {
      yield* Effect.promise(() =>
        syncManagedMcpServers(ctx, ctx.managedMcpDeclarations, { ocOverride: oc })
      ).pipe(Effect.ignore, Effect.forkIn(scope))
    }

    return oc
  }).pipe(
    Effect.onError(() =>
      Effect.suspend(() => {
        const scope = ctx.hostScope
        ctx.hostScope = null
        return scope ? Scope.close(scope, Exit.void).pipe(Effect.ignore) : Effect.void
      })
    )
  )
}

export function waitForProviderReady(
  ctx: OpenAgentsEngineContext,
  oc: OpenCode.Interface
): Effect.Effect<void> {
  return Effect.gen(function* () {
    const deadline = Date.now() + 15_000
    while (Date.now() < deadline && !ctx.closed) {
      const ready = yield* oc.model.list().pipe(
        Effect.map((res) => {
          const models = Array.isArray(res.data) ? res.data : []
          const hasNeon = models.some((m) => m.providerID === OPENAGENTS_PROVIDER_ID)
          const hasPsionic =
            !ctx.options.psionic || models.some((m) => m.providerID === PSIONIC_PROVIDER_ID)
          const hasSubq =
            !ctx.options.subq || models.some((m) => m.providerID === SUBQ_PROVIDER_ID)
          const hasFireworks =
            !ctx.options.fireworks || models.some((m) => m.providerID === FIREWORKS_PROVIDER_ID)
          return hasNeon && hasPsionic && hasSubq && hasFireworks
        }),
        Effect.catch(() => Effect.succeed(false))
      )
      if (ready) return
      yield* Effect.sleep(Duration.millis(40))
    }
  })
}
