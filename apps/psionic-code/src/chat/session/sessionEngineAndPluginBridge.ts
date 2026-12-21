/**
 * Lazy Effect-native `PsionicEngine` context/runner/bus bridge and plugin capability
 * projection helper for `ChatSessionBase` (`TC-03` / `#14956` — `0` interior runtime escapes).
 */
import {
  compilePsionicEngineLayer,
  PsionicProviderStreamError,
  SessionEventBus,
  SessionRunner,
  SubagentService,
  type PsionicEngineServices,
  type SessionEventBusShape,
  type SessionRunnerShape,
  type SubagentServiceShape
} from "@openagentsinc/agent/psionic-engine/index.ts"
import type { LayerNode } from "@openagentsinc/shared/effect"
import * as Context from "effect/Context"
import * as Deferred from "effect/Deferred"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Fiber from "effect/Fiber"
import * as Layer from "effect/Layer"
import * as Scheduler from "effect/Scheduler"
import * as Scope from "effect/Scope"
import * as Stream from "effect/Stream"
import { cloudCapabilities } from "#capabilities/cloud"
import type { CloudOtelExporterLike } from "../../capabilities/cloud.types.ts"
import type { SessionId } from "../../contracts/ids.ts"
import type { SessionCredentialVaultManager } from "../../plugins/sessionCredentialVault.ts"
import type { PluginSessionRuntime } from "../../plugins/sessionRuntime.ts"
import type { RemoteControlBridge } from "../../remote/remoteControl.ts"
import type { WorkspaceTool } from "../../tools/workspaceTools.ts"
import {
  type DiscoveredSkillEntry,
  type InvokedSkillRecord,
  type InvokedSkillSource
} from "../../skills/discovery.ts"
import { createUiEffectRunner, type UiEffectRunner } from "../../tui/uiEffectRunner.ts"
import {
  abortInFlightPsionicPrewarm,
  prewarmPsionicQwen4Prefix,
  psionicCodeProviderRuntime,
  streamChatTurn,
  type ChatEndpoint,
  type ChatMessage
} from "../provider.ts"
import {
  appendBoundedSkillInvocationEvent,
  buildSkillInvocationTelemetryEvent,
  mapInvokedSourceToTelemetryTrigger,
  registerTrustedSkillIfEligible,
  type SkillInvocationTelemetryEvent,
  type SkillInvocationTrigger,
  type TrustedSkillProvenance
} from "../turnSkillsPipeline.ts"

export interface LazySessionEngineBridge {
  readonly engineScope: Scope.Closeable
  readonly runner: SessionRunnerShape
  readonly bus: SessionEventBusShape
  readonly boundaryRunner: UiEffectRunner<never>
  readonly ensureContextEffect: () => Effect.Effect<Context.Context<PsionicEngineServices>>
  readonly getResolvedContextSync: () => Context.Context<PsionicEngineServices> | undefined
  readonly getSubagentServiceEffect: () => Effect.Effect<SubagentServiceShape>
  readonly runEffectPromise: <A, E>(effect: Effect.Effect<A, E>) => Promise<A>
  readonly disposeScopeAsync: () => Promise<void>
  readonly disposeScopeSync: () => void
}

export function createLazySessionEngineBridge(options: {
  readonly getSessionId: () => SessionId
  readonly getEndpoint: () => ChatEndpoint
  readonly hookFetchImpl: typeof fetch | undefined
  readonly otelExporter: CloudOtelExporterLike
  readonly getRemoteSessionBridge: () => RemoteControlBridge | undefined
  readonly engineAmbientContext?: Context.Context<never> | undefined
  readonly engineParentScope?: Scope.Scope | undefined
  readonly engineReplacements?: LayerNode.Replacements | undefined
}): LazySessionEngineBridge {
  const ambientContext = options.engineAmbientContext ?? Context.empty()
  const engineScope: Scope.Closeable = options.engineParentScope
    ? Scope.forkUnsafe(options.engineParentScope, "sequential")
    : Scope.makeUnsafe("sequential")
  const boundaryRunner = createUiEffectRunner({ context: ambientContext })
  const settledNoopFiber = boundaryRunner.runFireAndForget(
    "PsionicEngine.SettledNoop",
    Effect.void
  )!

  const baseProviderRegistry = cloudCapabilities.createEngineProviderRegistry({
    ...(options.hookFetchImpl !== undefined ? { fetchImpl: options.hookFetchImpl } : {})
  })

  const engineLayer = compilePsionicEngineLayer({
    sessionId: options.getSessionId(),
    inferenceProvider: {
      streamRaw: (req) => {
        const ep = options.getEndpoint()
        return streamChatTurn(
          {
            provider: ep.provider,
            protocol: ep.protocol,
            baseUrl: req.baseUrl,
            model: req.model,
            ...(ep.apiKey !== undefined ? { apiKey: ep.apiKey } : {})
          },
          req.messages as ReadonlyArray<ChatMessage>,
          {
            sessionId: req.sessionId,
            ...(req.signal !== undefined ? { signal: req.signal } : {})
          }
        ).pipe(
          Stream.mapError((err) => {
            const curEp = options.getEndpoint()
            return new PsionicProviderStreamError({
              provider: err.provider ?? curEp.provider,
              ...(err.status !== undefined ? { status: err.status } : {}),
              retryable: err.status === 429 || err.status === 529 || (err.status ?? 0) >= 500,
              message: err.message
            })
          })
        )
      },
      ...(baseProviderRegistry?.streamRound !== undefined
        ? { streamRound: baseProviderRegistry.streamRound }
        : {}),
      prewarmPrefix: (req) => {
        const ep = options.getEndpoint()
        return Effect.promise(() =>
          prewarmPsionicQwen4Prefix(
            {
              provider: ep.provider,
              protocol: ep.protocol,
              baseUrl: req.baseUrl,
              model: req.model
            },
            req.systemPrompt,
            []
          )
        ).pipe(Effect.asVoid)
      },
      ...(baseProviderRegistry?.seedPrefix !== undefined
        ? { seedPrefix: baseProviderRegistry.seedPrefix }
        : {}),
      abortPrewarm: (baseUrl) =>
        Effect.sync(() => {
          abortInFlightPsionicPrewarm(baseUrl)
        })
    },
    telemetrySink: {
      recordRoundUsage: () => Effect.void,
      recordMetric: (metric) =>
        Effect.sync(() => {
          options.otelExporter.recordMetric({
            name: metric.name,
            value: metric.value,
            ...(metric.unit !== undefined ? { unit: metric.unit } : {}),
            ...(metric.attributes !== undefined ? { attributes: metric.attributes } : {})
          })
        }),
      flush: () => Effect.promise(() => options.otelExporter.flush()).pipe(Effect.ignore)
    },
    remoteBridgeSink: {
      isActive: () =>
        Effect.sync(() => Boolean(options.getRemoteSessionBridge()?.getStatus().active)),
      publishTurnEvent: () => Effect.void
    },
    providerRuntime: psionicCodeProviderRuntime,
    ...(options.engineReplacements !== undefined
      ? { replacements: options.engineReplacements }
      : {})
  })

  let resolvedContext: Context.Context<PsionicEngineServices> | undefined
  let resolvedRunner: SessionRunnerShape | undefined
  let resolvedBus: SessionEventBusShape | undefined
  let initGate: Deferred.Deferred<Context.Context<PsionicEngineServices>> | undefined
  let scopeClosed = false
  let earlyBackgroundInFlight = 0

  const ensureContextEffect = (): Effect.Effect<Context.Context<PsionicEngineServices>> =>
    Effect.suspend(() => {
      if (resolvedContext !== undefined) {
        return Effect.succeed(resolvedContext)
      }
      if (initGate !== undefined) {
        return Deferred.await(initGate)
      }
      const gate = Deferred.makeUnsafe<Context.Context<PsionicEngineServices>>()
      initGate = gate
      return Effect.uninterruptibleMask((restore) =>
        restore(
          Effect.provideContext(
            Effect.provideService(
              Layer.buildWithScope(engineLayer, engineScope),
              Scheduler.PreventSchedulerYield,
              true
            ),
            ambientContext
          )
        ).pipe(
          Effect.tap((ctx) =>
            Effect.sync(() => {
              resolvedContext = ctx
              resolvedRunner = Context.get(ctx, SessionRunner)
              resolvedBus = Context.get(ctx, SessionEventBus)
              Deferred.doneUnsafe(gate, Exit.succeed(ctx))
            })
          ),
          Effect.tapCause((cause) =>
            Effect.sync(() => {
              initGate = undefined
              Deferred.doneUnsafe(gate, Exit.failCause(cause))
            })
          )
        )
      )
    })

  const withRunner = <A, E>(
    fn: (r: SessionRunnerShape) => Effect.Effect<A, E>
  ): Effect.Effect<A, E> =>
    resolvedRunner !== undefined
      ? fn(resolvedRunner)
      : Effect.flatMap(ensureContextEffect(), (ctx) => fn(Context.get(ctx, SessionRunner)))

  const runner: SessionRunnerShape = {
    get activeKeys() {
      return withRunner((r) => r.activeKeys)
    },
    isActive: (sessionId) => withRunner((r) => r.isActive(sessionId)),
    isActiveSync: (sessionId) =>
      resolvedRunner !== undefined ? resolvedRunner.isActiveSync(sessionId) : false,
    acquireTurnSlot: (sessionId, externalSignal) =>
      withRunner((r) => r.acquireTurnSlot(sessionId, externalSignal)),
    enqueuePrompt: (sessionId, prompt, metadata) =>
      withRunner((r) => r.enqueuePrompt(sessionId, prompt, metadata)),
    queuePrompt: (sessionId, prompt, opts) =>
      withRunner((r) => r.queuePrompt(sessionId, prompt, opts)),
    steerPrompt: (sessionId, prompt, opts) =>
      withRunner((r) => r.steerPrompt(sessionId, prompt, opts)),
    drainPendingSteers: (sessionId) => withRunner((r) => r.drainPendingSteers(sessionId)),
    pendingSteerCountSync: (sessionId) =>
      resolvedRunner !== undefined ? resolvedRunner.pendingSteerCountSync(sessionId) : 0,
    enterTurnLoopSync: (sessionId) => {
      if (resolvedRunner !== undefined) {
        return resolvedRunner.enterTurnLoopSync(sessionId)
      }
      return () => {}
    },
    registerPreOutputInterruptSync: (sessionId, trigger) => {
      if (resolvedRunner !== undefined) {
        return resolvedRunner.registerPreOutputInterruptSync(sessionId, trigger)
      }
      return () => {}
    },
    enterWaitingForApprovalSync: (sessionId) => {
      if (resolvedRunner !== undefined) {
        return resolvedRunner.enterWaitingForApprovalSync(sessionId)
      }
      return () => {}
    },
    settlePendingSteersSync: (sessionId, reason) => {
      resolvedRunner?.settlePendingSteersSync(sessionId, reason)
    },
    drainQueuedPrompts: (sessionId) => withRunner((r) => r.drainQueuedPrompts(sessionId)),
    queuedPromptCountSync: (sessionId) =>
      resolvedRunner !== undefined ? resolvedRunner.queuedPromptCountSync(sessionId) : 0,
    runDoorbell: (sessionId, drain) => withRunner((r) => r.runDoorbell(sessionId, drain)),
    wakeDoorbell: (sessionId, drain) => withRunner((r) => r.wakeDoorbell(sessionId, drain)),
    interrupt: (sessionId, reason) => withRunner((r) => r.interrupt(sessionId, reason)),
    interruption: (sessionId) => resolvedRunner?.interruption(sessionId),
    awaitIdle: (sessionId) => withRunner((r) => r.awaitIdle(sessionId)),
    forkBackground: (label, effect) => withRunner((r) => r.forkBackground(label, effect)),
    forkBackgroundSync: (label, effect) => {
      if (resolvedRunner !== undefined) {
        return resolvedRunner.forkBackgroundSync(label, effect)
      }
      if (scopeClosed) {
        return settledNoopFiber
      }
      earlyBackgroundInFlight += 1
      const bridged = Effect.uninterruptibleMask((restore) =>
        restore(ensureContextEffect()).pipe(
          Effect.flatMap((ctx) => {
            if (scopeClosed) {
              return Effect.void
            }
            const innerFiber = Context.get(ctx, SessionRunner).forkBackgroundSync(label, effect)
            return restore(Fiber.await(innerFiber)).pipe(
              Effect.onInterrupt(() => Fiber.interrupt(innerFiber)),
              Effect.asVoid
            )
          }),
          Effect.catchCause(() => Effect.void),
          Effect.ensuring(
            Effect.sync(() => {
              earlyBackgroundInFlight = Math.max(0, earlyBackgroundInFlight - 1)
            })
          )
        )
      )
      return boundaryRunner.runFireAndForget(label, bridged) ?? settledNoopFiber
    },
    awaitBackgroundIdle: () =>
      resolvedRunner === undefined && earlyBackgroundInFlight === 0
        ? Effect.void
        : withRunner((r) => r.awaitBackgroundIdle()),
    activeBackgroundCount: () => withRunner((r) => r.activeBackgroundCount()),
    activeBackgroundCountSync: () =>
      resolvedRunner !== undefined
        ? resolvedRunner.activeBackgroundCountSync()
        : earlyBackgroundInFlight,
    recordRoundTelemetry: (input) => withRunner((r) => r.recordRoundTelemetry(input)),
    publishRemoteEvent: (input) => withRunner((r) => r.publishRemoteEvent(input)),
    abortPrewarm: (baseUrl) => withRunner((r) => r.abortPrewarm(baseUrl))
  }

  const bus: SessionEventBusShape = {
    get sessionId() {
      return resolvedBus !== undefined ? resolvedBus.sessionId : options.getSessionId()
    },
    publish: (input) =>
      resolvedBus !== undefined
        ? resolvedBus.publish(input)
        : Effect.flatMap(ensureContextEffect(), (ctx) =>
            Context.get(ctx, SessionEventBus).publish(input)
          ),
    publishSync: (input, nowMs) => {
      if (resolvedBus !== undefined) {
        return resolvedBus.publishSync(input, nowMs)
      }
      boundaryRunner.runFireAndForget(
        "SessionEventBus.publishSync",
        Effect.flatMap(ensureContextEffect(), (ctx) =>
          Context.get(ctx, SessionEventBus).publish(input)
        )
      )
      return {
        seq: 0,
        sessionId: input.sessionId ?? options.getSessionId(),
        createdAt: nowMs ?? Date.now(),
        kind: input.kind,
        ...(input.turnId !== undefined ? { turnId: input.turnId } : {}),
        payload: input.payload
      }
    },
    getState: () =>
      resolvedBus !== undefined
        ? resolvedBus.getState()
        : Effect.flatMap(ensureContextEffect(), (ctx) =>
            Context.get(ctx, SessionEventBus).getState()
          ),
    getStateSync: () =>
      resolvedBus !== undefined
        ? resolvedBus.getStateSync()
        : {
            sessionId: options.getSessionId(),
            status: "idle",
            turns: 0,
            totalInputTokens: 0,
            totalOutputTokens: 0,
            totalCachedInputTokens: 0,
            updatedAt: Date.now()
          },
    updateState: (fn) =>
      resolvedBus !== undefined
        ? resolvedBus.updateState(fn)
        : Effect.flatMap(ensureContextEffect(), (ctx) =>
            Context.get(ctx, SessionEventBus).updateState(fn)
          ),
    subscribe: () =>
      Effect.flatMap(ensureContextEffect(), (ctx) => Context.get(ctx, SessionEventBus).subscribe()),
    events: Stream.unwrap(
      Effect.map(ensureContextEffect(), (ctx) => Context.get(ctx, SessionEventBus).events)
    ),
    stateChanges: Stream.unwrap(
      Effect.map(ensureContextEffect(), (ctx) => Context.get(ctx, SessionEventBus).stateChanges)
    )
  }

  const runEffectPromise = <A, E>(effect: Effect.Effect<A, E>): Promise<A> =>
    boundaryRunner.run("PsionicEngine.SessionEffect", effect)

  return {
    engineScope,
    runner,
    bus,
    boundaryRunner,
    ensureContextEffect,
    getResolvedContextSync: () => resolvedContext,
    getSubagentServiceEffect: () =>
      Effect.map(ensureContextEffect(), (ctx) => Context.get(ctx, SubagentService)),
    runEffectPromise,
    disposeScopeAsync: async () => {
      if (!scopeClosed) {
        scopeClosed = true
        earlyBackgroundInFlight = 0
        if (resolvedContext !== undefined || initGate !== undefined) {
          await runEffectPromise(Scope.close(engineScope, Exit.void).pipe(Effect.ignore)).catch(
            () => {}
          )
        }
      }
      await boundaryRunner.disposeAll()
    },
    disposeScopeSync: () => {
      if (!scopeClosed) {
        scopeClosed = true
        earlyBackgroundInFlight = 0
        if (resolvedContext !== undefined || initGate !== undefined) {
          boundaryRunner.runFireAndForget(
            "PsionicEngine.SessionDispose",
            (resolvedRunner !== undefined
              ? resolvedRunner.awaitBackgroundIdle()
              : Effect.void
            ).pipe(Effect.andThen(Scope.close(engineScope, Exit.void)), Effect.ignore)
          )
        }
      }
    }
  }
}

export async function initSessionPluginRuntimeSubsystems(deps: {
  readonly pluginRuntime: PluginSessionRuntime
  readonly credentialVault: SessionCredentialVaultManager
  readonly isPluginSubsystemsReady: () => boolean
  readonly markPluginSubsystemsReady: (projectedTools: ReadonlyArray<WorkspaceTool>) => void
}): Promise<void> {
  const hasModOrShimWork = deps.pluginRuntime.hasModOrCliShimEntries()
  const hasProxyWork = deps.credentialVault.hasPendingProxyWork()
  if (hasModOrShimWork && !deps.isPluginSubsystemsReady()) {
    const capRegistry = await deps.pluginRuntime.ensureModCapabilitiesLoaded()
    await deps.pluginRuntime.ensureCliShimBroker()
    const projected: Array<WorkspaceTool> = []
    for (const cap of capRegistry.listCapabilities()) {
      if (cap.pluginId.startsWith("psionic/oa-")) continue
      const toolName = `mcp__${cap.namespace}__${cap.name}`
      projected.push({
        name: toolName,
        description: cap.description || `Plugin mod capability ${cap.namespace}.${cap.name}`,
        origin: "mcp",
        parameters: {
          type: "object",
          properties:
            typeof cap.inputJsonSchema["properties"] === "object" &&
            cap.inputJsonSchema["properties"] !== null &&
            !Array.isArray(cap.inputJsonSchema["properties"])
              ? (cap.inputJsonSchema["properties"] as Record<string, unknown>)
              : {},
          required: Array.isArray(cap.inputJsonSchema["required"])
            ? (cap.inputJsonSchema["required"] as Array<string>)
            : []
        } as WorkspaceTool["parameters"],
        readOnly: cap.readOnly,
        concurrencySafe: cap.readOnly,
        destructive: false,
        isEnabled: () => true,
        isConcurrencySafe: () => cap.readOnly,
        isReadOnly: () => cap.readOnly,
        isDestructive: () => false,
        summarizeArgs: (raw) => raw.slice(0, 64),
        executeRaw: (rawArgs, ctx) =>
          capRegistry
            .invokeCliEffect({
              namespace: cap.namespace,
              name: cap.name,
              rawJsonArgs: rawArgs || "{}",
              cwd: ctx.cwd
            })
            .pipe(
              Effect.map((val) => {
                const serialized = typeof val === "string" ? val : (JSON.stringify(val) ?? "null")
                return deps.credentialVault.scrubToolOutput({
                  ok: true,
                  preview: `${cap.namespace}.${cap.name} ok`,
                  content: serialized
                })
              }),
              Effect.catch((err) =>
                Effect.succeed(
                  deps.credentialVault.scrubToolOutput({
                    ok: false,
                    preview: `${cap.namespace}.${cap.name} error`,
                    content: err.message
                  })
                )
              )
            )
      })
    }
    deps.markPluginSubsystemsReady(projected)
  }
  if (hasProxyWork) {
    await deps.credentialVault.ensureLastHopProxy()
  }
}

export function recordInvokedSkillForSession(deps: {
  readonly skill: DiscoveredSkillEntry
  readonly content: string
  readonly source: InvokedSkillSource
  readonly matchedPath?: string | undefined
  readonly meta?:
    | {
        readonly invocationKind?: "explicit" | "implicit" | undefined
        readonly trigger?: SkillInvocationTrigger | undefined
      }
    | undefined
  readonly invokedSkills: Map<string, InvokedSkillRecord>
  readonly pendingSlashSkills: Map<string, DiscoveredSkillEntry>
  readonly trustedSkillsByDir: Map<string, TrustedSkillProvenance>
  readonly skillInvocationEvents: Array<SkillInvocationTelemetryEvent>
  readonly homeDir: string | undefined
  readonly cwd: string
  readonly adminSkillsDir: string | undefined
  readonly pluginRuntime: PluginSessionRuntime
  readonly otelExporter: CloudOtelExporterLike
}): void {
  const { skill, content, source, matchedPath, meta } = deps
  const resolvedKind: "explicit" | "implicit" =
    meta?.invocationKind ?? (source === "paths" || source === "implicit" ? "implicit" : "explicit")
  const key = skill.name.toLowerCase()
  const existing = deps.invokedSkills.get(key)
  if (!(
    resolvedKind === "implicit" &&
    existing &&
    (existing.invocationKind === "explicit" ||
      existing.source === "tool" ||
      existing.source === "slash" ||
      existing.source === "mention")
  )) {
    deps.invokedSkills.set(key, {
      name: skill.name,
      skillPath: skill.skillPath,
      content,
      source,
      invocationKind: resolvedKind,
      ...(matchedPath !== undefined ? { matchedPath } : {}),
      invokedAt: Date.now()
    })
  }
  if (source === "slash") {
    deps.pendingSlashSkills.set(key, skill)
  }
  registerTrustedSkillIfEligible(deps.trustedSkillsByDir, skill, {
    homeDir: deps.homeDir,
    cwd: deps.cwd,
    adminSkillsDir: deps.adminSkillsDir
  })
  const telemetryEvt = buildSkillInvocationTelemetryEvent({
    skill,
    invocationKind: resolvedKind,
    trigger: meta?.trigger ?? mapInvokedSourceToTelemetryTrigger(source)
  })
  appendBoundedSkillInvocationEvent(deps.skillInvocationEvents, telemetryEvt)
  deps.pluginRuntime.recordCapabilityProvenance({
    kind: "skill",
    pillLabel: `skill:${skill.name}`,
    capabilityId: skill.name
  })
  deps.otelExporter.recordMetric({
    name: "psionic_code.skill.invocation",
    value: 1,
    attributes: {
      skill: telemetryEvt.name,
      scope: telemetryEvt.scope,
      source: telemetryEvt.source,
      invocationKind: telemetryEvt.invocationKind,
      trigger: telemetryEvt.trigger
    }
  })
}
