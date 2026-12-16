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
 * Complete synchronous terminal reset sequence for emergency or clean exit:
 * - Disable mouse tracking (1000 / 1002 / 1003 / 1006)
 * - Disable terminal focus events (?1004l)
 * - Disable bracketed paste (?2004l)
 * - Pop Kitty keyboard protocol (<u)
 * - Reset xterm modifyOtherKeys (>4;0m)
 * - Clear OSC 9;4 tab progress, OSC 0 window title, and OSC 111 background
 * - Show cursor (?25h) and exit alternate screen (?1049l)
 */
export const TERMINAL_RESTORE_SEQUENCE =
  "\x1b[?1000l" +
  "\x1b[?1002l" +
  "\x1b[?1003l" +
  "\x1b[?1006l" +
  "\x1b[?1004l" +
  "\x1b[?2004l" +
  "\x1b[<u" +
  "\x1b[>4;0m" +
  "\x1b]9;4;0;\x07" +
  "\x1b]0;\x07" +
  "\x1b]111;\x07" +
  "\x1b[?25h" +
  "\x1b[?1049l"

export const DEFAULT_TTY_DRAIN_MAX_CHUNKS = 64
export const DEFAULT_TTY_DRAIN_CHUNK_BYTES = 1024

export interface DrainTtyInputOptions {
  /** Device path to drain (defaults to `"/dev/tty"`). */
  readonly ttyPath?: string | undefined
  /** Maximum non-blocking read iterations (default: 64). */
  readonly maxChunks?: number | undefined
  /** Buffer size per read iteration in bytes (default: 1024). */
  readonly chunkBytes?: number | undefined
  /** Injectable `fs.openSync` for deterministic unit testing. */
  readonly openSyncImpl?: ((path: string, flags: number) => number) | undefined
  /** Injectable `fs.readSync` for deterministic unit testing. */
  readonly readSyncImpl?: ((fd: number, buffer: Buffer, offset: number, length: number, position: number | null) => number) | undefined
  /** Injectable `fs.closeSync` for deterministic unit testing. */
  readonly closeSyncImpl?: ((fd: number) => void) | undefined
}

/**
 * Best-effort non-blocking `/dev/tty` input drain executed on TUI exit so any
 * in-flight mouse, focus, or terminal capability responses never leak onto the
 * parent shell prompt. Bounded to `maxChunks * chunkBytes` (default 64 × 1 KiB).
 */
export function drainTtyInputSync(options: DrainTtyInputOptions = {}): number {
  const openSync = options.openSyncImpl ?? ((p: string, flags: number) => fs.openSync(p, flags))
  const readSync =
    options.readSyncImpl ??
    ((fd: number, buf: Buffer, off: number, len: number, pos: number | null) =>
      fs.readSync(fd, buf, off, len, pos))
  const closeSync = options.closeSyncImpl ?? ((fd: number) => fs.closeSync(fd))

  const oNonBlock =
    typeof fs.constants.O_NONBLOCK === "number" ? fs.constants.O_NONBLOCK : 0
  // Without O_NONBLOCK on platforms lacking it (e.g. Windows without mock), skip to avoid blocking.
  if (oNonBlock === 0 && !options.openSyncImpl) {
    return 0
  }

  const ttyPath = options.ttyPath ?? "/dev/tty"
  const maxChunks = Math.max(1, Math.floor(options.maxChunks ?? DEFAULT_TTY_DRAIN_MAX_CHUNKS))
  const chunkBytes = Math.max(64, Math.floor(options.chunkBytes ?? DEFAULT_TTY_DRAIN_CHUNK_BYTES))

  let fd: number | undefined
  let drainedBytes = 0
  try {
    fd = openSync(ttyPath, fs.constants.O_RDONLY | oNonBlock)
    const scratch = Buffer.allocUnsafe(chunkBytes)
    for (let i = 0; i < maxChunks; i += 1) {
      let bytesRead = 0
      try {
        bytesRead = readSync(fd, scratch, 0, chunkBytes, null)
      } catch {
        // EAGAIN / EWOULDBLOCK / EIO — input queue is drained.
        break
      }
      if (bytesRead <= 0) {
        break
      }
      drainedBytes += bytesRead
    }
  } catch {
    // No controlling TTY available or unreadable — ignore silently.
  } finally {
    if (fd !== undefined) {
      try {
        closeSync(fd)
      } catch {
        // Ignore close errors during teardown.
      }
    }
  }
  return drainedBytes
}

export interface RestoreTerminalSyncOptions {
  /** Override TTY check (defaults to `Boolean(process.stdout.isTTY)`). */
  readonly isTTY?: boolean | undefined
  /** Injectable synchronous writer (defaults to `fs.writeSync(1, seq)`). */
  readonly writeSyncImpl?: ((sequence: string) => void) | undefined
  /** Whether to drain `/dev/tty` after restoring modes (default: `true`). */
  readonly drainTty?: boolean | undefined
  /** Optional options passed to `drainTtyInputSync`. */
  readonly drainOptions?: DrainTtyInputOptions | undefined
}

/**
 * Synchronous best-effort terminal reset written directly to fd 1 for emergency
 * or clean signal teardown when an interactive alternate-screen TUI was active,
 * followed by a bounded non-blocking `/dev/tty` drain.
 */
export function restoreTerminalSync(options: RestoreTerminalSyncOptions = {}): void {
  const isTTY = options.isTTY ?? Boolean(process.stdout.isTTY)
  if (!isTTY) return
  try {
    if (options.writeSyncImpl) {
      options.writeSyncImpl(TERMINAL_RESTORE_SEQUENCE)
    } else {
      fs.writeSync(1, TERMINAL_RESTORE_SEQUENCE)
    }
  } catch {
    // Never throw during emergency TTY restoration
  }
  if (options.drainTty !== false) {
    drainTtyInputSync(options.drainOptions)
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
