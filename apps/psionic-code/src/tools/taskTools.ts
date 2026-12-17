/**
 * Layer 3 — Background task control & output tools (`task_output`, `task_stop`) for Psionic Code (#14758, R2-19).
 */
import * as Deferred from "effect/Deferred"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import type { TaskRuntime, TaskState } from "../runtime/taskRuntime.ts"
import type { WorkspaceTool, WorkspaceToolOutput } from "./workspaceTools.ts"

export const TASK_STOP_TOOL_NAME = "task_stop" as const
export const TASK_OUTPUT_TOOL_NAME = "task_output" as const

export const DEFAULT_TASK_OUTPUT_TIMEOUT_MS = 30_000
export const MIN_TASK_OUTPUT_TIMEOUT_MS = 10
export const MAX_TASK_OUTPUT_TIMEOUT_MS = 600_000
export const DEFAULT_TASK_OUTPUT_MAX_BYTES = 65_536
export const MAX_TASK_OUTPUT_MAX_BYTES = 262_144

const TaskStopInputSchema = Schema.Struct({
  taskId: Schema.optionalKey(Schema.String),
  task_id: Schema.optionalKey(Schema.String),
  id: Schema.optionalKey(Schema.String)
})

const TaskStopInputJson = Schema.fromJsonString(TaskStopInputSchema)

function resolveTaskIdArg(input: typeof TaskStopInputSchema.Type): string | undefined {
  const raw = input.taskId ?? input.task_id ?? input.id
  const trimmed = raw?.trim()
  return trimmed && trimmed.length > 0 ? trimmed : undefined
}

export function createTaskStopTool(taskRuntime: TaskRuntime): WorkspaceTool {
  return {
    name: TASK_STOP_TOOL_NAME,
    description:
      "Stop a running background task (`local_bash`, `local_agent`, `mcp_task`, `systemone_review`, or `local_workflow`) by `taskId`, terminating its subprocess group or Effect fiber cleanly and marking it stopped.",
    origin: "builtin",
    parameters: {
      type: "object",
      properties: {
        taskId: {
          type: "string",
          description: "ID of the background task to stop (e.g. 'task_bash_1_...')"
        }
      },
      required: ["taskId"]
    },
    readOnly: false,
    concurrencySafe: false,
    destructive: true,
    isEnabled: () => true,
    isReadOnly: () => false,
    isConcurrencySafe: () => false,
    isDestructive: () => true,
    validateInput: (input) => {
      const decoded = Schema.decodeUnknownOption(TaskStopInputSchema)(input)
      if (Option.isNone(decoded) || !resolveTaskIdArg(decoded.value)) {
        return {
          ok: false,
          error: "Invalid arguments for task_stop: Missing required parameter 'taskId'."
        }
      }
      return { ok: true }
    },
    summarizeArgs: (rawArgs) => {
      const decoded = Schema.decodeOption(TaskStopInputJson)(rawArgs.trim() || "{}")
      if (Option.isNone(decoded)) return ""
      return resolveTaskIdArg(decoded.value) ?? ""
    },
    executeRaw: (rawArgs): Effect.Effect<WorkspaceToolOutput> =>
      Effect.gen(function* () {
        const decoded = Schema.decodeOption(TaskStopInputJson)(rawArgs.trim() || "{}")
        if (Option.isNone(decoded)) {
          return {
            ok: false,
            preview: "invalid arguments",
            content: "Invalid arguments for task_stop: expected JSON object with 'taskId'."
          }
        }
        const taskId = resolveTaskIdArg(decoded.value)
        if (!taskId) {
          return {
            ok: false,
            preview: "missing taskId",
            content: "Invalid arguments for task_stop: 'taskId' must be a non-empty string."
          }
        }
        const stopped = yield* taskRuntime.stopTask(taskId)
        if (!stopped.ok || !stopped.task) {
          return {
            ok: false,
            preview: "task not found",
            content: stopped.error ?? `Background task '${taskId}' was not found.`
          }
        }
        return {
          ok: true,
          preview: `stopped ${stopped.task.id}`,
          content: JSON.stringify({
            ok: true,
            taskId: stopped.task.id,
            kind: stopped.task.kind,
            status: stopped.task.status,
            outputFile: stopped.task.outputFile
          })
        }
      })
  }
}

const TaskOutputInputSchema = Schema.Struct({
  task_id: Schema.optionalKey(Schema.String),
  taskId: Schema.optionalKey(Schema.String),
  id: Schema.optionalKey(Schema.String),
  block: Schema.optionalKey(Schema.Boolean),
  timeout: Schema.optionalKey(Schema.Number),
  timeout_ms: Schema.optionalKey(Schema.Number),
  max_bytes: Schema.optionalKey(Schema.Number),
  maxBytes: Schema.optionalKey(Schema.Number)
})

const TaskOutputInputJson = Schema.fromJsonString(TaskOutputInputSchema)

function resolveTaskOutputId(input: typeof TaskOutputInputSchema.Type): string | undefined {
  const raw = input.task_id ?? input.taskId ?? input.id
  const trimmed = raw?.trim()
  return trimmed && trimmed.length > 0 ? trimmed : undefined
}

function clampTaskOutputTimeoutMs(raw?: number): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) {
    return DEFAULT_TASK_OUTPUT_TIMEOUT_MS
  }
  return Math.max(
    MIN_TASK_OUTPUT_TIMEOUT_MS,
    Math.min(MAX_TASK_OUTPUT_TIMEOUT_MS, Math.floor(raw))
  )
}

function clampTaskOutputMaxBytes(raw?: number): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) {
    return DEFAULT_TASK_OUTPUT_MAX_BYTES
  }
  return Math.max(256, Math.min(MAX_TASK_OUTPUT_MAX_BYTES, Math.floor(raw)))
}

type TaskWaitWakeReason = "completed" | "aborted"

/**
 * Event-driven Effect `Deferred` task completion wait (zero busy-polling, deterministic
 * listener/timer teardown on completion, `AbortSignal`, timeout, or Effect fiber interruption).
 */
export function waitForTaskCompletionEffect(
  taskRuntime: TaskRuntime,
  taskId: string,
  timeoutMs: number,
  signal?: AbortSignal
): Effect.Effect<{
  readonly task: TaskState | undefined
  readonly timedOut: boolean
  readonly aborted: boolean
}> {
  return Effect.scoped(
    Effect.gen(function* () {
      const initial = taskRuntime.getTask(taskId)
      if (!initial || initial.status !== "running") {
        return { task: initial, timedOut: false, aborted: false }
      }
      if (signal?.aborted) {
        return { task: initial, timedOut: false, aborted: true }
      }

      const wakeup = yield* Deferred.make<TaskWaitWakeReason>()

      yield* Effect.acquireRelease(
        Effect.sync(() => {
          const onAbort = (): void => {
            Deferred.doneUnsafe(wakeup, Exit.succeed("aborted" as const))
          }
          const unsub = taskRuntime.subscribe(() => {
            const cur = taskRuntime.getTask(taskId)
            if (!cur || cur.status !== "running") {
              Deferred.doneUnsafe(wakeup, Exit.succeed("completed" as const))
            }
          })
          if (signal) {
            signal.addEventListener("abort", onAbort, { once: true })
          }
          return () => {
            unsub()
            if (signal) {
              signal.removeEventListener("abort", onAbort)
            }
          }
        }),
        (cleanup) => Effect.sync(cleanup)
      )

      // Re-check immediately after subscribing to close any state-transition race window
      if (signal?.aborted) {
        return { task: taskRuntime.getTask(taskId), timedOut: false, aborted: true }
      }
      const recheck = taskRuntime.getTask(taskId)
      if (!recheck || recheck.status !== "running") {
        return { task: recheck, timedOut: false, aborted: false }
      }

      const raced = yield* Deferred.await(wakeup).pipe(
        Effect.timeoutOption(Duration.millis(timeoutMs))
      )
      const latest = taskRuntime.getTask(taskId)
      if (Option.isNone(raced)) {
        const stillRunning = latest?.status === "running"
        return {
          task: latest,
          timedOut: stillRunning,
          aborted: Boolean(signal?.aborted)
        }
      }
      return {
        task: latest,
        timedOut: false,
        aborted: raced.value === "aborted"
      }
    })
  )
}

export function createTaskOutputTool(taskRuntime: TaskRuntime): WorkspaceTool {
  return {
    name: TASK_OUTPUT_TOOL_NAME,
    description:
      "Read incremental output from a background task (`local_bash`, `local_agent`, `mcp_task`, `systemone_review`, or `local_workflow`). Set `block: true` (default) to wait up to `timeout` ms for completion, or `block: false` to poll immediately.",
    origin: "builtin",
    parameters: {
      type: "object",
      properties: {
        task_id: {
          type: "string",
          description: "ID of the background task to inspect or await (e.g. 'task_bash_1_...')."
        },
        block: {
          type: "boolean",
          description:
            "Whether to wait for the task to reach a terminal status before returning output (default true)."
        },
        timeout: {
          type: "number",
          description:
            "Maximum milliseconds to wait when `block` is true (default 30000, max 600000)."
        },
        max_bytes: {
          type: "number",
          description: "Maximum incremental output bytes to read (default 65536, max 262144)."
        }
      },
      required: ["task_id"]
    },
    readOnly: true,
    concurrencySafe: true,
    destructive: false,
    isEnabled: () => true,
    isReadOnly: () => true,
    isConcurrencySafe: () => true,
    isDestructive: () => false,
    validateInput: (input) => {
      const decoded = Schema.decodeUnknownOption(TaskOutputInputSchema)(input)
      if (Option.isNone(decoded) || !resolveTaskOutputId(decoded.value)) {
        return {
          ok: false,
          error: "Invalid arguments for task_output: Missing required parameter 'task_id'."
        }
      }
      return { ok: true }
    },
    summarizeArgs: (rawArgs) => {
      const decoded = Schema.decodeOption(TaskOutputInputJson)(rawArgs.trim() || "{}")
      if (Option.isNone(decoded)) return ""
      const id = resolveTaskOutputId(decoded.value) ?? ""
      const mode = decoded.value.block === false ? "poll" : "wait"
      return id ? `${id} (${mode})` : mode
    },
    executeRaw: (rawArgs, context): Effect.Effect<WorkspaceToolOutput> =>
      Effect.gen(function* () {
        const decoded = Schema.decodeOption(TaskOutputInputJson)(rawArgs.trim() || "{}")
        if (Option.isNone(decoded)) {
          return {
            ok: false,
            preview: "invalid arguments",
            content:
              "Invalid arguments for task_output: expected JSON object with 'task_id' and optional 'block'/'timeout'."
          }
        }
        const taskId = resolveTaskOutputId(decoded.value)
        if (!taskId) {
          return {
            ok: false,
            preview: "missing task_id",
            content: "Invalid arguments for task_output: 'task_id' must be a non-empty string."
          }
        }

        const existing = taskRuntime.getTask(taskId)
        if (!existing) {
          return {
            ok: false,
            preview: "task not found",
            content: `Background task '${taskId}' was not found.`
          }
        }

        const shouldBlock = decoded.value.block !== false
        const timeoutMs = clampTaskOutputTimeoutMs(decoded.value.timeout ?? decoded.value.timeout_ms)
        const maxBytes = clampTaskOutputMaxBytes(decoded.value.max_bytes ?? decoded.value.maxBytes)

        let task: TaskState | undefined = existing
        let timedOut = false
        let aborted = false
        if (shouldBlock && existing.status === "running") {
          const waited = yield* waitForTaskCompletionEffect(
            taskRuntime,
            taskId,
            timeoutMs,
            context.signal
          )
          task = waited.task
          timedOut = waited.timedOut
          aborted = waited.aborted
        }

        if (!task) {
          return {
            ok: false,
            preview: "task not found",
            content: `Background task '${taskId}' is no longer available.`
          }
        }

        const delta = taskRuntime.readTaskOutputDelta(taskId, maxBytes)
        const output = delta?.content ?? ""
        const bytesRead = delta?.bytesRead ?? 0
        const status = task.status
        const completed = status !== "running"

        const preview = aborted
          ? `${status} (aborted, ${bytesRead}B)`
          : timedOut
            ? `${status} (timeout ${timeoutMs}ms, ${bytesRead}B)`
            : `${status} (${bytesRead}B)`

        return {
          ok: true,
          preview,
          content: JSON.stringify({
            ok: true,
            taskId: task.id,
            kind: task.kind,
            label: task.label,
            status,
            completed,
            timedOut,
            aborted,
            ...(task.exitCode !== undefined ? { exitCode: task.exitCode } : {}),
            ...(task.error !== undefined ? { error: task.error } : {}),
            output,
            bytesRead,
            offset: delta?.offset ?? 0,
            nextOffset: delta?.nextOffset ?? 0,
            totalSize: delta?.totalSize ?? 0,
            eof: delta?.eof ?? completed,
            outputFile: task.outputFile
          })
        }
      })
  }
}

export function createTaskTools(taskRuntime: TaskRuntime): ReadonlyArray<WorkspaceTool> {
  return [createTaskOutputTool(taskRuntime), createTaskStopTool(taskRuntime)]
}
