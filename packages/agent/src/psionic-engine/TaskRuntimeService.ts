/**
 * Effect-scoped `TaskRuntime` & `TaskRuntimeService` (`FiberMap` + `PubSub` + `Scope`)
 * for `PsionicEngine` (`#14899`).
 *
 * Manages background execution across five task kinds (`local_bash`, `local_agent`,
 * `mcp_task`, `systemone_review`, `local_workflow`) with:
 * - Deterministic `Scope` + `FiberMap` supervision and child process-group reaping (`SIGTERM` -> `SIGKILL`)
 * - Session-scoped `0o600` disk output files (`O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW`) + `ShellOutputWatchdog`
 * - `promoteAllForegroundTasks()` (`Ctrl+B` `backgroundAll` semantics) + `hasForegroundTask()` + `getRunningBackgroundBashCount()`
 * - 45s zero-growth interactive-prompt stall watchdog (`(y/n)`, `[Y/n]`, `Continue?`, `Overwrite?`, `Password:`)
 * - Atomic-CAS `<task-notification>` delivery queue + `PubSub` wakeup transitions for `SessionHost`
 *
 * Pure local core — zero cloud imports, zero interior `Effect.runPromise`, zero `new Promise`.
 */
import { spawn } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import { unsealSessionShimDirForCleanup } from "../sandbox/hostShellSandbox.ts"
import { makeLocationNode, withoutParentSpan } from "@openagentsinc/shared/effect"
import * as Clock from "effect/Clock"
import * as Context from "effect/Context"
import * as Deferred from "effect/Deferred"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Fiber from "effect/Fiber"
import * as FiberMap from "effect/FiberMap"
import * as FiberSet from "effect/FiberSet"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as PubSub from "effect/PubSub"
import * as Scheduler from "effect/Scheduler"
import * as Scope from "effect/Scope"
import { DEFAULT_MAX_SHELL_OUTPUT_BYTES } from "../sandbox/hostShellSandbox.ts"
import { ShellOutputWatchdog } from "../sandbox/shellOutputWatchdog.ts"
import {
  makeAgentId,
  makeSessionId,
  makeTaskId,
  type AgentId,
  type SessionId,
  type TaskId
} from "./contracts.ts"
import { SessionEventBusConfig, SessionEventBusConfigNode } from "./SessionEventBus.ts"
import {
  DEFAULT_INTERACTIVE_PROMPT_STALL_MS,
  DEFAULT_NOTIFICATION_TAIL_BYTES,
  DEFAULT_PROCESS_GROUP_GRACE_MS,
  DEFAULT_READ_DELTA_MAX_BYTES,
  applyParallelWorkerCapToEnv,
  captureProcessIdentity,
  forceKillVerifiedProcessTree,
  formatTaskNotification,
  formatTaskNotificationsBlock,
  getGlobalTaskParallelWorkerCap,
  isProcessAlive,
  isProcessGroupAlive,
  isProcessOrGroupAlive,
  isVerifiedProcessOrGroupAlive,
  looksLikeInteractiveShellPrompt,
  OPEN_NOFOLLOW,
  openExclusiveTaskOutputFile,
  readTailSafe,
  resolveDefaultTasksDir,
  sendProcessGroupSignal,
  sendVerifiedProcessGroupSignal,
  setGlobalTaskParallelWorkerCapResolver,
  snapshotTask,
  terminateProcessGroup,
  terminateProcessGroupEffect,
  terminateVerifiedProcessGroupEffect,
  type AttachedPromotedBashHandle,
  type AttachPromotedBashInput,
  type BackgroundTaskKind,
  type BackgroundTaskStatus,
  type BashProcessExit,
  type ForegroundTaskHandle,
  type LaunchLocalBashInput,
  type LocalAgentTaskState,
  type LocalBashTaskState,
  type LocalWorkflowTaskState,
  type McpTaskState,
  type MutableTaskRecord,
  type ProcessIdentity,
  type ProcessIdentityProbeDeps,
  type PromotedForegroundTaskResult,
  type StopTaskResult,
  type SystemOneReviewTaskState,
  type TaskNotification,
  type TaskNotificationStatus,
  type TaskOutputDelta,
  type TaskRuntimeFiberCore,
  type TaskRuntimeOptions,
  type TaskState
} from "./taskRuntimeHelpers.ts"

export {
  DEFAULT_INTERACTIVE_PROMPT_STALL_MS,
  applyParallelWorkerCapToEnv,
  formatTaskNotification,
  formatTaskNotificationsBlock,
  getGlobalTaskParallelWorkerCap,
  isProcessAlive,
  isProcessGroupAlive,
  isProcessOrGroupAlive,
  isVerifiedProcessOrGroupAlive,
  looksLikeInteractiveShellPrompt,
  resolveDefaultTasksDir,
  sendProcessGroupSignal,
  sendVerifiedProcessGroupSignal,
  setGlobalTaskParallelWorkerCapResolver,
  terminateProcessGroup,
  terminateProcessGroupEffect,
  terminateVerifiedProcessGroupEffect,
  type AttachedPromotedBashHandle,
  type AttachPromotedBashInput,
  type BackgroundTaskKind,
  type BackgroundTaskStatus,
  type ForegroundTaskHandle,
  type LaunchLocalBashInput,
  type LocalAgentTaskState,
  type LocalBashTaskState,
  type LocalWorkflowTaskState,
  type McpTaskState,
  type ProcessIdentity,
  type ProcessIdentityProbeDeps,
  type PromotedForegroundTaskResult,
  type StopTaskResult,
  type SystemOneReviewTaskState,
  type TaskNotification,
  type TaskNotificationStatus,
  type TaskOutputDelta,
  type TaskRuntimeOptions,
  type TaskState
}

export class TaskRuntime {
  static readonly makeScoped = Effect.fn("PsionicEngine.TaskRuntime.makeScoped")(function* (
    options: TaskRuntimeOptions
  ) {
    const ambientContext = yield* Effect.context<never>()
    const parentScope = yield* Scope.Scope
    return new TaskRuntime({
      ...options,
      ambientContext,
      parentScope
    })
  })

  private readonly sessionId: SessionId
  private readonly defaultOwnerAgentId: AgentId
  private readonly tasksDir: string
  private readonly maxOutputBytes: number
  private readonly sharedWatchdog: ShellOutputWatchdog | undefined
  private ownedWatchdog: ShellOutputWatchdog | undefined
  private readonly processGroupGraceMs: number
  private readonly interactivePromptStallMs: number
  private readonly resolveParallelWorkerCap: (() => number | undefined) | undefined
  private readonly processIdentityDeps: ProcessIdentityProbeDeps | undefined
  private readonly onTaskUpdate: ((task: TaskState) => void) | undefined
  private readonly onForegroundChange: ((hasForeground: boolean) => void) | undefined

  private readonly ambientContext: Context.Context<never>
  private readonly scope: Scope.Closeable
  private readonly fiberMap: FiberMap.FiberMap<TaskId, void, never>
  private readonly forkIntoMap: TaskRuntimeFiberCore["forkIntoMap"]
  private readonly runScopedPromise: TaskRuntimeFiberCore["runScopedPromise"]
  private readonly updatesPubSub: PubSub.PubSub<TaskState>
  private readonly tasks = new Map<TaskId, MutableTaskRecord>()
  private readonly pendingPromptStallWarnings: Array<TaskNotification> = []
  private readonly stopControls = new Map<TaskId, () => void>()
  private readonly drainEffects = new Map<TaskId, () => Effect.Effect<void>>()
  private readonly activePids = new Map<TaskId, number>()
  private readonly activeIdentities = new Map<TaskId, ProcessIdentity>()
  private readonly foregroundHandles: Array<ForegroundTaskHandle> = []
  private currentTurnNumber = 0
  private promotingTurnOverride: number | undefined
  private seq = 0
  private disposed = false
  private disposePromise: Promise<void> | undefined

  constructor(options: TaskRuntimeOptions) {
    this.sessionId = makeSessionId(String(options.sessionId))
    this.defaultOwnerAgentId = makeAgentId(String(options.defaultOwnerAgentId ?? "psionic-main"))
    this.tasksDir = options.tasksDir ?? resolveDefaultTasksDir(this.sessionId, options.homeDir)
    this.maxOutputBytes = Math.max(4096, options.maxOutputBytes ?? DEFAULT_MAX_SHELL_OUTPUT_BYTES)
    this.sharedWatchdog = options.watchdog
    this.processGroupGraceMs = Math.max(
      20,
      options.processGroupGraceMs ?? DEFAULT_PROCESS_GROUP_GRACE_MS
    )
    this.interactivePromptStallMs =
      options.interactivePromptStallMs !== undefined
        ? Math.max(0, Math.floor(options.interactivePromptStallMs))
        : DEFAULT_INTERACTIVE_PROMPT_STALL_MS
    this.resolveParallelWorkerCap = options.resolveParallelWorkerCap
    this.processIdentityDeps = options.processIdentityDeps
    this.onTaskUpdate = options.onTaskUpdate
    this.onForegroundChange = options.onForegroundChange
    this.ambientContext = options.ambientContext ?? Context.empty()

    const self = this
    const initCore = Effect.gen(function* () {
      const scope = options.parentScope
        ? yield* Scope.fork(options.parentScope, "sequential")
        : yield* Scope.make("sequential")

      const helperSet = yield* Effect.provideService(
        FiberSet.make<unknown, unknown>(),
        Scope.Scope,
        scope
      )
      const helperRunPromise =
        yield* FiberSet.runtimePromise(helperSet)<never>().pipe(withoutParentSpan)

      const updatesPubSub = yield* PubSub.unbounded<TaskState>()
      yield* Scope.addFinalizer(scope, PubSub.shutdown(updatesPubSub))

      yield* Scope.addFinalizer(
        scope,
        Effect.gen(function* () {
          const targets = new Map<number, ProcessIdentity | undefined>()
          for (const [taskId, pid] of self.activePids.entries()) {
            targets.set(pid, self.activeIdentities.get(taskId))
          }
          for (const rec of self.tasks.values()) {
            if (rec.status === "running") {
              if (rec.pid !== undefined && !targets.has(rec.pid)) {
                targets.set(rec.pid, rec.processIdentity)
              }
              self.markTerminal(rec, "stopped")
            }
          }
          self.activePids.clear()
          self.activeIdentities.clear()
          if (targets.size > 0) {
            yield* Effect.forEach(
              [...targets.entries()],
              ([pid, identity]) =>
                terminateVerifiedProcessGroupEffect(
                  pid,
                  identity,
                  self.processGroupGraceMs,
                  self.processIdentityDeps
                ),
              { concurrency: "unbounded", discard: true }
            )
          }
          if (self.ownedWatchdog) {
            self.ownedWatchdog.dispose()
            self.ownedWatchdog = undefined
          }
        })
      )

      const fiberMap = yield* Effect.provideService(
        FiberMap.make<TaskId, void, never>(),
        Scope.Scope,
        scope
      )
      const forkIntoMap = yield* FiberMap.runtime(fiberMap)<never>().pipe(
        withoutParentSpan,
        Effect.provideService(Scheduler.PreventSchedulerYield, false)
      )

      yield* Scope.addFinalizer(
        scope,
        Effect.sync(() => {
          self.disposed = true
          const hadFg = self.foregroundHandles.length > 0
          self.foregroundHandles.length = 0
          if (hadFg) {
            try {
              self.onForegroundChange?.(false)
            } catch {
              // Ignore observer error
            }
          }
          for (const control of [...self.stopControls.values()]) {
            try {
              control()
            } catch {
              // Best-effort stop hook
            }
          }
          self.stopControls.clear()
        })
      )

      return {
        scope,
        fiberMap,
        forkIntoMap,
        runScopedPromise: <A, E>(eff: Effect.Effect<A, E>) => helperRunPromise(eff) as Promise<A>,
        updatesPubSub
      } satisfies TaskRuntimeFiberCore
    })

    const core = Effect.runSyncWith(this.ambientContext)(
      Effect.provideService(initCore, Scheduler.PreventSchedulerYield, true)
    )
    this.scope = core.scope
    this.fiberMap = core.fiberMap
    this.forkIntoMap = core.forkIntoMap
    this.runScopedPromise = core.runScopedPromise
    this.updatesPubSub = core.updatesPubSub
  }

  getTasksDir(): string {
    return this.tasksDir
  }

  getSessionId(): SessionId {
    return this.sessionId
  }

  setCurrentTurnNumber(turnNumber: number): void {
    if (Number.isFinite(turnNumber) && turnNumber >= 0) {
      this.currentTurnNumber = Math.floor(turnNumber)
    }
  }

  getCurrentTurnNumber(): number {
    return this.currentTurnNumber
  }

  isDisposed(): boolean {
    return this.disposed || this.fiberMap.state._tag === "Closed"
  }

  getActiveFiberCount(): number {
    return this.fiberMap.state._tag === "Open" ? this.fiberMap.state.fibers.size : 0
  }

  getActiveChildPids(): ReadonlyArray<number> {
    return [...this.activePids.values()]
  }

  getRunningTaskCount(): number {
    let count = 0
    for (const rec of this.tasks.values()) {
      if (rec.status === "running") count += 1
    }
    return count
  }

  getRunningBackgroundBashCount(): number {
    let count = 0
    for (const rec of this.tasks.values()) {
      if (rec.status === "running" && rec.kind === "local_bash") {
        count += 1
      }
    }
    return count
  }

  subscribeUpdatesEffect(): Effect.Effect<PubSub.Subscription<TaskState>, never, Scope.Scope> {
    return PubSub.subscribe(this.updatesPubSub)
  }

  subscribe(listener: () => void): () => void {
    if (this.isDisposed() || PubSub.isShutdownUnsafe(this.updatesPubSub)) {
      return () => {}
    }
    const subScope = Scope.forkUnsafe(this.scope, "sequential")
    const subscription = Effect.runSyncWith(this.ambientContext)(
      Effect.provideService(
        Effect.provideService(PubSub.subscribe(this.updatesPubSub), Scope.Scope, subScope),
        Scheduler.PreventSchedulerYield,
        true
      )
    )
    const pump = Effect.gen(function* () {
      while (true) {
        yield* PubSub.take(subscription)
        yield* Effect.sync(() => {
          try {
            listener()
          } catch {
            // Ignore observer errors
          }
        })
      }
    }).pipe(Effect.ignore)
    Effect.runForkWith(this.ambientContext)(Effect.forkIn(pump, subScope))
    let closed = false
    return () => {
      if (closed) return
      closed = true
      Effect.runForkWith(this.ambientContext)(Scope.close(subScope, Exit.void).pipe(Effect.ignore))
    }
  }

  private notifyUpdate(rec: MutableTaskRecord): void {
    const snap = snapshotTask(rec)
    try {
      this.onTaskUpdate?.(snap)
    } catch {
      // Never break task lifecycle on observer callback failure
    }
    if (!PubSub.isShutdownUnsafe(this.updatesPubSub)) {
      PubSub.publishUnsafe(this.updatesPubSub, snap)
    }
  }

  private getOrCreateWatchdog(override?: ShellOutputWatchdog): ShellOutputWatchdog {
    if (override) return override
    if (this.sharedWatchdog) return this.sharedWatchdog
    if (!this.ownedWatchdog) {
      this.ownedWatchdog = new ShellOutputWatchdog({
        maxOutputBytes: this.maxOutputBytes,
        pollIntervalMs: 50,
        shellOutputDirs: []
      })
    }
    return this.ownedWatchdog
  }

  private allocateTaskId(kind: BackgroundTaskKind): TaskId {
    this.seq += 1
    const prefix =
      kind === "local_bash"
        ? "bash"
        : kind === "local_agent"
          ? "agent"
          : kind === "mcp_task"
            ? "mcp"
            : kind === "systemone_review"
              ? "review"
              : "workflow"
    const rand = crypto.randomBytes(3).toString("hex")
    return makeTaskId(`task_${prefix}_${this.seq}_${rand}`)
  }

  private createTaskRecordAndFile(input: {
    readonly kind: BackgroundTaskKind
    readonly label: string
    readonly ownerAgentId?: AgentId | string | undefined
    readonly turnNumber?: number | undefined
    readonly startedAtMs?: number | undefined
    readonly pid?: number | undefined
    readonly command?: string | undefined
    readonly cwd?: string | undefined
    readonly subagentId?: AgentId | undefined
    readonly serverName?: string | undefined
    readonly toolName?: string | undefined
    readonly suppressNotification?: boolean | undefined
  }): { readonly record: MutableTaskRecord; readonly fd: number } {
    if (this.isDisposed()) {
      throw new Error("TaskRuntime is disposed; cannot launch new background tasks.")
    }
    const id = this.allocateTaskId(input.kind)
    const outputFile = path.join(this.tasksDir, `${id}.log`)
    const fd = openExclusiveTaskOutputFile(outputFile)
    const ownerAgentId =
      input.ownerAgentId !== undefined
        ? makeAgentId(String(input.ownerAgentId))
        : this.defaultOwnerAgentId
    const nowMs =
      input.startedAtMs !== undefined && Number.isFinite(input.startedAtMs)
        ? Math.floor(input.startedAtMs)
        : Date.now()
    const resolvedTurnNumber =
      input.turnNumber !== undefined && Number.isFinite(input.turnNumber) && input.turnNumber >= 0
        ? Math.floor(input.turnNumber)
        : this.promotingTurnOverride !== undefined
          ? this.promotingTurnOverride
          : this.currentTurnNumber > 0
            ? this.currentTurnNumber
            : undefined
    const record: MutableTaskRecord = {
      id,
      kind: input.kind,
      status: "running",
      label: input.label.trim() || input.kind,
      ownerAgentId,
      outputFile,
      outputOffset: 0,
      startedAt: nowMs,
      startedAtMs: nowMs,
      ...(resolvedTurnNumber !== undefined ? { turnNumber: resolvedTurnNumber } : {}),
      notified: input.suppressNotification === true,
      ...(input.pid !== undefined ? { pid: input.pid } : {}),
      ...(input.command !== undefined ? { command: input.command } : {}),
      ...(input.cwd !== undefined ? { cwd: input.cwd } : {}),
      ...(input.subagentId !== undefined ? { subagentId: input.subagentId } : {}),
      ...(input.serverName !== undefined ? { serverName: input.serverName } : {}),
      ...(input.toolName !== undefined ? { toolName: input.toolName } : {})
    }
    this.tasks.set(id, record)
    if (input.pid !== undefined) {
      this.activePids.set(id, input.pid)
    }
    this.notifyUpdate(record)
    return { record, fd }
  }

  private markTerminal(
    record: MutableTaskRecord,
    status: Exclude<BackgroundTaskStatus, "running">,
    details: {
      readonly exitCode?: number | null | undefined
      readonly error?: string | undefined
      readonly suppressNotification?: boolean | undefined
    } = {}
  ): void {
    if (record.status !== "running") return
    record.status = status
    record.finishedAt = Date.now()
    if (details.exitCode !== undefined) {
      record.exitCode = details.exitCode
    }
    if (details.error !== undefined) {
      record.error = details.error
    }
    if (details.suppressNotification === true) {
      record.notified = true
    }
    this.activePids.delete(record.id)
    this.stopControls.delete(record.id)
    this.drainEffects.delete(record.id)
    this.notifyUpdate(record)
  }

  private buildInteractivePromptWatchdogEffect(
    record: MutableTaskRecord,
    getWrittenBytes: () => number
  ): Effect.Effect<void> {
    if (this.interactivePromptStallMs <= 0) {
      return Effect.never
    }
    const self = this
    const pollMs = Math.max(20, Math.min(2_500, Math.floor(this.interactivePromptStallMs / 4)))
    return Effect.gen(function* () {
      let lastBytes = getWrittenBytes()
      let lastGrowthMs = yield* Clock.currentTimeMillis
      while (record.status === "running" && !record.promptStallNotified) {
        yield* Effect.sleep(Duration.millis(pollMs))
        if (record.status !== "running" || record.promptStallNotified) break
        const nowMs = yield* Clock.currentTimeMillis
        const currentBytes = getWrittenBytes()
        if (currentBytes !== lastBytes) {
          lastBytes = currentBytes
          lastGrowthMs = nowMs
          continue
        }
        if (nowMs - lastGrowthMs < self.interactivePromptStallMs) {
          continue
        }
        const tail = readTailSafe(record.outputFile, DEFAULT_NOTIFICATION_TAIL_BYTES)
        if (looksLikeInteractiveShellPrompt(tail)) {
          record.promptStallNotified = true
          self.pendingPromptStallWarnings.push({
            taskId: record.id,
            kind: record.kind,
            status: "stalled_prompt",
            label: record.label,
            ownerAgentId: record.ownerAgentId,
            outputFile: record.outputFile,
            error: `Background command produced no output for ${Math.round((nowMs - lastGrowthMs) / 1000)}s and appears blocked on an interactive stdin prompt. Stop the task and re-run with non-interactive flags (e.g. --yes, -y, CI=1).`,
            tailPreview: tail,
            startedAt: record.startedAt,
            finishedAt: nowMs
          })
          self.notifyUpdate(record)
          break
        }
      }
    }).pipe(Effect.ignore)
  }

  private forkScopedTask(
    taskId: TaskId,
    effect: Effect.Effect<void, never, never>,
    onStop?: () => void
  ): Fiber.Fiber<void, never> {
    if (onStop) {
      this.stopControls.set(taskId, onStop)
    }
    const wrapped = effect.pipe(
      Effect.onInterrupt(() =>
        Effect.sync(() => {
          const rec = this.tasks.get(taskId)
          const pid = this.activePids.get(taskId) ?? rec?.pid
          const identity = this.activeIdentities.get(taskId) ?? rec?.processIdentity
          try {
            onStop?.()
          } catch {
            // Best-effort stop hook
          }
          if (pid !== undefined) {
            sendVerifiedProcessGroupSignal(pid, identity, "SIGTERM", this.processIdentityDeps)
          }
          if (rec && rec.status === "running") {
            this.markTerminal(rec, "stopped")
          }
        })
      ),
      Effect.ensuring(
        Effect.sync(() => {
          this.stopControls.delete(taskId)
          this.drainEffects.delete(taskId)
          this.activePids.delete(taskId)
          this.activeIdentities.delete(taskId)
        })
      )
    )
    return this.forkIntoMap(taskId, wrapped)
  }

  launchLocalBash(input: LaunchLocalBashInput): LocalBashTaskState {
    const label =
      input.label?.trim() || input.command.replace(/\s+/g, " ").trim().slice(0, 80) || "bash"
    const { record, fd } = this.createTaskRecordAndFile({
      kind: "local_bash",
      label,
      ownerAgentId: input.ownerAgentId,
      turnNumber: input.turnNumber,
      startedAtMs: input.startedAtMs,
      command: input.command,
      cwd: input.cwd
    })

    const watchdog = this.getOrCreateWatchdog(input.watchdog)
    const maxBytes = Math.min(
      input.maxOutputBytes ?? this.maxOutputBytes,
      watchdog.getMaxOutputBytes()
    )

    let outFd: number | null = fd
    let writtenBytes = 0
    let watchdogTriggered = false
    let watchdogBytesObserved = 0
    let childPid: number | undefined
    let stopRequested = false

    const closeFd = (): void => {
      if (outFd !== null) {
        const current = outFd
        outFd = null
        try {
          fs.closeSync(current)
        } catch {
          // Ignore close errors
        }
      }
    }

    const cleanupTempFiles = (): void => {
      if (!input.cleanupFilesOnExit) return
      for (const f of input.cleanupFilesOnExit) {
        if (!f) continue
        try {
          if (f.endsWith(`${path.sep}shims`)) {
            unsealSessionShimDirForCleanup(f)
          } else {
            fs.rmSync(f, { force: true })
          }
        } catch {
          // Best-effort cleanup
        }
      }
    }

    const useProcessGroup = process.platform !== "win32"
    const spawnArgs =
      input.shellArgs && input.shellArgs.length > 0
        ? [...input.shellArgs, input.command]
        : [input.shellFlag, input.command]
    const workerCap = this.resolveParallelWorkerCap?.() ?? getGlobalTaskParallelWorkerCap()
    const effectiveEnv = applyParallelWorkerCapToEnv(input.env ?? process.env, workerCap)
    const child = spawn(input.shell, spawnArgs, {
      cwd: input.cwd,
      env: effectiveEnv,
      detached: useProcessGroup,
      stdio: ["ignore", "pipe", "pipe"]
    })

    let childIdentity: ProcessIdentity | undefined
    if (child.pid !== undefined) {
      childPid = child.pid
      record.pid = child.pid
      childIdentity = captureProcessIdentity(child.pid, this.processIdentityDeps)
      if (childIdentity) {
        record.processIdentity = childIdentity
        this.activeIdentities.set(record.id, childIdentity)
      }
      this.activePids.set(record.id, child.pid)
      watchdog.registerOutputFile(record.outputFile, child.pid, (ev) => {
        watchdogTriggered = true
        watchdogBytesObserved = ev.bytesObserved
      })
      this.notifyUpdate(record)
    }

    const writeChunk = (chunk: Buffer): void => {
      if (watchdogTriggered || outFd === null) return
      try {
        fs.writeSync(outFd, chunk)
        writtenBytes += chunk.byteLength
      } catch {
        // Ignore write errors after fd close
      }
      if (writtenBytes > maxBytes && !watchdogTriggered) {
        watchdog.scanOnce()
      }
    }

    child.stdout?.on("data", (chunk: Buffer | string) => {
      writeChunk(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
    })
    child.stderr?.on("data", (chunk: Buffer | string) => {
      writeChunk(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
    })

    const requestStop = (): void => {
      stopRequested = true
      if (childPid !== undefined) {
        sendVerifiedProcessGroupSignal(
          childPid,
          childIdentity ?? record.processIdentity,
          "SIGTERM",
          this.processIdentityDeps
        )
      } else {
        try {
          child.kill("SIGTERM")
        } catch {
          // Already exited
        }
      }
    }

    const waitForExitEffect = Effect.callback<BashProcessExit>((resume) => {
      let settled = false
      const settle = (
        exitCode: number | null,
        signal: NodeJS.Signals | null,
        error?: string
      ): void => {
        if (settled) return
        settled = true
        resume(Effect.succeed({ exitCode, signal, ...(error ? { error } : {}) }))
      }
      const onError = (err: Error) => settle(null, null, err.message)
      const onClose = (code: number | null, sig: NodeJS.Signals | null) => settle(code, sig)
      child.on("error", onError)
      child.on("close", onClose)
      if (child.exitCode !== null || child.signalCode !== null) {
        settle(child.exitCode, child.signalCode)
      }
      return Effect.sync(() => {
        child.off("error", onError)
        child.off("close", onClose)
      })
    })

    const promptWatchdog = this.buildInteractivePromptWatchdogEffect(record, () => writtenBytes)

    const taskEffect = waitForExitEffect.pipe(
      Effect.raceFirst(
        promptWatchdog.pipe(Effect.andThen(Effect.never as Effect.Effect<BashProcessExit>))
      ),
      Effect.flatMap((res) =>
        Effect.sync(() => {
          closeFd()
          watchdog.unregisterOutputFile(record.outputFile)
          cleanupTempFiles()
          if (stopRequested || record.status === "stopped") {
            this.markTerminal(record, "stopped", { exitCode: res.exitCode })
            return
          }
          if (watchdogTriggered) {
            this.markTerminal(record, "failed", {
              exitCode: res.exitCode,
              error: `ShellOutputWatchdog terminated runaway process group (observed ${watchdogBytesObserved} bytes > ${maxBytes} bytes).`
            })
            return
          }
          if (res.error) {
            this.markTerminal(record, "failed", { exitCode: res.exitCode, error: res.error })
            return
          }
          if (res.exitCode === 0) {
            this.markTerminal(record, "completed", { exitCode: 0 })
          } else {
            const reason =
              res.exitCode !== null
                ? `Command exited with code ${res.exitCode}`
                : `Command terminated by signal ${res.signal ?? "unknown"}`
            this.markTerminal(record, "failed", {
              exitCode: res.exitCode,
              error: reason
            })
          }
        })
      ),
      Effect.ensuring(
        Effect.sync(() => {
          closeFd()
          watchdog.unregisterOutputFile(record.outputFile)
          cleanupTempFiles()
        })
      )
    )

    this.forkScopedTask(record.id, taskEffect, requestStop)
    return snapshotTask(record) as LocalBashTaskState
  }

  attachPromotedLocalBash(input: AttachPromotedBashInput): AttachedPromotedBashHandle {
    const { record, fd } = this.createTaskRecordAndFile({
      kind: "local_bash",
      label: input.label,
      ownerAgentId: input.ownerAgentId,
      turnNumber: input.turnNumber,
      startedAtMs: input.startedAtMs,
      pid: input.pid,
      command: input.command,
      cwd: input.cwd
    })

    const watchdog = this.getOrCreateWatchdog(input.watchdog)
    const maxBytes = Math.min(
      input.maxOutputBytes ?? this.maxOutputBytes,
      watchdog.getMaxOutputBytes()
    )

    let outFd: number | null = fd
    let writtenBytes = 0
    let watchdogTriggered = false
    let watchdogBytesObserved = 0
    let terminateFn: (() => void) | undefined
    let stopRequested = false

    const closeFd = (): void => {
      if (outFd !== null) {
        const current = outFd
        outFd = null
        try {
          fs.closeSync(current)
        } catch {
          // Ignore close errors
        }
      }
    }

    const cleanupTempFiles = (): void => {
      if (!input.cleanupFilesOnExit) return
      for (const f of input.cleanupFilesOnExit) {
        if (!f) continue
        try {
          if (f.endsWith(`${path.sep}shims`)) {
            unsealSessionShimDirForCleanup(f)
          } else {
            fs.rmSync(f, { force: true })
          }
        } catch {
          // Best-effort cleanup
        }
      }
    }

    if (input.pid !== undefined) {
      const promotedIdentity = captureProcessIdentity(input.pid, this.processIdentityDeps)
      if (promotedIdentity) {
        record.processIdentity = promotedIdentity
        this.activeIdentities.set(record.id, promotedIdentity)
      }
      watchdog.registerOutputFile(record.outputFile, input.pid, (ev) => {
        watchdogTriggered = true
        watchdogBytesObserved = ev.bytesObserved
      })
    }

    const completionDeferred = Deferred.makeUnsafe<BashProcessExit>()

    const requestStop = (): void => {
      stopRequested = true
      terminateFn?.()
      const pid = this.activePids.get(record.id) ?? record.pid
      const identity = this.activeIdentities.get(record.id) ?? record.processIdentity
      if (pid !== undefined) {
        sendVerifiedProcessGroupSignal(pid, identity, "SIGTERM", this.processIdentityDeps)
      }
    }

    const promptWatchdog = this.buildInteractivePromptWatchdogEffect(record, () => writtenBytes)

    const taskEffect = Deferred.await(completionDeferred).pipe(
      Effect.raceFirst(
        promptWatchdog.pipe(Effect.andThen(Effect.never as Effect.Effect<BashProcessExit>))
      ),
      Effect.flatMap((res) =>
        Effect.sync(() => {
          closeFd()
          watchdog.unregisterOutputFile(record.outputFile)
          cleanupTempFiles()
          if (stopRequested || record.status === "stopped") {
            this.markTerminal(record, "stopped", { exitCode: res.exitCode })
            return
          }
          if (watchdogTriggered || res.watchdogTriggered) {
            this.markTerminal(record, "failed", {
              exitCode: res.exitCode,
              error: `ShellOutputWatchdog terminated runaway process group (observed ${watchdogBytesObserved} bytes > ${maxBytes} bytes).`
            })
            return
          }
          if (res.error) {
            this.markTerminal(record, "failed", { exitCode: res.exitCode, error: res.error })
            return
          }
          if (res.exitCode === 0) {
            this.markTerminal(record, "completed", { exitCode: 0 })
          } else {
            const reason =
              res.exitCode !== null
                ? `Command exited with code ${res.exitCode}`
                : `Command terminated by signal ${res.signal ?? "unknown"}`
            this.markTerminal(record, "failed", { exitCode: res.exitCode, error: reason })
          }
        })
      ),
      Effect.ensuring(
        Effect.sync(() => {
          closeFd()
          watchdog.unregisterOutputFile(record.outputFile)
          cleanupTempFiles()
        })
      )
    )

    this.forkScopedTask(record.id, taskEffect, requestStop)

    return {
      task: snapshotTask(record) as LocalBashTaskState,
      appendOutput: (chunk) => {
        if (watchdogTriggered || outFd === null) return
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, "utf8")
        try {
          fs.writeSync(outFd, buf)
          writtenBytes += buf.byteLength
        } catch {
          // Ignore writes after close
        }
        if (writtenBytes > maxBytes && !watchdogTriggered) {
          watchdog.scanOnce()
        }
      },
      registerProcessControl: (control) => {
        terminateFn = control.terminate
        if (control.pid !== undefined) {
          record.pid = control.pid
          const ctrlIdentity = captureProcessIdentity(control.pid, this.processIdentityDeps)
          if (ctrlIdentity) {
            record.processIdentity = ctrlIdentity
            this.activeIdentities.set(record.id, ctrlIdentity)
          }
          this.activePids.set(record.id, control.pid)
          watchdog.registerOutputFile(record.outputFile, control.pid, (ev) => {
            watchdogTriggered = true
            watchdogBytesObserved = ev.bytesObserved
          })
          this.notifyUpdate(record)
        }
      },
      complete: (res) => {
        Deferred.doneUnsafe(completionDeferred, Exit.succeed(res))
      }
    }
  }

  launchEffectTask(input: {
    readonly kind: Exclude<BackgroundTaskKind, "local_bash">
    readonly label: string
    readonly ownerAgentId?: AgentId | string | undefined
    readonly turnNumber?: number | undefined
    readonly startedAtMs?: number | undefined
    readonly subagentId?: AgentId | undefined
    readonly serverName?: string | undefined
    readonly toolName?: string | undefined
    readonly onStop?: (() => void) | undefined
    readonly onDrainEffect?: (() => Effect.Effect<void>) | undefined
    readonly run: (ctx: {
      readonly taskId: TaskId
      readonly outputFile: string
      readonly appendOutput: (text: string) => void
      readonly signal: AbortSignal
    }) => Effect.Effect<
      {
        readonly ok: boolean
        readonly output?: string | undefined
        readonly error?: string | undefined
        readonly suppressNotification?: boolean | undefined
      },
      unknown
    >
  }): TaskState {
    const { record, fd } = this.createTaskRecordAndFile({
      kind: input.kind,
      label: input.label,
      ownerAgentId: input.ownerAgentId,
      turnNumber: input.turnNumber,
      startedAtMs: input.startedAtMs,
      subagentId: input.subagentId,
      serverName: input.serverName,
      toolName: input.toolName
    })
    if (input.onDrainEffect) {
      this.drainEffects.set(record.id, input.onDrainEffect)
    }

    let outFd: number | null = fd
    const abortController = new AbortController()
    let stopRequested = false

    const closeFd = (): void => {
      if (outFd !== null) {
        const current = outFd
        outFd = null
        try {
          fs.closeSync(current)
        } catch {
          // Ignore close errors
        }
      }
    }

    const appendOutput = (text: string): void => {
      if (outFd === null || text.length === 0) return
      try {
        fs.writeSync(outFd, text, undefined, "utf8")
      } catch {
        // Ignore writes after close
      }
    }

    const requestStop = (): void => {
      stopRequested = true
      abortController.abort()
      try {
        input.onStop?.()
      } catch {
        // Best-effort stop hook
      }
    }

    const taskEffect = Effect.suspend(() =>
      input.run({
        taskId: record.id,
        outputFile: record.outputFile,
        appendOutput,
        signal: abortController.signal
      })
    ).pipe(
      Effect.match({
        onSuccess: (res) => {
          if (res.output && res.output.length > 0) {
            appendOutput(res.output.endsWith("\n") ? res.output : `${res.output}\n`)
          }
          closeFd()
          if (stopRequested || abortController.signal.aborted || record.status === "stopped") {
            this.markTerminal(record, "stopped")
            return
          }
          if (res.ok) {
            this.markTerminal(record, "completed", {
              exitCode: 0,
              suppressNotification: res.suppressNotification
            })
          } else {
            this.markTerminal(record, "failed", {
              exitCode: 1,
              error: res.error ?? "Background task failed",
              suppressNotification: res.suppressNotification
            })
          }
        },
        onFailure: (err) => {
          const message = err instanceof Error ? err.message : String(err)
          appendOutput(`Error: ${message}\n`)
          closeFd()
          if (stopRequested || abortController.signal.aborted || record.status === "stopped") {
            this.markTerminal(record, "stopped")
          } else {
            this.markTerminal(record, "failed", { exitCode: 1, error: message })
          }
        }
      }),
      Effect.ensuring(
        Effect.sync(() => {
          closeFd()
        })
      )
    )

    this.forkScopedTask(record.id, taskEffect, requestStop)
    return snapshotTask(record)
  }

  getTask(taskId: TaskId | string): TaskState | undefined {
    const clean = String(taskId).trim()
    if (clean.length === 0) return undefined
    const rec = this.tasks.get(makeTaskId(clean))
    return rec ? snapshotTask(rec) : undefined
  }

  listTasks(filter?: {
    readonly ownerAgentId?: AgentId | string | undefined
    readonly status?: BackgroundTaskStatus | undefined
    readonly kind?: BackgroundTaskKind | undefined
    readonly afterTurn?: number | undefined
  }): ReadonlyArray<TaskState> {
    const ownerFilter =
      filter?.ownerAgentId !== undefined ? makeAgentId(String(filter.ownerAgentId)) : undefined
    return [...this.tasks.values()]
      .filter((t) => {
        if (ownerFilter !== undefined && t.ownerAgentId !== ownerFilter) return false
        if (filter?.status !== undefined && t.status !== filter.status) return false
        if (filter?.kind !== undefined && t.kind !== filter.kind) return false
        if (filter?.afterTurn !== undefined && (t.turnNumber ?? 0) <= filter.afterTurn) {
          return false
        }
        return true
      })
      .sort((a, b) => a.startedAt - b.startedAt)
      .map(snapshotTask)
  }

  hasRunningTasks(): boolean {
    for (const rec of this.tasks.values()) {
      if (rec.status === "running") return true
    }
    return false
  }

  readTaskOutputDelta(
    taskId: TaskId | string,
    maxBytes: number = DEFAULT_READ_DELTA_MAX_BYTES
  ): TaskOutputDelta | undefined {
    const clean = String(taskId).trim()
    if (clean.length === 0) return undefined
    const rec = this.tasks.get(makeTaskId(clean))
    if (!rec) return undefined

    let fd: number | null = null
    try {
      fd = fs.openSync(rec.outputFile, fs.constants.O_RDONLY | OPEN_NOFOLLOW)
      const st = fs.fstatSync(fd)
      if (!st.isFile()) {
        return {
          taskId: rec.id,
          outputFile: rec.outputFile,
          content: "",
          offset: rec.outputOffset,
          nextOffset: rec.outputOffset,
          bytesRead: 0,
          totalSize: 0,
          status: rec.status,
          eof: rec.status !== "running"
        }
      }
      const effectiveOffset = st.size < rec.outputOffset ? 0 : rec.outputOffset
      const remaining = Math.max(0, st.size - effectiveOffset)
      const cap = Math.max(1, Math.floor(maxBytes))
      const toRead = Math.min(remaining, cap)
      if (toRead === 0) {
        return {
          taskId: rec.id,
          outputFile: rec.outputFile,
          content: "",
          offset: effectiveOffset,
          nextOffset: effectiveOffset,
          bytesRead: 0,
          totalSize: st.size,
          status: rec.status,
          eof: rec.status !== "running"
        }
      }
      const buf = Buffer.alloc(toRead)
      const bytesRead = fs.readSync(fd, buf, 0, toRead, effectiveOffset)
      const nextOffset = effectiveOffset + bytesRead
      rec.outputOffset = nextOffset
      return {
        taskId: rec.id,
        outputFile: rec.outputFile,
        content: buf.subarray(0, bytesRead).toString("utf8"),
        offset: effectiveOffset,
        nextOffset,
        bytesRead,
        totalSize: st.size,
        status: rec.status,
        eof: rec.status !== "running" && nextOffset >= st.size
      }
    } finally {
      if (fd !== null) {
        try {
          fs.closeSync(fd)
        } catch {
          // Ignore close errors
        }
      }
    }
  }

  registerForegroundTask(handle: ForegroundTaskHandle): () => void {
    const wasEmpty = this.foregroundHandles.length === 0
    const capturedTurn =
      handle.turnNumber ?? (this.currentTurnNumber > 0 ? this.currentTurnNumber : undefined)
    const capturedStartedAtMs = handle.startedAtMs ?? Date.now()
    const enrichedHandle: ForegroundTaskHandle = {
      ...handle,
      ...(capturedTurn !== undefined ? { turnNumber: capturedTurn } : {}),
      startedAtMs: capturedStartedAtMs,
      promote: () => {
        const prevOverride = this.promotingTurnOverride
        this.promotingTurnOverride = capturedTurn
        try {
          const res = handle.promote()
          if (res && typeof (res as Promise<unknown>).then === "function") {
            return (res as Promise<PromotedForegroundTaskResult | undefined>).finally(() => {
              if (this.promotingTurnOverride === capturedTurn) {
                this.promotingTurnOverride = prevOverride
              }
            })
          }
          this.promotingTurnOverride = prevOverride
          return res
        } catch (err) {
          this.promotingTurnOverride = prevOverride
          throw err
        }
      }
    }
    this.foregroundHandles.push(enrichedHandle)
    if (wasEmpty) {
      try {
        this.onForegroundChange?.(true)
      } catch {
        // Ignore observer error
      }
    }
    return () => {
      const idx = this.foregroundHandles.findIndex((h) => h.id === handle.id)
      if (idx >= 0) {
        this.foregroundHandles.splice(idx, 1)
        if (this.foregroundHandles.length === 0) {
          try {
            this.onForegroundChange?.(false)
          } catch {
            // Ignore observer error
          }
        }
      }
    }
  }

  hasForegroundTask(): boolean {
    return this.foregroundHandles.length > 0
  }

  /**
   * Promote ALL active foreground `bash` and `subagent` handles in-place (`Ctrl+B` `backgroundAll`
   * semantics matching `~/work/cc`), returning all promoted task summaries in registration order.
   */
  promoteAllForegroundTasksEffect(): Effect.Effect<ReadonlyArray<PromotedForegroundTaskResult>> {
    const self = this
    return Effect.gen(function* () {
      if (self.foregroundHandles.length === 0) return []
      const handles = self.foregroundHandles.splice(0, self.foregroundHandles.length)
      try {
        self.onForegroundChange?.(false)
      } catch {
        // Ignore observer error
      }
      const promoted: Array<PromotedForegroundTaskResult> = []
      for (const handle of handles) {
        const res = yield* Effect.tryPromise({
          try: () => Promise.resolve(handle.promote()),
          catch: () => undefined
        }).pipe(Effect.orElseSucceed(() => undefined))
        if (res) {
          promoted.push(res)
        }
      }
      return promoted
    })
  }

  async promoteAllForegroundTasks(): Promise<ReadonlyArray<PromotedForegroundTaskResult>> {
    return this.runScopedPromise(this.promoteAllForegroundTasksEffect())
  }

  async promoteForegroundTask(): Promise<PromotedForegroundTaskResult | undefined> {
    while (this.foregroundHandles.length > 0) {
      const handle = this.foregroundHandles.pop()
      if (this.foregroundHandles.length === 0) {
        try {
          this.onForegroundChange?.(false)
        } catch {
          // Ignore
        }
      }
      if (!handle) break
      const promoted = await handle.promote()
      if (promoted) {
        return promoted
      }
    }
    return undefined
  }

  private compareAndSwapNotified(record: MutableTaskRecord): boolean {
    if (record.status === "running" || record.notified) {
      return false
    }
    record.notified = true
    return true
  }

  hasPendingNotifications(ownerAgentId?: AgentId | string): boolean {
    const targetOwner = ownerAgentId !== undefined ? makeAgentId(String(ownerAgentId)) : undefined
    if (
      this.pendingPromptStallWarnings.some(
        (w) => targetOwner === undefined || w.ownerAgentId === targetOwner
      )
    ) {
      return true
    }
    for (const rec of this.tasks.values()) {
      if (rec.status !== "running" && !rec.notified) {
        if (targetOwner === undefined || rec.ownerAgentId === targetOwner) {
          return true
        }
      }
    }
    return false
  }

  drainPendingNotifications(ownerAgentId?: AgentId | string): ReadonlyArray<TaskNotification> {
    const targetOwner = ownerAgentId !== undefined ? makeAgentId(String(ownerAgentId)) : undefined
    const drained: Array<TaskNotification> = []

    if (this.pendingPromptStallWarnings.length > 0) {
      const remainingWarnings: Array<TaskNotification> = []
      for (const warning of this.pendingPromptStallWarnings) {
        if (targetOwner === undefined || warning.ownerAgentId === targetOwner) {
          drained.push(warning)
        } else {
          remainingWarnings.push(warning)
        }
      }
      this.pendingPromptStallWarnings.length = 0
      this.pendingPromptStallWarnings.push(...remainingWarnings)
    }

    const candidates = [...this.tasks.values()]
      .filter((t) => {
        if (t.status === "running" || t.notified) return false
        if (targetOwner !== undefined && t.ownerAgentId !== targetOwner) return false
        return true
      })
      .sort((a, b) => (a.finishedAt ?? a.startedAt) - (b.finishedAt ?? b.startedAt))

    for (const rec of candidates) {
      if (!this.compareAndSwapNotified(rec)) continue
      const status = rec.status
      if (status === "running") continue
      drained.push({
        taskId: rec.id,
        kind: rec.kind,
        status,
        label: rec.label,
        ownerAgentId: rec.ownerAgentId,
        outputFile: rec.outputFile,
        ...(rec.exitCode !== undefined ? { exitCode: rec.exitCode } : {}),
        ...(rec.error !== undefined ? { error: rec.error } : {}),
        tailPreview: readTailSafe(rec.outputFile, DEFAULT_NOTIFICATION_TAIL_BYTES),
        startedAt: rec.startedAt,
        finishedAt: rec.finishedAt ?? Date.now()
      })
    }
    return drained
  }

  stopTask(taskId: TaskId | string): Effect.Effect<StopTaskResult> {
    const self = this
    return Effect.gen(function* () {
      const clean = String(taskId).trim()
      if (clean.length === 0) {
        return { ok: false, error: "Task ID is required." }
      }
      const id = makeTaskId(clean)
      const rec = self.tasks.get(id)
      if (!rec) {
        return { ok: false, error: `Unknown background task '${clean}'.` }
      }
      if (rec.status !== "running") {
        return {
          ok: true,
          task: snapshotTask(rec)
        }
      }

      const pid = self.activePids.get(id) ?? rec.pid
      const identity = self.activeIdentities.get(id) ?? rec.processIdentity
      const stopControl = self.stopControls.get(id)
      const drainEffect = self.drainEffects.get(id)

      self.markTerminal(rec, "stopped")

      try {
        stopControl?.()
      } catch {
        // Best-effort stop hook
      }

      if (pid !== undefined) {
        yield* terminateVerifiedProcessGroupEffect(
          pid,
          identity,
          self.processGroupGraceMs,
          self.processIdentityDeps
        )
      }

      yield* FiberMap.remove(self.fiberMap, id).pipe(Effect.ignore)
      if (drainEffect) {
        yield* drainEffect().pipe(Effect.ignore)
      }

      self.activePids.delete(id)
      self.activeIdentities.delete(id)
      self.stopControls.delete(id)
      self.drainEffects.delete(id)

      return {
        ok: true,
        task: snapshotTask(rec)
      }
    })
  }

  /**
   * Atomically interrupts and fully drains (`SIGTERM -> SIGKILL` process groups + `FiberMap.remove`)
   * every background task and foreground handle started in turns `> targetTurn` BEFORE `/rewind`
   * restores workspace files on disk (`#15043`).
   */
  retireTasksAfterTurnEffect(targetTurn: number): Effect.Effect<ReadonlyArray<TaskState>> {
    const self = this
    return Effect.gen(function* () {
      const cutoff = Math.max(0, Math.floor(targetTurn))

      if (self.foregroundHandles.length > 0) {
        const keptFg: Array<ForegroundTaskHandle> = []
        const retiredFg: Array<ForegroundTaskHandle> = []
        for (const handle of self.foregroundHandles) {
          if ((handle.turnNumber ?? 0) > cutoff) {
            retiredFg.push(handle)
          } else {
            keptFg.push(handle)
          }
        }
        if (retiredFg.length > 0) {
          self.foregroundHandles.length = 0
          self.foregroundHandles.push(...keptFg)
          if (keptFg.length === 0) {
            try {
              self.onForegroundChange?.(false)
            } catch {
              // Ignore observer error
            }
          }
          for (const fg of retiredFg) {
            try {
              fg.abort?.()
            } catch {
              // Best-effort foreground abort
            }
          }
        }
      }

      const postTargetIds = new Set<TaskId>()
      const toDrain: Array<{
        readonly rec: MutableTaskRecord
        readonly pid: number | undefined
        readonly identity: ProcessIdentity | undefined
        readonly stopControl: (() => void) | undefined
        readonly drainEffect: (() => Effect.Effect<void>) | undefined
      }> = []

      for (const rec of self.tasks.values()) {
        if ((rec.turnNumber ?? 0) <= cutoff) continue
        postTargetIds.add(rec.id)
        if (rec.status === "running") {
          const pid = self.activePids.get(rec.id) ?? rec.pid
          const identity = self.activeIdentities.get(rec.id) ?? rec.processIdentity
          const stopControl = self.stopControls.get(rec.id)
          const drainEffect = self.drainEffects.get(rec.id)
          self.markTerminal(rec, "stopped", { suppressNotification: true })
          toDrain.push({ rec, pid, identity, stopControl, drainEffect })
        } else {
          rec.notified = true
        }
      }

      if (postTargetIds.size > 0 && self.pendingPromptStallWarnings.length > 0) {
        const keptWarnings = self.pendingPromptStallWarnings.filter(
          (w) => !postTargetIds.has(w.taskId)
        )
        self.pendingPromptStallWarnings.length = 0
        self.pendingPromptStallWarnings.push(...keptWarnings)
      }

      for (const item of toDrain) {
        try {
          item.stopControl?.()
        } catch {
          // Best-effort stop signal
        }
      }

      if (toDrain.length > 0) {
        yield* Effect.forEach(
          toDrain,
          (item) =>
            Effect.gen(function* () {
              if (item.pid !== undefined) {
                yield* terminateVerifiedProcessGroupEffect(
                  item.pid,
                  item.identity,
                  self.processGroupGraceMs,
                  self.processIdentityDeps
                )
              }
              yield* FiberMap.remove(self.fiberMap, item.rec.id).pipe(Effect.ignore)
              if (item.drainEffect) {
                yield* item.drainEffect().pipe(Effect.ignore)
              }
              self.activePids.delete(item.rec.id)
              self.activeIdentities.delete(item.rec.id)
              self.stopControls.delete(item.rec.id)
              self.drainEffects.delete(item.rec.id)
            }),
          { concurrency: "unbounded", discard: true }
        )
      }

      if (self.currentTurnNumber > cutoff) {
        self.currentTurnNumber = cutoff
      }

      const retiredSnapshots: Array<TaskState> = []
      for (const id of postTargetIds) {
        const rec = self.tasks.get(id)
        if (rec) {
          retiredSnapshots.push(snapshotTask(rec))
        }
      }
      return retiredSnapshots
    })
  }

  /**
   * Synchronous best-effort companion for legacy non-Effect `rewind()` callers.
   * Immediately signals `SIGTERM` and force-kills surviving process trees for `turnNumber > targetTurn`.
   */
  retireTasksAfterTurnSync(targetTurn: number): ReadonlyArray<TaskState> {
    const cutoff = Math.max(0, Math.floor(targetTurn))
    const retired: Array<TaskState> = []
    const postTargetIds = new Set<TaskId>()

    for (const rec of this.tasks.values()) {
      if ((rec.turnNumber ?? 0) <= cutoff) continue
      postTargetIds.add(rec.id)
      if (rec.status === "running") {
        const pid = this.activePids.get(rec.id) ?? rec.pid
        const identity = this.activeIdentities.get(rec.id) ?? rec.processIdentity
        const stopControl = this.stopControls.get(rec.id)
        this.markTerminal(rec, "stopped", { suppressNotification: true })
        try {
          stopControl?.()
        } catch {
          // Best-effort stop hook
        }
        if (pid !== undefined) {
          const termRes = sendVerifiedProcessGroupSignal(
            pid,
            identity,
            "SIGTERM",
            this.processIdentityDeps
          )
          if (!termRes.pidReused && isVerifiedProcessOrGroupAlive(pid, identity, this.processIdentityDeps)) {
            forceKillVerifiedProcessTree(pid, identity, this.processIdentityDeps)
          }
        }
        this.activePids.delete(rec.id)
        this.activeIdentities.delete(rec.id)
        this.stopControls.delete(rec.id)
        this.drainEffects.delete(rec.id)
      } else {
        rec.notified = true
      }
      retired.push(snapshotTask(rec))
    }

    if (postTargetIds.size > 0 && this.pendingPromptStallWarnings.length > 0) {
      const keptWarnings = this.pendingPromptStallWarnings.filter(
        (w) => !postTargetIds.has(w.taskId)
      )
      this.pendingPromptStallWarnings.length = 0
      this.pendingPromptStallWarnings.push(...keptWarnings)
    }

    if (this.currentTurnNumber > cutoff) {
      this.currentTurnNumber = cutoff
    }
    return retired
  }

  waitForTaskEffect(
    taskId: TaskId | string,
    timeout: Duration.Input = Duration.seconds(10)
  ): Effect.Effect<TaskState | undefined> {
    const self = this
    return Effect.scoped(
      Effect.gen(function* () {
        const clean = String(taskId).trim()
        if (clean.length === 0) return undefined
        const id = makeTaskId(clean)
        const initial = self.tasks.get(id)
        if (!initial) return undefined
        if (initial.status !== "running") return snapshotTask(initial)
        if (PubSub.isShutdownUnsafe(self.updatesPubSub)) {
          const latest = self.tasks.get(id)
          return latest ? snapshotTask(latest) : undefined
        }

        const subscription = yield* PubSub.subscribe(self.updatesPubSub)
        const afterSub = self.tasks.get(id)
        if (!afterSub) return undefined
        if (afterSub.status !== "running") return snapshotTask(afterSub)

        const waitUntilTerminal = Effect.gen(function* () {
          while (true) {
            yield* PubSub.take(subscription)
            const cur = self.tasks.get(id)
            if (!cur || cur.status !== "running") {
              return cur ? snapshotTask(cur) : undefined
            }
          }
        })

        const outcome = yield* waitUntilTerminal.pipe(Effect.timeoutOption(timeout))
        if (Option.isSome(outcome)) {
          return outcome.value
        }
        const latest = self.tasks.get(id)
        return latest ? snapshotTask(latest) : undefined
      })
    )
  }

  async waitForTask(
    taskId: TaskId | string,
    timeoutMs: number = 10_000
  ): Promise<TaskState | undefined> {
    if (this.isDisposed()) {
      return this.getTask(taskId)
    }
    return this.runScopedPromise(
      this.waitForTaskEffect(taskId, Duration.millis(Math.max(10, timeoutMs)))
    )
  }

  formatTaskList(): string {
    const all = this.listTasks()
    if (all.length === 0) {
      return "No background tasks in this session. Press Ctrl+B during a bash or subagent run, or pass `run_in_background: true`."
    }
    const lines: Array<string> = [`Background tasks (${all.length}):`]
    for (const t of all) {
      const pidPart = t.pid !== undefined ? ` pid=${t.pid}` : ""
      const exitPart = t.exitCode !== undefined && t.exitCode !== null ? ` exit=${t.exitCode}` : ""
      const elapsedMs = (t.finishedAt ?? Date.now()) - t.startedAt
      const elapsedSec = `${(elapsedMs / 1000).toFixed(1)}s`
      lines.push(
        `  • ${t.id} [${t.kind}] ${t.status}${pidPart}${exitPart} (${elapsedSec}) — ${t.label}`
      )
      lines.push(`      log: ${t.outputFile}`)
    }
    lines.push("")
    lines.push("Commands: /tasks [list | tail <taskId> | stop <taskId>]")
    return lines.join("\n")
  }

  disposeSync(): void {
    for (const control of [...this.stopControls.values()]) {
      try {
        control()
      } catch {
        // Ignore stop errors during synchronous teardown
      }
    }
    for (const [taskId, pid] of [...this.activePids.entries()]) {
      sendVerifiedProcessGroupSignal(
        pid,
        this.activeIdentities.get(taskId),
        "SIGTERM",
        this.processIdentityDeps
      )
    }
    for (const rec of this.tasks.values()) {
      if (rec.status === "running") {
        this.markTerminal(rec, "stopped")
      }
    }
    void this.dispose()
  }

  disposeEffect(): Effect.Effect<void> {
    this.disposed = true
    return Scope.close(this.scope, Exit.void).pipe(Effect.ignore)
  }

  dispose(): Promise<void> {
    if (this.disposePromise) return this.disposePromise
    this.disposed = true
    const closeScope = Scope.makeUnsafe()
    const runClose = Effect.runSyncWith(this.ambientContext)(
      FiberSet.makeRuntimePromise<never, void, never>().pipe(Scope.provide(closeScope))
    )
    this.disposePromise = runClose(this.disposeEffect()).finally(() => {
      Effect.runForkWith(this.ambientContext)(Scope.close(closeScope, Exit.void))
    })
    return this.disposePromise
  }
}

export class TaskRuntimeService extends Context.Service<TaskRuntimeService, TaskRuntime>()(
  "@openagentsinc/agent/psionic-engine/TaskRuntimeService"
) {}

export function makeTaskRuntimeLayer(options: TaskRuntimeOptions): Layer.Layer<TaskRuntimeService> {
  return Layer.effect(TaskRuntimeService, TaskRuntime.makeScoped(options))
}

export const TaskRuntimeDefaultLayer = Layer.effect(
  TaskRuntimeService,
  Effect.gen(function* () {
    const cfg = yield* SessionEventBusConfig
    return yield* TaskRuntime.makeScoped({ sessionId: cfg.sessionId })
  })
)

export const TaskRuntimeNode = makeLocationNode({
  service: TaskRuntimeService,
  layer: TaskRuntimeDefaultLayer,
  deps: [SessionEventBusConfigNode]
})
