/**
 * First-party `psionic/oa-scheduler` Effect v4 `WorkspaceTool` wrappers (`cron_create`,
 * `cron_list`, `cron_delete`, and zero-process interruptible `sleep`).
 *
 * Routes all 4 tools through `ModWorkerSupervisor` + `psionic_host.*` host bridge in live
 * sessions (`0` `node:fs`, `child_process`, `fetch`, `process`, or URL literals).
 */
import crypto from "node:crypto"
import type { ModWorkerSupervisor } from "@openagentsinc/agent/plugin/modWorker.ts"
import * as Deferred from "effect/Deferred"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import type {
  CronScheduler,
  ScheduledCronTask,
  ScheduledTaskScope
} from "../../../../src/runtime/scheduler.ts"
import {
  MAX_SLEEP_SECONDS,
  type SleepWakeupBus,
  type SleepWakeupSource
} from "../../../../src/runtime/sleepWakeupBus.ts"
import type { TaskRuntime } from "../../../../src/runtime/taskRuntime.ts"
import type {
  WorkspaceTool,
  WorkspaceToolContext,
  WorkspaceToolOutput
} from "../../../../src/tools/workspaceTools.ts"

export const CRON_CREATE_TOOL_NAME = "cron_create" as const
export const CRON_LIST_TOOL_NAME = "cron_list" as const
export const CRON_DELETE_TOOL_NAME = "cron_delete" as const
export const SLEEP_TOOL_NAME = "sleep" as const

const CronCreateSchema = Schema.Struct({
  expression: Schema.optionalKey(Schema.String),
  cron: Schema.optionalKey(Schema.String),
  schedule: Schema.optionalKey(Schema.String),
  prompt: Schema.optionalKey(Schema.String),
  scope: Schema.optionalKey(Schema.Literals(["session", "durable"])),
  label: Schema.optionalKey(Schema.String),
  gateCommand: Schema.optionalKey(Schema.String),
  gate_command: Schema.optionalKey(Schema.String),
  gateTimeoutMs: Schema.optionalKey(Schema.Number),
  gate_timeout_ms: Schema.optionalKey(Schema.Number),
  maxJitterMs: Schema.optionalKey(Schema.Number),
  max_jitter_ms: Schema.optionalKey(Schema.Number)
})
const CronCreateJson = Schema.fromJsonString(CronCreateSchema)

const CronListSchema = Schema.Struct({
  scope: Schema.optionalKey(Schema.Literals(["session", "durable"]))
})
const CronListJson = Schema.fromJsonString(CronListSchema)

const CronDeleteSchema = Schema.Struct({
  id: Schema.optionalKey(Schema.String),
  taskId: Schema.optionalKey(Schema.String),
  task_id: Schema.optionalKey(Schema.String)
})
const CronDeleteJson = Schema.fromJsonString(CronDeleteSchema)

const SleepInputSchema = Schema.Struct({
  seconds: Schema.optionalKey(Schema.Number),
  reason: Schema.optionalKey(Schema.String)
})
const SleepInputJson = Schema.fromJsonString(SleepInputSchema)

export interface InterruptibleSleepOutcome {
  readonly ok: true
  readonly wokenBy: SleepWakeupSource
  readonly interrupted: boolean
  readonly requestedSeconds: number
  readonly elapsedMs: number
  readonly reason?: string | undefined
  readonly detail?: string | undefined
  readonly taskId?: string | undefined
}

export function executeInterruptibleSleepEffect(input: {
  readonly seconds: number
  readonly reason?: string | undefined
  readonly signal?: AbortSignal | undefined
  readonly wakeupBus?: SleepWakeupBus | undefined
  readonly taskRuntime?: TaskRuntime | undefined
}): Effect.Effect<InterruptibleSleepOutcome> {
  const { seconds, reason, signal, wakeupBus, taskRuntime } = input
  const durationMs = Math.max(1, Math.round(seconds * 1_000))

  type SleepResolution = {
    readonly wokenBy: SleepWakeupSource
    readonly detail?: string | undefined
    readonly taskId?: string | undefined
  }

  return Effect.scoped(
    Effect.gen(function* () {
      const startedAt = Date.now()
      const buildOutcome = (res: SleepResolution): InterruptibleSleepOutcome => {
        const elapsedMs = Date.now() - startedAt
        const interrupted = res.wokenBy !== "timeout"
        return {
          ok: true,
          wokenBy: res.wokenBy,
          interrupted,
          requestedSeconds: seconds,
          elapsedMs,
          ...(reason ? { reason } : {}),
          ...(res.detail ? { detail: res.detail } : {}),
          ...(res.taskId ? { taskId: res.taskId } : {})
        }
      }
      if (signal?.aborted) {
        return buildOutcome({ wokenBy: "abort", detail: "AbortSignal already aborted" })
      }
      const wakeup = yield* Deferred.make<SleepResolution>()
      const runningAtStart = taskRuntime
        ? new Set(taskRuntime.listTasks().filter((t) => t.status === "running").map((t) => t.id))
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
          if (signal) signal.addEventListener("abort", onAbort, { once: true })
          const unsubBus = wakeupBus?.subscribe((ev) => {
            Deferred.doneUnsafe(
              wakeup,
              Exit.succeed({ wokenBy: ev.source, detail: ev.detail, taskId: ev.taskId })
            )
          })
          const unsubTasks = taskRuntime?.subscribe(() => {
            const hit = checkCompletedWatchedTask()
            if (hit) Deferred.doneUnsafe(wakeup, Exit.succeed(hit))
          })
          return () => {
            unsubBus?.()
            unsubTasks?.()
            if (signal) signal.removeEventListener("abort", onAbort)
          }
        }),
        (cleanup) => Effect.sync(cleanup)
      )
      if (signal?.aborted) {
        return buildOutcome({ wokenBy: "abort", detail: "AbortSignal triggered" })
      }
      const immediateHit = checkCompletedWatchedTask()
      if (immediateHit) return buildOutcome(immediateHit)
      const raced = yield* Deferred.await(wakeup).pipe(
        Effect.timeoutOption(Duration.millis(durationMs))
      )
      return Option.isSome(raced) ? buildOutcome(raced.value) : buildOutcome({ wokenBy: "timeout" })
    })
  )
}

export function createCronTools(
  scheduler: CronScheduler,
  hooks?: {
    readonly invokeViaModWorker?: (() => Promise<ModWorkerSupervisor>) | undefined
    readonly onInvoked?: ((toolName: string) => void) | undefined
  }
): ReadonlyArray<WorkspaceTool> {
  const cronCreateTool: WorkspaceTool = {
    name: CRON_CREATE_TOOL_NAME,
    description:
      "Create a scheduled 5-field cron task (session-scoped in memory or durable workspace schedule with multi-session lease locking).",
    origin: "builtin",
    parameters: {
      type: "object",
      properties: {
        expression: { type: "string" },
        prompt: { type: "string" },
        scope: { type: "string", enum: ["session", "durable"] },
        label: { type: "string" },
        gateCommand: { type: "string" },
        gateTimeoutMs: { type: "number" },
        maxJitterMs: { type: "number" }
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
      const d = Schema.decodeUnknownOption(CronCreateSchema)(input)
      if (Option.isNone(d)) {
        return {
          ok: false,
          error:
            "Invalid arguments for cron_create: expected JSON object with 'expression' and 'prompt'."
        }
      }
      const expr = (d.value.expression ?? d.value.cron ?? d.value.schedule)?.trim()
      if (!expr) {
        return {
          ok: false,
          error: "Invalid arguments for cron_create: Missing required parameter 'expression'."
        }
      }
      if (!d.value.prompt?.trim()) {
        return {
          ok: false,
          error: "Invalid arguments for cron_create: Missing required parameter 'prompt'."
        }
      }
      return { ok: true }
    },
    summarizeArgs: (rawArgs) => {
      const d = Schema.decodeOption(CronCreateJson)(rawArgs.trim() || "{}")
      if (Option.isNone(d)) return ""
      const expr = (d.value.expression ?? d.value.cron ?? d.value.schedule)?.trim() ?? ""
      return `${expr} [${d.value.scope ?? "session"}]`.trim()
    },
    executeRaw: (rawArgs): Effect.Effect<WorkspaceToolOutput> =>
      Effect.gen(function* () {
        const d = Schema.decodeOption(CronCreateJson)(rawArgs.trim() || "{}")
        const expression = Option.isSome(d)
          ? (d.value.expression ?? d.value.cron ?? d.value.schedule)?.trim()
          : undefined
        const prompt = Option.isSome(d) ? d.value.prompt?.trim() : undefined
        if (!Option.isSome(d) || !expression || !prompt) {
          return {
            ok: false,
            preview: "missing required fields",
            content: "Invalid arguments for cron_create: both 'expression' and 'prompt' are required."
          }
        }
        const scope = (d.value.scope ?? "session") as ScheduledTaskScope
        const maxJitterMs = d.value.maxJitterMs ?? d.value.max_jitter_ms
        const gateCommand = (d.value.gateCommand ?? d.value.gate_command)?.trim() || undefined
        const gateTimeoutMs = d.value.gateTimeoutMs ?? d.value.gate_timeout_ms

        let created: ScheduledCronTask
        if (hooks?.invokeViaModWorker) {
          const sup = yield* Effect.promise(() => hooks.invokeViaModWorker!())
          const modExit = yield* Effect.result(
            sup.invokeModToolEffect({
              pluginId: "psionic/oa-scheduler",
              toolName: CRON_CREATE_TOOL_NAME,
              args: {
                expression,
                prompt,
                scope,
                ...(d.value.label ? { label: d.value.label } : {}),
                ...(gateCommand ? { gateCommand } : {}),
                ...(gateTimeoutMs !== undefined ? { gateTimeoutMs } : {}),
                ...(maxJitterMs !== undefined ? { maxJitterMs } : {})
              }
            })
          )
          if (modExit._tag === "Failure") {
            return {
              ok: false,
              preview: "invalid cron expression",
              content: `Failed to create scheduled task: ${modExit.failure.message}`
            }
          }
          const modPayload = modExit.success as {
            readonly task?: ScheduledCronTask
          }
          if (modPayload.task && typeof modPayload.task.nextFireAtMs === "number") {
            created = modPayload.task
          } else {
            const fallbackExit = yield* Effect.result(
              Effect.try({
                try: () =>
                  scheduler.createTask({
                    expression,
                    prompt,
                    scope,
                    label: d.value.label,
                    gateCommand,
                    gateTimeoutMs,
                    maxJitterMs
                  }),
                catch: (err) => (err instanceof Error ? err.message : String(err))
              })
            )
            if (fallbackExit._tag === "Failure") {
              return {
                ok: false,
                preview: "invalid cron expression",
                content: `Failed to create scheduled task: ${fallbackExit.failure}`
              }
            }
            created = fallbackExit.success
          }
        } else {
          const createdExit = yield* Effect.result(
            Effect.try({
              try: () =>
                scheduler.createTask({
                  expression,
                  prompt,
                  scope,
                  label: d.value.label,
                  gateCommand,
                  gateTimeoutMs,
                  maxJitterMs
                }),
              catch: (err) => (err instanceof Error ? err.message : String(err))
            })
          )
          if (createdExit._tag === "Failure") {
            return {
              ok: false,
              preview: "invalid cron expression",
              content: `Failed to create scheduled task: ${createdExit.failure}`
            }
          }
          created = createdExit.success
        }

        hooks?.onInvoked?.(CRON_CREATE_TOOL_NAME)
        return {
          ok: true,
          preview: `created ${created.id} (${created.expression})`,
          content: JSON.stringify({
            ok: true,
            task: created,
            nextFireAtIso: new Date(created.nextFireAtMs).toISOString()
          })
        }
      })
  }

  const cronListTool: WorkspaceTool = {
    name: CRON_LIST_TOOL_NAME,
    description:
      "List scheduled session and durable workspace cron tasks along with missed startup tasks.",
    origin: "builtin",
    parameters: {
      type: "object",
      properties: { scope: { type: "string", enum: ["session", "durable"] } },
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
      const d = Schema.decodeOption(CronListJson)(rawArgs.trim() || "{}")
      return Option.isSome(d) ? (d.value.scope ?? "all") : ""
    },
    executeRaw: (rawArgs): Effect.Effect<WorkspaceToolOutput> =>
      Effect.gen(function* () {
        const d = Schema.decodeOption(CronListJson)(rawArgs.trim() || "{}")
        const scope = Option.isSome(d) ? d.value.scope : undefined

        let tasks: ReadonlyArray<ScheduledCronTask>
        let missedTasks: ReturnType<CronScheduler["getMissedTasks"]>

        if (hooks?.invokeViaModWorker) {
          const sup = yield* Effect.promise(() => hooks.invokeViaModWorker!())
          const modExit = yield* Effect.result(
            sup.invokeModToolEffect({
              pluginId: "psionic/oa-scheduler",
              toolName: CRON_LIST_TOOL_NAME,
              args: scope ? { scope } : {}
            })
          )
          if (modExit._tag === "Failure") {
            return {
              ok: false,
              preview: "cron_list failed",
              content: `Failed to list scheduled tasks: ${modExit.failure.message}`
            }
          }
          const modPayload = modExit.success as {
            readonly tasks?: ReadonlyArray<ScheduledCronTask>
            readonly missedTasks?: ReturnType<CronScheduler["getMissedTasks"]>
          }
          tasks = modPayload.tasks ?? scheduler.listTasks(scope ? { scope } : undefined)
          missedTasks = modPayload.missedTasks ?? scheduler.getMissedTasks()
        } else {
          tasks = scheduler.listTasks(scope ? { scope } : undefined)
          missedTasks = scheduler.getMissedTasks()
        }

        hooks?.onInvoked?.(CRON_LIST_TOOL_NAME)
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
    description: "Delete a scheduled session or durable workspace cron task by ID.",
    origin: "builtin",
    parameters: {
      type: "object",
      properties: { id: { type: "string" } },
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
      const d = Schema.decodeUnknownOption(CronDeleteSchema)(input)
      const id = Option.isSome(d)
        ? (d.value.id ?? d.value.taskId ?? d.value.task_id)?.trim()
        : undefined
      return id
        ? { ok: true }
        : { ok: false, error: "Invalid arguments for cron_delete: Missing required parameter 'id'." }
    },
    summarizeArgs: (rawArgs) => {
      const d = Schema.decodeOption(CronDeleteJson)(rawArgs.trim() || "{}")
      return Option.isSome(d)
        ? ((d.value.id ?? d.value.taskId ?? d.value.task_id)?.trim() ?? "")
        : ""
    },
    executeRaw: (rawArgs): Effect.Effect<WorkspaceToolOutput> =>
      Effect.gen(function* () {
        const d = Schema.decodeOption(CronDeleteJson)(rawArgs.trim() || "{}")
        const id = Option.isSome(d)
          ? (d.value.id ?? d.value.taskId ?? d.value.task_id)?.trim()
          : undefined
        if (!id) {
          return {
            ok: false,
            preview: "missing id",
            content: "Invalid arguments for cron_delete: 'id' must be a non-empty string."
          }
        }

        if (hooks?.invokeViaModWorker) {
          const sup = yield* Effect.promise(() => hooks.invokeViaModWorker!())
          const modExit = yield* Effect.result(
            sup.invokeModToolEffect({
              pluginId: "psionic/oa-scheduler",
              toolName: CRON_DELETE_TOOL_NAME,
              args: { id }
            })
          )
          if (modExit._tag === "Failure") {
            return {
              ok: false,
              preview: "task not found",
              content: modExit.failure.message
            }
          }
          const modPayload = modExit.success as {
            readonly deleted?: ScheduledCronTask
          }
          if (modPayload.deleted) {
            hooks?.onInvoked?.(CRON_DELETE_TOOL_NAME)
            return {
              ok: true,
              preview: `deleted ${modPayload.deleted.id}`,
              content: JSON.stringify({ ok: true, deleted: modPayload.deleted })
            }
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
        hooks?.onInvoked?.(CRON_DELETE_TOOL_NAME)
        return {
          ok: true,
          preview: `deleted ${res.deleted.id}`,
          content: JSON.stringify({ ok: true, deleted: res.deleted })
        }
      })
  }

  return [cronCreateTool, cronListTool, cronDeleteTool]
}

export interface CreateSleepToolOptions {
  readonly wakeupBus?: SleepWakeupBus | undefined
  readonly taskRuntime?: TaskRuntime | undefined
  readonly maxSeconds?: number | undefined
  readonly invokeViaModWorker?: (() => Promise<ModWorkerSupervisor>) | undefined
  readonly registerSleepSignal?:
    | ((sleepCallId: string, signal: AbortSignal | undefined) => () => void)
    | undefined
  readonly onInvoked?: (() => void) | undefined
}

export function createSleepTool(options: CreateSleepToolOptions = {}): WorkspaceTool {
  const maxSeconds = Math.max(1, options.maxSeconds ?? MAX_SLEEP_SECONDS)
  return {
    name: SLEEP_TOOL_NAME,
    description:
      "Interruptible zero-process sleep for `seconds` (up to 3600s). Resolves immediately on AbortSignal, queued user input wakeup, or background `<task-notification>`.",
    origin: "builtin",
    parameters: {
      type: "object",
      properties: {
        seconds: { type: "number", description: "Duration to sleep in seconds (> 0, max 3600)" },
        reason: { type: "string", description: "Optional brief reason for waiting" }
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
      const d = Schema.decodeUnknownOption(SleepInputSchema)(input)
      const secs = Option.isSome(d) ? d.value.seconds : undefined
      if (secs === undefined || !Number.isFinite(secs) || secs <= 0) {
        return { ok: false, error: "Invalid arguments for sleep: 'seconds' must be a positive number." }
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
      const d = Schema.decodeOption(SleepInputJson)(rawArgs.trim() || "{}")
      if (Option.isNone(d) || d.value.seconds === undefined) return ""
      const r = d.value.reason?.trim()
      return `${d.value.seconds}s${r ? ` (${r.slice(0, 40)})` : ""}`
    },
    executeRaw: (rawArgs, context?: WorkspaceToolContext): Effect.Effect<WorkspaceToolOutput> =>
      Effect.gen(function* () {
        const d = Schema.decodeOption(SleepInputJson)(rawArgs.trim() || "{}")
        const seconds = Option.isSome(d) ? d.value.seconds : undefined
        const reason = Option.isSome(d) ? d.value.reason?.trim() : undefined
        if (seconds === undefined || !Number.isFinite(seconds) || seconds <= 0) {
          return {
            ok: false,
            preview: "invalid seconds",
            content: "Invalid arguments for sleep: 'seconds' must be a positive number."
          }
        }
        if (seconds > maxSeconds) {
          return {
            ok: false,
            preview: "seconds exceeds limit",
            content: `Invalid arguments for sleep: 'seconds' (${seconds}) exceeds maximum (${maxSeconds}s).`
          }
        }

        let outcome: InterruptibleSleepOutcome
        if (options.invokeViaModWorker) {
          const sup = yield* Effect.promise(() => options.invokeViaModWorker!())
          const sleepCallId = `sleep_${crypto.randomBytes(8).toString("hex")}`
          const unregister = options.registerSleepSignal?.(sleepCallId, context?.signal)
          const modExit = yield* Effect.result(
            sup
              .invokeModToolEffect({
                pluginId: "psionic/oa-scheduler",
                toolName: SLEEP_TOOL_NAME,
                args: {
                  seconds,
                  maxSleepSeconds: maxSeconds,
                  sleepCallId,
                  ...(reason ? { reason } : {})
                }
              })
              .pipe(Effect.ensuring(Effect.sync(() => unregister?.())))
          )
          if (modExit._tag === "Failure") {
            return {
              ok: false,
              preview: "sleep failed",
              content: `Sleep failed: ${modExit.failure.message}`
            }
          }
          outcome = modExit.success as InterruptibleSleepOutcome
        } else {
          outcome = yield* executeInterruptibleSleepEffect({
            seconds,
            reason,
            signal: context?.signal,
            wakeupBus: options.wakeupBus,
            taskRuntime: options.taskRuntime
          })
        }

        options.onInvoked?.()
        return {
          ok: true,
          preview: outcome.interrupted
            ? `woken by ${outcome.wokenBy} after ${outcome.elapsedMs}ms`
            : `slept ${seconds}s`,
          content: JSON.stringify(outcome)
        }
      })
  }
}

export function createSchedulerTools(options: {
  readonly scheduler: CronScheduler
  readonly wakeupBus?: SleepWakeupBus | undefined
  readonly taskRuntime?: TaskRuntime | undefined
  readonly maxSleepSeconds?: number | undefined
  readonly invokeViaModWorker?: (() => Promise<ModWorkerSupervisor>) | undefined
  readonly registerSleepSignal?:
    | ((sleepCallId: string, signal: AbortSignal | undefined) => () => void)
    | undefined
  readonly onInvoked?: ((toolName: string) => void) | undefined
}): ReadonlyArray<WorkspaceTool> {
  return [
    ...createCronTools(options.scheduler, {
      invokeViaModWorker: options.invokeViaModWorker,
      onInvoked: options.onInvoked
    }),
    createSleepTool({
      wakeupBus: options.wakeupBus,
      taskRuntime: options.taskRuntime,
      maxSeconds: options.maxSleepSeconds,
      invokeViaModWorker: options.invokeViaModWorker,
      registerSleepSignal: options.registerSleepSignal,
      onInvoked: options.onInvoked ? () => options.onInvoked!(SLEEP_TOOL_NAME) : undefined
    })
  ]
}
