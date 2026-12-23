import { execFileSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Clock from "effect/Clock"
import * as Context from "effect/Context"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Fiber from "effect/Fiber"
import * as FiberMap from "effect/FiberMap"
import * as FiberSet from "effect/FiberSet"
import * as PubSub from "effect/PubSub"
import * as Scope from "effect/Scope"
import type { ShellOutputWatchdog } from "../sandbox/shellOutputWatchdog.ts"
import type { AgentId, SessionId, TaskId } from "./contracts.ts"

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
  readonly startedAtMs: number
  readonly turnNumber?: number | undefined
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
  readonly turnNumber?: number | undefined
  readonly startedAtMs?: number | undefined
  readonly abort?: (() => void) | undefined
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
  readonly turnNumber?: number | undefined
  readonly startedAtMs?: number | undefined
  readonly maxOutputBytes?: number | undefined
  readonly watchdog?: ShellOutputWatchdog | undefined
  readonly cleanupFilesOnExit?: ReadonlyArray<string> | undefined
}

export interface AttachPromotedBashInput {
  readonly label: string
  readonly command: string
  readonly cwd: string
  readonly ownerAgentId?: AgentId | string | undefined
  readonly turnNumber?: number | undefined
  readonly startedAtMs?: number | undefined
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
export const DEFAULT_READ_DELTA_MAX_BYTES = 65_536
export const DEFAULT_NOTIFICATION_TAIL_BYTES = 1_200
export const DEFAULT_PROCESS_GROUP_GRACE_MS = 150
export const OPEN_NOFOLLOW = fs.constants.O_NOFOLLOW ?? 0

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

export function isProcessGroupAlive(pgid: number): boolean {
  if (process.platform === "win32") return false
  if (!Number.isFinite(pgid) || pgid <= 1) return false
  if (pgid === process.pid || pgid === process.ppid) return false
  try {
    process.kill(-pgid, 0)
    return true
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code
    return code === "EPERM"
  }
}

export function isProcessOrGroupAlive(pid: number): boolean {
  return isProcessAlive(pid) || isProcessGroupAlive(pid)
}

export function sendProcessGroupSignal(pid: number, signal: NodeJS.Signals): boolean {
  if (!Number.isFinite(pid) || pid <= 1) return false
  let signaled = false
  if (process.platform !== "win32" && pid !== process.pid && pid !== process.ppid) {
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

export function forceKillProcessTree(pid: number): void {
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
    if (pid !== process.pid && pid !== process.ppid) {
      try {
        process.kill(-pid, "SIGKILL")
      } catch {
        // Already exited
      }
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
    if (!isProcessOrGroupAlive(pid)) return

    sendProcessGroupSignal(pid, "SIGTERM")

    const startMs = yield* Clock.currentTimeMillis
    const deadline = startMs + Math.max(20, graceMs)
    while ((yield* Clock.currentTimeMillis) < deadline) {
      if (!isProcessOrGroupAlive(pid)) return
      yield* Effect.sleep(Duration.millis(20))
    }

    if (!isProcessOrGroupAlive(pid)) return
    forceKillProcessTree(pid)

    const killStart = yield* Clock.currentTimeMillis
    const killDeadline = killStart + 250
    while ((yield* Clock.currentTimeMillis) < killDeadline) {
      if (!isProcessOrGroupAlive(pid)) return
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

export function openExclusiveTaskOutputFile(filePath: string): number {
  const dir = path.dirname(filePath)
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  const flags = fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | OPEN_NOFOLLOW
  const fd = fs.openSync(filePath, flags, 0o600)
  try {
    fs.fchmodSync(fd, 0o600)
  } catch {
    // Best-effort on platforms without POSIX fchmod
  }
  return fd
}

export function readTailSafe(filePath: string, maxBytes: number): string {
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

export interface MutableTaskRecord {
  id: TaskId
  kind: BackgroundTaskKind
  status: BackgroundTaskStatus
  label: string
  ownerAgentId: AgentId
  outputFile: string
  outputOffset: number
  startedAt: number
  startedAtMs: number
  turnNumber?: number | undefined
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

export function snapshotTask(rec: MutableTaskRecord): TaskState {
  const base: TaskStateBase = {
    id: rec.id,
    kind: rec.kind,
    status: rec.status,
    label: rec.label,
    ownerAgentId: rec.ownerAgentId,
    outputFile: rec.outputFile,
    outputOffset: rec.outputOffset,
    startedAt: rec.startedAt,
    startedAtMs: rec.startedAtMs,
    ...(rec.turnNumber !== undefined ? { turnNumber: rec.turnNumber } : {}),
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

export interface TaskRuntimeFiberCore {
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

export interface BashProcessExit {
  readonly exitCode: number | null
  readonly signal: NodeJS.Signals | null
  readonly error?: string | undefined
  readonly watchdogTriggered?: boolean | undefined
}
