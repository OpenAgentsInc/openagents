/**
 * Process-lifetime graceful shutdown coordinator, terminal restoration,
 * pending teardown tracker, and Effect `ShutdownDeadline` for Psionic Code.
 *
 * `Teardown` and `ShutdownDeadline` are adapted from `anomalyco/opencode`
 * (`packages/util/src/teardown.ts` and `packages/cli/src/shutdown-deadline.ts`
 * @ `611984b651`), Copyright (c) Anomaly, licensed under the MIT License.
 */
import fs from "node:fs"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"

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

export interface PendingTeardownItem {
  readonly label: string
  readonly ms: number
}

const teardownEntries = new Set<{ readonly label: string; readonly since: number }>()

/**
 * Tracks active layer/process cleanup work so `ShutdownDeadline` can report
 * exactly which finalizer kept the process alive if teardown hangs.
 */
export const Teardown = {
  track(label: string, now = Date.now()): () => void {
    const entry = { label, since: now }
    teardownEntries.add(entry)
    return () => {
      teardownEntries.delete(entry)
    }
  },
  pending(now = Date.now()): Array<PendingTeardownItem> {
    return Array.from(teardownEntries, (entry) => ({
      label: entry.label,
      ms: Math.max(0, now - entry.since)
    }))
  },
  clear(): void {
    teardownEntries.clear()
  }
} as const

export interface ShutdownDeadlineOptions {
  readonly deadline?: Duration.Input | undefined
  readonly logFlush?: Duration.Input | undefined
  readonly hasTty?: boolean | undefined
  readonly writeStderr?: ((text: string) => void) | undefined
  readonly exit?: ((code: number) => void) | undefined
  readonly restoreTerminal?: (() => void) | undefined
  readonly forwardSigterm?: (() => void) | undefined
}

/** Default bound after SIGTERM/SIGINT before reporting stuck finalizers and exiting. */
export const SHUTDOWN_DEADLINE = Duration.seconds(10)
const SHUTDOWN_LOG_FLUSH = Duration.millis(250)

export function formatShutdownDeadlineReport(
  reason: string,
  pending: ReadonlyArray<PendingTeardownItem>
): string {
  const lines = pending.map((item) => `  ${(item.ms / 1000).toFixed(1)}s  ${item.label}`)
  return [
    `${reason}; exiting. Still pending:`,
    ...(lines.length > 0
      ? lines
      : ["  nothing tracked; the stuck finalizer is outside any tracked layer"]),
    ""
  ].join("\n")
}

/**
 * Bounds signal-initiated Effect teardown, preserves synchronous terminal restoration
 * (`restoreTerminalSync`), exits immediately on a second signal during shutdown, and
 * forwards `SIGHUP` -> `SIGTERM` strictly when attached to a TTY so `nohup` background
 * daemons are never killed.
 */
export const ShutdownDeadline = {
  DEADLINE: SHUTDOWN_DEADLINE,
  LOG_FLUSH: SHUTDOWN_LOG_FLUSH,
  report: formatShutdownDeadlineReport,
  install: Effect.fnUntraced(function* (options: ShutdownDeadlineOptions = {}) {
    const deadline = Duration.fromInputUnsafe(options.deadline ?? SHUTDOWN_DEADLINE)
    const logFlush = Duration.fromInputUnsafe(options.logFlush ?? SHUTDOWN_LOG_FLUSH)
    const writeStderr = options.writeStderr ?? ((text: string) => process.stderr.write(text))
    const exit = options.exit ?? ((code: number) => process.exit(code))
    const restore = options.restoreTerminal ?? (() => restoreTerminalSync())
    const forwardSigterm = options.forwardSigterm ?? (() => process.kill(process.pid, "SIGTERM"))
    const hangup = options.hasTty ?? Boolean(process.stdin.isTTY || process.stdout.isTTY)

    const fork = Effect.runForkWith(yield* Effect.context<never>())
    let started = false

    const expire = (signal: NodeJS.Signals) =>
      Effect.gen(function* () {
        yield* Effect.logDebug("shutdown started", { signal })
        yield* Effect.sleep(deadline)
        const pending = Teardown.pending()
        restore()
        writeStderr(
          formatShutdownDeadlineReport(
            `shutdown did not finish within ${Duration.format(deadline)}`,
            pending
          )
        )
        yield* Effect.logError("shutdown deadline exceeded", {
          deadline: Duration.format(deadline),
          pending: pending.map((item) => `${item.label} for ${item.ms}ms`)
        })
        yield* Effect.sleep(logFlush)
        yield* Effect.sync(() => exit(1))
      })

    const onSignal = (signal: NodeJS.Signals): void => {
      if (started) {
        restore()
        writeStderr(
          formatShutdownDeadlineReport(`received ${signal} again during shutdown`, Teardown.pending())
        )
        exit(1)
        return
      }
      started = true
      fork(expire(signal))
    }

    const onSigterm = (): void => onSignal("SIGTERM")
    const onSigint = (): void => onSignal("SIGINT")
    const onHangup = (): void => {
      forwardSigterm()
    }

    const off = (): void => {
      process.off("SIGTERM", onSigterm)
      process.off("SIGINT", onSigint)
      if (hangup) process.off("SIGHUP", onHangup)
    }

    yield* Effect.acquireRelease(
      Effect.sync(() => {
        process.on("SIGTERM", onSigterm)
        process.on("SIGINT", onSigint)
        if (hangup) process.on("SIGHUP", onHangup)
      }),
      () =>
        Effect.sync(() => {
          if (!started) off()
        })
    )

    return { off }
  })
} as const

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
  "\x1b]111\x07" +
  "\x1b]111;\x07" +
  "\x1b[?25h" +
  "\x1b[?1049l"

export const TERMINAL_BACKGROUND_RESET_SEQUENCE = "\x1b]111\x07\x1b]111;\x07"

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/

export interface TerminalFullBleedOptions {
  readonly isTTY?: boolean | undefined
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  readonly writeSyncImpl?: ((sequence: string) => void) | undefined
}

/**
 * Sets the terminal emulator's dynamic default background color via XTerm OSC 11
 * (`\x1b]11;#rrggbb\x07`) directly on fd 1 so window padding (e.g. Omarchy's 14px
 * `foot` / `ghostty` / `alacritty` / `kitty` padding) and `split-footer` scrollback
 * cells match `theme.surface.ground` full-bleed edge-to-edge.
 *
 * Passing `"transparent"` or `undefined` (`--theme none`) resets to the user's
 * native terminal background via OSC 111.
 */
export function applyTerminalFullBleedBackground(
  groundColor: string | undefined,
  options: TerminalFullBleedOptions = {}
): void {
  const isTTY = options.isTTY ?? Boolean(process.stdout.isTTY)
  if (!isTTY) return
  const env = options.env ?? process.env
  if (env["PSIONIC_NO_OSC11"] === "1") return
  const term = (env["TERM"] ?? "").trim().toLowerCase()
  if (!term || term === "dumb") return
  const trimmed = groundColor?.trim() ?? ""
  const seq = HEX_COLOR_RE.test(trimmed)
    ? `\x1b]11;${trimmed.toLowerCase()}\x07`
    : TERMINAL_BACKGROUND_RESET_SEQUENCE
  try {
    if (options.writeSyncImpl) {
      options.writeSyncImpl(seq)
    } else {
      fs.writeSync(1, seq)
    }
  } catch {
    // Best-effort OSC 11 write; never fail TUI boot if fd 1 rejects writes.
  }
}

export function restoreTerminalDefaultBackgroundSync(
  options: TerminalFullBleedOptions = {}
): void {
  applyTerminalFullBleedBackground(undefined, options)
}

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
  readonly readSyncImpl?: (
    fd: number,
    buffer: Buffer,
    offset: number,
    length: number,
    position: number | null
  ) => number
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

  const oNonBlock = typeof fs.constants.O_NONBLOCK === "number" ? fs.constants.O_NONBLOCK : 0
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
    const exitCode = reason.exitCode ?? (reason.signal ? SIGNAL_EXIT_CODES[reason.signal] : 0)

    this.inFlight = (async (): Promise<number> => {
      const snapshot = [...this.finalizers].reverse()
      const settleTrackers: Array<() => void> = []
      const runAll = async (): Promise<void> => {
        for (const entry of snapshot) {
          const done = Teardown.track(entry.name)
          settleTrackers.push(done)
          try {
            await entry.fn()
          } catch {
            // Isolate individual finalizer failures so remaining cleanups still run
          } finally {
            done()
          }
        }
      }

      let timer: ReturnType<typeof setTimeout> | undefined
      const timeoutPromise = new Promise<void>((resolve) => {
        timer = setTimeout(() => {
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
      for (const settle of settleTrackers) settle()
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
