/**
 * Layer 3 — Local Cron Scheduler Tools (`cron_create`, `cron_list`, `cron_delete`)
 * and Zero-Process Interruptible `sleep` Tool (#14769).
 */
import * as Deferred from "effect/Deferred"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import type { CronScheduler, ScheduledTaskScope } from "../runtime/scheduler.ts"
import type { TaskNotification, TaskRuntime } from "../runtime/taskRuntime.ts"
import type { WorkspaceTool, WorkspaceToolContext, WorkspaceToolOutput } from "./workspaceTools.ts"

export const CRON_CREATE_TOOL_NAME = "cron_create" as const
export const CRON_LIST_TOOL_NAME = "cron_list" as const
export const CRON_DELETE_TOOL_NAME = "cron_delete" as const
export const SLEEP_TOOL_NAME = "sleep" as const

export const MAX_SLEEP_SECONDS = 3_600

export type SleepWakeupSource = "timeout" | "abort" | "user_input" | "task_notification"

export interface SleepWakeupEvent {
  readonly source: Exclude<SleepWakeupSource, "timeout" | "abort">
  readonly detail?: string | undefined
  readonly taskId?: string | undefined
  readonly timestampMs: number
}

/**
 * Lightweight wakeup bus allowing queued user input or `<task-notification>` events
 * to interrupt an in-flight `sleep` tool call in `< 10ms` with zero child processes.
 */
export class SleepWakeupBus {
  private readonly listeners = new Set<(event: SleepWakeupEvent) => void>()

  subscribe(listener: (event: SleepWakeupEvent) => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  getListenerCount(): number {
    return this.listeners.size
  }

  /**
   * Event-driven Effect `Deferred` waiter resolving on the next wakeup event with
   * automatic listener cleanup on completion or fiber interruption.
   */
  awaitNext(): Effect.Effect<SleepWakeupEvent> {
    const bus = this
    return Effect.scoped(
      Effect.gen(function* () {
        const next = yield* Deferred.make<SleepWakeupEvent>()
        yield* Effect.acquireRelease(
          Effect.sync(() =>
            bus.subscribe((event: SleepWakeupEvent) => {
              Deferred.doneUnsafe(next, Exit.succeed(event))
            })
          ),
          (unsub) => Effect.sync(unsub)
        )
        return yield* Deferred.await(next)
      })
    )
  }

  emit(event: SleepWakeupEvent): void {
    for (const listener of [...this.listeners]) {
      try {
        listener(event)
      } catch {
        // Never allow observer errors to block wakeups
      }
    }
  }

  notifyUserInput(preview?: string): void {
    this.emit({
      source: "user_input",
      ...(preview ? { detail: preview.slice(0, 120) } : {}),
      timestampMs: Date.now()
    })
  }

  notifyTaskNotification(
    notification:
      | Pick<TaskNotification, "taskId" | "status" | "label">
      | { readonly taskId: string; readonly status: string; readonly label?: string | undefined }
  ): void {
    this.emit({
      source: "task_notification",
      taskId: String(notification.taskId),
      detail: `${notification.taskId} (${notification.status})${notification.label ? `: ${notification.label}` : ""}`,
      timestampMs: Date.now()
    })
  }
}

const CronCreateInputSchema = Schema.Struct({
  expression: Schema.optionalKey(Schema.String),
  cron: Schema.optionalKey(Schema.String),
  schedule: Schema.optionalKey(Schema.String),
  prompt: Schema.optionalKey(Schema.String),
  scope: Schema.optionalKey(Schema.Literals(["session", "durable"])),
  label: Schema.optionalKey(Schema.String),
  maxJitterMs: Schema.optionalKey(Schema.Number),
  max_jitter_ms: Schema.optionalKey(Schema.Number)
})
const CronCreateInputJson = Schema.fromJsonString(CronCreateInputSchema)

const CronListInputSchema = Schema.Struct({
  scope: Schema.optionalKey(Schema.Literals(["session", "durable"]))
})
const CronListInputJson = Schema.fromJsonString(CronListInputSchema)

const CronDeleteInputSchema = Schema.Struct({
  id: Schema.optionalKey(Schema.String),
  taskId: Schema.optionalKey(Schema.String),
  task_id: Schema.optionalKey(Schema.String)
})
const CronDeleteInputJson = Schema.fromJsonString(CronDeleteInputSchema)

const SleepInputSchema = Schema.Struct({
  seconds: Schema.optionalKey(Schema.Number),
  reason: Schema.optionalKey(Schema.String)
})
const SleepInputJson = Schema.fromJsonString(SleepInputSchema)

function resolveCronExpressionArg(input: typeof CronCreateInputSchema.Type): string | undefined {
  const raw = input.expression ?? input.cron ?? input.schedule
  const trimmed = raw?.trim()
  return trimmed && trimmed.length > 0 ? trimmed : undefined
}

function resolveCronDeleteId(input: typeof CronDeleteInputSchema.Type): string | undefined {
  const raw = input.id ?? input.taskId ?? input.task_id
  const trimmed = raw?.trim()
  return trimmed && trimmed.length > 0 ? trimmed : undefined
}

export function createCronTools(scheduler: CronScheduler): ReadonlyArray<WorkspaceTool> {
  const cronCreateTool: WorkspaceTool = {
    name: CRON_CREATE_TOOL_NAME,
    description:
      "Create a scheduled 5-field cron task (session-scoped in memory or durable workspace schedule persisted to `.openagents/scheduled_tasks.json` with multi-session lease locking).",
    origin: "builtin",
    parameters: {
      type: "object",
      properties: {
        expression: {
          type: "string",
          description: "5-field cron expression (e.g. '*/5 * * * *', '0 9 * * 1-5', or '@hourly')"
        },
        prompt: {
          type: "string",
          description: "Prompt or action instruction to trigger when the schedule fires"
        },
        scope: {
          type: "string",
          enum: ["session", "durable"],
          description: "Task lifetime: 'session' (default, in-memory) or 'durable' (persisted to .openagents/scheduled_tasks.json)"
        },
        label: {
          type: "string",
          description: "Optional human-readable label for the scheduled task"
        },
        maxJitterMs: {
          type: "number",
          description: "Optional deterministic per-job jitter ceiling in milliseconds (default: 0)"
        }
      },
      required: ["expression", "prompt"]
    },
    readOnly: false,
    concurrencySafe: false,
    destructive: false,
    isEnabled: () => true,
    isReadOnly: () => false,
    isConcurrencySafe: () => false,
    isDestructive: () => false,
    validateInput: (input) => {
      const decoded = Schema.decodeUnknownOption(CronCreateInputSchema)(input)
      if (Option.isNone(decoded)) {
        return {
          ok: false,
          error: "Invalid arguments for cron_create: expected JSON object with 'expression' and 'prompt'."
        }
      }
      if (!resolveCronExpressionArg(decoded.value)) {
        return {
          ok: false,
          error: "Invalid arguments for cron_create: Missing required parameter 'expression'."
        }
      }
      if (!decoded.value.prompt || decoded.value.prompt.trim().length === 0) {
        return {
          ok: false,
          error: "Invalid arguments for cron_create: Missing required parameter 'prompt'."
        }
      }
      return { ok: true }
    },
    summarizeArgs: (rawArgs) => {
      const decoded = Schema.decodeOption(CronCreateInputJson)(rawArgs.trim() || "{}")
      if (Option.isNone(decoded)) return ""
      const expr = resolveCronExpressionArg(decoded.value) ?? ""
      const scope = decoded.value.scope ?? "session"
      return `${expr} [${scope}]`.trim()
    },
    executeRaw: (rawArgs): Effect.Effect<WorkspaceToolOutput> =>
      Effect.sync(() => {
        const decoded = Schema.decodeOption(CronCreateInputJson)(rawArgs.trim() || "{}")
        if (Option.isNone(decoded)) {
          return {
            ok: false,
            preview: "invalid arguments",
            content:
              "Invalid arguments for cron_create: expected JSON object with 'expression' and 'prompt'."
          }
        }
        const expression = resolveCronExpressionArg(decoded.value)
        const prompt = decoded.value.prompt?.trim()
        if (!expression || !prompt) {
          return {
            ok: false,
            preview: "missing required fields",
            content: "Invalid arguments for cron_create: both 'expression' and 'prompt' are required."
          }
        }
        try {
          const scope: ScheduledTaskScope = decoded.value.scope ?? "session"
          const created = scheduler.createTask({
            expression,
            prompt,
            scope,
            label: decoded.value.label,
            maxJitterMs: decoded.value.maxJitterMs ?? decoded.value.max_jitter_ms
          })
          return {
            ok: true,
            preview: `created ${created.id} (${created.expression})`,
            content: JSON.stringify({
              ok: true,
              task: created,
              nextFireAtIso: new Date(created.nextFireAtMs).toISOString()
            })
          }
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err)
          return {
            ok: false,
            preview: "invalid cron expression",
            content: `Failed to create scheduled task: ${msg}`
          }
        }
      })
  }

  const cronListTool: WorkspaceTool = {
    name: CRON_LIST_TOOL_NAME,
    description:
      "List scheduled session and durable workspace cron tasks along with any missed tasks detected on startup.",
    origin: "builtin",
    parameters: {
      type: "object",
      properties: {
        scope: {
          type: "string",
          enum: ["session", "durable"],
          description: "Optional scope filter ('session' or 'durable')"
        }
      },
      required: []
    },
    readOnly: true,
    concurrencySafe: true,
    destructive: false,
    isEnabled: () => true,
    isReadOnly: () => true,
    isConcurrencySafe: () => true,
    isDestructive: () => false,
    summarizeArgs: (rawArgs) => {
      const decoded = Schema.decodeOption(CronListInputJson)(rawArgs.trim() || "{}")
      if (Option.isNone(decoded)) return ""
      return decoded.value.scope ?? "all"
    },
    executeRaw: (rawArgs): Effect.Effect<WorkspaceToolOutput> =>
      Effect.sync(() => {
        const decoded = Schema.decodeOption(CronListInputJson)(rawArgs.trim() || "{}")
        const scope = Option.isSome(decoded) ? decoded.value.scope : undefined
        const tasks = scheduler.listTasks(scope ? { scope } : undefined)
        const missedTasks = scheduler.getMissedTasks()
        return {
          ok: true,
          preview: `${tasks.length} scheduled task(s)`,
          content: JSON.stringify({
            ok: true,
            count: tasks.length,
            tasks,
            missedTasks,
            durableStorePath: scheduler.durableStorePath
          })
        }
      })
  }

  const cronDeleteTool: WorkspaceTool = {
    name: CRON_DELETE_TOOL_NAME,
    description: "Delete a scheduled session or durable workspace cron task by its ID.",
    origin: "builtin",
    parameters: {
      type: "object",
      properties: {
        id: {
          type: "string",
          description: "ID of the scheduled task to delete (e.g. 'cron_...')"
        }
      },
      required: ["id"]
    },
    readOnly: false,
    concurrencySafe: false,
    destructive: true,
    isEnabled: () => true,
    isReadOnly: () => false,
    isConcurrencySafe: () => false,
    isDestructive: () => true,
    validateInput: (input) => {
      const decoded = Schema.decodeUnknownOption(CronDeleteInputSchema)(input)
      if (Option.isNone(decoded) || !resolveCronDeleteId(decoded.value)) {
        return {
          ok: false,
          error: "Invalid arguments for cron_delete: Missing required parameter 'id'."
        }
      }
      return { ok: true }
    },
    summarizeArgs: (rawArgs) => {
      const decoded = Schema.decodeOption(CronDeleteInputJson)(rawArgs.trim() || "{}")
      if (Option.isNone(decoded)) return ""
      return resolveCronDeleteId(decoded.value) ?? ""
    },
    executeRaw: (rawArgs): Effect.Effect<WorkspaceToolOutput> =>
      Effect.sync(() => {
        const decoded = Schema.decodeOption(CronDeleteInputJson)(rawArgs.trim() || "{}")
        if (Option.isNone(decoded)) {
          return {
            ok: false,
            preview: "invalid arguments",
            content: "Invalid arguments for cron_delete: expected JSON object with 'id'."
          }
        }
        const id = resolveCronDeleteId(decoded.value)
        if (!id) {
          return {
            ok: false,
            preview: "missing id",
            content: "Invalid arguments for cron_delete: 'id' must be a non-empty string."
          }
        }
        const res = scheduler.deleteTask(id)
        if (!res.ok || !res.deleted) {
          return {
            ok: false,
            preview: "task not found",
            content: res.error ?? `Scheduled task '${id}' not found.`
          }
        }
        return {
          ok: true,
          preview: `deleted ${res.deleted.id}`,
          content: JSON.stringify({
            ok: true,
            deleted: res.deleted
          })
        }
      })
  }

  return [cronCreateTool, cronListTool, cronDeleteTool]
}

export interface CreateSleepToolOptions {
  readonly wakeupBus?: SleepWakeupBus | undefined
  readonly taskRuntime?: TaskRuntime | undefined
  readonly maxSeconds?: number | undefined
}

/**
 * Zero-process interruptible `sleep` tool taking `{ seconds, reason? }`.
 * Resolves immediately upon `AbortSignal`, queued user input wakeup, or a
 * `<task-notification>` event (waking in `< 10ms` with zero spawned child processes).
 */
export function createSleepTool(options: CreateSleepToolOptions = {}): WorkspaceTool {
  const maxSeconds = Math.max(1, options.maxSeconds ?? MAX_SLEEP_SECONDS)

  return {
    name: SLEEP_TOOL_NAME,
    description:
      "Interruptible zero-process sleep for `seconds` (up to 3600s). Resolves immediately when an AbortSignal, queued user input wakeup, or background `<task-notification>` arrives — prefer this over shelling out to `bash sleep`.",
    origin: "builtin",
    parameters: {
      type: "object",
      properties: {
        seconds: {
          type: "number",
          description: "Duration to sleep in seconds (> 0, max 3600)"
        },
        reason: {
          type: "string",
          description: "Optional brief reason for waiting"
        }
      },
      required: ["seconds"]
    },
    readOnly: true,
    concurrencySafe: true,
    destructive: false,
    isEnabled: () => true,
    isReadOnly: () => true,
    isConcurrencySafe: () => true,
    isDestructive: () => false,
    validateInput: (input) => {
      const decoded = Schema.decodeUnknownOption(SleepInputSchema)(input)
      if (Option.isNone(decoded)) {
        return {
          ok: false,
          error: "Invalid arguments for sleep: expected JSON object with positive number 'seconds'."
        }
      }
      const secs = decoded.value.seconds
      if (secs === undefined || !Number.isFinite(secs) || secs <= 0) {
        return {
          ok: false,
          error: "Invalid arguments for sleep: 'seconds' must be a positive number."
        }
      }
      if (secs > maxSeconds) {
        return {
          ok: false,
          error: `Invalid arguments for sleep: 'seconds' exceeds maximum (${maxSeconds}s).`
        }
      }
      return { ok: true }
    },
    summarizeArgs: (rawArgs) => {
      const decoded = Schema.decodeOption(SleepInputJson)(rawArgs.trim() || "{}")
      if (Option.isNone(decoded)) return ""
      const s = decoded.value.seconds
      const r = decoded.value.reason?.trim()
      return s !== undefined ? `${s}s${r ? ` (${r.slice(0, 40)})` : ""}` : ""
    },
    executeRaw: (rawArgs, context?: WorkspaceToolContext): Effect.Effect<WorkspaceToolOutput> => {
      const decoded = Schema.decodeOption(SleepInputJson)(rawArgs.trim() || "{}")
      if (Option.isNone(decoded)) {
        return Effect.succeed({
          ok: false,
          preview: "invalid arguments",
          content: "Invalid arguments for sleep: expected JSON object with 'seconds'."
        })
      }
      const seconds = decoded.value.seconds
      const reason = decoded.value.reason?.trim()
      if (seconds === undefined || !Number.isFinite(seconds) || seconds <= 0) {
        return Effect.succeed({
          ok: false,
          preview: "invalid seconds",
          content: "Invalid arguments for sleep: 'seconds' must be a positive number."
        })
      }
      if (seconds > maxSeconds) {
        return Effect.succeed({
          ok: false,
          preview: "seconds exceeds limit",
          content: `Invalid arguments for sleep: 'seconds' (${seconds}) exceeds maximum (${maxSeconds}s).`
        })
      }

      const durationMs = Math.max(1, Math.round(seconds * 1_000))
      const signal = context?.signal
      const wakeupBus = options.wakeupBus
      const taskRuntime = options.taskRuntime

      type SleepResolution = {
        readonly wokenBy: SleepWakeupSource
        readonly detail?: string | undefined
        readonly taskId?: string | undefined
      }

      return Effect.scoped(
        Effect.gen(function* () {
          const startedAt = Date.now()

          const buildOutput = (res: SleepResolution): WorkspaceToolOutput => {
            const elapsedMs = Date.now() - startedAt
            const interrupted = res.wokenBy !== "timeout"
            const preview = interrupted
              ? `woken by ${res.wokenBy} after ${elapsedMs}ms`
              : `slept ${seconds}s`
            return {
              ok: true,
              preview,
              content: JSON.stringify({
                ok: true,
                wokenBy: res.wokenBy,
                interrupted,
                requestedSeconds: seconds,
                elapsedMs,
                ...(reason ? { reason } : {}),
                ...(res.detail ? { detail: res.detail } : {}),
                ...(res.taskId ? { taskId: res.taskId } : {})
              })
            }
          }

          if (signal?.aborted) {
            return buildOutput({ wokenBy: "abort", detail: "AbortSignal already aborted" })
          }

          const wakeup = yield* Deferred.make<SleepResolution>()
          const runningAtStart = taskRuntime
            ? new Set(
                taskRuntime
                  .listTasks()
                  .filter((t) => t.status === "running")
                  .map((t) => t.id)
              )
            : undefined

          const checkCompletedWatchedTask = (): SleepResolution | undefined => {
            if (!taskRuntime || !runningAtStart || runningAtStart.size === 0) return undefined
            for (const t of taskRuntime.listTasks()) {
              if (runningAtStart.has(t.id) && t.status !== "running" && !t.notified) {
                return {
                  wokenBy: "task_notification",
                  detail: `<task-notification task-id="${t.id}" status="${t.status}">${t.label}</task-notification>`,
                  taskId: t.id
                }
              }
            }
            return undefined
          }

          yield* Effect.acquireRelease(
            Effect.sync(() => {
              const onAbort = (): void => {
                Deferred.doneUnsafe(
                  wakeup,
                  Exit.succeed({ wokenBy: "abort", detail: "AbortSignal triggered" })
                )
              }
              if (signal) {
                signal.addEventListener("abort", onAbort, { once: true })
              }
              const unsubBus = wakeupBus
                ? wakeupBus.subscribe((event) => {
                    Deferred.doneUnsafe(
                      wakeup,
                      Exit.succeed({
                        wokenBy: event.source,
                        detail: event.detail,
                        taskId: event.taskId
                      })
                    )
                  })
                : undefined
              const unsubTasks = taskRuntime
                ? taskRuntime.subscribe(() => {
                    const hit = checkCompletedWatchedTask()
                    if (hit) {
                      Deferred.doneUnsafe(wakeup, Exit.succeed(hit))
                    }
                  })
                : undefined

              return () => {
                unsubBus?.()
                unsubTasks?.()
                if (signal) {
                  signal.removeEventListener("abort", onAbort)
                }
              }
            }),
            (cleanup) => Effect.sync(cleanup)
          )

          if (signal?.aborted) {
            return buildOutput({ wokenBy: "abort", detail: "AbortSignal triggered" })
          }
          const immediateHit = checkCompletedWatchedTask()
          if (immediateHit) {
            return buildOutput(immediateHit)
          }

          const raced = yield* Deferred.await(wakeup).pipe(
            Effect.timeoutOption(Duration.millis(durationMs))
          )
          return Option.isSome(raced)
            ? buildOutput(raced.value)
            : buildOutput({ wokenBy: "timeout" })
        })
      )
    }
  }
}

export function createSchedulerTools(options: {
  readonly scheduler: CronScheduler
  readonly wakeupBus?: SleepWakeupBus | undefined
  readonly taskRuntime?: TaskRuntime | undefined
  readonly maxSleepSeconds?: number | undefined
}): ReadonlyArray<WorkspaceTool> {
  return [
    ...createCronTools(options.scheduler),
    createSleepTool({
      wakeupBus: options.wakeupBus,
      taskRuntime: options.taskRuntime,
      maxSeconds: options.maxSleepSeconds
    })
  ]
}
