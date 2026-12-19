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
import { execFileSync, spawn } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import {
  makeLocationNode,
  withoutParentSpan
} from "@openagentsinc/shared/effect"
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

export type BackgroundTaskKind =
  | "local_bash"
  | "local_agent"
  | "mcp_task"
  | "systemone_review"
  | "local_workflow"

export type BackgroundTaskStatus = "running" | "completed" | "failed" | "stopped"

export type TaskNotificationStatus = Exclude<BackgroundTaskStatus, "running"> | "stalled_prompt"

interface TaskStateBase {
  readonly id: TaskId
  readonly kind: BackgroundTaskKind
  readonly status: BackgroundTaskStatus
  readonly label: string
  readonly ownerAgentId: AgentId
  readonly outputFile: string
  readonly outputOffset: number
  readonly startedAt: number
  readonly finishedAt?: number | undefined
  readonly exitCode?: number | null | undefined
  readonly error?: string | undefined
  readonly notified: boolean
  readonly pid?: number | undefined
}

export interface LocalBashTaskState extends TaskStateBase {
  readonly kind: "local_bash"
  readonly command?: string | undefined
  readonly cwd?: string | undefined
}

export interface LocalAgentTaskState extends TaskStateBase {
  readonly kind: "local_agent"
  readonly subagentId?: AgentId | undefined
}

export interface McpTaskState extends TaskStateBase {
  readonly kind: "mcp_task"
  readonly serverName?: string | undefined
  readonly toolName?: string | undefined
}

export interface SystemOneReviewTaskState extends TaskStateBase {
  readonly kind: "systemone_review"
}

export interface LocalWorkflowTaskState extends TaskStateBase {
  readonly kind: "local_workflow"
}

export type TaskState =
  | LocalBashTaskState
  | LocalAgentTaskState
  | McpTaskState
  | SystemOneReviewTaskState
  | LocalWorkflowTaskState

export interface TaskNotification {
  readonly taskId: TaskId
  readonly kind: BackgroundTaskKind
  readonly status: TaskNotificationStatus
  readonly label: string
  readonly ownerAgentId: AgentId
  readonly outputFile: string
  readonly exitCode?: number | null | undefined
  readonly error?: string | undefined
  readonly tailPreview: string
  readonly startedAt: number
  readonly finishedAt: number
}

export interface TaskOutputDelta {
  readonly taskId: TaskId
  readonly outputFile: string
  readonly content: string
  readonly offset: number
  readonly nextOffset: number
  readonly bytesRead: number
  readonly totalSize: number
  readonly status: BackgroundTaskStatus
  readonly eof: boolean
}

export interface StopTaskResult {
  readonly ok: boolean
  readonly task?: TaskState | undefined
  readonly error?: string | undefined
}

export interface PromotedForegroundTaskResult {
  readonly taskId: TaskId
  readonly kind: "local_bash" | "local_agent"
  readonly label: string
  readonly outputFile: string
  readonly status: "running"
  readonly pid?: number | undefined
}

export interface ForegroundTaskHandle {
  readonly id: string
  readonly kind: "local_bash" | "local_agent"
  readonly label: string
  readonly ownerAgentId: AgentId
  readonly promote: () =>
    | Promise<PromotedForegroundTaskResult | undefined>
    | PromotedForegroundTaskResult
    | undefined
}

export interface LaunchLocalBashInput {
  readonly command: string
  readonly shell: string
  readonly shellFlag: string
  readonly shellArgs?: ReadonlyArray<string> | undefined
  readonly cwd: string
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  readonly label?: string | undefined
  readonly ownerAgentId?: AgentId | string | undefined
  readonly maxOutputBytes?: number | undefined
  readonly watchdog?: ShellOutputWatchdog | undefined
  readonly cleanupFilesOnExit?: ReadonlyArray<string> | undefined
}

export interface AttachPromotedBashInput {
  readonly label: string
  readonly command: string
  readonly cwd: string
  readonly ownerAgentId?: AgentId | string | undefined
  readonly pid?: number | undefined
  readonly maxOutputBytes?: number | undefined
  readonly watchdog?: ShellOutputWatchdog | undefined
  readonly cleanupFilesOnExit?: ReadonlyArray<string> | undefined
}

export interface AttachedPromotedBashHandle {
  readonly task: LocalBashTaskState
  readonly appendOutput: (chunk: Buffer | string) => void
  readonly registerProcessControl: (control: {
    readonly pid: number | undefined
    readonly terminate: () => void
  }) => void
  readonly complete: (result: {
    readonly exitCode: number | null
    readonly signal: NodeJS.Signals | null
    readonly error?: string | undefined
    readonly watchdogTriggered?: boolean | undefined
  }) => void
}

export interface TaskRuntimeOptions {
  readonly sessionId: SessionId | string
  readonly defaultOwnerAgentId?: AgentId | string | undefined
  readonly homeDir?: string | undefined
  readonly tasksDir?: string | undefined
  readonly maxOutputBytes?: number | undefined
  readonly watchdog?: ShellOutputWatchdog | undefined
  readonly processGroupGraceMs?: number | undefined
  /** Zero-growth stall window before checking for interactive prompt tail (default `45_000`ms; `0` disables). */
  readonly interactivePromptStallMs?: number | undefined
  readonly onTaskUpdate?: ((task: TaskState) => void) | undefined
  readonly onForegroundChange?: ((hasForeground: boolean) => void) | undefined
  readonly ambientContext?: Context.Context<never> | undefined
  readonly parentScope?: Scope.Scope | undefined
}

export const DEFAULT_INTERACTIVE_PROMPT_STALL_MS = 45_000
const DEFAULT_READ_DELTA_MAX_BYTES = 65_536
const DEFAULT_NOTIFICATION_TAIL_BYTES = 1_200
const DEFAULT_PROCESS_GROUP_GRACE_MS = 150
const OPEN_NOFOLLOW = fs.constants.O_NOFOLLOW ?? 0

const INTERACTIVE_PROMPT_PATTERNS: ReadonlyArray<RegExp> = [
  /\((?:y\/n|yes\/no)\)\s*[:?]?\s*$/i,
  /\[(?:y\/n|Y\/n|y\/N|yes\/no)\]\s*[:?]?\s*$/,
  /\b(?:Continue|Overwrite|Proceed|Are you sure|Do you want to continue)\?\s*$/i,
  /\b(?:Password|Passphrase)(?:\s+for\s+\S+)?:\s*$/i
]

export function looksLikeInteractiveShellPrompt(tailText: string): boolean {
  const trimmed = tailText.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "").trimEnd()
  if (trimmed.length === 0) return false
  const lines = trimmed.split(/\r?\n/)
  const lastLine = (lines[lines.length - 1] ?? "").trim()
  if (lastLine.length === 0 || lastLine.length > 240) return false
  return INTERACTIVE_PROMPT_PATTERNS.some((re) => re.test(lastLine))
}

function sanitizePathSegment(raw: string, fallback: string): string {
  const cleaned = raw.trim().replace(/[^A-Za-z0-9._-]/g, "_")
  return cleaned.length > 0 ? cleaned.slice(0, 96) : fallback
}

export function resolveDefaultTasksDir(
  sessionId: SessionId | string,
  homeDir: string = os.homedir()
): string {
  const safeSession = sanitizePathSegment(String(sessionId), "psionic-session")
  return path.join(homeDir, ".openagents", "psionic-code", "sessions", safeSession, "tasks")
}

export function isProcessAlive(pid: number): boolean {
  if (!Number.isFinite(pid) || pid <= 1) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code
    return code === "EPERM"
  }
}

export function sendProcessGroupSignal(pid: number, signal: NodeJS.Signals): boolean {
  if (!Number.isFinite(pid) || pid <= 1) return false
  let signaled = false
  if (process.platform !== "win32") {
    try {
      process.kill(-pid, signal)
      signaled = true
    } catch {
      // Fall through to direct child signal
    }
  }
  try {
    process.kill(pid, signal)
    signaled = true
  } catch {
    // Already exited
  }
  return signaled
}

function forceKillProcessTree(pid: number): void {
  if (!Number.isFinite(pid) || pid <= 1) return
  if (process.platform !== "win32") {
    try {
      execFileSync("pkill", ["-KILL", "-P", String(pid)], {
        stdio: "ignore",
        timeout: 800
      })
    } catch {
      // Best-effort child cleanup
    }
    try {
      process.kill(-pid, "SIGKILL")
    } catch {
      // Already exited
    }
  }
  try {
    process.kill(pid, "SIGKILL")
  } catch {
    // Already exited
  }
}

export const terminateProcessGroupEffect = (
  pid: number,
  graceMs: number = DEFAULT_PROCESS_GROUP_GRACE_MS
): Effect.Effect<void> =>
  Effect.gen(function* () {
    if (!Number.isFinite(pid) || pid <= 1) return
    if (!isProcessAlive(pid)) return

    sendProcessGroupSignal(pid, "SIGTERM")

    const startMs = yield* Clock.currentTimeMillis
    const deadline = startMs + Math.max(20, graceMs)
    while ((yield* Clock.currentTimeMillis) < deadline) {
      if (!isProcessAlive(pid)) return
      yield* Effect.sleep(Duration.millis(20))
    }

    if (!isProcessAlive(pid)) return
    forceKillProcessTree(pid)

    const killStart = yield* Clock.currentTimeMillis
    const killDeadline = killStart + 200
    while ((yield* Clock.currentTimeMillis) < killDeadline) {
      if (!isProcessAlive(pid)) return
      yield* Effect.sleep(Duration.millis(15))
    }
  })

export function terminateProcessGroup(
  pid: number,
  graceMs: number = DEFAULT_PROCESS_GROUP_GRACE_MS
): Promise<void> {
  const emptyCtx = Context.empty()
  const scope = Scope.makeUnsafe()
  const runPromise = Effect.runSyncWith(emptyCtx)(
    FiberSet.makeRuntimePromise<never, void, never>().pipe(Scope.provide(scope))
  )
  return runPromise(terminateProcessGroupEffect(pid, graceMs)).finally(() => {
    Effect.runForkWith(emptyCtx)(Scope.close(scope, Exit.void))
  })
}

function openExclusiveTaskOutputFile(filePath: string): number {
  const dir = path.dirname(filePath)
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  const flags =
    fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | OPEN_NOFOLLOW
  const fd = fs.openSync(filePath, flags, 0o600)
  try {
    fs.fchmodSync(fd, 0o600)
  } catch {
    // Best-effort on platforms without POSIX fchmod
  }
  return fd
}

function readTailSafe(filePath: string, maxBytes: number): string {
  let fd: number | null = null
  try {
    fd = fs.openSync(filePath, fs.constants.O_RDONLY | OPEN_NOFOLLOW)
    const st = fs.fstatSync(fd)
    if (!st.isFile() || st.size === 0) return ""
    const toRead = Math.min(st.size, Math.max(1, maxBytes))
    const startOffset = Math.max(0, st.size - toRead)
    const buf = Buffer.alloc(toRead)
    const bytesRead = fs.readSync(fd, buf, 0, toRead, startOffset)
    return buf.subarray(0, bytesRead).toString("utf8").trim()
  } catch {
    return ""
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

function escapeXmlAttr(raw: string): string {
  return raw
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
}

export function formatTaskNotification(notification: TaskNotification): string {
  const attrs: Array<string> = [
    `task-id="${escapeXmlAttr(notification.taskId)}"`,
    `kind="${escapeXmlAttr(notification.kind)}"`,
    `status="${escapeXmlAttr(notification.status)}"`,
    `output-file="${escapeXmlAttr(notification.outputFile)}"`
  ]
  if (notification.exitCode !== undefined && notification.exitCode !== null) {
    attrs.push(`exit-code="${notification.exitCode}"`)
  }
  const bodyLines: Array<string> = [`Label: ${notification.label}`]
  if (notification.error) {
    bodyLines.push(`Error: ${notification.error}`)
  }
  if (notification.tailPreview.length > 0) {
    bodyLines.push("Output tail:")
    bodyLines.push(notification.tailPreview)
  }
  return [`<task-notification ${attrs.join(" ")}>`, ...bodyLines, "</task-notification>"].join("\n")
}

export function formatTaskNotificationsBlock(
  notifications: ReadonlyArray<TaskNotification>
): string {
  if (notifications.length === 0) return ""
  return notifications.map(formatTaskNotification).join("\n\n")
}

interface MutableTaskRecord {
  id: TaskId
  kind: BackgroundTaskKind
  status: BackgroundTaskStatus
  label: string
  ownerAgentId: AgentId
  outputFile: string
  outputOffset: number
  startedAt: number
  finishedAt?: number | undefined
  exitCode?: number | null | undefined
  error?: string | undefined
  notified: boolean
  promptStallNotified?: boolean | undefined
  pid?: number | undefined
  command?: string | undefined
  cwd?: string | undefined
  subagentId?: AgentId | undefined
  serverName?: string | undefined
  toolName?: string | undefined
}

function snapshotTask(rec: MutableTaskRecord): TaskState {
  const base: TaskStateBase = {
    id: rec.id,
    kind: rec.kind,
    status: rec.status,
    label: rec.label,
    ownerAgentId: rec.ownerAgentId,
    outputFile: rec.outputFile,
    outputOffset: rec.outputOffset,
    startedAt: rec.startedAt,
    ...(rec.finishedAt !== undefined ? { finishedAt: rec.finishedAt } : {}),
    ...(rec.exitCode !== undefined ? { exitCode: rec.exitCode } : {}),
    ...(rec.error !== undefined ? { error: rec.error } : {}),
    notified: rec.notified,
    ...(rec.pid !== undefined ? { pid: rec.pid } : {})
  }
  switch (rec.kind) {
    case "local_bash":
      return {
        ...base,
        kind: "local_bash",
        ...(rec.command !== undefined ? { command: rec.command } : {}),
        ...(rec.cwd !== undefined ? { cwd: rec.cwd } : {})
      }
    case "local_agent":
      return {
        ...base,
        kind: "local_agent",
        ...(rec.subagentId !== undefined ? { subagentId: rec.subagentId } : {})
      }
    case "mcp_task":
      return {
        ...base,
        kind: "mcp_task",
        ...(rec.serverName !== undefined ? { serverName: rec.serverName } : {}),
        ...(rec.toolName !== undefined ? { toolName: rec.toolName } : {})
      }
    case "systemone_review":
      return { ...base, kind: "systemone_review" }
    case "local_workflow":
      return { ...base, kind: "local_workflow" }
  }
}

interface TaskRuntimeFiberCore {
  readonly scope: Scope.Closeable
  readonly fiberMap: FiberMap.FiberMap<TaskId, void, never>
  readonly forkIntoMap: (
    key: TaskId,
    effect: Effect.Effect<void>,
    options?:
      | (Effect.RunOptions & {
          readonly onlyIfMissing?: boolean | undefined
          readonly propagateInterruption?: boolean | undefined
        })
      | undefined
  ) => Fiber.Fiber<void>
  readonly runScopedPromise: <A, E>(effect: Effect.Effect<A, E>) => Promise<A>
  readonly updatesPubSub: PubSub.PubSub<TaskState>
}

interface BashProcessExit {
  readonly exitCode: number | null
  readonly signal: NodeJS.Signals | null
  readonly error?: string | undefined
  readonly watchdogTriggered?: boolean | undefined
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
  private readonly activePids = new Map<TaskId, number>()
  private readonly foregroundHandles: Array<ForegroundTaskHandle> = []
  private seq = 0
  private disposed = false
  private disposePromise: Promise<void> | undefined

  constructor(options: TaskRuntimeOptions) {
    this.sessionId = makeSessionId(String(options.sessionId))
    this.defaultOwnerAgentId = makeAgentId(
      String(options.defaultOwnerAgentId ?? "psionic-main")
    )
    this.tasksDir = options.tasksDir ?? resolveDefaultTasksDir(this.sessionId, options.homeDir)
    this.maxOutputBytes = Math.max(
      4096,
      options.maxOutputBytes ?? DEFAULT_MAX_SHELL_OUTPUT_BYTES
    )
    this.sharedWatchdog = options.watchdog
    this.processGroupGraceMs = Math.max(
      20,
      options.processGroupGraceMs ?? DEFAULT_PROCESS_GROUP_GRACE_MS
    )
    this.interactivePromptStallMs =
      options.interactivePromptStallMs !== undefined
        ? Math.max(0, Math.floor(options.interactivePromptStallMs))
        : DEFAULT_INTERACTIVE_PROMPT_STALL_MS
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
      const helperRunPromise = yield* FiberSet.runtimePromise(helperSet)<never>().pipe(
        withoutParentSpan
      )

      const updatesPubSub = yield* PubSub.unbounded<TaskState>()
      yield* Scope.addFinalizer(scope, PubSub.shutdown(updatesPubSub))

      yield* Scope.addFinalizer(
        scope,
        Effect.gen(function* () {
          const pids = new Set<number>(self.activePids.values())
          for (const rec of self.tasks.values()) {
            if (rec.status === "running") {
              if (rec.pid !== undefined) pids.add(rec.pid)
              self.markTerminal(rec, "stopped")
            }
          }
          self.activePids.clear()
          if (pids.size > 0) {
            yield* Effect.forEach(
              [...pids],
              (pid) => terminateProcessGroupEffect(pid, self.processGroupGraceMs),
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
        runScopedPromise: <A, E>(eff: Effect.Effect<A, E>) =>
          helperRunPromise(eff) as Promise<A>,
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
      Effect.runForkWith(this.ambientContext)(
        Scope.close(subScope, Exit.void).pipe(Effect.ignore)
      )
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
    const record: MutableTaskRecord = {
      id,
      kind: input.kind,
      status: "running",
      label: input.label.trim() || input.kind,
      ownerAgentId,
      outputFile,
      outputOffset: 0,
      startedAt: Date.now(),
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
          try {
            onStop?.()
          } catch {
            // Best-effort stop hook
          }
          if (pid !== undefined) {
            sendProcessGroupSignal(pid, "SIGTERM")
          }
          if (rec && rec.status === "running") {
            this.markTerminal(rec, "stopped")
          }
        })
      ),
      Effect.ensuring(
        Effect.sync(() => {
          this.stopControls.delete(taskId)
          this.activePids.delete(taskId)
        })
      )
    )
    return this.forkIntoMap(taskId, wrapped)
  }

  launchLocalBash(input: LaunchLocalBashInput): LocalBashTaskState {
    const label =
      input.label?.trim() ||
      input.command.replace(/\s+/g, " ").trim().slice(0, 80) ||
      "bash"
    const { record, fd } = this.createTaskRecordAndFile({
      kind: "local_bash",
      label,
      ownerAgentId: input.ownerAgentId,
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
          fs.rmSync(f, { force: true })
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
    const child = spawn(input.shell, spawnArgs, {
      cwd: input.cwd,
      env: input.env ?? process.env,
      detached: useProcessGroup,
      stdio: ["ignore", "pipe", "pipe"]
    })

    if (child.pid !== undefined) {
      childPid = child.pid
      record.pid = child.pid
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
        sendProcessGroupSignal(childPid, "SIGTERM")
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
          fs.rmSync(f, { force: true })
        } catch {
          // Best-effort cleanup
        }
      }
    }

    if (input.pid !== undefined) {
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
      if (pid !== undefined) {
        sendProcessGroupSignal(pid, "SIGTERM")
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
    readonly subagentId?: AgentId | undefined
    readonly serverName?: string | undefined
    readonly toolName?: string | undefined
    readonly onStop?: (() => void) | undefined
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
      subagentId: input.subagentId,
      serverName: input.serverName,
      toolName: input.toolName
    })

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
  }): ReadonlyArray<TaskState> {
    const ownerFilter =
      filter?.ownerAgentId !== undefined ? makeAgentId(String(filter.ownerAgentId)) : undefined
    return [...this.tasks.values()]
      .filter((t) => {
        if (ownerFilter !== undefined && t.ownerAgentId !== ownerFilter) return false
        if (filter?.status !== undefined && t.status !== filter.status) return false
        if (filter?.kind !== undefined && t.kind !== filter.kind) return false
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
    this.foregroundHandles.push(handle)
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
    const targetOwner =
      ownerAgentId !== undefined ? makeAgentId(String(ownerAgentId)) : undefined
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

  drainPendingNotifications(
    ownerAgentId?: AgentId | string
  ): ReadonlyArray<TaskNotification> {
    const targetOwner =
      ownerAgentId !== undefined ? makeAgentId(String(ownerAgentId)) : undefined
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
      const stopControl = self.stopControls.get(id)

      self.markTerminal(rec, "stopped")

      try {
        stopControl?.()
      } catch {
        // Best-effort stop hook
      }

      if (pid !== undefined) {
        yield* terminateProcessGroupEffect(pid, self.processGroupGraceMs)
      }

      yield* FiberMap.remove(self.fiberMap, id).pipe(Effect.ignore)

      self.activePids.delete(id)
      self.stopControls.delete(id)

      return {
        ok: true,
        task: snapshotTask(rec)
      }
    })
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
      const exitPart =
        t.exitCode !== undefined && t.exitCode !== null ? ` exit=${t.exitCode}` : ""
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
    for (const pid of [...this.activePids.values()]) {
      sendProcessGroupSignal(pid, "SIGTERM")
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

export function makeTaskRuntimeLayer(
  options: TaskRuntimeOptions
): Layer.Layer<TaskRuntimeService> {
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
