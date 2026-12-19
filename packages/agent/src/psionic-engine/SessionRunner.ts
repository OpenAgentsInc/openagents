/**
 * Per-session turn serialization coordinator, doorbell prompt queue, background fiber
 * supervision (`FiberSet.makeRuntime().pipe(withoutParentSpan)`), and pure DI sink tags
 * (`InferenceProviderRegistry`, `TelemetrySink`, `RemoteBridgeSink`) for `PsionicEngine`.
 *
 * Adapted from `anomalyco/opencode` (`packages/core/src/session/run-coordinator.ts:65-115`
 * and `packages/core/src/session/runner/step.ts:504-527`, MIT).
 * Pure local core — zero cloud, remote, or third-party provider imports.
 */
import {
  makeGlobalNode,
  makeLocationNode,
  withoutParentSpan
} from "@openagentsinc/shared/effect"
import * as Deferred from "effect/Deferred"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Fiber from "effect/Fiber"
import * as FiberSet from "effect/FiberSet"
import * as Layer from "effect/Layer"
import * as Scheduler from "effect/Scheduler"
import * as Semaphore from "effect/Semaphore"
import * as Stream from "effect/Stream"
import { PsionicProviderStreamError } from "./errors.ts"
import type {
  EngineChatMessage,
  ProviderRoundStreamEvent
} from "./contracts.ts"
import { SessionEventBus, SessionEventBusNode } from "./SessionEventBus.ts"

/**
 * Cooperative tool/step cancellation gate (`makeCancel`), ported from OpenCode's
 * `packages/core/src/session/runner/step.ts:504-527`.
 *
 * `trigger()` completes the gate and returns `true` when at least one listener is
 * actively awaiting cooperative shutdown, or `false` when immediate fiber interruption
 * should proceed.
 */
export interface CooperativeCancel {
  readonly effect: Effect.Effect<void>
  readonly trigger: () => boolean
  readonly isCancelled: () => boolean
}

export const makeCancel = (): CooperativeCancel => {
  let listeners = 0
  let cancelled = false
  const gate = Deferred.makeUnsafe<void>()
  return {
    effect: Effect.suspend(() => {
      if (cancelled) return Effect.void
      listeners += 1
      return Deferred.await(gate).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            listeners -= 1
          })
        )
      )
    }),
    trigger: () => {
      cancelled = true
      if (listeners === 0) return false
      Deferred.doneUnsafe(gate, Exit.void)
      return true
    },
    isCancelled: () => cancelled
  }
}

export interface EngineInferenceStreamRequest {
  readonly sessionId: string
  readonly turnId: string
  readonly baseUrl: string
  readonly model: string
  readonly provider?: string | undefined
  readonly protocol?: "openai" | "openai-responses" | "anthropic" | undefined
  readonly apiKey?: string | undefined
  readonly headers?: Readonly<Record<string, string>> | undefined
  readonly systemPrompt?: string | undefined
  readonly messages: ReadonlyArray<unknown>
  readonly tools?: ReadonlyArray<unknown> | undefined
  readonly reasoningEffort?: string | undefined
  readonly maxTokens?: number | undefined
  readonly temperature?: number | undefined
  readonly strictTools?: boolean | undefined
  readonly signal?: AbortSignal | undefined
  readonly fetchImpl?:
    | ((input: string | URL | Request, init?: RequestInit) => Promise<Response>)
    | undefined
}

export interface EnginePrefixPrewarmRequest {
  readonly baseUrl: string
  readonly model: string
  readonly apiKey?: string | undefined
  readonly headers?: Readonly<Record<string, string>> | undefined
  readonly systemPrompt: string
  readonly messages?: ReadonlyArray<EngineChatMessage> | undefined
  readonly tools: ReadonlyArray<unknown>
  readonly strictTools?: boolean | undefined
  readonly fetchImpl?:
    | ((input: string | URL | Request, init?: RequestInit) => Promise<Response>)
    | undefined
}

export interface InferenceProviderRegistryShape {
  readonly streamRaw: (
    request: EngineInferenceStreamRequest
  ) => Stream.Stream<unknown, PsionicProviderStreamError>
  readonly streamRound?: (
    request: EngineInferenceStreamRequest
  ) => Stream.Stream<ProviderRoundStreamEvent, PsionicProviderStreamError>
  readonly prewarmPrefix: (request: EnginePrefixPrewarmRequest) => Effect.Effect<void>
  readonly seedPrefix?: (request: EnginePrefixPrewarmRequest) => Effect.Effect<void>
  readonly abortPrewarm: (baseUrl: string) => Effect.Effect<void>
}

export class InferenceProviderRegistry extends Context.Service<
  InferenceProviderRegistry,
  InferenceProviderRegistryShape
>()("@openagentsinc/agent/psionic-engine/InferenceProviderRegistry") {}

export const InferenceProviderRegistryNoopLayer: Layer.Layer<InferenceProviderRegistry> =
  Layer.succeed(
    InferenceProviderRegistry,
    InferenceProviderRegistry.of({
      streamRaw: (req) =>
        Stream.fail(
          new PsionicProviderStreamError({
            provider: "unconfigured",
            retryable: false,
            message: `No InferenceProviderRegistry stream configured for ${req.model}`
          })
        ),
      prewarmPrefix: () => Effect.void,
      abortPrewarm: () => Effect.void
    })
  )

export const InferenceProviderRegistryNode = makeGlobalNode({
  service: InferenceProviderRegistry,
  layer: InferenceProviderRegistryNoopLayer,
  deps: []
})

export interface EngineRoundUsageTelemetry {
  readonly sessionId: string
  readonly turnNumber: number
  readonly round: number
  readonly model: string
  readonly provider: string
  readonly inputTokens: number
  readonly outputTokens: number
  readonly cachedInputTokens?: number | undefined
}

export interface EngineTelemetryMetric {
  readonly name: string
  readonly value: number
  readonly unit?: string | undefined
  readonly attributes?: Readonly<Record<string, string | number | boolean>> | undefined
}

export interface TelemetrySinkShape {
  readonly recordRoundUsage: (input: EngineRoundUsageTelemetry) => Effect.Effect<void>
  readonly recordMetric: (input: EngineTelemetryMetric) => Effect.Effect<void>
  readonly flush: () => Effect.Effect<void>
}

export class TelemetrySink extends Context.Service<TelemetrySink, TelemetrySinkShape>()(
  "@openagentsinc/agent/psionic-engine/TelemetrySink"
) {}

export const TelemetrySinkNoopLayer: Layer.Layer<TelemetrySink> = Layer.succeed(
  TelemetrySink,
  TelemetrySink.of({
    recordRoundUsage: () => Effect.void,
    recordMetric: () => Effect.void,
    flush: () => Effect.void
  })
)

export const TelemetrySinkNode = makeGlobalNode({
  service: TelemetrySink,
  layer: TelemetrySinkNoopLayer,
  deps: []
})

export interface RemoteBridgeSinkShape {
  readonly isActive: () => Effect.Effect<boolean>
  readonly publishTurnEvent: (input: {
    readonly sessionId: string
    readonly turnId: string
    readonly event: unknown
  }) => Effect.Effect<void>
}

export class RemoteBridgeSink extends Context.Service<RemoteBridgeSink, RemoteBridgeSinkShape>()(
  "@openagentsinc/agent/psionic-engine/RemoteBridgeSink"
) {}

export const RemoteBridgeSinkNoopLayer: Layer.Layer<RemoteBridgeSink> = Layer.succeed(
  RemoteBridgeSink,
  RemoteBridgeSink.of({
    isActive: () => Effect.succeed(false),
    publishTurnEvent: () => Effect.void
  })
)

export const RemoteBridgeSinkNode = makeGlobalNode({
  service: RemoteBridgeSink,
  layer: RemoteBridgeSinkNoopLayer,
  deps: []
})

export type SessionInterruptReason = "user" | "timeout" | "teardown" | string

export interface QueuedSessionPrompt {
  readonly prompt: string
  readonly enqueuedAt: number
  readonly metadata?: Readonly<Record<string, unknown>> | undefined
}

export interface ActiveSessionTurnSlot {
  readonly sessionId: string
  readonly abortController: AbortController
  readonly cancel: CooperativeCancel
  readonly getInterruptionReason: () => SessionInterruptReason | undefined
  readonly setTurnId: (turnId: string) => void
}

type DoorbellExecution = {
  readonly done: Deferred.Deferred<void, unknown>
  owner?: Fiber.Fiber<void, never> | undefined
  pendingWake: boolean
  stopping: boolean
  interruptionReason?: SessionInterruptReason | undefined
}

interface SessionQueueSlot {
  readonly semaphore: Semaphore.Semaphore
  readonly queuedPrompts: Array<QueuedSessionPrompt>
  activeTurn?: {
    turnId?: string | undefined
    readonly abortController: AbortController
    readonly cancel: CooperativeCancel
    readonly done: Deferred.Deferred<void>
    interruptionReason?: SessionInterruptReason | undefined
  } | undefined
  doorbell?: DoorbellExecution | undefined
}

export interface SessionRunnerShape {
  readonly activeKeys: Effect.Effect<ReadonlySet<string>>
  readonly isActive: (sessionId: string) => Effect.Effect<boolean>
  readonly isActiveSync: (sessionId: string) => boolean
  readonly acquireTurnSlot: (
    sessionId: string,
    externalSignal?: AbortSignal
  ) => Effect.Effect<
    {
      readonly slot: ActiveSessionTurnSlot
      readonly release: Effect.Effect<void>
    }
  >
  readonly enqueuePrompt: (
    sessionId: string,
    prompt: string,
    metadata?: Readonly<Record<string, unknown>>
  ) => Effect.Effect<number>
  readonly drainQueuedPrompts: (
    sessionId: string
  ) => Effect.Effect<ReadonlyArray<QueuedSessionPrompt>>
  readonly queuedPromptCountSync: (sessionId: string) => number
  readonly runDoorbell: (
    sessionId: string,
    drain: (sessionId: string, continued: boolean) => Effect.Effect<void, unknown>
  ) => Effect.Effect<void, unknown>
  readonly wakeDoorbell: (
    sessionId: string,
    drain?: (sessionId: string, continued: boolean) => Effect.Effect<void, unknown>
  ) => Effect.Effect<void>
  readonly interrupt: (
    sessionId: string,
    reason?: SessionInterruptReason
  ) => Effect.Effect<boolean>
  readonly interruption: (sessionId: string) => SessionInterruptReason | undefined
  readonly awaitIdle: (sessionId: string) => Effect.Effect<void>
  readonly forkBackground: <A, E>(
    label: string,
    effect: Effect.Effect<A, E>
  ) => Effect.Effect<Fiber.Fiber<void, never>>
  readonly forkBackgroundSync: <A, E>(
    label: string,
    effect: Effect.Effect<A, E>
  ) => Fiber.Fiber<void, never>
  readonly awaitBackgroundIdle: () => Effect.Effect<void>
  readonly activeBackgroundCount: () => Effect.Effect<number>
  readonly activeBackgroundCountSync: () => number
  readonly recordRoundTelemetry: (input: EngineRoundUsageTelemetry) => Effect.Effect<void>
  readonly publishRemoteEvent: (input: {
    readonly sessionId: string
    readonly turnId: string
    readonly event: unknown
  }) => Effect.Effect<void>
  readonly abortPrewarm: (baseUrl: string) => Effect.Effect<void>
}

export class SessionRunner extends Context.Service<SessionRunner, SessionRunnerShape>()(
  "@openagentsinc/agent/psionic-engine/SessionRunner"
) {}

export const makeSessionRunner = Effect.fn("PsionicEngine.SessionRunner.make")(function* () {
  const bus = yield* SessionEventBus
  const providers = yield* InferenceProviderRegistry
  const telemetry = yield* TelemetrySink
  const remoteBridge = yield* RemoteBridgeSink

  const backgroundFibers = yield* FiberSet.make<void, never>()
  const forkSync = yield* FiberSet.runtime(backgroundFibers)<never>().pipe(
    withoutParentSpan,
    Effect.provideService(Scheduler.PreventSchedulerYield, false)
  )
  const slots = new Map<string, SessionQueueSlot>()

  const getOrCreateSlot = (sessionId: string): SessionQueueSlot => {
    const existing = slots.get(sessionId)
    if (existing) return existing
    const created: SessionQueueSlot = {
      semaphore: Semaphore.makeUnsafe(1),
      queuedPrompts: []
    }
    slots.set(sessionId, created)
    return created
  }

  const acquireTurnSlot = Effect.fn("PsionicEngine.SessionRunner.acquireTurnSlot")(function* (
    sessionId: string,
    externalSignal?: AbortSignal
  ) {
    const slotState = getOrCreateSlot(sessionId)
    yield* slotState.semaphore.take(1)

    const abortController = new AbortController()
    const cancel = makeCancel()
    const done = Deferred.makeUnsafe<void>()
    const activeRecord: NonNullable<SessionQueueSlot["activeTurn"]> = {
      abortController,
      cancel,
      done
    }
    slotState.activeTurn = activeRecord

    const onExternalAbort = (): void => {
      if (activeRecord.interruptionReason === undefined) {
        activeRecord.interruptionReason = "user"
      }
      cancel.trigger()
      if (!abortController.signal.aborted) {
        abortController.abort(externalSignal?.reason ?? "user")
      }
    }
    if (externalSignal) {
      if (externalSignal.aborted) {
        onExternalAbort()
      } else {
        externalSignal.addEventListener("abort", onExternalAbort, { once: true })
      }
    }

    yield* bus.updateState((prev) => ({
      ...prev,
      sessionId,
      status: "running"
    }))

    let released = false
    const release: Effect.Effect<void> = Effect.suspend(() => {
      if (released) return Effect.void
      released = true
      if (externalSignal) {
        externalSignal.removeEventListener("abort", onExternalAbort)
      }
      if (slotState.activeTurn === activeRecord) {
        slotState.activeTurn = undefined
      }
      Deferred.doneUnsafe(done, Exit.void)
      return bus
        .updateState((prev) => {
          const { activeTurnId: _omit, ...rest } = prev
          return {
            ...rest,
            sessionId,
            status: "idle"
          }
        })
        .pipe(Effect.ensuring(slotState.semaphore.release(1)), Effect.asVoid)
    })

    const slot: ActiveSessionTurnSlot = {
      sessionId,
      abortController,
      cancel,
      getInterruptionReason: () => activeRecord.interruptionReason,
      setTurnId: (turnId: string) => {
        activeRecord.turnId = turnId
      }
    }

    return { slot, release }
  })

  const startDoorbellExecution = (
    sessionId: string,
    slotState: SessionQueueSlot,
    drain: (sessionId: string, continued: boolean) => Effect.Effect<void, unknown>,
    continued = false
  ): DoorbellExecution => {
    const execution: DoorbellExecution = {
      done: Deferred.makeUnsafe<void, unknown>(),
      pendingWake: false,
      stopping: false
    }
    slotState.doorbell = execution

    const loop = (isContinued: boolean): Effect.Effect<void, unknown> =>
      Effect.suspend(() => drain(sessionId, isContinued)).pipe(
        Effect.andThen(
          Effect.suspend(() => {
            if (execution.stopping || !execution.pendingWake) return Effect.void
            execution.pendingWake = false
            return Effect.yieldNow.pipe(Effect.andThen(loop(false)))
          })
        )
      )

    execution.owner = forkSync(
      Effect.yieldNow.pipe(
        Effect.andThen(loop(continued)),
        Effect.onExit((exit) =>
          Effect.sync(() => {
            execution.owner = undefined
            if (!execution.stopping && execution.pendingWake) {
              startDoorbellExecution(sessionId, slotState, drain, false)
            } else if (slotState.doorbell === execution) {
              slotState.doorbell = undefined
            }
            Deferred.doneUnsafe(execution.done, exit)
          })
        ),
        Effect.exit,
        Effect.asVoid
      )
    )
    return execution
  }

  const runDoorbell = Effect.fn("PsionicEngine.SessionRunner.runDoorbell")(function* (
    sessionId: string,
    drain: (sessionId: string, continued: boolean) => Effect.Effect<void, unknown>
  ) {
    const slotState = getOrCreateSlot(sessionId)
    const active = slotState.doorbell
    if (active && !active.stopping) {
      active.pendingWake = true
      return yield* Deferred.await(active.done)
    }
    if (active?.stopping) {
      yield* Effect.ignore(Deferred.await(active.done))
    }
    const started = startDoorbellExecution(sessionId, slotState, drain, false)
    return yield* Deferred.await(started.done)
  })

  const wakeDoorbell = Effect.fn("PsionicEngine.SessionRunner.wakeDoorbell")(function* (
    sessionId: string,
    drain?: (sessionId: string, continued: boolean) => Effect.Effect<void, unknown>
  ) {
    const slotState = getOrCreateSlot(sessionId)
    const active = slotState.doorbell
    if (active) {
      if (!active.stopping) {
        active.pendingWake = true
      }
      return
    }
    if (drain) {
      startDoorbellExecution(sessionId, slotState, drain, false)
    }
  })

  const enqueuePrompt = Effect.fn("PsionicEngine.SessionRunner.enqueuePrompt")(function* (
    sessionId: string,
    prompt: string,
    metadata?: Readonly<Record<string, unknown>>
  ) {
    const slotState = getOrCreateSlot(sessionId)
    slotState.queuedPrompts.push({
      prompt,
      enqueuedAt: Date.now(),
      ...(metadata !== undefined ? { metadata } : {})
    })
    if (slotState.doorbell && !slotState.doorbell.stopping) {
      slotState.doorbell.pendingWake = true
    }
    return slotState.queuedPrompts.length
  })

  const drainQueuedPrompts = Effect.fn("PsionicEngine.SessionRunner.drainQueuedPrompts")(function* (
    sessionId: string
  ) {
    const slotState = slots.get(sessionId)
    if (!slotState || slotState.queuedPrompts.length === 0) return []
    return slotState.queuedPrompts.splice(0, slotState.queuedPrompts.length)
  })

  const interrupt = Effect.fn("PsionicEngine.SessionRunner.interrupt")(function* (
    sessionId: string,
    reason: SessionInterruptReason = "user"
  ) {
    const slotState = slots.get(sessionId)
    if (!slotState) return false
    let interruptedAny = false

    const activeTurn = slotState.activeTurn
    if (activeTurn) {
      interruptedAny = true
      activeTurn.interruptionReason = reason
      activeTurn.cancel.trigger()
      if (!activeTurn.abortController.signal.aborted) {
        activeTurn.abortController.abort(reason)
      }
      yield* bus.updateState((prev) => ({
        ...prev,
        sessionId,
        status: "stopping"
      }))
    }

    const doorbell = slotState.doorbell
    if (doorbell && !doorbell.stopping) {
      interruptedAny = true
      doorbell.stopping = true
      doorbell.pendingWake = false
      doorbell.interruptionReason = reason
      if (doorbell.owner) {
        yield* Fiber.interrupt(doorbell.owner).pipe(Effect.ignore)
      }
    }

    return interruptedAny
  })

  const awaitIdle = Effect.fn("PsionicEngine.SessionRunner.awaitIdle")(function* (
    sessionId: string
  ) {
    const slotState = slots.get(sessionId)
    if (!slotState) return
    while (slotState.activeTurn !== undefined || slotState.doorbell !== undefined) {
      if (slotState.activeTurn) {
        yield* Effect.ignore(Deferred.await(slotState.activeTurn.done))
      }
      if (slotState.doorbell) {
        yield* Effect.ignore(Deferred.await(slotState.doorbell.done))
      }
    }
  })

  const forkBackground = Effect.fn("PsionicEngine.SessionRunner.forkBackground")(function* <A, E>(
    label: string,
    effect: Effect.Effect<A, E>
  ) {
    const isolated = effect.pipe(Effect.withSpan(label), Effect.ignore, withoutParentSpan)
    return yield* FiberSet.run(backgroundFibers, isolated)
  })

  const forkBackgroundSync = <A, E>(
    label: string,
    effect: Effect.Effect<A, E>
  ): Fiber.Fiber<void, never> =>
    forkSync(effect.pipe(Effect.withSpan(label), Effect.ignore, withoutParentSpan))

  const recordRoundTelemetry = Effect.fn("PsionicEngine.SessionRunner.recordRoundTelemetry")(
    function* (input: EngineRoundUsageTelemetry) {
      yield* telemetry.recordRoundUsage(input)
      yield* telemetry.flush()
    }
  )

  const publishRemoteEvent = Effect.fn("PsionicEngine.SessionRunner.publishRemoteEvent")(
    function* (input: {
      readonly sessionId: string
      readonly turnId: string
      readonly event: unknown
    }) {
      const active = yield* remoteBridge.isActive()
      if (active) {
        yield* remoteBridge.publishTurnEvent(input)
      }
    }
  )

  const abortPrewarm = Effect.fn("PsionicEngine.SessionRunner.abortPrewarm")(function* (
    baseUrl: string
  ) {
    yield* providers.abortPrewarm(baseUrl)
  })

  return SessionRunner.of({
    activeKeys: Effect.sync(() => {
      const active = new Set<string>()
      for (const [key, entry] of slots.entries()) {
        if (entry.activeTurn !== undefined || entry.doorbell !== undefined) {
          active.add(key)
        }
      }
      return active
    }),
    isActive: (sessionId) =>
      Effect.sync(() => {
        const entry = slots.get(sessionId)
        return Boolean(entry && (entry.activeTurn !== undefined || entry.doorbell !== undefined))
      }),
    isActiveSync: (sessionId) => {
      const entry = slots.get(sessionId)
      return Boolean(entry && (entry.activeTurn !== undefined || entry.doorbell !== undefined))
    },
    acquireTurnSlot,
    enqueuePrompt,
    drainQueuedPrompts,
    queuedPromptCountSync: (sessionId) => slots.get(sessionId)?.queuedPrompts.length ?? 0,
    runDoorbell,
    wakeDoorbell,
    interrupt,
    interruption: (sessionId) => {
      const entry = slots.get(sessionId)
      return entry?.activeTurn?.interruptionReason ?? entry?.doorbell?.interruptionReason
    },
    awaitIdle,
    forkBackground,
    forkBackgroundSync,
    awaitBackgroundIdle: () => FiberSet.awaitEmpty(backgroundFibers),
    activeBackgroundCount: () => FiberSet.size(backgroundFibers),
    activeBackgroundCountSync: () =>
      backgroundFibers.state._tag === "Open" ? backgroundFibers.state.backing.size : 0,
    recordRoundTelemetry,
    publishRemoteEvent,
    abortPrewarm
  })
})

export const SessionRunnerLayer = Layer.effect(SessionRunner, makeSessionRunner())

export const SessionRunnerNode = makeLocationNode({
  service: SessionRunner,
  layer: SessionRunnerLayer,
  deps: [
    SessionEventBusNode,
    InferenceProviderRegistryNode,
    TelemetrySinkNode,
    RemoteBridgeSinkNode
  ]
})
