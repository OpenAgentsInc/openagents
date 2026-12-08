import { Data } from "effect"
export const PROVIDER_STARTUP_PHASES = [
  "launching",
  "initializing",
  "authenticating",
  "attaching_mcp",
  "loading_weights"
] as const

export type ProviderStartupPhase = (typeof PROVIDER_STARTUP_PHASES)[number]

export type ValidProtocolSignalKind =
  | "process_spawn"
  | "acp_initialize"
  | "auth_handshake"
  | "mcp_attach"
  | "psionic_load_weights"
  | "protocol_notification"
  | "protocol_request"

export interface ProtocolPhaseSignal {
  readonly kind: string
  readonly method?: string | undefined
  readonly synthetic?: boolean | undefined
}

export type StartupClearEventKind =
  | "output_delta"
  | "thinking_delta"
  | "tool_call"
  | "turn_open"
  | "stop"
  | "turn_completed"
  | "error"
  | "process_exit"

export interface ProviderStartupSnapshot {
  readonly startupPhase: ProviderStartupPhase | null
  readonly startupPhaseThreadId: string | null
  readonly seq: number
  readonly lastSignalMethod?: string | undefined
}

const DEFAULT_THREAD_KEY = "__default__"

const VALID_SIGNAL_KINDS: ReadonlySet<string> = new Set<ValidProtocolSignalKind>([
  "process_spawn",
  "acp_initialize",
  "auth_handshake",
  "mcp_attach",
  "psionic_load_weights",
  "protocol_notification",
  "protocol_request"
])

const PHASE_ORDER: Readonly<Record<ProviderStartupPhase, number>> = {
  launching: 0,
  initializing: 1,
  authenticating: 2,
  attaching_mcp: 3,
  loading_weights: 4
}

interface ThreadPhaseEntry {
  phase: ProviderStartupPhase | null
  turnActive: boolean
  seq: number
  lastSignalMethod?: string | undefined
}

export class SyntheticStartupPhaseError extends Data.TaggedError("SyntheticStartupPhaseError")<{
  readonly message: string
}> {
  constructor(message: string) {
    super({ message })
  }
}

/**
 * Deterministic, strictly protocol-signal-driven `startupPhase` tracker
 * (`docs/internals/03_providers.md`, #41928, #42626).
 *
 * Invariants:
 * 1. Startup phases come ONLY from real protocol signals — timer-synthesized
 *    phases (`kind === "timer"`, `synthetic === true`) are rejected with `SyntheticStartupPhaseError`.
 * 2. Shared runtimes scope phases by `threadId` (`startupPhaseThreadId`) so one
 *    thread's startup never leaks onto sibling threads.
 * 3. Clears immediately (`null`) on first output delta, thinking delta, tool call,
 *    turn open, stop, error, or process exit — and an open/stopping turn never
 *    re-enters a startup phase until settled.
 */
export class ProviderStartupPhaseTracker {
  private readonly threads = new Map<string, ThreadPhaseEntry>()
  private seqCounter = 0
  private latestActiveThreadKey: string | null = null

  private normalizeThreadKey(threadId?: string | null | undefined): string {
    const clean = (threadId ?? "").trim()
    return clean.length > 0 ? clean : DEFAULT_THREAD_KEY
  }

  private toPublicThreadId(key: string): string | null {
    return key === DEFAULT_THREAD_KEY ? null : key
  }

  transition(input: {
    readonly phase: ProviderStartupPhase
    readonly signal: ProtocolPhaseSignal
    readonly threadId?: string | null | undefined
    readonly allowRegression?: boolean | undefined
  }): ProviderStartupSnapshot {
    if (
      input.signal.synthetic === true ||
      input.signal.kind === "timer" ||
      input.signal.kind === "timeout" ||
      input.signal.kind === "interval" ||
      !VALID_SIGNAL_KINDS.has(input.signal.kind)
    ) {
      throw new SyntheticStartupPhaseError(
        `Startup phase "${input.phase}" rejected: startup phases must originate from real protocol signals, never synthetic timers (got kind="${input.signal.kind}").`
      )
    }

    if (!(input.phase in PHASE_ORDER)) {
      throw new Error(`Unknown provider startup phase: ${String(input.phase)}`)
    }

    const key = this.normalizeThreadKey(input.threadId)
    const existing = this.threads.get(key)

    // `03_providers.md`: an open/active turn (even while stopping) must never read as starting.
    if (existing?.turnActive) {
      return this.getSnapshot(input.threadId)
    }

    // Enforce monotonic forward progression within a single startup sequence unless explicitly reset
    if (
      existing?.phase !== null &&
      existing?.phase !== undefined &&
      !input.allowRegression &&
      PHASE_ORDER[input.phase] < PHASE_ORDER[existing.phase]
    ) {
      return this.getSnapshot(input.threadId)
    }

    this.seqCounter += 1
    const entry: ThreadPhaseEntry = {
      phase: input.phase,
      turnActive: false,
      seq: this.seqCounter,
      ...(input.signal.method ? { lastSignalMethod: input.signal.method } : {})
    }
    this.threads.set(key, entry)
    this.latestActiveThreadKey = key
    return this.getSnapshot(input.threadId)
  }

  onActivity(event: {
    readonly kind: StartupClearEventKind
    readonly threadId?: string | null | undefined
  }): ProviderStartupSnapshot {
    this.seqCounter += 1

    if (event.kind === "process_exit") {
      for (const entry of this.threads.values()) {
        entry.phase = null
        entry.turnActive = false
        entry.seq = this.seqCounter
      }
      this.latestActiveThreadKey = null
      return this.getSnapshot(event.threadId)
    }

    const key = this.normalizeThreadKey(event.threadId)
    const existing = this.threads.get(key)
    const turnRemainsActive =
      event.kind === "turn_open" ||
      event.kind === "output_delta" ||
      event.kind === "thinking_delta" ||
      event.kind === "tool_call"

    const nextEntry: ThreadPhaseEntry = {
      phase: null,
      turnActive: turnRemainsActive,
      seq: this.seqCounter,
      ...(existing?.lastSignalMethod ? { lastSignalMethod: existing.lastSignalMethod } : {})
    }
    this.threads.set(key, nextEntry)

    if (this.latestActiveThreadKey === key) {
      this.latestActiveThreadKey = this.findLatestPhaseThreadKey()
    }
    return this.getSnapshot(event.threadId)
  }

  private findLatestPhaseThreadKey(): string | null {
    let bestKey: string | null = null
    let bestSeq = -1
    for (const [k, v] of this.threads.entries()) {
      if (v.phase !== null && v.seq > bestSeq) {
        bestKey = k
        bestSeq = v.seq
      }
    }
    return bestKey
  }

  getPhase(threadId?: string | null | undefined): ProviderStartupPhase | null {
    return this.getSnapshot(threadId).startupPhase
  }

  getSnapshot(threadId?: string | null | undefined): ProviderStartupSnapshot {
    if (threadId !== undefined && threadId !== null && threadId.trim().length > 0) {
      const key = this.normalizeThreadKey(threadId)
      const entry = this.threads.get(key)
      if (!entry || entry.phase === null) {
        return {
          startupPhase: null,
          startupPhaseThreadId: null,
          seq: entry?.seq ?? this.seqCounter
        }
      }
      return {
        startupPhase: entry.phase,
        startupPhaseThreadId: this.toPublicThreadId(key),
        seq: entry.seq,
        ...(entry.lastSignalMethod ? { lastSignalMethod: entry.lastSignalMethod } : {})
      }
    }

    const activeKey = this.latestActiveThreadKey ?? this.findLatestPhaseThreadKey()
    if (!activeKey) {
      return {
        startupPhase: null,
        startupPhaseThreadId: null,
        seq: this.seqCounter
      }
    }
    const entry = this.threads.get(activeKey)
    if (!entry || entry.phase === null) {
      return {
        startupPhase: null,
        startupPhaseThreadId: null,
        seq: this.seqCounter
      }
    }
    return {
      startupPhase: entry.phase,
      startupPhaseThreadId: this.toPublicThreadId(activeKey),
      seq: entry.seq,
      ...(entry.lastSignalMethod ? { lastSignalMethod: entry.lastSignalMethod } : {})
    }
  }
}
