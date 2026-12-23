/**
 * First-party `psionic_host.*` capability bridge and revocation-feed fetcher
 * for `PluginSessionRuntime` (`PLG-01`..`PLG-06`, `#14928`–`#14934`).
 */
import type { ModHostToolCapability } from "@openagentsinc/agent/plugin/modWorker.ts"
import {
  scrubHostPathsForGuest,
  type OpaqueHandleTable
} from "@openagentsinc/agent/plugin/opaqueHandles.ts"
import type { RevocationFeedFetcher } from "@openagentsinc/agent/plugin/revocationSubscriber.ts"
import {
  executeSovereignHostToolEffect,
  SOVEREIGN_CONSULT_AGENT_TOOL_NAME,
  SOVEREIGN_DISCOVER_AGENTS_TOOL_NAME,
  SOVEREIGN_RELAY_HEALTH_TOOL_NAME,
  SOVEREIGN_SPAWN_AGENT_TOOL_NAME,
  SOVEREIGN_X402_QUOTE_TOOL_NAME
} from "@openagentsinc/agent/sovereign/pluginHostBridge.ts"
import {
  createReadPdfWorkspaceTool,
  type CreateReadPdfToolOptions
} from "@openagentsinc/agent/tools/readPdf.ts"
import { Deferred, Duration, Effect, Exit, Option } from "effect"
import type { SessionTraceSellerHost } from "../capabilities/traceSeller.types.ts"
import type { CronScheduler, ScheduledTaskScope } from "../runtime/scheduler.ts"
import {
  MAX_SLEEP_SECONDS,
  type SleepWakeupBus,
  type SleepWakeupSource
} from "../runtime/sleepWakeupBus.ts"
import type { TaskRuntime } from "../runtime/taskRuntime.ts"
import type { WorkspaceTool, WorkspaceToolImageAttachment } from "../tools/workspaceTools.ts"

export interface ExtractedPdfAttachmentBundle {
  readonly images?: ReadonlyArray<WorkspaceToolImageAttachment> | undefined
}

export interface BuildFirstPartyModHostToolsDeps {
  readonly getCwd: () => string
  readonly readPdfTool?: WorkspaceTool | undefined
  readonly readPdfOptions?: CreateReadPdfToolOptions | undefined
  readonly getEndpointProvider?: (() => string) | undefined
  readonly resolveHandles?: ((handleId?: string) => OpaqueHandleTable | undefined) | undefined
  readonly recordExtractedPdfAttachments?:
    | ((fsHandleId: string, bundle: ExtractedPdfAttachmentBundle) => void)
    | undefined
  readonly cronScheduler?: CronScheduler | undefined
  readonly sleepWakeupBus?: SleepWakeupBus | undefined
  readonly taskRuntime?: TaskRuntime | undefined
  readonly resolveActiveSleepSignal?: ((sleepCallId: string) => AbortSignal | undefined) | undefined
  readonly getFetchImpl?: (() => typeof fetch | undefined) | undefined
  readonly getTraceSellerHost?: (() => SessionTraceSellerHost | undefined) | undefined
}

function runHostInterruptibleSleepEffect(input: {
  readonly seconds: number
  readonly reason?: string | undefined
  readonly signal?: AbortSignal | undefined
  readonly wakeupBus?: SleepWakeupBus | undefined
  readonly taskRuntime?: TaskRuntime | undefined
}): Effect.Effect<{
  readonly ok: true
  readonly wokenBy: SleepWakeupSource
  readonly interrupted: boolean
  readonly requestedSeconds: number
  readonly elapsedMs: number
  readonly reason?: string | undefined
  readonly detail?: string | undefined
  readonly taskId?: string | undefined
}> {
  const { seconds, reason, signal, wakeupBus, taskRuntime } = input
  const durationMs = Math.max(1, Math.round(seconds * 1_000))
  type SleepRes = {
    readonly wokenBy: SleepWakeupSource
    readonly detail?: string | undefined
    readonly taskId?: string | undefined
  }
  return Effect.scoped(
    Effect.gen(function* () {
      const startedAt = Date.now()
      const formatRes = (res: SleepRes) => {
        const elapsedMs = Date.now() - startedAt
        return {
          ok: true as const,
          wokenBy: res.wokenBy,
          interrupted: res.wokenBy !== "timeout",
          requestedSeconds: seconds,
          elapsedMs,
          ...(reason ? { reason } : {}),
          ...(res.detail ? { detail: res.detail } : {}),
          ...(res.taskId ? { taskId: res.taskId } : {})
        }
      }
      if (signal?.aborted) {
        return formatRes({ wokenBy: "abort", detail: "AbortSignal already aborted" })
      }
      const wakeup = yield* Deferred.make<SleepRes>()
      const runningAtStart = taskRuntime
        ? new Set(
            taskRuntime
              .listTasks()
              .filter((t) => t.status === "running")
              .map((t) => t.id)
          )
        : undefined
      const checkDoneTask = (): SleepRes | undefined => {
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
            const hit = checkDoneTask()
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
        return formatRes({ wokenBy: "abort", detail: "AbortSignal triggered" })
      }
      const immediateHit = checkDoneTask()
      if (immediateHit) return formatRes(immediateHit)
      const raced = yield* Deferred.await(wakeup).pipe(
        Effect.timeoutOption(Duration.millis(durationMs))
      )
      return Option.isSome(raced) ? formatRes(raced.value) : formatRes({ wokenBy: "timeout" })
    })
  )
}

export function buildFirstPartyModHostTools(
  deps: BuildFirstPartyModHostToolsDeps
): ReadonlyArray<ModHostToolCapability> {
  const pdfTool =
    deps.readPdfTool ??
    createReadPdfWorkspaceTool({
      ...deps.readPdfOptions,
      getProviderId: deps.readPdfOptions?.getProviderId ?? deps.getEndpointProvider
    })
  return [
    {
      key: "psionic_host.extract_pdf",
      namespace: "psionic_host",
      name: "extract_pdf",
      execute: (args: unknown, callerPluginId: string) =>
        Effect.gen(function* () {
          if (typeof args !== "object" || args === null || Array.isArray(args)) {
            return yield* Effect.fail(
              "extract_pdf requires an active OpaqueHandleTable and object args."
            )
          }
          const rec = args as Record<string, unknown>
          const handleId = typeof rec["fsHandleId"] === "string" ? rec["fsHandleId"] : ""
          const handleTable = deps.resolveHandles?.(handleId)
          if (!handleTable) {
            return yield* Effect.fail(
              "extract_pdf requires an active OpaqueHandleTable and object args."
            )
          }
          const resolvedPath = yield* handleTable
            .resolveHostFsPath(handleId, "read", callerPluginId)
            .pipe(Effect.mapError((err) => err.message))
          const out = yield* pdfTool.executeRaw(
            JSON.stringify({
              path: resolvedPath,
              ...(typeof rec["mode"] === "string" ? { mode: rec["mode"] } : {}),
              ...(typeof rec["pages"] === "string" ? { pages: rec["pages"] } : {}),
              ...(typeof rec["query"] === "string" ? { query: rec["query"] } : {}),
              ...(typeof rec["dpi"] === "number" ? { dpi: rec["dpi"] } : {}),
              ...(typeof rec["maxChars"] === "number" ? { maxChars: rec["maxChars"] } : {})
            }),
            {
              cwd: deps.getCwd(),
              sessionId: "plugin-host",
              agentId: callerPluginId,
              ...(deps.getEndpointProvider ? { provider: deps.getEndpointProvider() } : {})
            }
          )
          if (!out.ok) {
            return yield* Effect.fail(scrubHostPathsForGuest(out.content, deps.getCwd()))
          }
          if (handleId && out.images) {
            deps.recordExtractedPdfAttachments?.(handleId, { images: out.images })
          }
          return scrubHostPathsForGuest(
            { ok: true, formatted: out.content, preview: out.preview },
            deps.getCwd()
          )
        })
    },
    {
      key: "psionic_host.cron_create",
      namespace: "psionic_host",
      name: "cron_create",
      execute: (args: unknown, callerPluginId: string) =>
        Effect.gen(function* () {
          if (!callerPluginId.startsWith("psionic/oa-scheduler")) {
            return yield* Effect.fail("Unauthorized caller for psionic_host.cron_create.")
          }
          if (
            !deps.cronScheduler ||
            typeof args !== "object" ||
            args === null ||
            Array.isArray(args)
          ) {
            return yield* Effect.fail("psionic_host.cron_create requires an active CronScheduler.")
          }
          const rec = args as Record<string, unknown>
          const expression = typeof rec["expression"] === "string" ? rec["expression"] : ""
          const prompt = typeof rec["prompt"] === "string" ? rec["prompt"] : ""
          const scope: ScheduledTaskScope = rec["scope"] === "durable" ? "durable" : "session"
          const created = yield* Effect.try({
            try: () =>
              deps.cronScheduler!.createTask({
                expression,
                prompt,
                scope,
                ...(typeof rec["label"] === "string" ? { label: rec["label"] } : {}),
                ...(typeof rec["gateCommand"] === "string"
                  ? { gateCommand: rec["gateCommand"] }
                  : {}),
                ...(typeof rec["gateTimeoutMs"] === "number"
                  ? { gateTimeoutMs: rec["gateTimeoutMs"] }
                  : {}),
                ...(typeof rec["maxJitterMs"] === "number"
                  ? { maxJitterMs: rec["maxJitterMs"] }
                  : {})
              }),
            catch: (err) => (err instanceof Error ? err.message : String(err))
          })
          return scrubHostPathsForGuest(
            {
              ok: true,
              task: created,
              nextFireAtIso: new Date(created.nextFireAtMs).toISOString()
            },
            deps.getCwd()
          )
        })
    },
    {
      key: "psionic_host.cron_list",
      namespace: "psionic_host",
      name: "cron_list",
      execute: (args: unknown, callerPluginId: string) =>
        Effect.gen(function* () {
          if (!callerPluginId.startsWith("psionic/oa-scheduler")) {
            return yield* Effect.fail("Unauthorized caller for psionic_host.cron_list.")
          }
          if (!deps.cronScheduler) {
            return yield* Effect.fail("psionic_host.cron_list requires an active CronScheduler.")
          }
          const rec =
            typeof args === "object" && args !== null && !Array.isArray(args)
              ? (args as Record<string, unknown>)
              : {}
          const scope =
            rec["scope"] === "session" || rec["scope"] === "durable" ? rec["scope"] : undefined
          const tasks = deps.cronScheduler.listTasks(scope ? { scope } : undefined)
          const missedTasks = deps.cronScheduler.getMissedTasks()
          return scrubHostPathsForGuest(
            { ok: true, count: tasks.length, tasks, missedTasks },
            deps.getCwd()
          )
        })
    },
    {
      key: "psionic_host.cron_delete",
      namespace: "psionic_host",
      name: "cron_delete",
      execute: (args: unknown, callerPluginId: string) =>
        Effect.gen(function* () {
          if (!callerPluginId.startsWith("psionic/oa-scheduler")) {
            return yield* Effect.fail("Unauthorized caller for psionic_host.cron_delete.")
          }
          if (
            !deps.cronScheduler ||
            typeof args !== "object" ||
            args === null ||
            Array.isArray(args)
          ) {
            return yield* Effect.fail("psionic_host.cron_delete requires an active CronScheduler.")
          }
          const rec = args as Record<string, unknown>
          const id = typeof rec["id"] === "string" ? rec["id"].trim() : ""
          const res = deps.cronScheduler.deleteTask(id)
          if (!res.ok || !res.deleted) {
            return yield* Effect.fail(res.error ?? `Scheduled task '${id}' not found.`)
          }
          return scrubHostPathsForGuest({ ok: true, deleted: res.deleted }, deps.getCwd())
        })
    },
    {
      key: "psionic_host.sleep",
      namespace: "psionic_host",
      name: "sleep",
      execute: (args: unknown, callerPluginId: string) =>
        Effect.gen(function* () {
          if (!callerPluginId.startsWith("psionic/oa-scheduler")) {
            return yield* Effect.fail("Unauthorized caller for psionic_host.sleep.")
          }
          if (typeof args !== "object" || args === null || Array.isArray(args)) {
            return yield* Effect.fail("psionic_host.sleep requires object args.")
          }
          const rec = args as Record<string, unknown>
          const seconds = typeof rec["seconds"] === "number" ? rec["seconds"] : NaN
          if (!Number.isFinite(seconds) || seconds <= 0 || seconds > MAX_SLEEP_SECONDS) {
            return yield* Effect.fail("psionic_host.sleep requires 0 < seconds <= 3600.")
          }
          const reason = typeof rec["reason"] === "string" ? rec["reason"] : undefined
          const sleepCallId =
            typeof rec["sleepCallId"] === "string" ? rec["sleepCallId"] : undefined
          const signal = sleepCallId ? deps.resolveActiveSleepSignal?.(sleepCallId) : undefined
          const out = yield* runHostInterruptibleSleepEffect({
            seconds,
            reason,
            signal,
            wakeupBus: deps.sleepWakeupBus,
            taskRuntime: deps.taskRuntime
          })
          return scrubHostPathsForGuest(out, deps.getCwd())
        })
    },
    ...[
      SOVEREIGN_RELAY_HEALTH_TOOL_NAME,
      SOVEREIGN_DISCOVER_AGENTS_TOOL_NAME,
      SOVEREIGN_CONSULT_AGENT_TOOL_NAME,
      SOVEREIGN_SPAWN_AGENT_TOOL_NAME,
      SOVEREIGN_X402_QUOTE_TOOL_NAME
    ].map((sovTool): ModHostToolCapability => ({
      key: `psionic_host.${sovTool}`,
      namespace: "psionic_host",
      name: sovTool,
      execute: (args: unknown, callerPluginId: string) =>
        executeSovereignHostToolEffect(sovTool, args, callerPluginId, {
          getCwd: deps.getCwd,
          getFetchImpl: deps.getFetchImpl
        })
    })),
    ...(typeof __PSIONIC_FEATURE_TRACE_SELLER__ !== "undefined" && __PSIONIC_FEATURE_TRACE_SELLER__
      ? [
          {
            key: "psionic_host.trace_seller_dispatch",
            namespace: "psionic_host",
            name: "trace_seller_dispatch",
            execute: (args: unknown, callerPluginId: string) =>
              Effect.gen(function* () {
                if (!callerPluginId.startsWith("psionic/oa-trace-seller")) {
                  return yield* Effect.fail(
                    "Unauthorized caller for psionic_host.trace_seller_dispatch."
                  )
                }
                const host = deps.getTraceSellerHost?.()
                if (
                  !host?.dispatchModTool ||
                  typeof args !== "object" ||
                  args === null ||
                  Array.isArray(args)
                ) {
                  return yield* Effect.fail(
                    "psionic_host.trace_seller_dispatch requires an active SessionTraceSellerHost."
                  )
                }
                const rec = args as Record<string, unknown>
                const toolName = typeof rec["toolName"] === "string" ? rec["toolName"] : ""
                const innerArgs =
                  typeof rec["args"] === "object" &&
                  rec["args"] !== null &&
                  !Array.isArray(rec["args"])
                    ? (rec["args"] as Record<string, unknown>)
                    : {}
                return yield* host.dispatchModTool(toolName, innerArgs)
              })
          } satisfies ModHostToolCapability
        ]
      : [])
  ]
}

function isAllowedRevocationFeedUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl)
    if (parsed.protocol === "https:") return true
    if (parsed.protocol === "http:") {
      const host = parsed.hostname.toLowerCase()
      return host === "127.0.0.1" || host === "localhost" || host === "::1" || host === "[::1]"
    }
    return false
  } catch {
    return false
  }
}

export function makeDefaultRevocationFeedFetcher(): RevocationFeedFetcher {
  return async ({ feedUrl, ifNoneMatch }) => {
    if (!isAllowedRevocationFeedUrl(feedUrl)) {
      return { status: 400 }
    }
    const headers: Record<string, string> = { accept: "application/json" }
    if (ifNoneMatch) {
      headers["if-none-match"] = ifNoneMatch
    }
    const res = await fetch(feedUrl, { method: "GET", headers })
    const etag = res.headers.get("etag")
    if (res.status === 304) {
      return { status: 304, ...(etag ? { etag } : {}) }
    }
    const bodyText = await res.text()
    return { status: res.status, ...(etag ? { etag } : {}), bodyText }
  }
}
