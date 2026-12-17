/**
 * Background fiber parent-span isolation helper for Effect v4.
 *
 * Adapted from `anomalyco/opencode` (`packages/util/src/observability/tracing.ts`).
 * Copyright (c) 2025 opencode — MIT License.
 */
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Tracer from "effect/Tracer"

/**
 * Clears `Tracer.ParentSpan` from the ambient `Context` so long-lived background
 * daemons, schedulers, and lazy layer builds do not keep subsequent turns or
 * tasks parented under an initial startup span.
 *
 * `ParentSpan` is optional in Effect's context, so omitting it never removes a
 * required service from `R`.
 */
export const withoutParentSpan = <A, E, R>(
  effect: Effect.Effect<A, E, R>
): Effect.Effect<A, E, R> =>
  effect.pipe(
    Effect.updateContext(
      (context: Context.Context<R>) =>
        Context.omit(Tracer.ParentSpan)(context) as Context.Context<R>
    )
  )
