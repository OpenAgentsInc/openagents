/**
 * Session-driven multi-round turn execution bridge for `TurnLoopService` (`TC-03` / `#14956`).
 *
 * Allows `ChatSession` (CLI/TUI/headless/ACP/remote) to execute every turn through the
 * single `TurnLoopService` (`stepExecutor.runSerializedTurnStream`, `providers.abortPrewarm`,
 * `SessionRunner.enterTurnLoopSync`, LIFO `Scope.addFinalizerExit` + `HookRunnerService`,
 * round-by-round loop state machine, `EngineTurnEvent.Done` `capabilityProvenance` emission,
 * and `SessionEventBus` `turn.completed` publication) while supplying session-level preflight
 * and per-round tool/compaction/recovery tactics via `EngineSessionTurnDriver`.
 */
import type { CapabilityProvenanceItem } from "@openagentsinc/shared/plugin-vnext.ts"
import * as Cause from "effect/Cause"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Fiber from "effect/Fiber"
import * as Queue from "effect/Queue"
import * as Scope from "effect/Scope"
import * as Stream from "effect/Stream"
import {
  deriveTurnCapabilityProvenance,
  EngineTurnEvent,
  formatTurnId,
  type EngineTurnMetrics,
  type EngineUsage,
  type TurnId
} from "../contracts.ts"
import {
  classifyEngineInterruptSource,
  type EngineInterruptSource,
  type HookRunnerServiceShape
} from "../HookRunnerService.ts"
import type { SessionEventBusShape } from "../SessionEventBus.ts"
import type {
  ActiveSessionTurnSlot,
  InferenceProviderRegistryShape,
  SessionRunnerShape
} from "../SessionRunner.ts"
import type { ToolPipelineShape } from "../ToolPipeline.ts"
import type { TurnContextBuilderShape } from "../TurnContextBuilder.ts"
import type { TurnStepExecutorShape } from "../TurnStepExecutor.ts"
import type { EngineTurnError, EngineTurnExecutionInput } from "../turnLoopToolExecutor.ts"

export type EngineRoundSynthesisMode = "normal" | "notice" | "hard-none"

export type EngineDrivenRoundStepResult =
  | {
      readonly kind: "continue"
      readonly nextRound: number
      readonly nextSynthesisMode: EngineRoundSynthesisMode
    }
  | {
      readonly kind: "done"
      readonly finalText: string
      readonly reasoning: string
      readonly reasoningItemId?: string | undefined
      readonly reasoningEncryptedContent?: string | undefined
      readonly thoughtSignature?: string | undefined
      readonly extraContent?: Readonly<Record<string, unknown>> | undefined
      readonly usage?: EngineUsage | undefined
      readonly metrics?: EngineTurnMetrics | undefined
      readonly roundsExecuted: number
      readonly capabilityProvenance?: ReadonlyArray<CapabilityProvenanceItem> | undefined
    }

export interface EngineSessionTurnDriverServices {
  readonly turnId: TurnId
  readonly turnNumber: number
  readonly combinedSignal: AbortSignal
  readonly slot: ActiveSessionTurnSlot | undefined
  readonly contextBuilder: TurnContextBuilderShape
  readonly stepExecutor: TurnStepExecutorShape
  readonly toolPipeline: ToolPipelineShape
  readonly engineHooks: HookRunnerServiceShape
  readonly eventBus: SessionEventBusShape
  readonly runner: SessionRunnerShape
  readonly emitEvent: (event: EngineTurnEvent) => void
}

export interface PreparedEngineSessionTurn {
  readonly executeRound: (input: {
    readonly round: number
    readonly synthesisMode: EngineRoundSynthesisMode
    readonly emitEvent: (event: EngineTurnEvent) => void
  }) => Effect.Effect<EngineDrivenRoundStepResult, EngineTurnError>
}

export interface EngineSessionTurnDriverExitInfo {
  readonly exit: Exit.Exit<unknown, unknown>
  readonly interrupted: boolean
  readonly signalAborted: boolean
  readonly interruptReason?: string | undefined
  readonly interruptSource?: EngineInterruptSource | undefined
  readonly activeRound: number
  readonly turnCompletedNormally: boolean
}

export interface EngineSessionTurnDriver {
  readonly prepareTurn: (
    services: EngineSessionTurnDriverServices
  ) => Effect.Effect<PreparedEngineSessionTurn, EngineTurnError>
  readonly onTurnExit?: ((info: EngineSessionTurnDriverExitInfo) => Effect.Effect<void>) | undefined
}

export interface TurnLoopStreamInput extends EngineTurnExecutionInput {
  readonly sessionDriver?: EngineSessionTurnDriver | undefined
}

export function executeSessionDrivenTurnStream(
  input: TurnLoopStreamInput,
  driver: EngineSessionTurnDriver,
  deps: {
    readonly eventBus: SessionEventBusShape
    readonly runner: SessionRunnerShape
    readonly providers: InferenceProviderRegistryShape
    readonly contextBuilder: TurnContextBuilderShape
    readonly toolPipeline: ToolPipelineShape
    readonly stepExecutor: TurnStepExecutorShape
    readonly hooks: HookRunnerServiceShape
  }
): Stream.Stream<EngineTurnEvent, EngineTurnError> {
  const { eventBus, runner, providers, contextBuilder, toolPipeline, stepExecutor, hooks } = deps

  let activeRoundIndex = 0
  let turnCompletedNormally = false
  let interruptHookDispatched = false
  let activeLoopFiber: Fiber.Fiber<unknown, unknown> | undefined
  const turnId = formatTurnId(input.sessionId, input.turnNumber)

  const fireEngineInterruptOnce = (rawReason: unknown, explicitSource?: EngineInterruptSource) =>
    Effect.gen(function* () {
      if (interruptHookDispatched || turnCompletedNormally) return
      interruptHookDispatched = true
      const reasonStr =
        typeof rawReason === "string" && rawReason.trim().length > 0
          ? rawReason.trim()
          : "turn interrupted"
      yield* hooks
        .runInterrupt({
          sessionId: input.sessionId,
          turnId,
          turn: input.turnNumber,
          round: activeRoundIndex,
          reason: reasonStr,
          source: explicitSource ?? classifyEngineInterruptSource(rawReason),
          cwd: input.cwd
        })
        .pipe(Effect.catchCause(() => Effect.void))
    })

  const buildDrivenInnerStream = (
    combinedSignal: AbortSignal,
    slot?: ActiveSessionTurnSlot
  ): Stream.Stream<EngineTurnEvent, EngineTurnError> =>
    Stream.unwrap(
      Effect.gen(function* () {
        const turnScope = yield* Effect.scope
        yield* providers.abortPrewarm(input.baseUrl)
        const releaseTurnLoop = runner.enterTurnLoopSync(input.sessionId)

        yield* Scope.addFinalizerExit(turnScope, (exit) =>
          Effect.uninterruptible(
            Effect.gen(function* () {
              const wasInterrupted = Exit.hasInterrupts(exit) || Boolean(combinedSignal.aborted)
              if (wasInterrupted && !turnCompletedNormally) {
                yield* fireEngineInterruptOnce(
                  input.signal?.aborted && input.signal.reason !== undefined
                    ? input.signal.reason
                    : combinedSignal.aborted
                      ? combinedSignal.reason
                      : "turn interrupted"
                )
              }
              releaseTurnLoop(
                wasInterrupted ? "Aborted" : turnCompletedNormally ? "Finished" : "Error"
              )
            })
          )
        )

        const eventQueue = yield* Queue.unbounded<EngineTurnEvent, EngineTurnError | Cause.Done>()
        const emitEventSync = (ev: EngineTurnEvent): void => {
          Queue.offerUnsafe(eventQueue, ev)
        }

        const executeLoop = Effect.gen(function* () {
          const prepared = yield* driver.prepareTurn({
            turnId,
            turnNumber: input.turnNumber,
            combinedSignal,
            slot,
            contextBuilder,
            stepExecutor,
            toolPipeline,
            engineHooks: hooks,
            eventBus,
            runner,
            emitEvent: emitEventSync
          })

          let currentRound = 0
          let currentMode: EngineRoundSynthesisMode = "normal"

          while (true) {
            activeRoundIndex = currentRound
            const step: EngineDrivenRoundStepResult = yield* prepared.executeRound({
              round: currentRound,
              synthesisMode: currentMode,
              emitEvent: emitEventSync
            })
            if (step.kind === "continue") {
              currentRound = step.nextRound
              currentMode = step.nextSynthesisMode
              continue
            }

            turnCompletedNormally = true
            const resolvedProvenance =
              step.capabilityProvenance && step.capabilityProvenance.length > 0
                ? [...step.capabilityProvenance]
                : [...deriveTurnCapabilityProvenance([])]
            emitEventSync(
              EngineTurnEvent.cases.Done.make({
                turnId,
                text: step.finalText,
                ...(step.reasoning.length > 0 ? { reasoningText: step.reasoning } : {}),
                ...(step.reasoningItemId ? { reasoningId: step.reasoningItemId } : {}),
                ...(step.reasoningEncryptedContent
                  ? { reasoningEncryptedContent: step.reasoningEncryptedContent }
                  : {}),
                ...(step.thoughtSignature ? { thoughtSignature: step.thoughtSignature } : {}),
                ...(step.extraContent ? { extraContent: step.extraContent } : {}),
                ...(step.usage ? { usage: step.usage } : {}),
                ...(step.metrics ? { metrics: step.metrics } : {}),
                roundsExecuted: step.roundsExecuted,
                capabilityProvenance: resolvedProvenance
              })
            )
            runner.forkBackgroundSync(
              "PsionicEngine.Bus.turnCompleted",
              eventBus.publish({
                sessionId: input.sessionId,
                turnId,
                kind: "turn.completed",
                payload: {
                  turnNumber: input.turnNumber,
                  rounds: step.roundsExecuted,
                  capabilityProvenance: resolvedProvenance
                }
              })
            )
            break
          }
        })

        activeLoopFiber = yield* Effect.forkScoped(
          executeLoop.pipe(
            Effect.matchCauseEffect({
              onFailure: (cause) =>
                Effect.gen(function* () {
                  if (combinedSignal.aborted || Cause.hasInterruptsOnly(cause)) {
                    yield* fireEngineInterruptOnce(
                      combinedSignal.aborted ? combinedSignal.reason : "interrupted"
                    )
                  }
                  releaseTurnLoop(combinedSignal.aborted ? "Aborted" : "Error")
                  Queue.failCauseUnsafe(eventQueue, cause)
                }),
              onSuccess: () =>
                Effect.gen(function* () {
                  if (combinedSignal.aborted) {
                    yield* fireEngineInterruptOnce(combinedSignal.reason ?? "aborted")
                  }
                  releaseTurnLoop(combinedSignal.aborted ? "Aborted" : "Finished")
                  Queue.endUnsafe(eventQueue)
                })
            })
          )
        )

        return Stream.fromQueue(eventQueue)
      })
    )

  if (input.acquireSlot === false) {
    const effectiveSignal = input.signal ?? new AbortController().signal
    return buildDrivenInnerStream(effectiveSignal).pipe(
      Stream.onExit((exit) =>
        Effect.gen(function* () {
          if (activeLoopFiber) {
            yield* Fiber.interrupt(activeLoopFiber).pipe(Effect.ignore)
          }
          if (driver.onTurnExit) {
            yield* driver.onTurnExit({
              exit,
              interrupted: Exit.hasInterrupts(exit),
              signalAborted: Boolean(effectiveSignal.aborted),
              activeRound: activeRoundIndex,
              turnCompletedNormally
            })
          }
        })
      )
    )
  }

  return stepExecutor.runSerializedTurnStream<EngineTurnEvent, EngineTurnError>({
    sessionId: input.sessionId,
    signal: input.signal,
    onTurnExit: (exitInfo) =>
      Effect.gen(function* () {
        if (activeLoopFiber) {
          yield* Fiber.interrupt(activeLoopFiber).pipe(Effect.ignore)
        }
        if (
          !turnCompletedNormally &&
          (exitInfo.interrupted || exitInfo.signalAborted || Boolean(input.signal?.aborted))
        ) {
          const rawReason =
            input.signal?.aborted && input.signal.reason !== undefined
              ? String(input.signal.reason)
              : (exitInfo.interruptReason ?? "turn interrupted")
          yield* fireEngineInterruptOnce(
            rawReason,
            input.signal?.aborted && input.signal.reason !== undefined
              ? classifyEngineInterruptSource(rawReason)
              : exitInfo.interruptSource
          )
        }
        if (driver.onTurnExit) {
          yield* driver.onTurnExit({
            ...exitInfo,
            activeRound: activeRoundIndex,
            turnCompletedNormally
          })
        }
      }),
    buildStream: ({ slot, combinedSignal }) => {
      slot.setTurnId(turnId)
      return buildDrivenInnerStream(combinedSignal, slot)
    }
  })
}
