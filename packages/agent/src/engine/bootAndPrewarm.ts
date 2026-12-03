import { OpenCode } from "@opencode/sdk/effect"
import { Context, Deferred, Duration, Effect, Exit, Layer, Scope, Stream } from "effect"
import {
  FIREWORKS_PROVIDER_ID,
  type FireworksProviderPluginOptions
} from "../fireworksProviderPlugin.ts"
import {
  OPENAGENTS_PROVIDER_ID,
  resolveInferenceEndpointUrl
} from "../neonProviderPlugin.ts"
import {
  PSIONIC_PROVIDER_ID,
  type PsionicProviderPluginOptions
} from "../psionicProviderPlugin.ts"
import {
  SUBQ_PROVIDER_ID,
  type SubqProviderPluginOptions
} from "../subqProviderPlugin.ts"
import type { OpenAgentsEngineInternals } from "./engineInternals.ts"
import {
  DEFAULT_INFERENCE_PREWARM_COOLDOWN_MS,
  type InferencePrewarmResult
} from "./engineTypes.ts"
import {
  makeOpenAgentsOpenCodeLayer
} from "./openCodeLayer.ts"

export async function prewarmInferenceConnection(this: OpenAgentsEngineInternals, opts?: {
  readonly force?: boolean | undefined
  readonly timeoutMs?: number | undefined
}): Promise<InferencePrewarmResult> {
  if (this.closed) {
    return { warmed: false, skippedReason: "closed", elapsedMs: 0 }
  }
  const active = this.resolveActiveProviderAndContext(this.activeSessionId ?? undefined)
  if (active.providerID !== OPENAGENTS_PROVIDER_ID) {
    return { warmed: false, skippedReason: "local_model", elapsedMs: 0 }
  }
  let authHeader = this.authHeader?.trim() ?? ""
  if (authHeader.length === 0 && this.options.refreshAuthHeader) {
    const refreshed = await Promise.resolve(this.options.refreshAuthHeader({ force: false })).catch(
      () => null
    )
    if (typeof refreshed === "string" && refreshed.trim().length > 0) {
      authHeader = refreshed.trim()
      this.setAuthHeader(authHeader)
    }
  }
  if (this.requireAuth && authHeader.length === 0) {
    return { warmed: false, skippedReason: "unauthenticated", elapsedMs: 0 }
  }

  const endpointUrl = resolveInferenceEndpointUrl(this.apiOrigin, this.options.inferenceUrl)
  const inFlight = this.inFlightPrewarmByEndpoint.get(endpointUrl)
  if (inFlight) {
    return inFlight
  }

  const cooldownMs = Math.max(
    0,
    Math.floor(this.options.prewarmCooldownMs ?? DEFAULT_INFERENCE_PREWARM_COOLDOWN_MS)
  )
  const now = Date.now()
  const lastAt = this.lastPrewarmAtByEndpoint.get(endpointUrl)
  if (!opts?.force && lastAt !== undefined && now - lastAt < cooldownMs) {
    return { warmed: false, skippedReason: "cooldown", elapsedMs: 0 }
  }

  const fetchFn = this.options.prewarmFetchImpl ?? globalThis.fetch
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
      this.lastPrewarmAtByEndpoint.set(endpointUrl, Date.now())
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
      this.inFlightPrewarmByEndpoint.delete(endpointUrl)
    }
  })()

  this.inFlightPrewarmByEndpoint.set(endpointUrl, run)
  return run
}

export function bootEffect(this: OpenAgentsEngineInternals): Effect.Effect<OpenCode.Interface, Error> {
  const self = this
  return Effect.gen(function* () {
    const scope = yield* Scope.make()
    self.hostScope = scope

    const psionicOptions: PsionicProviderPluginOptions | undefined = self.options.psionic
      ? {
          ...self.options.psionic,
          shouldBumpSampling: (sessionID) => {
            const harnessLevel = sessionID ? (self.samplingRepeatBumpLevelBySession.get(sessionID) ?? 0) : 0
            const ext = self.options.psionic?.shouldBumpSampling?.(sessionID)
            const extLevel = ext === 2 ? 2 : ext === true || ext === 1 ? 1 : 0
            return Math.max(harnessLevel, extLevel) as 0 | 1 | 2
          },
          onTelemetry: (telemetry) => {
            self.localTelemetry = telemetry
            self.recordHttpTurnTelemetry(telemetry)
            self.options.psionic?.onTelemetry?.(telemetry)
          }
        }
      : undefined

    const subqOptions: SubqProviderPluginOptions | undefined = self.options.subq
      ? {
          ...self.options.subq,
          onTelemetry: (telemetry) => {
            self.recordHttpTurnTelemetry(telemetry)
            self.options.subq?.onTelemetry?.(telemetry)
          }
        }
      : undefined

    const fireworksOptions: FireworksProviderPluginOptions | undefined = self.options.fireworks
      ? {
          ...self.options.fireworks,
          onTelemetry: (telemetry) => {
            self.recordHttpTurnTelemetry(telemetry)
            self.options.fireworks?.onTelemetry?.(telemetry)
          }
        }
      : undefined

    const layer = makeOpenAgentsOpenCodeLayer({
      ...self.options,
      ...(psionicOptions !== undefined ? { psionic: psionicOptions } : {}),
      ...(subqOptions !== undefined ? { subq: subqOptions } : {}),
      ...(fireworksOptions !== undefined ? { fireworks: fireworksOptions } : {}),
      onNeonTelemetry: (telemetry) => {
        self.recordHttpTurnTelemetry(telemetry)
        self.options.onNeonTelemetry?.(telemetry)
      },
      onStreamLoopAborted: () => {
        self.harnessDiagnostics.streamLoopsAborted += 1
      },
      onStreamPhaseChange: (sessionId, phase) => {
        if (sessionId) {
          self.activeStreamPhaseBySession.set(sessionId, phase)
        }
      },
      registerActiveStreamCanceller: (sessionId, cancel) => {
        if (!sessionId) return
        if (cancel) {
          self.activeStreamCancellerBySession.set(sessionId, cancel)
        } else {
          self.activeStreamCancellerBySession.delete(sessionId)
          self.activeStreamPhaseBySession.delete(sessionId)
        }
      },
      consumeLatestStepReasoningTokens: (sessionID) => {
        const val = self.latestStepReasoningTokensBySession.get(sessionID)
        if (val !== undefined) {
          self.latestStepReasoningTokensBySession.delete(sessionID)
        }
        return val
      },
      apiOrigin: self.apiOrigin,
      databasePath: self.databasePath,
      configDir: self.configDir,
      requireAuth: self.requireAuth,
      resolveConversationId: (sessionId) => self.sessionToConv.get(sessionId) ?? null,
      getAuthHeader: () => self.authHeader,
      ...(self.options.refreshAuthHeader !== undefined
        ? {
            refreshAuthHeader: async (opts: { readonly force: boolean }) => {
              const header = await Promise.resolve(self.options.refreshAuthHeader!(opts))
              if (typeof header === "string" && header.trim().length > 0) {
                self.setAuthHeader(header)
              }
              return header
            }
          }
        : {}),
      getCwd: (sessionID) => (sessionID ? (self.sessionCwd.get(sessionID) ?? self.cwd) : self.cwd),
      getPinnedContext: () => self.pinnedContext,
      getTimezone: () => self.timezoneOverride,
      getActiveProviderAndContext: (sessionID) => self.resolveActiveProviderAndContext(sessionID),
      harnessDiagnostics: self.harnessDiagnostics,
      isManualCompactionInFlight: (sessionID) => !!sessionID && self.manualCompactionSessions.has(sessionID),
      onCompactionCompleted: (sessionID) => {
        const waiter = self.manualCompactionWaiters.get(sessionID)
        if (waiter) {
          self.manualCompactionWaiters.delete(sessionID)
          waiter()
        }
      },
      onFireLoopHalt: (halt) => {
        self.triggerFireLoopHalt(halt.sessionId, halt.triggerKind, halt.reason, halt.summary)
      },
      onSamplingRepeatBumpChange: (sessionID, active, level) => {
        if (!sessionID) return
        if (active) {
          self.samplingRepeatBumpLevelBySession.set(sessionID, level === 2 ? 2 : 1)
        } else {
          self.samplingRepeatBumpLevelBySession.delete(sessionID)
        }
      },
      registerTurnHaltReset: (resetFn) => {
        self.harnessTurnHaltResetter = resetFn
      },
      isAutonomousTurn: (sessionID) => !!sessionID && self.autonomousSessions.has(sessionID),
      hasPendingSessionApproval: (sessionID) =>
        !!sessionID && self.pendingApprovalSessions.has(String(sessionID)),
      onTurnAcknowledged: (sessionID) => {
        if (sessionID) {
          self.acknowledgedSessions.add(sessionID)
        }
      },
      dynamicToolRegistry: self.dynamicToolRegistry,
      lspWorkspaceManager: self.lspWorkspaceManager,
      sidecarCoordinator: self.sidecarCoordinator
    })

    const services = yield* Layer.buildWithScope(layer, scope).pipe(
      Effect.mapError((err) => (err instanceof Error ? err : new Error(String(err))))
    )
    const oc = Context.get(services, OpenCode.Service)

    yield* self.waitForProviderReady(oc)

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
          self.handleOpenCodeEvent(ev)
        })
      ),
      Effect.ignore,
      Effect.forkIn(scope)
    )
    yield* Deferred.await(streamConnected).pipe(
      Effect.timeoutOption(Duration.seconds(5))
    )

    return oc
  }).pipe(
    Effect.onError(() =>
      Effect.suspend(() => {
        const scope = self.hostScope
        self.hostScope = null
        return scope ? Scope.close(scope, Exit.void).pipe(Effect.ignore) : Effect.void
      })
    )
  )
}

export function waitForProviderReady(this: OpenAgentsEngineInternals, oc: OpenCode.Interface): Effect.Effect<void> {
  const self = this
  return Effect.gen(function* () {
    const deadline = Date.now() + 15_000
    while (Date.now() < deadline && !self.closed) {
      const ready = yield* oc.model.list().pipe(
        Effect.map((res) => {
          const models = Array.isArray(res.data) ? res.data : []
          const hasNeon = models.some((m) => m.providerID === OPENAGENTS_PROVIDER_ID)
          const hasPsionic =
            !self.options.psionic || models.some((m) => m.providerID === PSIONIC_PROVIDER_ID)
          const hasSubq =
            !self.options.subq || models.some((m) => m.providerID === SUBQ_PROVIDER_ID)
          const hasFireworks =
            !self.options.fireworks || models.some((m) => m.providerID === FIREWORKS_PROVIDER_ID)
          return hasNeon && hasPsionic && hasSubq && hasFireworks
        }),
        Effect.catch(() => Effect.succeed(false))
      )
      if (ready) return
      yield* Effect.sleep(Duration.millis(40))
    }
  })
}
