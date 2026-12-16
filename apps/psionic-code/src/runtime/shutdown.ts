/**
 * Process-lifetime graceful shutdown coordinator for Psionic Code.
 *
 * Guarantees idempotent, LIFO-ordered cleanup of terminal state, MCP children,
 * active streams, and container sessions on `SIGTERM`, `SIGHUP`, `SIGINT`, or
 * explicit exit, bounded by a hard failsafe timer so teardown can never hang.
 */
import fs from "node:fs"

export type ShutdownSignal = "SIGINT" | "SIGTERM" | "SIGHUP"

export const SIGNAL_EXIT_CODES: Readonly<Record<ShutdownSignal, number>> = {
  SIGHUP: 129,
  SIGINT: 130,
  SIGTERM: 143
}

export type ShutdownFinalizer = () => void | Promise<void>

export interface ShutdownCoordinatorOptions {
  readonly timeoutMs?: number | undefined
  readonly onTimeout?: (() => void) | undefined
}

/**
 * Synchronous best-effort terminal reset written directly to fd 1 for emergency
 * signal teardown when an interactive alternate-screen TUI was active.
 */
export function restoreTerminalSync(): void {
  if (!process.stdout.isTTY) return
  try {
    // Disable mouse modes (1000/1002/1003/1006), bracketed paste (2004),
    // Kitty keyboard protocol pop, show cursor (?25h), exit alt-screen (?1049l).
    fs.writeSync(
      1,
      "\x1b[?1000l\x1b[?1002l\x1b[?1003l\x1b[?1006l\x1b[?2004l\x1b[<u\x1b[?25h\x1b[?1049l"
    )
  } catch {
    // Never throw during emergency TTY restoration
  }
}

export class ShutdownCoordinator {
  private readonly finalizers: Array<{
    readonly id: number
    readonly name: string
    readonly fn: ShutdownFinalizer
  }> = []
  private nextId = 1
  private readonly timeoutMs: number
  private readonly onTimeout: (() => void) | undefined
  private inFlight: Promise<number> | undefined
  private completed = false

  constructor(options: ShutdownCoordinatorOptions = {}) {
    this.timeoutMs = Math.max(50, options.timeoutMs ?? 3_000)
    this.onTimeout = options.onTimeout
  }

  isShuttingDown(): boolean {
    return this.inFlight !== undefined || this.completed
  }

  register(name: string, fn: ShutdownFinalizer): () => void {
    const id = this.nextId++
    this.finalizers.push({ id, name, fn })
    return () => {
      const idx = this.finalizers.findIndex((entry) => entry.id === id)
      if (idx >= 0) {
        this.finalizers.splice(idx, 1)
      }
    }
  }

  shutdown(
    reason: {
      readonly signal?: ShutdownSignal | undefined
      readonly exitCode?: number | undefined
    } = {}
  ): Promise<number> {
    if (this.inFlight) return this.inFlight
    const exitCode =
      reason.exitCode ?? (reason.signal ? SIGNAL_EXIT_CODES[reason.signal] : 0)

    this.inFlight = (async (): Promise<number> => {
      const snapshot = [...this.finalizers].reverse()
      const runAll = async (): Promise<void> => {
        for (const entry of snapshot) {
          try {
            await entry.fn()
          } catch {
            // Isolate individual finalizer failures so remaining cleanups still run
          }
        }
      }

      let timer: ReturnType<typeof setTimeout> | undefined
      let timedOut = false
      const timeoutPromise = new Promise<void>((resolve) => {
        timer = setTimeout(() => {
          timedOut = true
          try {
            this.onTimeout?.()
          } catch {
            // Ignore timeout hook errors
          }
          resolve()
        }, this.timeoutMs)
        timer.unref?.()
      })

      await Promise.race([runAll(), timeoutPromise])
      if (timer !== undefined) clearTimeout(timer)
      if (timedOut) {
        // Failsafe triggered before all finalizers settled; proceed with exit code.
      }
      this.completed = true
      return exitCode
    })()

    return this.inFlight
  }

  installSignalHandlers(
    signals: ReadonlyArray<ShutdownSignal>,
    onComplete?: (exitCode: number, signal: ShutdownSignal) => void
  ): () => void {
    const listeners: Array<readonly [ShutdownSignal, () => void]> = []
    for (const sig of signals) {
      const handler = (): void => {
        void this.shutdown({ signal: sig }).then((code) => {
          onComplete?.(code, sig)
        })
      }
      process.on(sig, handler)
      listeners.push([sig, handler])
    }
    return () => {
      for (const [sig, handler] of listeners) {
        process.off(sig, handler)
      }
    }
  }
}
