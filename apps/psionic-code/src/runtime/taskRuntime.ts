/**
 * Layer 2 — Unified Effect-scoped Background Task Runtime for Psionic Code (#14758).
 *
 * Manages background execution across five task kinds (`local_bash`, `local_agent`,
 * `mcp_task`, `systemone_review`, `local_workflow`) with:
 * - Deterministic Effect `Scope` (`Closeable`) + `Fiber` lifecycle binding so `dispose()`
 *   interrupts every fiber and reaps every child process group (`-pid` `SIGTERM` -> `SIGKILL`)
 *   with zero leaked processes.
 * - Session-scoped `0o600` disk output files created with `O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW`
 *   and TOCTOU-safe byte-offset tailing (`O_RDONLY | O_NOFOLLOW` + `fstatSync` + `readSync`).
 * - `ShellOutputWatchdog` byte-ceiling enforcement on `local_bash` outputs.
 * - Foreground promotion seam (`registerForegroundTask` / `promoteForegroundTask` / `Ctrl+B`)
 *   that detaches an in-flight `bash` or `agent` execution into a background task without
 *   aborting the active turn.
 * - Atomic-CAS `<task-notification>` delivery queue guaranteeing each terminal task notifies
 *   its owner agent at most once.
 */
import { execFileSync, spawn } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { DEFAULT_MAX_SHELL_OUTPUT_BYTES } from "@openagentsinc/agent/sandbox/hostShellSandbox.ts"
import { ShellOutputWatchdog } from "@openagentsinc/agent/sandbox/shellOutputWatchdog.ts"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Fiber from "effect/Fiber"
import * as Layer from "effect/Layer"
import * as ManagedRuntime from "effect/ManagedRuntime"
import * as Scope from "effect/Scope"
import {
  makeAgentId,
  makeSessionId,
  makeTaskId,
  type AgentId,
  type SessionId,
  type TaskId
} from "../contracts/ids.ts"

export type BackgroundTaskKind =
  | "local_bash"
  | "local_agent"
  | "mcp_task"
  | "systemone_review"
  | "local_workflow"

export type BackgroundTaskStatus = "running" | "completed" | "failed" | "stopped"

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
  readonly status: Exclude<BackgroundTaskStatus, "running">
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
  readonly onTaskUpdate?: ((task: TaskState) => void) | undefined
}

const DEFAULT_READ_DELTA_MAX_BYTES = 65_536
const DEFAULT_NOTIFICATION_TAIL_BYTES = 1_200
const DEFAULT_PROCESS_GROUP_GRACE_MS = 150
const OPEN_NOFOLLOW = fs.constants.O_NOFOLLOW ?? 0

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
      // Fall through to direct child signal if not a process-group leader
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

export async function terminateProcessGroup(
  pid: number,
  graceMs: number = DEFAULT_PROCESS_GROUP_GRACE_MS
): Promise<void> {
  if (!Number.isFinite(pid) || pid <= 1) return
  if (!isProcessAlive(pid)) return

  sendProcessGroupSignal(pid, "SIGTERM")

  const deadline = Date.now() + Math.max(20, graceMs)
  while (Date.now() < deadline) {
    if (!isProcessAlive(pid)) return
    await new Promise<void>((resolve) => {
      const t = setTimeout(resolve, 20)
      t.unref?.()
    })
  }

  if (!isProcessAlive(pid)) return
  forceKillProcessTree(pid)

  const killDeadline = Date.now() + 200
  while (Date.now() < killDeadline) {
    if (!isProcessAlive(pid)) return
    await new Promise<void>((resolve) => {
      const t = setTimeout(resolve, 15)
      t.unref?.()
    })
  }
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
  return [
    `<task-notification ${attrs.join(" ")}>`,
    ...bodyLines,
    "</task-notification>"
  ].join("\n")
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

export class TaskRuntime {
  private readonly sessionId: SessionId
  private readonly defaultOwnerAgentId: AgentId
  private readonly tasksDir: string
  private readonly maxOutputBytes: number
  private readonly sharedWatchdog: ShellOutputWatchdog | undefined
  private ownedWatchdog: ShellOutputWatchdog | undefined
  private readonly processGroupGraceMs: number
  private readonly onTaskUpdate: ((task: TaskState) => void) | undefined

  private readonly runtime = ManagedRuntime.make(Layer.empty)
  private readonly scope: Scope.Closeable
  private readonly tasks = new Map<TaskId, MutableTaskRecord>()
  private readonly fibers = new Map<TaskId, Fiber.Fiber<void, never>>()
  private readonly stopControls = new Map<TaskId, () => void>()
  private readonly activePids = new Map<TaskId, number>()
  private readonly foregroundHandles: Array<ForegroundTaskHandle> = []
  private readonly listeners = new Set<() => void>()
  private seq = 0
  private disposed = false
  private disposePromise: Promise<void> | undefined

  constructor(options: TaskRuntimeOptions) {
    this.sessionId = makeSessionId(String(options.sessionId))
    this.defaultOwnerAgentId = makeAgentId(
      String(options.defaultOwnerAgentId ?? "psionic-main")
    )
    this.tasksDir =
      options.tasksDir ?? resolveDefaultTasksDir(this.sessionId, options.homeDir)
    this.maxOutputBytes = Math.max(
      4096,
      options.maxOutputBytes ?? DEFAULT_MAX_SHELL_OUTPUT_BYTES
    )
    this.sharedWatchdog = options.watchdog
    this.processGroupGraceMs = Math.max(20, options.processGroupGraceMs ?? DEFAULT_PROCESS_GROUP_GRACE_MS)
    this.onTaskUpdate = options.onTaskUpdate
    this.scope = this.runtime.runSync(Scope.make())
  }

  getTasksDir(): string {
    return this.tasksDir
  }

  getSessionId(): SessionId {
    return this.sessionId
  }

  isDisposed(): boolean {
    return this.disposed
  }

  getActiveFiberCount(): number {
    return this.fibers.size
  }

  getActiveChildPids(): ReadonlyArray<number> {
    return [...this.activePids.values()]
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  private notifyUpdate(rec: MutableTaskRecord): void {
    const snap = snapshotTask(rec)
    try {
      this.onTaskUpdate?.(snap)
    } catch {
      // Never break task lifecycle on observer callback failure
    }
    for (const listener of this.listeners) {
      try {
        listener()
      } catch {
        // Ignore observer errors
      }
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
    if (this.disposed) {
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
          this.fibers.delete(taskId)
          this.stopControls.delete(taskId)
          this.activePids.delete(taskId)
        })
      )
    )
    const fiber = this.runtime.runSync(Effect.forkIn(wrapped, this.scope))
    this.fibers.set(taskId, fiber)
    return fiber
  }

  /**
   * Launch a background `local_bash` process group bound to this runtime's Effect `Scope`,
   * streaming stdout/stderr directly into a `0o600` disk log watched by `ShellOutputWatchdog`.
   */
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
    const child = spawn(input.shell, [input.shellFlag, input.command], {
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

    const waitForExit = new Promise<{
      readonly exitCode: number | null
      readonly signal: NodeJS.Signals | null
      readonly error?: string | undefined
    }>((resolve) => {
      let settled = false
      const settle = (
        exitCode: number | null,
        signal: NodeJS.Signals | null,
        error?: string
      ): void => {
        if (settled) return
        settled = true
        resolve({ exitCode, signal, ...(error ? { error } : {}) })
      }
      child.on("error", (err) => settle(null, null, err.message))
      child.on("close", (code, sig) => settle(code, sig))
    })

    const taskEffect = Effect.promise(() => waitForExit).pipe(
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

  /**
   * Attach an already-running foreground `bash` subprocess promoted into background (`Ctrl+B`),
   * binding its output stream, watchdog, and process-group teardown to this Effect `Scope`.
   */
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

    let resolveCompletion:
      | ((res: {
          readonly exitCode: number | null
          readonly signal: NodeJS.Signals | null
          readonly error?: string | undefined
          readonly watchdogTriggered?: boolean | undefined
        }) => void)
      | undefined
    const completionPromise = new Promise<{
      readonly exitCode: number | null
      readonly signal: NodeJS.Signals | null
      readonly error?: string | undefined
      readonly watchdogTriggered?: boolean | undefined
    }>((resolve) => {
      resolveCompletion = resolve
    })

    const requestStop = (): void => {
      stopRequested = true
      terminateFn?.()
      const pid = this.activePids.get(record.id) ?? record.pid
      if (pid !== undefined) {
        sendProcessGroupSignal(pid, "SIGTERM")
      }
    }

    const taskEffect = Effect.promise(() => completionPromise).pipe(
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
        resolveCompletion?.(res)
      }
    }
  }

  /**
   * Launch an Effect-backed background task (`local_agent`, `mcp_task`, `systemone_review`,
   * or `local_workflow`) bound to this runtime's Effect `Scope`, streaming progress/output
   * directly into its `0o600` disk output file.
   */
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

  /**
   * TOCTOU-safe byte-offset tail reader (`O_RDONLY | O_NOFOLLOW` + `fstatSync` + `readSync`)
   * advancing `task.outputOffset` atomically as bytes are consumed.
   */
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

  /**
   * Register an in-flight foreground `bash` or `agent` handle so `Ctrl+B` / `promoteForegroundTask()`
   * can detach it into a background task without aborting the turn.
   */
  registerForegroundTask(handle: ForegroundTaskHandle): () => void {
    this.foregroundHandles.push(handle)
    return () => {
      const idx = this.foregroundHandles.findIndex((h) => h.id === handle.id)
      if (idx >= 0) {
        this.foregroundHandles.splice(idx, 1)
      }
    }
  }

  hasForegroundTask(): boolean {
    return this.foregroundHandles.length > 0
  }

  /**
   * Promote the most recent active foreground `bash` or `agent` execution into a background
   * task without aborting the active turn.
   */
  async promoteForegroundTask(): Promise<PromotedForegroundTaskResult | undefined> {
    while (this.foregroundHandles.length > 0) {
      const handle = this.foregroundHandles.pop()
      if (!handle) break
      const promoted = await handle.promote()
      if (promoted) {
        return promoted
      }
    }
    return undefined
  }

  /**
   * Atomic compare-and-swap transition for a task's `notified` flag (`false -> true`).
   * Guarantees each terminal task emits a `<task-notification>` at most once.
   */
  private compareAndSwapNotified(record: MutableTaskRecord): boolean {
    if (record.status === "running" || record.notified) {
      return false
    }
    record.notified = true
    return true
  }

  /**
   * Atomically drain all unnotified terminal tasks for `ownerAgentId` (or all owners if omitted).
   */
  drainPendingNotifications(
    ownerAgentId?: AgentId | string
  ): ReadonlyArray<TaskNotification> {
    const targetOwner =
      ownerAgentId !== undefined ? makeAgentId(String(ownerAgentId)) : undefined
    const candidates = [...this.tasks.values()]
      .filter((t) => {
        if (t.status === "running" || t.notified) return false
        if (targetOwner !== undefined && t.ownerAgentId !== targetOwner) return false
        return true
      })
      .sort((a, b) => (a.finishedAt ?? a.startedAt) - (b.finishedAt ?? b.startedAt))

    const drained: Array<TaskNotification> = []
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

  /**
   * Stop a background task by ID, terminating its child process group (`SIGTERM` -> `SIGKILL`),
   * interrupting its Effect fiber, and marking it `"stopped"`.
   */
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
      const fiber = self.fibers.get(id)

      self.markTerminal(rec, "stopped")

      try {
        stopControl?.()
      } catch {
        // Best-effort stop hook
      }

      if (pid !== undefined) {
        yield* Effect.promise(() => terminateProcessGroup(pid, self.processGroupGraceMs))
      }

      if (fiber) {
        yield* Fiber.interrupt(fiber).pipe(Effect.ignore)
        self.fibers.delete(id)
      }

      self.activePids.delete(id)
      self.stopControls.delete(id)

      return {
        ok: true,
        task: snapshotTask(rec)
      }
    })
  }

  /**
   * Wait until a specific task transitions out of `"running"` (helpful in tests and tooling).
   */
  async waitForTask(taskId: TaskId | string, timeoutMs: number = 10_000): Promise<TaskState | undefined> {
    const clean = String(taskId).trim()
    if (clean.length === 0) return undefined
    const id = makeTaskId(clean)
    const initial = this.tasks.get(id)
    if (!initial) return undefined
    if (initial.status !== "running") return snapshotTask(initial)

    return new Promise<TaskState | undefined>((resolve) => {
      const done = (): void => {
        clearTimeout(timer)
        unsub()
        const latest = this.tasks.get(id)
        resolve(latest ? snapshotTask(latest) : undefined)
      }
      const unsub = this.subscribe(() => {
        const cur = this.tasks.get(id)
        if (!cur || cur.status !== "running") {
          done()
        }
      })
      const timer = setTimeout(done, Math.max(10, timeoutMs))
      timer.unref?.()
    })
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

  /**
   * Synchronous best-effort teardown trigger (used by synchronous exit/dispose hooks),
   * immediately signaling all active process groups and kicking off full Effect `Scope` close.
   */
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

  /**
   * Deterministically close the owned Effect `Scope`, interrupt all running fibers,
   * and reap every child process group (`SIGTERM` -> `SIGKILL`) with zero leaks.
   */
  dispose(): Promise<void> {
    if (this.disposePromise) return this.disposePromise
    this.disposed = true

    this.disposePromise = (async (): Promise<void> => {
      const pids = new Set<number>(this.activePids.values())
      for (const rec of this.tasks.values()) {
        if (rec.status === "running") {
          if (rec.pid !== undefined) pids.add(rec.pid)
          this.markTerminal(rec, "stopped")
        }
      }

      for (const control of [...this.stopControls.values()]) {
        try {
          control()
        } catch {
          // Ignore stop hook errors
        }
      }
      this.stopControls.clear()
      this.foregroundHandles.length = 0

      // Close Effect Scope to interrupt every scoped fiber deterministically
      await this.runtime
        .runPromise(Scope.close(this.scope, Exit.void).pipe(Effect.ignore))
        .catch(() => {})

      // Reap every child process group (SIGTERM -> SIGKILL)
      await Promise.all(
        [...pids].map((pid) => terminateProcessGroup(pid, this.processGroupGraceMs))
      )

      this.fibers.clear()
      this.activePids.clear()

      if (this.ownedWatchdog) {
        this.ownedWatchdog.dispose()
        this.ownedWatchdog = undefined
      }

      await this.runtime.dispose().catch(() => {})
    })()

    return this.disposePromise
  }
}
