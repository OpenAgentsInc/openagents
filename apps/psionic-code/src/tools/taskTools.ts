/**
 * Layer 3 — Background task control tools (`task_stop`) for Psionic Code (#14758).
 */
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import type { TaskRuntime } from "../runtime/taskRuntime.ts"
import type { WorkspaceTool, WorkspaceToolOutput } from "./workspaceTools.ts"

export const TASK_STOP_TOOL_NAME = "task_stop" as const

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
