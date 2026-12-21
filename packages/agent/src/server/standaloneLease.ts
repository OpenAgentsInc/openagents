/**
 * Kernel-enforced `--standalone` `stdin` EOF parent lease & server credential environment
 * sanitizer (`Wave 4A` / `#14808`).
 *
 * Adapted from `anomalyco/opencode` (`packages/cli/src/server-process.ts:88-91, 253-265`, MIT).
 * When a parent TUI or Desktop process spawns a `--standalone` server with `stdin: "pipe"`,
 * even `SIGKILL` (`kill -9`) on the parent closes the pipe at the kernel level, waking
 * `waitForStdinClose` immediately so the child server drains and exits cleanly.
 */
import * as Effect from "effect/Effect"
import type * as Scope from "effect/Scope"
import { getAgentProcessEnv } from "../agentEnvConfig.ts"

export const SANITIZED_SERVER_AUTH_ENV_KEYS = [
  "PSIONIC_SERVER_TOKEN",
  "PSIONIC_DAEMON_TOKEN",
  "OPENAGENTS_SERVER_TOKEN",
  "OSC7577_TOKEN"
] as const

/**
 * Strips bearer/lease credentials from `env` (`process.env` by default) before any
 * child tool or subprocess can inherit them.
 */
export function stripServerAuthEnv(
  env: Record<string, string | undefined> = getAgentProcessEnv()
): void {
  for (const key of SANITIZED_SERVER_AUTH_ENV_KEYS) {
    delete env[key]
  }
}

export interface StdinLikeStream {
  readonly readableEnded?: boolean | undefined
  readonly destroyed?: boolean | undefined
  once(event: "end" | "close" | "error", listener: () => void): unknown
  off?(event: "end" | "close" | "error", listener: () => void): unknown
  removeListener?(event: "end" | "close" | "error", listener: () => void): unknown
  resume?(): unknown
  pause?(): unknown
}

/**
 * Resolves as soon as `stdin` (defaults to `process.stdin`) emits `end` or `close`,
 * or immediately if already ended/destroyed. Cleans up listeners on fiber interruption.
 */
export function waitForStdinClose(
  stdin: StdinLikeStream = process.stdin
): Effect.Effect<void> {
  return Effect.callback<void>((resume) => {
    let settled = false
    const onClose = (): void => {
      if (settled) return
      settled = true
      detach()
      resume(Effect.void)
    }

    const detach = (): void => {
      const remove = stdin.off?.bind(stdin) ?? stdin.removeListener?.bind(stdin)
      remove?.("end", onClose)
      remove?.("close", onClose)
      remove?.("error", onClose)
    }

    if (stdin.readableEnded === true || stdin.destroyed === true) {
      settled = true
      resume(Effect.void)
      return Effect.void
    }

    stdin.once("end", onClose)
    stdin.once("close", onClose)
    stdin.once("error", onClose)
    stdin.resume?.()

    return Effect.sync(() => {
      detach()
      stdin.pause?.()
    })
  })
}

/**
 * Forks a scoped background watcher that invokes `onParentClosed` immediately when
 * `stdin` closes or reaches EOF.
 */
export const attachStdinParentLease = (
  onParentClosed: () => Effect.Effect<void>,
  stdin: StdinLikeStream = process.stdin
): Effect.Effect<void, never, Scope.Scope> =>
  waitForStdinClose(stdin).pipe(
    Effect.andThen(Effect.suspend(onParentClosed)),
    Effect.ignore,
    Effect.forkScoped,
    Effect.asVoid
  )
