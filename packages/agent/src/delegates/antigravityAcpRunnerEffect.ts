// Firm reason: 6 (Effect v4 Service, Layer, and idle watchdog helper for AcpAgentRunner #14500).
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import { ExternalDelegateError } from "../engine/agentRuntimeErrors.ts"
import { AcpAgentRunner, type AcpAgentRunnerOptions } from "./antigravityAcpRunner.ts"

export const runEffectWithIdleWatchdog = <T, E>(
  work: Effect.Effect<T, E>,
  opts: {
    readonly idleTimeoutMs: number
    readonly activityBumpListeners: Set<() => void>
    readonly hasPendingUserInteraction: () => boolean
    readonly onTimeout: Effect.Effect<void>
    readonly timeoutMessage: string
  }
): Effect.Effect<T, E | ExternalDelegateError> =>
  Effect.gen(function* () {
    let lastActivityAt = Date.now()
    const onBump = () => {
      lastActivityAt = Date.now()
    }
    opts.activityBumpListeners.add(onBump)
    const intervalMs = Math.min(1_000, Math.max(50, Math.floor(opts.idleTimeoutMs / 4)))
    const watchdog = Effect.gen(function* () {
      while (true) {
        yield* Effect.sleep(intervalMs)
        if (opts.hasPendingUserInteraction()) {
          lastActivityAt = Date.now()
          continue
        }
        if (Date.now() - lastActivityAt >= opts.idleTimeoutMs) {
          yield* opts.onTimeout.pipe(Effect.ignore)
          return yield* Effect.fail(
            new ExternalDelegateError({
              delegate: "antigravity",
              message: opts.timeoutMessage
            })
          )
        }
      }
    })
    return yield* Effect.raceFirst(work, watchdog).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          opts.activityBumpListeners.delete(onBump)
        })
      )
    )
  })

export class AcpAgentRunnerService extends Context.Service<
  AcpAgentRunnerService,
  AcpAgentRunner
>()("@openagentsinc/agent/AcpAgentRunnerService") {}

/**
 * Builds a scoped Effect `Layer` providing `AcpAgentRunnerService`,
 * closing the underlying ACP transport & runtime lease on `Scope` close (#14500).
 */
export const makeAcpAgentRunnerLayer = (
  opts: AcpAgentRunnerOptions
): Layer.Layer<AcpAgentRunnerService> =>
  Layer.effect(
    AcpAgentRunnerService,
    Effect.acquireRelease(
      Effect.sync(() => new AcpAgentRunner(opts)),
      (runner) => runner.closeEffect()
    )
  )
