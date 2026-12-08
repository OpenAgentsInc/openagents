/**
 * Structured non-fatal error telemetry helper for GameBuilder web & server modules.
 * Routes non-fatal errors through Effect's structured Logger inside a shared
 * `ManagedRuntime` without adding `console.*` or direct `Effect.run*` calls.
 */
import { Effect, Layer, ManagedRuntime } from "effect"

export interface NonFatalErrorRecord {
  readonly scope: string
  readonly context?: string | undefined
  readonly message: string
  readonly atMs: number
}

const MAX_RECENT_ERRORS = 100
const recentNonFatalErrors: Array<NonFatalErrorRecord> = []
const nonFatalRuntime = ManagedRuntime.make(Layer.empty)

export const recordNonFatalError = (
  scope: string,
  err: unknown,
  context?: string
): void => {
  const message = err instanceof Error ? err.message : String(err)
  recentNonFatalErrors.push({
    scope,
    ...(context !== undefined ? { context } : {}),
    message,
    atMs: Date.now()
  })
  if (recentNonFatalErrors.length > MAX_RECENT_ERRORS) {
    recentNonFatalErrors.shift()
  }
  const tag = context ? `${scope}:${context}` : scope
  nonFatalRuntime.runFork(Effect.logDebug(`[${tag}] ${message}`))
}

export const getRecentNonFatalErrors = (): ReadonlyArray<NonFatalErrorRecord> => [
  ...recentNonFatalErrors
]
