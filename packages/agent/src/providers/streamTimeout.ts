/**
 * Effect-native 6-dimensional streaming & step timeout engine (`#14922` / VAI-02).
 *
 * Enforces:
 * 1. `total`: Wall-clock deadline across an entire multi-round turn.
 * 2. `step`: Cumulative per-round deadline shared across stream retries AND local tool calls.
 * 3. `firstOutputChunk`: TTFT deadline until the first meaningful output event.
 * 4. `interOutputChunk`: Inter-output stall watchdog that ignores `Ping` / `Phase` keepalive
 *    events, disarms automatically once `Done` arrives / while local host tools run, and
 *    re-arms only after the next round's first meaningful output chunk.
 * 5. `tool` + `perTool`: Default and per-tool execution budgets capped by `step` & `total`.
 *
 * Pure Effect v4 (`Clock`, `Duration`, `Stream.transformPull`, `Effect.timeoutOption`) —
 * zero `setTimeout`, zero `Date.now()`, zero cloud imports, 100% `TestClock`-deterministic.
 */
import * as Clock from "effect/Clock"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Stream from "effect/Stream"
import {
  isMeaningfulProviderOutputEvent,
  type ProviderRoundStreamEvent
} from "../psionic-engine/contracts.ts"
import {
  PsionicStreamTimeoutError,
  type TurnTimeoutDimension
} from "../psionic-engine/errors.ts"

export { PsionicStreamTimeoutError, type TurnTimeoutDimension }

export interface TurnTimeoutPolicy {
  readonly total?: Duration.Input | undefined
  readonly step?: Duration.Input | undefined
  readonly firstOutputChunk?: Duration.Input | undefined
  readonly interOutputChunk?: Duration.Input | undefined
  readonly tool?: Duration.Input | undefined
  readonly perTool?: Readonly<Record<string, Duration.Input>> | undefined
}

export interface DeadlineTracker {
  readonly dimension: "total" | "step"
  readonly budgetMs: number
  readonly startedAtMs: number
  readonly deadlineMs: number
  readonly remainingMs: Effect.Effect<number>
  readonly checkExpired: (round: number, toolName?: string) => Effect.Effect<void, PsionicStreamTimeoutError>
}

export function resolveOptionalDurationMs(input: Duration.Input | undefined): number | undefined {
  if (input === undefined) return undefined
  const millis = Duration.toMillis(Duration.fromInputUnsafe(input))
  if (!Number.isFinite(millis) || millis <= 0) return undefined
  return Math.ceil(millis)
}

export const makeDeadlineTracker = Effect.fnUntraced(function* (
  dimension: "total" | "step",
  input: Duration.Input | undefined
) {
  const budgetMs = resolveOptionalDurationMs(input)
  if (budgetMs === undefined) {
    return undefined
  }
  const startedAtMs = yield* Clock.currentTimeMillis
  const deadlineMs = startedAtMs + budgetMs

  const remainingMs: Effect.Effect<number> = Clock.currentTimeMillis.pipe(
    Effect.map((now) => Math.max(0, deadlineMs - now))
  )

  const checkExpired = (
    round: number,
    toolName?: string
  ): Effect.Effect<void, PsionicStreamTimeoutError> =>
    Clock.currentTimeMillis.pipe(
      Effect.flatMap((now) =>
        now >= deadlineMs
          ? Effect.fail(
              makeTimeoutError({
                dimension,
                budgetMs,
                round,
                ...(toolName !== undefined ? { toolName } : {})
              })
            )
          : Effect.void
      )
    )

  return {
    dimension,
    budgetMs,
    startedAtMs,
    deadlineMs,
    remainingMs,
    checkExpired
  } satisfies DeadlineTracker
})

export function makeTimeoutError(input: {
  readonly dimension: TurnTimeoutDimension
  readonly budgetMs: number
  readonly round: number
  readonly toolName?: string | undefined
}): PsionicStreamTimeoutError {
  const target =
    input.dimension === "tool" && input.toolName
      ? `tool '${input.toolName}'`
      : `${input.dimension} timeout`
  return new PsionicStreamTimeoutError({
    dimension: input.dimension,
    budgetMs: input.budgetMs,
    round: input.round,
    ...(input.toolName !== undefined ? { toolName: input.toolName } : {}),
    message: `Turn exceeded ${target} budget (${input.budgetMs}ms) in round ${input.round}`
  })
}

interface ActivePullCeiling {
  readonly dimension: TurnTimeoutDimension
  readonly budgetMs: number
  readonly deadlineMs: number
}

function selectEarliestPullCeiling(candidates: ReadonlyArray<ActivePullCeiling>): ActivePullCeiling | undefined {
  let earliest: ActivePullCeiling | undefined
  for (const candidate of candidates) {
    if (!earliest || candidate.deadlineMs < earliest.deadlineMs) {
      earliest = candidate
    }
  }
  return earliest
}

export interface WithProviderRoundTimeoutsOptions {
  readonly round: number
  readonly policy?: TurnTimeoutPolicy | undefined
  readonly stepTracker?: DeadlineTracker | undefined
  readonly totalTracker?: DeadlineTracker | undefined
}

/**
 * Enforces `total`, cumulative `step`, `firstOutputChunk`, and `interOutputChunk` budgets on a
 * single round's `ProviderRoundStreamEvent` stream.
 *
 * - `Ping` and `Phase` events do NOT count as meaningful output and NEVER reset `firstOutputChunk`
 *   or `interOutputChunk` deadlines.
 * - `interOutputChunk` arms strictly after the first meaningful output event and disarms as soon
 *   as `Done` arrives (so local tool execution is never subject to `interOutputChunk`).
 */
export function withProviderRoundTimeouts<E, R>(
  stream: Stream.Stream<ProviderRoundStreamEvent, E, R>,
  options: WithProviderRoundTimeoutsOptions
): Stream.Stream<ProviderRoundStreamEvent, E | PsionicStreamTimeoutError, R> {
  const firstOutputChunkMs = resolveOptionalDurationMs(options.policy?.firstOutputChunk)
  const interOutputChunkMs = resolveOptionalDurationMs(options.policy?.interOutputChunk)
  const { stepTracker, totalTracker, round } = options

  if (
    firstOutputChunkMs === undefined &&
    interOutputChunkMs === undefined &&
    stepTracker === undefined &&
    totalTracker === undefined
  ) {
    return stream
  }

  return Stream.transformPull(stream, (pull) =>
    Effect.gen(function* () {
      const openedAtMs = yield* Clock.currentTimeMillis
      let seenFirstOutput = false
      let roundDoneSeen = false
      let outputDeadlineMs: number | undefined =
        firstOutputChunkMs !== undefined ? openedAtMs + firstOutputChunkMs : undefined

      return Effect.gen(function* () {
        const nowMs = yield* Clock.currentTimeMillis
        const candidates: Array<ActivePullCeiling> = []
        if (totalTracker !== undefined) {
          candidates.push({
            dimension: "total",
            budgetMs: totalTracker.budgetMs,
            deadlineMs: totalTracker.deadlineMs
          })
        }
        if (stepTracker !== undefined) {
          candidates.push({
            dimension: "step",
            budgetMs: stepTracker.budgetMs,
            deadlineMs: stepTracker.deadlineMs
          })
        }
        if (!roundDoneSeen && outputDeadlineMs !== undefined) {
          const chunkDim: TurnTimeoutDimension = seenFirstOutput
            ? "interOutputChunk"
            : "firstOutputChunk"
          const chunkBudgetMs = seenFirstOutput
            ? (interOutputChunkMs ?? 0)
            : (firstOutputChunkMs ?? 0)
          candidates.push({
            dimension: chunkDim,
            budgetMs: chunkBudgetMs,
            deadlineMs: outputDeadlineMs
          })
        }

        const ceiling = selectEarliestPullCeiling(candidates)
        const pulledChunk =
          ceiling === undefined
            ? yield* pull
            : nowMs >= ceiling.deadlineMs
              ? yield* Effect.fail(
                  makeTimeoutError({
                    dimension: ceiling.dimension,
                    budgetMs: ceiling.budgetMs,
                    round
                  })
                )
              : yield* pull.pipe(
                  Effect.timeoutOption(Duration.millis(ceiling.deadlineMs - nowMs)),
                  Effect.flatMap((maybeChunk) =>
                    Option.isSome(maybeChunk)
                      ? Effect.succeed(maybeChunk.value)
                      : Effect.fail(
                          makeTimeoutError({
                            dimension: ceiling.dimension,
                            budgetMs: ceiling.budgetMs,
                            round
                          })
                        )
                  )
                )

        const receivedAtMs = yield* Clock.currentTimeMillis
        for (const ev of pulledChunk) {
          if (ev._tag === "Done") {
            roundDoneSeen = true
            outputDeadlineMs = undefined
          } else if (!roundDoneSeen && isMeaningfulProviderOutputEvent(ev)) {
            seenFirstOutput = true
            outputDeadlineMs =
              interOutputChunkMs !== undefined ? receivedAtMs + interOutputChunkMs : undefined
          }
        }

        return pulledChunk
      })
    })
  )
}

export interface ResolvedToolTimeoutCeiling {
  readonly waitMs: number
  readonly dimension: "tool" | "step" | "total"
  readonly budgetMs: number
}

export function resolveConfiguredToolBudgetMs(
  policy: TurnTimeoutPolicy | undefined,
  toolName: string
): number | undefined {
  if (!policy) return undefined
  if (policy.perTool && Object.hasOwn(policy.perTool, toolName)) {
    const specific = resolveOptionalDurationMs(policy.perTool[toolName])
    if (specific !== undefined) return specific
  }
  return resolveOptionalDurationMs(policy.tool)
}

export const resolveEffectiveToolTimeout = Effect.fnUntraced(function* (input: {
  readonly policy?: TurnTimeoutPolicy | undefined
  readonly toolName: string
  readonly stepTracker?: DeadlineTracker | undefined
  readonly totalTracker?: DeadlineTracker | undefined
}) {
  const nowMs = yield* Clock.currentTimeMillis
  const candidates: Array<ActivePullCeiling> = []

  if (input.totalTracker !== undefined) {
    candidates.push({
      dimension: "total",
      budgetMs: input.totalTracker.budgetMs,
      deadlineMs: input.totalTracker.deadlineMs
    })
  }
  if (input.stepTracker !== undefined) {
    candidates.push({
      dimension: "step",
      budgetMs: input.stepTracker.budgetMs,
      deadlineMs: input.stepTracker.deadlineMs
    })
  }
  const toolBudgetMs = resolveConfiguredToolBudgetMs(input.policy, input.toolName)
  if (toolBudgetMs !== undefined) {
    candidates.push({
      dimension: "tool",
      budgetMs: toolBudgetMs,
      deadlineMs: nowMs + toolBudgetMs
    })
  }

  const earliest = selectEarliestPullCeiling(candidates)
  if (!earliest) return undefined
  return {
    waitMs: Math.max(0, earliest.deadlineMs - nowMs),
    dimension: earliest.dimension as "tool" | "step" | "total",
    budgetMs: earliest.budgetMs
  } satisfies ResolvedToolTimeoutCeiling
})
