/**
 * Authoritative `GoalStore` state machine and `GoalService` Effect v4 `Context.Service` tag (`PBD-04`).
 *
 * Pure store module — zero `SubagentService` or `TurnLoopService` imports so `TurnLoopService`
 * can observe `GoalService` without circular imports.
 */
import crypto from "node:crypto"
import os from "node:os"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import {
  captureGitDiffExcerpt,
  collectCommittedPathsBetweenHeads,
  computeGitWorktreeSnapshot,
  DEFAULT_MAX_UNCHANGED_GOAL_SNAPSHOTS,
  GoalVerificationGateCache,
  hasPendingAskUserQuestion,
  MAX_CONSECUTIVE_EMPTY_GOAL_TURNS,
  MAX_GAP_DETAIL_CHARS,
  MIN_CONSECUTIVE_BLOCKER_TURNS,
  normalizeHardBlockerReceipt,
  stripAnsiAndControlChars,
  type ComputeGitWorktreeSnapshotOptions,
  type EngineGoal,
  type GitWorktreeSnapshot,
  type GoalGateCommandOutput,
  type GoalGateEvaluationRecord,
  type GoalHistoryMessageLike,
  type GoalLifecycleStatus,
  type GoalRuntimeState,
  type GoalVerificationGap
} from "./goalSchemasAndSnapshot.ts"
import {
  buildGoalVerificationPrompt,
  deleteThreadGoalFile,
  formatGoalElapsedSeconds,
  formatTokensCompact,
  loadThreadGoal,
  saveThreadGoal
} from "./goalPromptsAndPersistence.ts"
import type { SessionEventBusShape } from "./SessionEventBus.ts"
import type { TaskState } from "./TaskRuntimeService.ts"

// Authoritative GoalStore & Effect v4 GoalService
// ---------------------------------------------------------------------------

export interface GoalTurnUsageDelta {
  readonly tokensDelta: number
  readonly elapsedSeconds: number
  readonly emptyResponse: boolean
  readonly worktreeSnapshotDigest?: string | undefined
  readonly maxUnchangedSnapshots?: number | undefined
  readonly pendingAskUserQuestion?: boolean | undefined
  readonly history?: ReadonlyArray<GoalHistoryMessageLike> | undefined
  readonly outstandingBackgroundTasks?: number | undefined
  readonly blockerReported?: boolean | undefined
}

export interface GoalTurnAccountingResult {
  readonly goal: EngineGoal | undefined
  readonly transitionedToBudgetLimited: boolean
  readonly transitionedToBlockedOnEmpty: boolean
  readonly transitionedToBlockedOnUnchangedSnapshot: boolean
  readonly pausedForPendingQuestion: boolean
  readonly consecutiveUnchangedSnapshots: number
}

export interface VerifySubagentRequest {
  readonly goal: EngineGoal
  readonly cwd: string
  readonly snapshot: GitWorktreeSnapshot
  readonly modifiedFiles: ReadonlyArray<string>
  readonly gitDiffExcerpt: string
  readonly checkReceipts: ReadonlyArray<GoalGateEvaluationRecord>
  readonly verificationPrompt: string
  readonly signal?: AbortSignal | undefined
}

export interface VerifySubagentOutcome {
  readonly passed: boolean
  readonly summary: string
  readonly verifierReadCount: number
  readonly verifierBashCheckCount: number
  readonly gaps?: ReadonlyArray<string> | undefined
  readonly roundsExecuted?: number | undefined
  readonly usage?:
    | {
        readonly inputTokens: number
        readonly outputTokens: number
      }
    | undefined
}

export interface GoalVerificationRejectedEvent {
  readonly goalId: string
  readonly preview: string
  readonly message: string
  readonly gaps: ReadonlyArray<GoalVerificationGap>
  readonly snapshotDigest?: string | undefined
}

export interface CreateGoalOptions {
  readonly tokenBudget?: number | undefined
  readonly verificationCommands?: ReadonlyArray<string> | undefined
  readonly cwd?: string | undefined
  readonly snapshot?: GitWorktreeSnapshot | undefined
  readonly snapshotOptions?: ComputeGitWorktreeSnapshotOptions | undefined
}

export interface UpdateGoalInput {
  readonly status: string
  /** Human-only UI note (`goal.reason`); never injected into model prompts. */
  readonly reason?: string | undefined
  readonly hardBlockerReceipt?: unknown
  readonly cwd?: string | undefined
  readonly snapshot?: GitWorktreeSnapshot | undefined
  readonly snapshotOptions?: ComputeGitWorktreeSnapshotOptions | undefined
  readonly outstandingBackgroundTasks?: number | undefined
  readonly modifiedFiles?: ReadonlyArray<string> | undefined
  readonly requireVerifier?: boolean | undefined
  readonly runVerifierAfterChecks?: boolean | undefined
  readonly runVerificationCommand?:
    | ((command: string, cwd: string) => Effect.Effect<GoalGateCommandOutput>)
    | undefined
  readonly runVerifySubagent?:
    | ((req: VerifySubagentRequest) => Effect.Effect<VerifySubagentOutcome>)
    | undefined
  readonly onTransition?: ((status: GoalLifecycleStatus, goal: EngineGoal) => void) | undefined
  readonly signal?: AbortSignal | undefined
}

export interface UpdateGoalResult {
  readonly ok: boolean
  readonly goal: EngineGoal | undefined
  readonly status?: GoalLifecycleStatus | undefined
  readonly preview: string
  readonly message: string
  readonly deduplicated: boolean
  readonly gaps: ReadonlyArray<GoalVerificationGap>
  readonly completionBudgetReport?: string | undefined
}

export interface VerifyInferenceTarget {
  readonly baseUrl: string
  readonly model: string
  readonly provider?: string | undefined
  readonly protocol?: "openai" | "openai-responses" | "anthropic" | undefined
  readonly apiKey?: string | undefined
  readonly headers?: Readonly<Record<string, string>> | undefined
  readonly reasoningEffort?: string | undefined
  readonly fetchImpl?:
    | ((input: string | URL | Request, init?: RequestInit) => Promise<Response>)
    | undefined
}

export interface GoalStoreOptions {
  readonly sessionId: string
  readonly homeDir?: string | undefined
  readonly persist?: boolean | undefined
  readonly cwd?: string | (() => string | undefined) | undefined
  readonly snapshotOptions?: ComputeGitWorktreeSnapshotOptions | undefined
  readonly getOutstandingBackgroundTasks?: (() => number) | undefined
  readonly runVerificationCommand?:
    | ((command: string, cwd: string) => Effect.Effect<GoalGateCommandOutput>)
    | undefined
  readonly runVerifySubagent?:
    | ((req: VerifySubagentRequest) => Effect.Effect<VerifySubagentOutcome>)
    | undefined
  readonly eventBus?: SessionEventBusShape | undefined
}

function truncateGapDetail(raw: string | undefined): string | undefined {
  if (!raw) return undefined
  const clean = stripAnsiAndControlChars(raw).trim()
  if (clean.length === 0) return undefined
  return clean.length <= MAX_GAP_DETAIL_CHARS ? clean : `${clean.slice(0, MAX_GAP_DETAIL_CHARS)}…`
}

export function countOutstandingGoalTasks(
  tasks: ReadonlyArray<Pick<TaskState, "status" | "kind">>
): number {
  let count = 0
  for (const t of tasks) {
    if (t.status === "running" && t.kind !== "systemone_review") {
      count += 1
    }
  }
  return count
}

export class GoalStore {
  private sessionId: string
  private readonly homeDir: string
  private readonly persist: boolean
  private cwdProvider: (() => string | undefined) | undefined
  private defaultSnapshotOptions: ComputeGitWorktreeSnapshotOptions | undefined
  private getOutstandingBgProvider: (() => number) | undefined
  private defaultRunVerificationCommand:
    | ((command: string, cwd: string) => Effect.Effect<GoalGateCommandOutput>)
    | undefined
  private defaultRunVerifySubagent:
    | ((req: VerifySubagentRequest) => Effect.Effect<VerifySubagentOutcome>)
    | undefined
  private eventBus: SessionEventBusShape | undefined

  private goal: EngineGoal | undefined
  private baselineSnapshot: GitWorktreeSnapshot | undefined
  private consecutiveEmptyTurns = 0
  private lastSnapshotDigest: string | undefined
  private consecutiveUnchangedSnapshots = 0
  private lastOutstandingBackgroundTasks = 0
  private consecutiveBlockerTurns = 0
  private lastBlockerTurnRecorded: number | undefined
  private readonly recordedModifiedFiles = new Set<string>()
  private mutationEpoch = 0
  private readonly certifiedDigests = new Map<string, boolean>()
  private readonly gateCache = new GoalVerificationGateCache()
  private readonly listeners = new Set<() => void>()
  private readonly verificationRejectedListeners = new Set<
    (event: GoalVerificationRejectedEvent) => void
  >()

  constructor(options: GoalStoreOptions) {
    this.sessionId = options.sessionId
    this.homeDir = options.homeDir ?? os.homedir()
    this.persist = options.persist !== false
    this.cwdProvider =
      typeof options.cwd === "function"
        ? options.cwd
        : typeof options.cwd === "string"
          ? () => options.cwd as string
          : undefined
    this.defaultSnapshotOptions = options.snapshotOptions
    this.getOutstandingBgProvider = options.getOutstandingBackgroundTasks
    this.defaultRunVerificationCommand = options.runVerificationCommand
    this.defaultRunVerifySubagent = options.runVerifySubagent
    this.eventBus = options.eventBus
    if (this.persist) {
      this.goal = loadThreadGoal(this.sessionId, this.homeDir)
      if (this.goal?.consecutiveBlockerTurns !== undefined) {
        this.consecutiveBlockerTurns = Math.max(0, Math.floor(this.goal.consecutiveBlockerTurns))
      }
    }
  }

  private resolveDefaultCwd(): string | undefined {
    const raw = this.cwdProvider?.()
    return raw && raw.trim().length > 0 ? raw.trim() : undefined
  }

  bindRuntimeHooks(hooks: {
    readonly cwd?: string | (() => string | undefined) | undefined
    readonly snapshotOptions?: ComputeGitWorktreeSnapshotOptions | undefined
    readonly getOutstandingBackgroundTasks?: (() => number) | undefined
    readonly runVerificationCommand?:
      | ((command: string, cwd: string) => Effect.Effect<GoalGateCommandOutput>)
      | undefined
    readonly runVerifySubagent?:
      | ((req: VerifySubagentRequest) => Effect.Effect<VerifySubagentOutcome>)
      | undefined
    readonly eventBus?: SessionEventBusShape | undefined
  }): void {
    if (hooks.cwd !== undefined) {
      this.cwdProvider = typeof hooks.cwd === "function" ? hooks.cwd : () => hooks.cwd as string
    }
    if (hooks.snapshotOptions !== undefined) {
      this.defaultSnapshotOptions = hooks.snapshotOptions
    }
    if (hooks.getOutstandingBackgroundTasks !== undefined) {
      this.getOutstandingBgProvider = hooks.getOutstandingBackgroundTasks
    }
    if (hooks.runVerificationCommand !== undefined) {
      this.defaultRunVerificationCommand = hooks.runVerificationCommand
    }
    if (hooks.runVerifySubagent !== undefined) {
      this.defaultRunVerifySubagent = hooks.runVerifySubagent
    }
    if (hooks.eventBus !== undefined) {
      this.eventBus = hooks.eventBus
    }
  }

  getGateCache(): GoalVerificationGateCache {
    return this.gateCache
  }

  getLastSnapshotDigest(): string | undefined {
    return this.lastSnapshotDigest
  }

  getConsecutiveUnchangedSnapshots(): number {
    return this.consecutiveUnchangedSnapshots
  }

  getConsecutiveBlockerTurns(): number {
    return this.consecutiveBlockerTurns
  }

  getRecordedModifiedFiles(): ReadonlyArray<string> {
    return [...this.recordedModifiedFiles].sort()
  }

  recordFileMutation(filePath: string): void {
    const trimmed = filePath.trim()
    if (trimmed.length > 0) {
      this.recordedModifiedFiles.add(trimmed)
      this.mutationEpoch += 1
    }
  }

  recordBlockerTurn(): number {
    this.consecutiveBlockerTurns += 1
    if (this.goal) {
      this.lastBlockerTurnRecorded = this.goal.continuationTurns
      this.goal = {
        ...this.goal,
        consecutiveBlockerTurns: this.consecutiveBlockerTurns,
        updatedAt: Date.now()
      }
      this.persistCurrent()
      this.notify()
    }
    return this.consecutiveBlockerTurns
  }

  recordCheckReceipt(input: {
    readonly command: string
    readonly output: GoalGateCommandOutput
    readonly snapshotDigest?: string | undefined
    readonly cwd?: string | undefined
    readonly snapshotOptions?: ComputeGitWorktreeSnapshotOptions | undefined
  }): GoalGateEvaluationRecord {
    const digest =
      input.snapshotDigest ??
      (() => {
        const targetCwd = input.cwd ?? this.resolveDefaultCwd()
        if (!targetCwd) return "manual-snapshot"
        return computeGitWorktreeSnapshot(
          targetCwd,
          input.snapshotOptions ?? this.defaultSnapshotOptions
        ).digest
      })()
    this.certifiedDigests.delete(digest)
    if (this.goal) {
      this.certifiedDigests.delete(`${this.goal.goalId}\0${digest}`)
    }
    const suffix = `\0${digest}`
    for (const k of [...this.certifiedDigests.keys()]) {
      if (k.endsWith(suffix)) {
        this.certifiedDigests.delete(k)
      }
    }
    return this.gateCache.store(digest, input.command, input.output)
  }

  getOutstandingBackgroundTasks(): number {
    if (this.getOutstandingBgProvider) {
      return Math.max(0, Math.floor(this.getOutstandingBgProvider()))
    }
    return this.lastOutstandingBackgroundTasks
  }

  getRuntimeState(overrides?: Partial<GoalRuntimeState>): GoalRuntimeState {
    return {
      outstandingBackgroundTasks:
        overrides?.outstandingBackgroundTasks ?? this.getOutstandingBackgroundTasks(),
      elapsedSeconds: overrides?.elapsedSeconds ?? this.goal?.timeUsedSeconds ?? 0,
      ...((overrides?.worktreeSnapshotDigest ?? this.lastSnapshotDigest)
        ? { worktreeSnapshotDigest: overrides?.worktreeSnapshotDigest ?? this.lastSnapshotDigest }
        : {}),
      ...(overrides?.worktreeDirty !== undefined ? { worktreeDirty: overrides.worktreeDirty } : {}),
      ...(this.consecutiveUnchangedSnapshots > 0 ||
      overrides?.consecutiveUnchangedSnapshots !== undefined
        ? {
            consecutiveUnchangedSnapshots:
              overrides?.consecutiveUnchangedSnapshots ?? this.consecutiveUnchangedSnapshots
          }
        : {}),
      ...(overrides?.pendingAskUserQuestion !== undefined
        ? { pendingAskUserQuestion: overrides.pendingAskUserQuestion }
        : {}),
      ...((overrides?.verificationGaps ?? this.goal?.verificationGaps)
        ? { verificationGaps: overrides?.verificationGaps ?? this.goal?.verificationGaps }
        : {})
    }
  }

  evaluateVerificationGate(options: {
    readonly cwd: string
    readonly command: string
    readonly snapshot?: GitWorktreeSnapshot | undefined
    readonly snapshotOptions?: ComputeGitWorktreeSnapshotOptions | undefined
    readonly runCommand: (command: string, cwd: string) => GoalGateCommandOutput
  }): GoalGateEvaluationRecord {
    return this.gateCache.evaluateSync({
      ...options,
      snapshotOptions: options.snapshotOptions ?? this.defaultSnapshotOptions
    })
  }

  evaluateVerificationGateEffect(options: {
    readonly cwd: string
    readonly command: string
    readonly snapshot?: GitWorktreeSnapshot | undefined
    readonly snapshotOptions?: ComputeGitWorktreeSnapshotOptions | undefined
    readonly runCommand: (command: string, cwd: string) => Effect.Effect<GoalGateCommandOutput>
  }): Effect.Effect<GoalGateEvaluationRecord> {
    return this.gateCache.evaluateEffect(this.gateCache, {
      ...options,
      snapshotOptions: options.snapshotOptions ?? this.defaultSnapshotOptions
    })
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  subscribeVerificationRejected(
    listener: (event: GoalVerificationRejectedEvent) => void
  ): () => void {
    this.verificationRejectedListeners.add(listener)
    return () => {
      this.verificationRejectedListeners.delete(listener)
    }
  }

  private emitVerificationRejected(event: GoalVerificationRejectedEvent): void {
    if (this.eventBus) {
      this.eventBus.publishSync({
        sessionId: this.sessionId,
        kind: "state.updated",
        payload: {
          type: "goal.verification_rejected",
          goalId: event.goalId,
          preview: event.preview,
          message: event.message,
          gaps: event.gaps,
          ...(event.snapshotDigest !== undefined ? { snapshotDigest: event.snapshotDigest } : {})
        }
      })
    }
    for (const listener of this.verificationRejectedListeners) {
      listener(event)
    }
  }

  private notify(): void {
    if (this.eventBus && this.goal) {
      this.eventBus.publishSync({
        sessionId: this.sessionId,
        kind: "state.updated",
        payload: {
          type: "goal.lifecycle",
          goalId: this.goal.goalId,
          status: this.goal.status,
          tokensUsed: this.goal.tokensUsed
        }
      })
    }
    for (const listener of this.listeners) {
      listener()
    }
  }

  private persistCurrent(): void {
    if (!this.persist) return
    if (this.goal) {
      saveThreadGoal(this.goal, this.homeDir)
    } else {
      deleteThreadGoalFile(this.sessionId, this.homeDir)
    }
  }

  private resetTurnTrackers(): void {
    this.consecutiveEmptyTurns = 0
    this.lastSnapshotDigest = undefined
    this.consecutiveUnchangedSnapshots = 0
    this.lastOutstandingBackgroundTasks = 0
    this.consecutiveBlockerTurns = 0
    this.lastBlockerTurnRecorded = undefined
    this.recordedModifiedFiles.clear()
    this.certifiedDigests.clear()
  }

  rebindSession(sessionId: string, loadPersisted = true): void {
    this.sessionId = sessionId
    this.baselineSnapshot = undefined
    this.resetTurnTrackers()
    this.gateCache.clear()
    if (this.persist && loadPersisted) {
      this.goal = loadThreadGoal(sessionId, this.homeDir)
    } else if (this.goal) {
      this.goal = { ...this.goal, sessionId }
      this.persistCurrent()
    }
    this.notify()
  }

  getGoal(): EngineGoal | undefined {
    return this.goal
  }

  captureBaselineSnapshotIfNeeded(
    cwd?: string,
    snapshotOptions?: ComputeGitWorktreeSnapshotOptions
  ): GitWorktreeSnapshot | undefined {
    if (this.baselineSnapshot !== undefined) {
      return this.baselineSnapshot
    }
    const targetCwd = cwd ?? this.resolveDefaultCwd()
    if (!targetCwd) return undefined
    const snap = computeGitWorktreeSnapshot(
      targetCwd,
      snapshotOptions ?? this.defaultSnapshotOptions
    )
    this.baselineSnapshot = snap
    if (this.goal && snap.isGitRepo && !this.goal.baselineSnapshotDigest) {
      this.goal = {
        ...this.goal,
        baselineSnapshotDigest: snap.digest
      }
      this.persistCurrent()
    }
    return snap
  }

  createGoal(objective: string, tokenBudgetOrOptions?: number | CreateGoalOptions): EngineGoal {
    const trimmed = objective.trim()
    const now = Date.now()
    const opts: CreateGoalOptions =
      typeof tokenBudgetOrOptions === "number"
        ? { tokenBudget: tokenBudgetOrOptions }
        : (tokenBudgetOrOptions ?? {})
    const tokenBudget = opts.tokenBudget
    const verificationCommands = opts.verificationCommands
      ?.map((c) => c.trim())
      .filter((c) => c.length > 0)

    this.resetTurnTrackers()
    this.gateCache.clear()

    const baselineCwd = opts.cwd ?? this.resolveDefaultCwd()
    this.baselineSnapshot =
      opts.snapshot ??
      (baselineCwd
        ? computeGitWorktreeSnapshot(
            baselineCwd,
            opts.snapshotOptions ?? this.defaultSnapshotOptions
          )
        : undefined)

    const base: EngineGoal = {
      goalId: `goal-${crypto.randomBytes(4).toString("hex")}`,
      sessionId: this.sessionId,
      objective: trimmed,
      status: "active",
      tokensUsed: 0,
      timeUsedSeconds: 0,
      continuationTurns: 0,
      createdAt: now,
      updatedAt: now,
      ...(tokenBudget !== undefined && Number.isFinite(tokenBudget) && tokenBudget > 0
        ? { tokenBudget: Math.round(tokenBudget) }
        : {}),
      ...(verificationCommands && verificationCommands.length > 0 ? { verificationCommands } : {}),
      ...(this.baselineSnapshot?.isGitRepo
        ? { baselineSnapshotDigest: this.baselineSnapshot.digest }
        : {})
    }
    this.goal = base
    this.persistCurrent()
    this.notify()
    return this.goal
  }

  editObjective(objective: string): EngineGoal | undefined {
    if (!this.goal) return undefined
    const trimmed = objective.trim()
    if (trimmed.length === 0) return this.goal
    const nextStatus: GoalLifecycleStatus =
      this.goal.status === "budget_limited" ||
      this.goal.status === "complete" ||
      this.goal.status === "pending_verification"
        ? "active"
        : this.goal.status
    const {
      verificationGaps: _omitGaps,
      verifiedSnapshotDigest: _omitVerified,
      ...restGoal
    } = this.goal
    this.goal = {
      ...restGoal,
      objective: trimmed,
      status: nextStatus,
      updatedAt: Date.now()
    }
    this.consecutiveEmptyTurns = 0
    this.consecutiveUnchangedSnapshots = 0
    this.consecutiveBlockerTurns = 0
    this.lastBlockerTurnRecorded = undefined
    this.certifiedDigests.clear()
    this.persistCurrent()
    this.notify()
    return this.goal
  }

  /**
   * Direct host/UI lifecycle setter (`/goal pause`, `/goal resume`, stream error stall).
   * Model-initiated transitions MUST go through `updateGoalEffect` so mechanical
   * verification & blocker preconditions are enforced.
   */
  setStatus(status: GoalLifecycleStatus, reason?: string): EngineGoal | undefined {
    if (!this.goal) return undefined
    const sanitizedReason =
      reason !== undefined && reason.trim().length > 0
        ? stripAnsiAndControlChars(reason).trim()
        : this.goal.reason
    this.goal = {
      ...this.goal,
      status,
      ...(sanitizedReason !== undefined ? { reason: sanitizedReason } : {}),
      updatedAt: Date.now()
    }
    if (status === "active") {
      this.consecutiveEmptyTurns = 0
      this.consecutiveUnchangedSnapshots = 0
      this.consecutiveBlockerTurns = 0
      this.lastBlockerTurnRecorded = undefined
    }
    this.persistCurrent()
    this.notify()
    return this.goal
  }

  setReason(reason: string | undefined): EngineGoal | undefined {
    if (!this.goal) return undefined
    const cleaned =
      reason !== undefined && reason.trim().length > 0
        ? stripAnsiAndControlChars(reason).trim()
        : undefined
    const { reason: _prev, ...rest } = this.goal
    this.goal = {
      ...rest,
      ...(cleaned !== undefined ? { reason: cleaned } : {}),
      updatedAt: Date.now()
    }
    this.persistCurrent()
    this.notify()
    return this.goal
  }

  clearGoal(): boolean {
    if (!this.goal) return false
    this.goal = undefined
    this.baselineSnapshot = undefined
    this.resetTurnTrackers()
    this.gateCache.clear()
    this.persistCurrent()
    this.notify()
    return true
  }

  accountTurnUsage(delta: GoalTurnUsageDelta): GoalTurnAccountingResult {
    if (!this.goal) {
      return {
        goal: undefined,
        transitionedToBudgetLimited: false,
        transitionedToBlockedOnEmpty: false,
        transitionedToBlockedOnUnchangedSnapshot: false,
        pausedForPendingQuestion: false,
        consecutiveUnchangedSnapshots: 0
      }
    }
    const prevStatus = this.goal.status
    const nextTokens = this.goal.tokensUsed + Math.max(0, Math.round(delta.tokensDelta))
    const nextTime = this.goal.timeUsedSeconds + Math.max(0, Math.round(delta.elapsedSeconds))
    const pendingQuestion =
      delta.pendingAskUserQuestion === true ||
      (delta.history !== undefined && hasPendingAskUserQuestion(delta.history))

    if (delta.outstandingBackgroundTasks !== undefined) {
      this.lastOutstandingBackgroundTasks = Math.max(
        0,
        Math.floor(delta.outstandingBackgroundTasks)
      )
    }

    if (prevStatus === "active" && pendingQuestion) {
      this.goal = {
        ...this.goal,
        status: "paused",
        tokensUsed: nextTokens,
        timeUsedSeconds: nextTime,
        updatedAt: Date.now()
      }
      this.persistCurrent()
      this.notify()
      return {
        goal: this.goal,
        transitionedToBudgetLimited: false,
        transitionedToBlockedOnEmpty: false,
        transitionedToBlockedOnUnchangedSnapshot: false,
        pausedForPendingQuestion: true,
        consecutiveUnchangedSnapshots: this.consecutiveUnchangedSnapshots
      }
    }

    const nextTurns = this.goal.continuationTurns + 1
    let nextStatus: GoalLifecycleStatus = prevStatus
    let transitionedToBudgetLimited = false
    let transitionedToBlockedOnEmpty = false
    let transitionedToBlockedOnUnchangedSnapshot = false

    if (delta.emptyResponse) {
      this.consecutiveEmptyTurns += 1
    } else {
      this.consecutiveEmptyTurns = 0
    }

    if (delta.worktreeSnapshotDigest !== undefined && delta.worktreeSnapshotDigest.length > 0) {
      if (this.lastSnapshotDigest === delta.worktreeSnapshotDigest) {
        this.consecutiveUnchangedSnapshots += 1
      } else {
        const hadPriorDigest = this.lastSnapshotDigest !== undefined
        this.lastSnapshotDigest = delta.worktreeSnapshotDigest
        this.consecutiveUnchangedSnapshots = 0
        if (hadPriorDigest && !delta.blockerReported) {
          this.consecutiveBlockerTurns = 0
          this.lastBlockerTurnRecorded = undefined
        }
      }
    }

    if (delta.blockerReported) {
      this.consecutiveBlockerTurns += 1
      this.lastBlockerTurnRecorded = nextTurns
    }

    const maxUnchanged = Math.max(
      1,
      Math.floor(delta.maxUnchangedSnapshots ?? DEFAULT_MAX_UNCHANGED_GOAL_SNAPSHOTS)
    )

    if (
      (prevStatus === "active" || prevStatus === "pending_verification") &&
      this.goal.tokenBudget !== undefined &&
      nextTokens >= this.goal.tokenBudget
    ) {
      nextStatus = "budget_limited"
      transitionedToBudgetLimited = true
    } else if (
      prevStatus === "active" &&
      this.consecutiveEmptyTurns >= MAX_CONSECUTIVE_EMPTY_GOAL_TURNS
    ) {
      nextStatus = "blocked"
      transitionedToBlockedOnEmpty = true
    } else if (prevStatus === "active" && this.consecutiveUnchangedSnapshots >= maxUnchanged) {
      nextStatus = "blocked"
      transitionedToBlockedOnUnchangedSnapshot = true
    }

    this.goal = {
      ...this.goal,
      status: nextStatus,
      tokensUsed: nextTokens,
      timeUsedSeconds: nextTime,
      continuationTurns: nextTurns,
      ...(this.consecutiveBlockerTurns > 0
        ? { consecutiveBlockerTurns: this.consecutiveBlockerTurns }
        : {}),
      updatedAt: Date.now()
    }
    this.persistCurrent()
    this.notify()
    return {
      goal: this.goal,
      transitionedToBudgetLimited,
      transitionedToBlockedOnEmpty,
      transitionedToBlockedOnUnchangedSnapshot,
      pausedForPendingQuestion: false,
      consecutiveUnchangedSnapshots: this.consecutiveUnchangedSnapshots
    }
  }

  /**
   * Authoritative Effect-based goal status transition (`PBD-04`).
   */
  updateGoalEffect = Effect.fn("PsionicEngine.GoalService.updateGoal")(function* (
    self: GoalStore,
    input: UpdateGoalInput
  ): Generator<Effect.Effect<unknown>, UpdateGoalResult> {
    const existing = self.goal
    if (!existing) {
      return {
        ok: false,
        goal: undefined,
        preview: "no active goal",
        message: "No thread goal exists to update.",
        deduplicated: false,
        gaps: []
      }
    }

    const target = input.status.trim().toLowerCase()
    if (target !== "complete" && target !== "blocked" && target !== "paused") {
      return {
        ok: false,
        goal: existing,
        status: existing.status,
        preview: "forbidden status",
        message:
          "update_goal can only mark the existing goal 'complete', 'blocked', or 'paused' at the user's explicit request; resume, pending_verification, and budget_limited changes are controlled by the user or system.",
        deduplicated: false,
        gaps: []
      }
    }

    if (existing.status === "budget_limited") {
      return {
        ok: false,
        goal: existing,
        status: "budget_limited",
        preview: "budget_limited takes precedence",
        message: "Goal is already budget_limited; budget_limited takes precedence.",
        deduplicated: false,
        gaps: []
      }
    }

    const targetGoalId = existing.goalId
    const targetObjective = existing.objective

    if (target === "complete" && existing.status === "complete") {
      return {
        ok: true,
        goal: existing,
        status: "complete",
        preview: "complete",
        message: "Goal is already complete.",
        deduplicated: true,
        gaps: []
      }
    }

    const uiReason =
      input.reason !== undefined && input.reason.trim().length > 0
        ? stripAnsiAndControlChars(input.reason).trim()
        : undefined

    if (target === "paused") {
      const pausedGoal = self.setStatus("paused", uiReason)
      if (pausedGoal) input.onTransition?.("paused", pausedGoal)
      return {
        ok: true,
        goal: pausedGoal,
        status: "paused",
        preview: "paused",
        message: "Goal paused.",
        deduplicated: false,
        gaps: []
      }
    }

    if (target === "blocked") {
      const hardReceipt = normalizeHardBlockerReceipt(input.hardBlockerReceipt)
      if (hardReceipt === undefined) {
        const turnIdx = existing.continuationTurns
        if (self.lastBlockerTurnRecorded !== turnIdx) {
          self.consecutiveBlockerTurns += 1
          self.lastBlockerTurnRecorded = turnIdx
        }
        if (self.consecutiveBlockerTurns < MIN_CONSECUTIVE_BLOCKER_TURNS) {
          const retainedStatus: GoalLifecycleStatus =
            existing.status === "pending_verification" ? "active" : existing.status
          self.goal = {
            ...existing,
            status: retainedStatus,
            consecutiveBlockerTurns: self.consecutiveBlockerTurns,
            ...(uiReason !== undefined ? { reason: uiReason } : {}),
            updatedAt: Date.now()
          }
          self.persistCurrent()
          self.notify()
          return {
            ok: false,
            goal: self.goal,
            status: self.goal.status,
            preview: "insufficient blocker turns",
            message: `Cannot mark goal 'blocked': observed ${self.consecutiveBlockerTurns}/${MIN_CONSECUTIVE_BLOCKER_TURNS} consecutive blocker turns without a hardBlockerReceipt ('auth' | 'capability' | 'missing_secret' | 'missing_hardware').`,
            deduplicated: false,
            gaps: []
          }
        }
      }

      const nextBlocked: EngineGoal = {
        ...existing,
        status: "blocked",
        consecutiveBlockerTurns: self.consecutiveBlockerTurns,
        ...(hardReceipt !== undefined ? { hardBlockerReceipt: hardReceipt } : {}),
        ...(uiReason !== undefined ? { reason: uiReason } : {}),
        updatedAt: Date.now()
      }
      self.goal = nextBlocked
      self.persistCurrent()
      self.notify()
      input.onTransition?.("blocked", nextBlocked)
      return {
        ok: true,
        goal: nextBlocked,
        status: "blocked",
        preview: "blocked",
        message: "Goal marked blocked.",
        deduplicated: false,
        gaps: []
      }
    }

    // target === "complete": transition `active -> pending_verification`
    const pendingGoal: EngineGoal = {
      ...existing,
      status: "pending_verification",
      ...(uiReason !== undefined ? { reason: uiReason } : {}),
      updatedAt: Date.now()
    }
    self.goal = pendingGoal
    self.persistCurrent()
    self.notify()
    input.onTransition?.("pending_verification", pendingGoal)

    const rejectToActive = (
      preview: string,
      gaps: ReadonlyArray<GoalVerificationGap>,
      deduplicated: boolean = false
    ): UpdateGoalResult => {
      // Guard against concurrent `/goal clear`, `/goal <new>`, or `/goal edit` superseding this goal
      if (
        !self.goal ||
        self.goal.goalId !== targetGoalId ||
        self.goal.objective !== targetObjective
      ) {
        return {
          ok: false,
          goal: self.goal,
          status: self.goal?.status,
          preview: "goal superseded",
          message: "Goal was cleared, replaced, or edited during verification.",
          deduplicated: false,
          gaps
        }
      }
      // Re-read current status in case budget exhaustion occurred concurrently
      if (self.goal.status === "budget_limited") {
        return {
          ok: false,
          goal: self.goal,
          status: "budget_limited",
          preview: "budget_limited takes precedence",
          message: "Goal reached token budget during verification.",
          deduplicated,
          gaps
        }
      }
      const reverted: EngineGoal = {
        ...self.goal,
        status: "active",
        verificationGaps: [...gaps],
        updatedAt: Date.now()
      }
      self.goal = reverted
      self.persistCurrent()
      self.notify()
      input.onTransition?.("active", reverted)
      const detailedMessage = gaps
        .map((g) => (g.detail && g.detail.trim().length > 0 ? `${g.summary} Details: ${g.detail.trim()}` : g.summary))
        .join(" ")
      const firstSpecific = (gaps[0]?.detail ?? gaps[0]?.summary ?? "")
        .split(/\r?\n/)
        .map((line) => line.trim())
        .find((line) => line.length > 0)
      const enrichedPreview =
        firstSpecific && firstSpecific !== preview && !preview.includes(firstSpecific)
          ? `${preview}: ${firstSpecific.length > 100 ? `${firstSpecific.slice(0, 99)}…` : firstSpecific}`
          : preview
      self.emitVerificationRejected({
        goalId: reverted.goalId,
        preview: enrichedPreview,
        message: detailedMessage,
        gaps: [...gaps],
        ...(gaps[0]?.snapshotDigest !== undefined
          ? { snapshotDigest: gaps[0].snapshotDigest }
          : {})
      })
      return {
        ok: false,
        goal: reverted,
        status: "active",
        preview: enrichedPreview,
        message: detailedMessage,
        deduplicated,
        gaps
      }
    }

    // Gate 1: Reject immediately if background tasks are still running
    const outstandingBg =
      input.outstandingBackgroundTasks !== undefined
        ? Math.max(0, Math.floor(input.outstandingBackgroundTasks))
        : self.getOutstandingBackgroundTasks()
    if (outstandingBg > 0) {
      return rejectToActive("background tasks running", [
        {
          code: "background_tasks_running",
          summary: `${outstandingBg} background task(s) still running; wait for completion and inspect outputs before marking goal complete.`
        }
      ])
    }

    // Compute current GitWorktreeSnapshot & modified file set
    const effectiveCwd = input.cwd ?? self.resolveDefaultCwd()
    const effectiveSnapOpts = input.snapshotOptions ?? self.defaultSnapshotOptions
    const snapshot =
      input.snapshot ??
      (effectiveCwd ? computeGitWorktreeSnapshot(effectiveCwd, effectiveSnapOpts) : undefined)
    const preVerifyMutationEpoch = self.mutationEpoch
    let ranAsyncVerification = false

    const baselineDigest = self.baselineSnapshot?.digest ?? existing.baselineSnapshotDigest
    const modifiedSet = new Set<string>(self.recordedModifiedFiles)
    for (const f of input.modifiedFiles ?? []) {
      const trimmed = f.trim()
      if (trimmed.length > 0) modifiedSet.add(trimmed)
    }

    let gitMutated = false
    if (snapshot?.isGitRepo) {
      if (baselineDigest !== undefined) {
        if (snapshot.digest !== baselineDigest) {
          gitMutated = true
          for (const p of snapshot.changedPaths) modifiedSet.add(p)
          if (self.baselineSnapshot && effectiveCwd) {
            for (const committed of collectCommittedPathsBetweenHeads(
              effectiveCwd,
              self.baselineSnapshot.headSha,
              snapshot.headSha,
              effectiveSnapOpts
            )) {
              modifiedSet.add(committed)
            }
          }
          if (modifiedSet.size === 0) {
            // Ensure Programmatic Laziness Gate still sees >= 1 modified entry even on metadata/commit-only diff
            modifiedSet.add("<worktree-diff>")
          }
        }
      } else if (snapshot.dirty) {
        gitMutated = true
        for (const p of snapshot.changedPaths) modifiedSet.add(p)
        if (modifiedSet.size === 0) {
          modifiedSet.add("<worktree-diff>")
        }
      }
    }

    const modifiedFiles = [...modifiedSet].sort()
    const declaredChecks = existing.verificationCommands ?? []
    const workspaceMutated = modifiedFiles.length > 0 || gitMutated
    const requiresAuthoritativeGate =
      workspaceMutated || declaredChecks.length > 0 || input.requireVerifier === true

    const finalizeComplete = (deduplicated: boolean): UpdateGoalResult => {
      // Guard against concurrent `/goal clear`, `/goal <new>`, or `/goal edit` superseding this goal
      if (
        !self.goal ||
        self.goal.goalId !== targetGoalId ||
        self.goal.objective !== targetObjective
      ) {
        return {
          ok: false,
          goal: self.goal,
          status: self.goal?.status,
          preview: "goal superseded",
          message: "Goal was cleared, replaced, or edited during verification.",
          deduplicated: false,
          gaps: []
        }
      }
      if (self.goal.status === "budget_limited") {
        return {
          ok: false,
          goal: self.goal,
          status: "budget_limited",
          preview: "budget_limited takes precedence",
          message: "Goal reached token budget during verification.",
          deduplicated,
          gaps: []
        }
      }
      const bgAtCommit =
        input.outstandingBackgroundTasks !== undefined
          ? Math.max(0, Math.floor(input.outstandingBackgroundTasks))
          : self.getOutstandingBackgroundTasks()
      if (bgAtCommit > 0) {
        return rejectToActive(
          "background tasks running",
          [
            {
              code: "background_tasks_running",
              summary: `${bgAtCommit} background task(s) still running at completion commit; await completion first.`
            }
          ],
          deduplicated
        )
      }
      if (self.mutationEpoch !== preVerifyMutationEpoch) {
        return rejectToActive(
          "workspace mutated during verification",
          [
            {
              code: "stale_check_receipt",
              summary:
                "Workspace files were modified during pending_verification; re-run verification checks against the updated state before marking complete."
            }
          ],
          false
        )
      }
      if (
        (!deduplicated || ranAsyncVerification) &&
        input.snapshot === undefined &&
        effectiveCwd &&
        snapshot
      ) {
        const postSnapshot = computeGitWorktreeSnapshot(effectiveCwd, effectiveSnapOpts)
        if (postSnapshot.digest !== snapshot.digest) {
          return rejectToActive(
            "workspace mutated during verification",
            [
              {
                code: "stale_check_receipt",
                summary:
                  "Workspace worktree snapshot changed during pending_verification; re-verify the latest snapshot before marking complete.",
                snapshotDigest: postSnapshot.digest
              }
            ],
            false
          )
        }
      }
      const current = self.goal
      const { verificationGaps: _cleared, ...withoutGaps } = current
      const completed: EngineGoal = {
        ...withoutGaps,
        status: "complete",
        ...(snapshot?.digest !== undefined ? { verifiedSnapshotDigest: snapshot.digest } : {}),
        updatedAt: Date.now()
      }
      if (snapshot?.digest !== undefined) {
        self.certifiedDigests.set(`${completed.goalId}\0${snapshot.digest}`, true)
      }
      self.goal = completed
      self.persistCurrent()
      self.notify()
      input.onTransition?.("complete", completed)
      const budgetReport =
        completed.tokenBudget !== undefined
          ? `Consumed ${formatTokensCompact(completed.tokensUsed)} / ${formatTokensCompact(completed.tokenBudget)} tokens in ${formatGoalElapsedSeconds(completed.timeUsedSeconds)}.`
          : undefined
      return {
        ok: true,
        goal: completed,
        status: "complete",
        preview: "complete",
        message: "Goal authoritatively verified complete.",
        deduplicated,
        gaps: [],
        ...(budgetReport !== undefined ? { completionBudgetReport: budgetReport } : {})
      }
    }

    if (!requiresAuthoritativeGate) {
      return finalizeComplete(false)
    }

    const currentDigest = snapshot?.digest ?? "non-git-snapshot"
    const certKey = `${existing.goalId}\0${currentDigest}`
    if (
      snapshot?.isGitRepo &&
      self.certifiedDigests.get(certKey) === true &&
      input.runVerifierAfterChecks !== true
    ) {
      for (const cmd of declaredChecks) {
        self.gateCache.reuseCached(currentDigest, cmd)
      }
      if (declaredChecks.length === 0) {
        self.gateCache.getReceiptsForSnapshot(currentDigest, { countAsHit: true })
      }
      return finalizeComplete(true)
    }

    // Gate 2 (Path A): GoalVerificationGateCache + GitWorktreeSnapshot check receipts
    let anyDeduplicated = false
    let hasFreshPassingCheckReceipt = false
    const runCmd = input.runVerificationCommand ?? self.defaultRunVerificationCommand

    if (declaredChecks.length > 0) {
      for (const cmd of declaredChecks) {
        const cached = snapshot?.isGitRepo
          ? self.gateCache.reuseCached(currentDigest, cmd)
          : undefined
        if (cached) {
          anyDeduplicated = true
          if (!cached.ok) {
            return rejectToActive(
              "verification check failed",
              [
                {
                  code: "failed_check_receipt",
                  summary: `Verification check failed (cached for unchanged snapshot): ${cmd}`,
                  command: cmd,
                  snapshotDigest: currentDigest,
                  exitCode: cached.exitCode,
                  ...(truncateGapDetail(cached.stderr || cached.stdout)
                    ? { detail: truncateGapDetail(cached.stderr || cached.stdout)! }
                    : {})
                }
              ],
              true
            )
          }
          continue
        }

        if (runCmd && effectiveCwd) {
          ranAsyncVerification = true
          const evalRec = (yield* self.gateCache.evaluateEffect(self.gateCache, {
            cwd: effectiveCwd,
            command: cmd,
            snapshot,
            snapshotOptions: effectiveSnapOpts,
            runCommand: runCmd
          })) as GoalGateEvaluationRecord
          if (evalRec.deduplicated) anyDeduplicated = true
          if (!evalRec.ok) {
            return rejectToActive(
              "verification check failed",
              [
                {
                  code: "failed_check_receipt",
                  summary: `Verification check failed (exit ${evalRec.exitCode}): ${cmd}`,
                  command: cmd,
                  snapshotDigest: currentDigest,
                  exitCode: evalRec.exitCode,
                  ...(truncateGapDetail(evalRec.stderr || evalRec.stdout)
                    ? { detail: truncateGapDetail(evalRec.stderr || evalRec.stdout)! }
                    : {})
                }
              ],
              evalRec.deduplicated
            )
          }
        } else {
          const stale = self.gateCache.hasReceiptAtOtherSnapshot(cmd, currentDigest)
          return rejectToActive(stale ? "stale check receipt" : "missing check receipt", [
            {
              code: stale ? "stale_check_receipt" : "missing_check_receipt",
              summary: stale
                ? `Verification check receipt for '${cmd}' is stale after workspace edits; re-run at snapshot ${currentDigest.slice(0, 12)}.`
                : `Missing passing execution receipt for declared verification check: ${cmd}`,
              command: cmd,
              snapshotDigest: currentDigest
            }
          ])
        }
      }
      hasFreshPassingCheckReceipt = true
    } else {
      const snapshotReceipts = self.gateCache.getReceiptsForSnapshot(currentDigest, {
        countAsHit: true
      })
      if (snapshotReceipts.length > 0) {
        anyDeduplicated = true
        const failed = snapshotReceipts.find((r) => !r.ok)
        if (failed) {
          return rejectToActive(
            "verification check failed",
            [
              {
                code: "failed_check_receipt",
                summary: `Check receipt failed (exit ${failed.exitCode}) at current snapshot: ${failed.command}`,
                command: failed.command,
                snapshotDigest: currentDigest,
                exitCode: failed.exitCode,
                ...(truncateGapDetail(failed.stderr || failed.stdout)
                  ? { detail: truncateGapDetail(failed.stderr || failed.stdout)! }
                  : {})
              }
            ],
            true
          )
        }
        hasFreshPassingCheckReceipt = true
      }
    }

    // Gate 3 (Path B): Independent read-only `verify` subagent + Programmatic Laziness Gate
    const needsVerifySubagent =
      !hasFreshPassingCheckReceipt ||
      input.requireVerifier === true ||
      input.runVerifierAfterChecks === true

    if (needsVerifySubagent) {
      const verifyRunner = input.runVerifySubagent ?? self.defaultRunVerifySubagent
      if (!verifyRunner) {
        const stale = self.gateCache.hasReceiptAtOtherSnapshot(undefined, currentDigest)
        return rejectToActive(stale ? "stale check receipt" : "missing verification receipt", [
          {
            code: stale ? "stale_check_receipt" : "missing_check_receipt",
            summary: stale
              ? `Workspace changed since last passing check receipt; re-verify at current snapshot ${currentDigest.slice(0, 12)} before completing.`
              : `Cannot complete mutated workspace (${modifiedFiles.length} modified file(s)) without a passing verification check receipt at current snapshot or a read-only verify subagent pass.`,
            snapshotDigest: currentDigest
          }
        ])
      }

      const resolvedSnapshot: GitWorktreeSnapshot =
        snapshot ?? computeGitWorktreeSnapshot(effectiveCwd ?? process.cwd(), effectiveSnapOpts)
      const gitDiffExcerpt = captureGitDiffExcerpt(resolvedSnapshot, effectiveSnapOpts)
      const currentReceipts = self.gateCache.getReceiptsForSnapshot(currentDigest)
      const formattedReceipts =
        currentReceipts.length > 0
          ? currentReceipts
              .map(
                (r) =>
                  `$ ${r.command} -> exit ${r.exitCode} (${r.ok ? "PASS" : "FAIL"})\n${(r.stdout || r.stderr).slice(0, 1_000)}`
              )
              .join("\n\n")
          : undefined
      const verificationPrompt = buildGoalVerificationPrompt({
        goal: pendingGoal,
        verificationOutput: formattedReceipts,
        workspaceState:
          gitDiffExcerpt.length > 0
            ? gitDiffExcerpt
            : modifiedFiles.length > 0
              ? `Modified files: ${modifiedFiles.join(", ")}`
              : "(clean worktree)",
        runtimeState: {
          outstandingBackgroundTasks: 0,
          elapsedSeconds: pendingGoal.timeUsedSeconds,
          worktreeSnapshotDigest: currentDigest,
          worktreeDirty: resolvedSnapshot.dirty
        }
      })

      ranAsyncVerification = true
      const outcome = (yield* verifyRunner({
        goal: pendingGoal,
        cwd: resolvedSnapshot.cwd,
        snapshot: resolvedSnapshot,
        modifiedFiles,
        gitDiffExcerpt,
        checkReceipts: currentReceipts,
        verificationPrompt,
        signal: input.signal
      })) as VerifySubagentOutcome

      const postVerifyBg =
        input.outstandingBackgroundTasks !== undefined
          ? Math.max(0, Math.floor(input.outstandingBackgroundTasks))
          : self.getOutstandingBackgroundTasks()
      if (postVerifyBg > 0) {
        return rejectToActive("background tasks running", [
          {
            code: "background_tasks_running",
            summary: `${postVerifyBg} background task(s) still running after verification check; await completion first.`
          }
        ])
      }

      // Programmatic Verifier Laziness Gate (`SPEC.md` §3.4.1)
      if (
        modifiedFiles.length > 0 &&
        outcome.verifierReadCount === 0 &&
        outcome.verifierBashCheckCount === 0
      ) {
        return rejectToActive("lazy verifier rejected", [
          {
            code: "verifier_lazy",
            summary: `Programmatic laziness gate rejected completion: ${modifiedFiles.length} file(s) were modified, but verify subagent executed 0 file reads and 0 bash check commands.`,
            snapshotDigest: currentDigest,
            ...(truncateGapDetail(outcome.summary)
              ? { detail: truncateGapDetail(outcome.summary)! }
              : {})
          }
        ])
      }

      if (!outcome.passed) {
        const rawGapDetail =
          outcome.gaps && outcome.gaps.length > 0
            ? outcome.gaps.join("\n")
            : outcome.summary.trim().length > 0
              ? outcome.summary.trim()
              : `Verify subagent did not emit [VERIFY_PASSED] (reads=${outcome.verifierReadCount}, bashChecks=${outcome.verifierBashCheckCount}, rounds=${outcome.roundsExecuted ?? 1}).`
        const cleanDetail =
          truncateGapDetail(rawGapDetail) ??
          `Verify subagent did not emit [VERIFY_PASSED] (reads=${outcome.verifierReadCount}, bashChecks=${outcome.verifierBashCheckCount}).`
        return rejectToActive("verifier rejected completion", [
          {
            code: "verifier_rejected",
            summary: "Independent read-only verify subagent found unmet requirements.",
            snapshotDigest: currentDigest,
            detail: cleanDetail
          }
        ])
      }
    }

    return finalizeComplete(anyDeduplicated)
  })
}

export interface GoalServiceShape {
  readonly getStore: () => GoalStore
  readonly getGoal: () => EngineGoal | undefined
  readonly getGateCache: () => GoalVerificationGateCache
  readonly getRuntimeState: (overrides?: Partial<GoalRuntimeState>) => GoalRuntimeState
  readonly createGoal: (
    objective: string,
    tokenBudgetOrOptions?: number | CreateGoalOptions
  ) => EngineGoal
  readonly editObjective: (objective: string) => EngineGoal | undefined
  readonly setStatus: (status: GoalLifecycleStatus, reason?: string) => EngineGoal | undefined
  readonly setReason: (reason: string | undefined) => EngineGoal | undefined
  readonly clearGoal: () => boolean
  readonly recordFileMutation: (filePath: string) => void
  readonly recordBlockerTurn: () => number
  readonly recordCheckReceipt: (input: {
    readonly command: string
    readonly output: GoalGateCommandOutput
    readonly snapshotDigest?: string | undefined
    readonly cwd?: string | undefined
    readonly snapshotOptions?: ComputeGitWorktreeSnapshotOptions | undefined
  }) => GoalGateEvaluationRecord
  readonly evaluateVerificationGate: (options: {
    readonly cwd: string
    readonly command: string
    readonly snapshot?: GitWorktreeSnapshot | undefined
    readonly snapshotOptions?: ComputeGitWorktreeSnapshotOptions | undefined
    readonly runCommand: (command: string, cwd: string) => Effect.Effect<GoalGateCommandOutput>
  }) => Effect.Effect<GoalGateEvaluationRecord>
  readonly accountTurnUsage: (delta: GoalTurnUsageDelta) => GoalTurnAccountingResult
  readonly updateGoal: (input: UpdateGoalInput) => Effect.Effect<UpdateGoalResult>
  readonly subscribe: (listener: () => void) => () => void
}

export class GoalService extends Context.Service<GoalService, GoalServiceShape>()(
  "@openagentsinc/agent/psionic-engine/GoalService"
) {}

export interface GoalServiceOptions {
  readonly sessionId?: string | undefined
  readonly homeDir?: string | undefined
  readonly persist?: boolean | undefined
  readonly cwd?: string | (() => string | undefined) | undefined
  readonly snapshotOptions?: ComputeGitWorktreeSnapshotOptions | undefined
  readonly verifyInferenceTarget?:
    | VerifyInferenceTarget
    | (() => VerifyInferenceTarget | undefined)
    | undefined
  readonly runVerificationCommand?:
    | ((command: string, cwd: string) => Effect.Effect<GoalGateCommandOutput>)
    | undefined
  readonly runVerifySubagent?:
    | ((req: VerifySubagentRequest) => Effect.Effect<VerifySubagentOutcome>)
    | undefined
}

export function makeGoalServiceShapeFromStore(store: GoalStore): GoalServiceShape {
  return {
    getStore: () => store,
    getGoal: () => store.getGoal(),
    getGateCache: () => store.getGateCache(),
    getRuntimeState: (overrides) => store.getRuntimeState(overrides),
    createGoal: (objective, opts) => store.createGoal(objective, opts),
    editObjective: (objective) => store.editObjective(objective),
    setStatus: (status, reason) => store.setStatus(status, reason),
    setReason: (reason) => store.setReason(reason),
    clearGoal: () => store.clearGoal(),
    recordFileMutation: (filePath) => store.recordFileMutation(filePath),
    recordBlockerTurn: () => store.recordBlockerTurn(),
    recordCheckReceipt: (input) => store.recordCheckReceipt(input),
    evaluateVerificationGate: (options) => store.evaluateVerificationGateEffect(options),
    accountTurnUsage: (delta) => store.accountTurnUsage(delta),
    updateGoal: (input) => store.updateGoalEffect(store, input),
    subscribe: (listener) => store.subscribe(listener)
  }
}
