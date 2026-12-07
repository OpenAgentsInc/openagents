// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception — Wave T3-N4 SessionCheckpointLane & #authority restore coordination #14419)
import fs from "node:fs"
import path from "node:path"
import {
  checkGitBusyState,
  deleteGitCheckpoint,
  GIT_CHECKPOINT_REF_PREFIX,
  restoreGitCheckpoint,
  sanitizeCheckpointId,
  saveGitCheckpoint,
  type RestoreGitCheckpointOptions,
  type RestoreGitCheckpointResult,
  type SaveGitCheckpointOptions,
  type SaveGitCheckpointResult
} from "./gitCheckpointer.ts"
import { rewindSymbolicLedgerToSeq, type QSymbolicStateLedger } from "../q/symbolicLedger.ts"

export const DEFAULT_CHECKPOINT_BARRIER_TIMEOUT_MS = 15_000

// Exact parity with `runtime/agent/checkpoint-policy.coax` (`#authority`, 0 surviving mutants)
export const CP_RESTORE_ALLOW = 0 as const
export const CP_RESTORE_DENY_ACTIVE_TURN = 1 as const
export const CP_RESTORE_DENY_SHARED_CHECKOUT = 2 as const
export const CP_RESTORE_DENY_GIT_BUSY = 3 as const
export const CP_RESTORE_DENY_PROVIDER_NO_ROLLBACK = 4 as const
export const CP_RESTORE_DENY_SESSION_MISMATCH = 5 as const

export type CpRestoreVerdict =
  | typeof CP_RESTORE_ALLOW
  | typeof CP_RESTORE_DENY_ACTIVE_TURN
  | typeof CP_RESTORE_DENY_SHARED_CHECKOUT
  | typeof CP_RESTORE_DENY_GIT_BUSY
  | typeof CP_RESTORE_DENY_PROVIDER_NO_ROLLBACK
  | typeof CP_RESTORE_DENY_SESSION_MISMATCH

export const SHARED_WORKSPACE_RESTORE_MESSAGE =
  "File restore requires an isolated worktree. Another active session or delegate shares this checkout; rewind the conversation without restoring files or stop the peer session first."

/**
 * TypeScript mirror of `#authority` `cp_auth_can_restore` in `runtime/agent/checkpoint-policy.coax`.
 * Fails closed BEFORE any filesystem write or state retirement.
 */
export const cpAuthCanRestore = (
  activeTurnRunning: boolean,
  sharedCheckoutPeerCount: number,
  gitBusyCode: number,
  providerSupportsRollback: boolean,
  checkpointBelongsToSession: boolean
): CpRestoreVerdict => {
  if (activeTurnRunning) {
    return CP_RESTORE_DENY_ACTIVE_TURN
  }
  if (sharedCheckoutPeerCount !== 0) {
    return CP_RESTORE_DENY_SHARED_CHECKOUT
  }
  if (gitBusyCode !== 0) {
    return CP_RESTORE_DENY_GIT_BUSY
  }
  if (!providerSupportsRollback) {
    return CP_RESTORE_DENY_PROVIDER_NO_ROLLBACK
  }
  if (!checkpointBelongsToSession) {
    return CP_RESTORE_DENY_SESSION_MISMATCH
  }
  return CP_RESTORE_ALLOW
}

const canonicalizePathBestEffort = (target: string): string => {
  try {
    return fs.realpathSync(target)
  } catch {
    return path.resolve(target)
  }
}

const pathContainsOrEquals = (parentPath: string, childPath: string): boolean => {
  const rel = path.relative(parentPath, childPath)
  return rel === "" || (!path.isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${path.sep}`))
}

export const pathsShareCheckout = (a: string, b: string): boolean => {
  const ca = canonicalizePathBestEffort(a)
  const cb = canonicalizePathBestEffort(b)
  return pathContainsOrEquals(ca, cb) || pathContainsOrEquals(cb, ca)
}

export type TurnCheckpointCaptureStatus = "pending" | "captured" | "failed" | "timed_out"

export interface TurnEndCheckpointRecord {
  readonly turnId: string
  readonly seq: number
  readonly stopped: boolean
  readonly turnStatus: "completed" | "stopped"
  readonly turnSettledAtMs: number
  readonly checkpointId: string
  readonly refName: string
  checkpointStatus: TurnCheckpointCaptureStatus
  commitSha?: string | undefined
  treeSha?: string | undefined
  capturedAtMs?: number | undefined
  error?: string | undefined
}

export interface EnqueueTurnEndCheckpointInput {
  readonly turnId: string
  readonly seq: number
  readonly cwd: string
  readonly stopped?: boolean | undefined
  readonly message?: string | undefined
}

export interface EnqueueTurnEndCheckpointHandle {
  readonly turnId: string
  readonly seq: number
  readonly checkpointId: string
  readonly refName: string
  readonly turnSettledImmediately: true
  readonly record: Readonly<TurnEndCheckpointRecord>
  readonly capturePromise: Promise<Readonly<TurnEndCheckpointRecord>>
}

export interface AwaitPendingCheckpointsResult {
  readonly settled: boolean
  readonly pendingBefore: number
  readonly timedOutCount: number
  readonly failedCount: number
}

export interface TrackedSubagentTask {
  readonly id: string
  readonly spawnedAtSeq: number
  readonly subgoalId?: string | undefined
  status: "running" | "completed" | "stopped" | "retired"
  readonly stop?: (() => Promise<void> | void) | undefined
}

export interface TrackedSessionInteraction {
  readonly id: string
  readonly createdAtSeq: number
  status: "open" | "resolved" | "withdrawn"
  readonly withdraw?: ((reason: { readonly outcome: "withdrawn" }) => Promise<void> | void) | undefined
}

export interface PeerCheckoutRegistration {
  readonly peerId: string
  readonly cwd: string
  readonly active?: boolean | undefined
}

export interface SessionCheckpointLaneOptions {
  readonly sessionId: string
  readonly defaultBarrierTimeoutMs?: number | undefined
  readonly providerSupportsRollback?: boolean | undefined
  readonly getSharedCheckoutPeerCount?:
    | ((context: { readonly cwd: string; readonly workTreeRoot?: string | undefined }) => Promise<number> | number)
    | undefined
  readonly saveCheckpointImpl?:
    | ((opts: SaveGitCheckpointOptions) => Promise<SaveGitCheckpointResult>)
    | undefined
  readonly restoreCheckpointImpl?:
    | ((opts: RestoreGitCheckpointOptions) => Promise<RestoreGitCheckpointResult>)
    | undefined
}

export interface RewindEditFromHereInput {
  readonly targetSeq: number
  readonly cwd: string
  readonly checkpointId?: string | undefined
  readonly ledger?: QSymbolicStateLedger | undefined
  readonly activeTurnRunning?: boolean | undefined
  readonly sharedCheckoutPeerCount?: number | undefined
  readonly providerSupportsRollback?: boolean | undefined
  readonly barrierTimeoutMs?: number | undefined
}

export interface RewindEditFromHereResult {
  readonly ok: boolean
  readonly verdict: CpRestoreVerdict
  readonly targetSeq: number
  readonly checkpointId: string
  readonly commitSha?: string | undefined
  readonly restoredFiles?: number | undefined
  readonly removedExtraFiles?: number | undefined
  readonly retiredSubagentIds: ReadonlyArray<string>
  readonly withdrawnInteractionIds: ReadonlyArray<string>
  readonly rewoundLedger?: QSymbolicStateLedger | undefined
  readonly error?: string | undefined
}

interface PendingLaneCapture {
  readonly id: number
  readonly record: TurnEndCheckpointRecord
  readonly done: Promise<void>
  settled: boolean
}

const describeRestoreDenial = (verdict: CpRestoreVerdict, busyReason?: string): string => {
  switch (verdict) {
    case CP_RESTORE_DENY_ACTIVE_TURN:
      return "Cannot restore checkpoint while a turn is actively mutating the workspace."
    case CP_RESTORE_DENY_SHARED_CHECKOUT:
      return SHARED_WORKSPACE_RESTORE_MESSAGE
    case CP_RESTORE_DENY_GIT_BUSY:
      return busyReason ?? "Repository has an in-progress git operation or unmerged index."
    case CP_RESTORE_DENY_PROVIDER_NO_ROLLBACK:
      return "Current provider session does not support conversation rollback; rejected before touching files."
    case CP_RESTORE_DENY_SESSION_MISMATCH:
      return "Target checkpoint does not belong to this session."
    case CP_RESTORE_ALLOW:
      return ""
  }
}

export class SessionCheckpointLane {
  readonly sessionId: string
  readonly cleanSessionId: string
  private readonly defaultBarrierTimeoutMs: number
  private readonly defaultProviderSupportsRollback: boolean
  private readonly getSharedCheckoutPeerCountHook: SessionCheckpointLaneOptions["getSharedCheckoutPeerCount"]
  private readonly saveCheckpointFn: (opts: SaveGitCheckpointOptions) => Promise<SaveGitCheckpointResult>
  private readonly restoreCheckpointFn: (opts: RestoreGitCheckpointOptions) => Promise<RestoreGitCheckpointResult>

  private activeTurnId: string | null = null
  private laneTail: Promise<void> = Promise.resolve()
  private nextCaptureTicket = 1
  private readonly inFlightCaptures = new Map<number, PendingLaneCapture>()
  private readonly recordsBySeq = new Map<number, TurnEndCheckpointRecord>()
  private readonly subagents = new Map<string, TrackedSubagentTask>()
  private readonly interactions = new Map<string, TrackedSessionInteraction>()
  private readonly peerCheckouts = new Map<string, PeerCheckoutRegistration>()

  constructor(opts: SessionCheckpointLaneOptions) {
    this.sessionId = opts.sessionId
    this.cleanSessionId = sanitizeCheckpointId(opts.sessionId)
    this.defaultBarrierTimeoutMs = opts.defaultBarrierTimeoutMs ?? DEFAULT_CHECKPOINT_BARRIER_TIMEOUT_MS
    this.defaultProviderSupportsRollback = opts.providerSupportsRollback ?? true
    this.getSharedCheckoutPeerCountHook = opts.getSharedCheckoutPeerCount
    this.saveCheckpointFn = opts.saveCheckpointImpl ?? saveGitCheckpoint
    this.restoreCheckpointFn = opts.restoreCheckpointImpl ?? restoreGitCheckpoint
  }

  checkpointIdForSeq(seq: number): string {
    if (!Number.isInteger(seq) || seq < 0) {
      throw new Error(`Invalid checkpoint sequence number: ${String(seq)}`)
    }
    return sanitizeCheckpointId(`${this.cleanSessionId}-seq-${seq}`)
  }

  checkpointBelongsToSession(checkpointId: string): boolean {
    try {
      const clean = sanitizeCheckpointId(checkpointId)
      return clean.startsWith(`${this.cleanSessionId}-seq-`)
    } catch {
      return false
    }
  }

  markTurnStarted(turnId: string): void {
    this.activeTurnId = turnId
  }

  markTurnSettled(turnId?: string): void {
    if (turnId === undefined || this.activeTurnId === turnId) {
      this.activeTurnId = null
    }
  }

  isTurnActivelyMutating(): boolean {
    return this.activeTurnId !== null
  }

  getCheckpointRecord(seq: number): Readonly<TurnEndCheckpointRecord> | undefined {
    return this.recordsBySeq.get(seq)
  }

  listCheckpointRecords(): ReadonlyArray<Readonly<TurnEndCheckpointRecord>> {
    return [...this.recordsBySeq.values()].sort((a, b) => a.seq - b.seq)
  }

  registerSubagentTask(task: {
    readonly id: string
    readonly spawnedAtSeq: number
    readonly subgoalId?: string | undefined
    readonly status?: "running" | "completed" | "stopped" | "retired" | undefined
    readonly stop?: (() => Promise<void> | void) | undefined
  }): void {
    this.subagents.set(task.id, {
      id: task.id,
      spawnedAtSeq: task.spawnedAtSeq,
      subgoalId: task.subgoalId,
      status: task.status ?? "running",
      stop: task.stop
    })
  }

  getSubagentTask(id: string): Readonly<TrackedSubagentTask> | undefined {
    return this.subagents.get(id)
  }

  registerInteraction(ixn: {
    readonly id: string
    readonly createdAtSeq: number
    readonly status?: "open" | "resolved" | "withdrawn" | undefined
    readonly withdraw?: ((reason: { readonly outcome: "withdrawn" }) => Promise<void> | void) | undefined
  }): void {
    this.interactions.set(ixn.id, {
      id: ixn.id,
      createdAtSeq: ixn.createdAtSeq,
      status: ixn.status ?? "open",
      withdraw: ixn.withdraw
    })
  }

  getInteraction(id: string): Readonly<TrackedSessionInteraction> | undefined {
    return this.interactions.get(id)
  }

  registerPeerCheckout(peer: PeerCheckoutRegistration): void {
    this.peerCheckouts.set(peer.peerId, {
      peerId: peer.peerId,
      cwd: peer.cwd,
      active: peer.active ?? true
    })
  }

  unregisterPeerCheckout(peerId: string): void {
    this.peerCheckouts.delete(peerId)
  }

  /**
   * Settles the provider turn immediately while enqueueing hidden-ref checkpoint capture
   * (`refs/openagents-checkpoints/<sessionId>-seq-<seq>`) asynchronously on the session's FIFO lane.
   * Captures stopped turns as well (`#49138`) so explicit user stops retain their own diff.
   */
  enqueueTurnEndCheckpoint(input: EnqueueTurnEndCheckpointInput): EnqueueTurnEndCheckpointHandle {
    const stopped = input.stopped === true
    const checkpointId = this.checkpointIdForSeq(input.seq)
    const refName = `${GIT_CHECKPOINT_REF_PREFIX}${checkpointId}`

    // Decouple provider turn settlement from git checkpoint capture (`01_architecture.md`):
    this.markTurnSettled(input.turnId)

    const record: TurnEndCheckpointRecord = {
      turnId: input.turnId,
      seq: input.seq,
      stopped,
      turnStatus: stopped ? "stopped" : "completed",
      turnSettledAtMs: Date.now(),
      checkpointId,
      refName,
      checkpointStatus: "pending"
    }
    this.recordsBySeq.set(input.seq, record)

    const ticket = this.nextCaptureTicket++
    const prevTail = this.laneTail

    let resolveCapture!: (rec: Readonly<TurnEndCheckpointRecord>) => void
    const capturePromise = new Promise<Readonly<TurnEndCheckpointRecord>>((resolve) => {
      resolveCapture = resolve
    })

    const isTimedOut = (): boolean => record.checkpointStatus === "timed_out"

    const runStep = async (): Promise<void> => {
      await prevTail.catch(() => undefined)
      // If a barrier timeout already retired this capture before or during execution, skip/abort cleanly.
      if (isTimedOut()) {
        resolveCapture(record)
        return
      }
      try {
        const defaultMsg = stopped
          ? `OpenAgents stopped-turn checkpoint ${checkpointId}`
          : `OpenAgents turn-end checkpoint ${checkpointId}`
        const res = await this.saveCheckpointFn({
          cwd: input.cwd,
          checkpointId,
          message: input.message ?? defaultMsg
        })
        if (isTimedOut()) {
          resolveCapture(record)
          return
        }
        if (res.ok) {
          record.checkpointStatus = "captured"
          record.commitSha = res.commitSha
          record.treeSha = res.treeSha
          record.capturedAtMs = Date.now()
        } else {
          record.checkpointStatus = "failed"
          record.error = res.error ?? "Git checkpoint capture failed."
        }
      } catch (err) {
        if (!isTimedOut()) {
          record.checkpointStatus = "failed"
          record.error = err instanceof Error ? err.message : String(err)
        }
      } finally {
        const entry = this.inFlightCaptures.get(ticket)
        if (entry) {
          entry.settled = true
          this.inFlightCaptures.delete(ticket)
        }
        resolveCapture(record)
      }
    }

    const stepDone = runStep()
    this.laneTail = stepDone
    this.inFlightCaptures.set(ticket, {
      id: ticket,
      record,
      done: stepDone,
      settled: false
    })

    return {
      turnId: input.turnId,
      seq: input.seq,
      checkpointId,
      refName,
      turnSettledImmediately: true,
      record,
      capturePromise
    }
  }

  /**
   * Barrier for steers, queued follow-ups, and rewinds (`#48912`):
   * Waits for in-flight checkpoint captures on the FIFO lane up to `timeoutMs`.
   * If git checkpoint capture times out or fails, marks the stalled capture failed/timed_out,
   * detaches the wedged tail, and unblocks queued follow-ups instead of wedging the session.
   */
  async awaitPendingCheckpoints(
    timeoutMs: number = this.defaultBarrierTimeoutMs
  ): Promise<AwaitPendingCheckpointsResult> {
    const snapshot = [...this.inFlightCaptures.values()].filter((c) => !c.settled)
    if (snapshot.length === 0) {
      return {
        settled: true,
        pendingBefore: 0,
        timedOutCount: 0,
        failedCount: 0
      }
    }

    const boundedMs = Math.max(1, timeoutMs)
    let timer: ReturnType<typeof setTimeout> | undefined
    const allDone = Promise.all(snapshot.map((c) => c.done.catch(() => undefined))).then(
      () => "done" as const
    )
    const timeoutRace = new Promise<"timeout">((resolve) => {
      timer = setTimeout(() => resolve("timeout"), boundedMs)
    })

    const outcome = await Promise.race([allDone, timeoutRace])
    if (timer !== undefined) {
      clearTimeout(timer)
    }

    let timedOutCount = 0
    if (outcome === "timeout") {
      for (const item of snapshot) {
        if (!item.settled && item.record.checkpointStatus === "pending") {
          item.record.checkpointStatus = "timed_out"
          item.record.error = `Checkpoint capture timed out after ${boundedMs} ms`
          item.settled = true
          this.inFlightCaptures.delete(item.id)
          timedOutCount += 1
        }
      }
      // Detach laneTail from wedged I/O so subsequent turns and follow-ups never wedge!
      this.laneTail = Promise.resolve()
    }

    let failedCount = 0
    for (const item of snapshot) {
      if (item.record.checkpointStatus === "failed") {
        failedCount += 1
      }
    }

    return {
      settled: timedOutCount === 0 && failedCount === 0,
      pendingBefore: snapshot.length,
      timedOutCount,
      failedCount
    }
  }

  async runBehindCheckpointBarrier<T>(
    fn: () => Promise<T> | T,
    timeoutMs: number = this.defaultBarrierTimeoutMs
  ): Promise<T> {
    await this.awaitPendingCheckpoints(timeoutMs)
    return await fn()
  }

  private async countSharedCheckoutPeers(cwd: string, workTreeRoot?: string): Promise<number> {
    const target = workTreeRoot ?? cwd
    let count = 0
    for (const peer of this.peerCheckouts.values()) {
      if (peer.active === false) continue
      if (pathsShareCheckout(target, peer.cwd)) {
        count += 1
      }
    }
    if (this.getSharedCheckoutPeerCountHook) {
      const hookCount = await this.getSharedCheckoutPeerCountHook({ cwd, workTreeRoot })
      if (hookCount < 0) return hookCount
      count += hookCount
    }
    return count
  }

  /**
   * Coordinated `Edit from here` rewind (`#49964`, `#46957`):
   * 1. Waits on `awaitPendingCheckpoints` barrier.
   * 2. Evaluates `#authority` `cpAuthCanRestore` (`activeTurnRunning`, `sharedCheckoutPeerCount`,
   *    `checkGitBusyState`, `providerSupportsRollback`, `checkpointBelongsToSession`) BEFORE
   *    touching any file or retiring state.
   * 3. Stops & retires child subagents/tasks spawned after `targetSeq`.
   * 4. Withdraws open `Interaction`s (`ixn_`) created after `targetSeq` without cancelling parent session.
   * 5. Rewinds `QSymbolicStateLedger` via `rewindSymbolicLedgerToSeq`.
   * 6. Restores working-tree files via `restoreGitCheckpoint`.
   */
  async rewindEditFromHere(input: RewindEditFromHereInput): Promise<RewindEditFromHereResult> {
    await this.awaitPendingCheckpoints(input.barrierTimeoutMs ?? this.defaultBarrierTimeoutMs)

    const targetCheckpointId =
      input.checkpointId !== undefined
        ? input.checkpointId
        : this.checkpointIdForSeq(input.targetSeq)

    const activeTurnRunning = input.activeTurnRunning === true || this.isTurnActivelyMutating()
    const busy = await checkGitBusyState(input.cwd)
    const gitBusyCode = busy.busy ? (busy.code === 0 ? 1 : busy.code) : 0
    const peerCount =
      input.sharedCheckoutPeerCount !== undefined
        ? input.sharedCheckoutPeerCount
        : await this.countSharedCheckoutPeers(input.cwd, busy.workTreeRoot)
    const providerSupportsRollback =
      input.providerSupportsRollback ?? this.defaultProviderSupportsRollback
    const belongsToSession = this.checkpointBelongsToSession(targetCheckpointId)

    const verdict = cpAuthCanRestore(
      activeTurnRunning,
      peerCount,
      gitBusyCode,
      providerSupportsRollback,
      belongsToSession
    )
    if (verdict !== CP_RESTORE_ALLOW) {
      return {
        ok: false,
        verdict,
        targetSeq: input.targetSeq,
        checkpointId: targetCheckpointId,
        retiredSubagentIds: [],
        withdrawnInteractionIds: [],
        error: describeRestoreDenial(verdict, busy.reason)
      }
    }

    // Restore files first or after verifying checkpoint ref? Verify checkpoint exists first via restore
    // or verify record/ref so a missing checkpoint never retires state unnecessarily; here we retire
    // post-targetSeq subagents FIRST before restoring files so no running subagent races to write into
    // the working tree during `restoreGitCheckpoint` (`CheckpointRestoreSafety` / `#46957`)!
    const existingRec = this.recordsBySeq.get(input.targetSeq)
    if (
      existingRec !== undefined &&
      existingRec.checkpointId === targetCheckpointId &&
      existingRec.checkpointStatus !== "captured"
    ) {
      return {
        ok: false,
        verdict: CP_RESTORE_DENY_SESSION_MISMATCH,
        targetSeq: input.targetSeq,
        checkpointId: targetCheckpointId,
        retiredSubagentIds: [],
        withdrawnInteractionIds: [],
        error:
          existingRec.error ??
          `Checkpoint for seq ${input.targetSeq} is not available (${existingRec.checkpointStatus}).`
      }
    }

    // 1. Stop and retire all child subagents & background tasks spawned after `targetSeq` BEFORE file restore
    const retiredSubagentIds: Array<string> = []
    const retiredSubgoalIds = new Set<string>()
    for (const task of this.subagents.values()) {
      if (task.spawnedAtSeq > input.targetSeq && task.status !== "retired") {
        if (task.status === "running" && task.stop) {
          await task.stop()
        }
        task.status = "retired"
        retiredSubagentIds.push(task.id)
        if (task.subgoalId) {
          retiredSubgoalIds.add(task.subgoalId)
        }
      }
    }

    // 2. Withdraw open `Interaction`s created after `targetSeq`
    const withdrawnInteractionIds: Array<string> = []
    for (const ixn of this.interactions.values()) {
      if (ixn.createdAtSeq > input.targetSeq && ixn.status === "open") {
        if (ixn.withdraw) {
          await ixn.withdraw({ outcome: "withdrawn" })
        }
        ixn.status = "withdrawn"
        withdrawnInteractionIds.push(ixn.id)
      }
    }

    // 3. Rewind `QSymbolicStateLedger`
    const rewoundLedger =
      input.ledger !== undefined
        ? rewindSymbolicLedgerToSeq(input.ledger, input.targetSeq, retiredSubgoalIds)
        : undefined

    // 4. Restore the working tree via `restoreGitCheckpoint`
    const restoreRes = await this.restoreCheckpointFn({
      cwd: input.cwd,
      checkpointId: targetCheckpointId
    })
    if (!restoreRes.ok) {
      return {
        ok: false,
        verdict: CP_RESTORE_ALLOW,
        targetSeq: input.targetSeq,
        checkpointId: targetCheckpointId,
        retiredSubagentIds,
        withdrawnInteractionIds,
        rewoundLedger,
        error: restoreRes.error ?? "Failed to restore git checkpoint."
      }
    }

    // 5. Prune discarded checkpoint records (`seq > targetSeq`) best-effort
    for (const [seq, rec] of [...this.recordsBySeq.entries()]) {
      if (seq > input.targetSeq) {
        this.recordsBySeq.delete(seq)
        await deleteGitCheckpoint(input.cwd, rec.checkpointId).catch(() => false)
      }
    }

    return {
      ok: true,
      verdict: CP_RESTORE_ALLOW,
      targetSeq: input.targetSeq,
      checkpointId: targetCheckpointId,
      commitSha: restoreRes.commitSha,
      restoredFiles: restoreRes.restoredFiles,
      removedExtraFiles: restoreRes.removedExtraFiles,
      retiredSubagentIds,
      withdrawnInteractionIds,
      rewoundLedger
    }
  }
}
