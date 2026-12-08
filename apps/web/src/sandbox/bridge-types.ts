/**
 * Shared TypeScript types and session worker state contracts for the
 * standalone Linux Sandbox Bridge (`src/sandbox/bridge-server.ts`).
 *
 * Pure erasable TypeScript types only (`node --experimental-strip-types` safe).
 */
import type { ChildProcessWithoutNullStreams } from "node:child_process"
import type http from "node:http"
import type { Fiber } from "effect"
import type { ProviderHarness } from "@openagentsinc/shared/provider-adapter-core.ts"
import type { SideEffectLedgerEntry } from "@openagentsinc/shared/turn-recovery.ts"
import type { SandboxDriverHandle } from "./provider-drivers.ts"
import type { SandboxProviderExecution, SandboxProviderKind } from "./providers.ts"

export interface ParsedPersistPayload {
  readonly event?: Record<string, unknown> | undefined
  readonly title?: string | undefined
  readonly immediate: boolean
  readonly isEnded?: boolean | undefined
  readonly isTodos?: boolean | undefined
}

export interface RepoSpec {
  readonly slug: string
  readonly ref: string
  readonly dir: string
}

export interface GitAuthPayload {
  readonly token: string
  readonly login: string
  readonly name: string
  readonly email: string
}

export interface InMemorySessionGitAuth {
  readonly sessionId: string
  readonly secret: string
  auth?: GitAuthPayload | undefined
}

export interface AuthProbeCache {
  readonly ok: boolean
  readonly source: string
  readonly label: string
  readonly checkedAt: number
}

export interface HistoryEntry {
  readonly seq: number
  readonly turnId: string
  readonly line: string
  readonly persistable: boolean
  persistedEventId: number | null
}

export interface PersistBatchItem {
  readonly seq: number
  readonly turnId: string
  readonly accountId: string
  readonly model: string
  readonly workspace: string
  readonly title?: string | undefined
  readonly event?: Record<string, unknown> | undefined
  readonly immediate?: boolean | undefined
  readonly historyEntries: Array<HistoryEntry>
}

export interface LiveSandboxWorker {
  readonly sessionId: string
  readonly cwd: string
  child: ChildProcessWithoutNullStreams | null
  readonly desktopSecret: string
  readonly desktopAuthFile: string
  readonly providerProxySecret: string
  readonly providerTokenSecret: string
  providerAccountId: string
  provider: SandboxProviderKind
  harness: ProviderHarness
  runtimeKey: string
  nativeDriver: SandboxDriverHandle | null
  providerExecution: SandboxProviderExecution | null
  lastRateLimited: boolean
  readonly clients: Set<http.ServerResponse>
  primaryClient: http.ServerResponse | null
  readonly pendingWrites: Array<string>
  readonly hydratedDirs: Set<string>
  activeRepos: ReadonlyArray<RepoSpec>
  configuredSetupCommand: string | undefined
  lastGitAuth: GitAuthPayload | undefined
  readonly history: Array<HistoryEntry>
  readonly pendingPersist: Array<PersistBatchItem>
  latestTodosLine: string | null
  streamSeq: number
  running: boolean
  gated: boolean
  userStopped: boolean
  shuttingDown: boolean
  accountId: string
  projectId: string
  currentTurnId: string
  model: string
  callbackUrl: string
  lastPersistedEventId: number
  convexDeltaSeq: number
  convexDeltaTurnId: string
  hasUncompactedConvexDeltas: boolean
  flushTimer: ReturnType<typeof setTimeout> | null
  flushTimerDelayMs: number
  flushing: boolean
  flushRetries: number
  checkpointTimer: Fiber.Fiber<void, never> | null
  checkpointing: boolean
  dirtySinceCheckpoint: boolean
  gitCheckpointQueue: Promise<void>
  baselineCaptured: boolean
  setupRan: boolean
  turnCount: number
  workerReady: boolean
  recalled: boolean
  lastPinned: string
  gitAuthSig: string
  manifestSignature: string
  lastPhaseKey: string
  lastActiveAt: number
  stderrTail: string
  sideEffectLedger: Array<SideEffectLedgerEntry>
  readonly toolReadOnlyCache: Map<string, boolean>
  sideEffectPersistSeq: number
  turnUsageCount: number
  turnPromptChars: number
  turnStreamedCharsSinceLastUsage: number
  turnCostMicros: number
}

export interface PassiveStreamClient {
  readonly res: http.ServerResponse
  readonly accountId: string
  readonly callbackUrl: string
  readonly detachTimers: () => void
}

export interface CgroupMemorySnapshot {
  readonly usedBytes: number
  readonly limitBytes: number
  readonly usedMb: number
  readonly limitMb: number
  readonly pct: number
}
