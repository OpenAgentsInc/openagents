/**
 * Stage 7 (`PLG-01`..`PLG-06`, `#14928`–`#14934`) & `TC-05` (`#14958`) — Live `ChatSession` Plugin Runtime.
 *
 * Bridges:
 *   - `reconcilePlugins` + `admitSessionPlugins` (session-pinned `AdmittedSessionPin`)
 *   - `FiveTierManagedPolicyEngine` (Tier-2 plugin rule clamping + `.psionic/` `hook_write_deny`)
 *   - `ModWorkerSupervisor` + `CapabilityProjectionRegistry` + `PluginRevocationSubscriber` (`onEvictPlugin` -> `evictPluginEffect`)
 *   - Scoped `OpaqueHandleTable` registry (`resolveHandles` + `withScopedHandleTable`) + `SessionCredentialVaultManager`
 *   - First-party `psionic_host.*` host capability bridge (`extract_pdf`, `cron_create`, `cron_list`, `cron_delete`, `sleep`)
 *     and lazy dynamic-import session tool descriptors (`0` static `plugins/first-party/*` bundle imports)
 *   - `PluginCliShimBroker` (`onPsiInvoke` -> `createPsiCapShimDispatcher`)
 *   - `WorkspaceMcpBudget` + turn-level `CapabilityProvenanceItem[]` (`weights-only` default)
 *   - `/plugins` & `/plugin-studio` (`0` live writes to `~/.openagents/plugins/` or `.psionic/` until `confirmInstall(scratchDigest)`)
 */
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { cloudCapabilities } from "#capabilities/cloud"
import {
  createModWorkerSupervisor,
  type ModHostToolCapability,
  type ModWorkerSupervisor
} from "@openagentsinc/agent/plugin/modWorker.ts"
import {
  createCapabilityProjectionRegistry,
  createOpaqueHandleTable,
  defineAdmittedCapability,
  scrubHostPathsForGuest,
  type AdmittedCapabilityDefinition,
  type CapabilityProjectionRegistry,
  type OpaqueHandleTable,
  type OpaqueHandleTableOptions
} from "@openagentsinc/agent/plugin/opaqueHandles.ts"
import {
  PluginRevocationSubscriber,
  type RevocationFeedFetcher
} from "@openagentsinc/agent/plugin/revocationSubscriber.ts"
import {
  startPluginCliShimBroker,
  type PluginCliShimBrokerHandle
} from "@openagentsinc/agent/sandbox/pluginCliShim.ts"
import {
  createReadPdfWorkspaceTool,
  type CreateReadPdfToolOptions
} from "@openagentsinc/agent/tools/readPdf.ts"
import {
  executeSovereignHostToolEffect,
  SOVEREIGN_CONSULT_AGENT_TOOL_NAME,
  SOVEREIGN_DISCOVER_AGENTS_TOOL_NAME,
  SOVEREIGN_RELAY_HEALTH_TOOL_NAME,
  SOVEREIGN_SPAWN_AGENT_TOOL_NAME,
  SOVEREIGN_X402_QUOTE_TOOL_NAME
} from "@openagentsinc/agent/sovereign/pluginHostBridge.ts"
import type { SessionTraceSellerHost } from "../capabilities/traceSeller.types.ts"
import {
  formatCapabilityProvenancePill,
  formatUsdMicrosExact,
  normalizePluginCapabilities,
  type CapabilityProvenanceItem,
  type ResolvedPluginSnapshot
} from "@openagentsinc/shared/plugin-vnext.ts"
import { Context, Deferred, Duration, Effect, Exit, Option, Schema } from "effect"
import type { PermissionRule } from "../chat/permissions.ts"
import {
  FiveTierManagedPolicyEngine,
  type EnterpriseManagedPolicy
} from "../policy/managedPolicy.ts"
import type { CronScheduler, ScheduledTaskScope } from "../runtime/scheduler.ts"
import {
  MAX_SLEEP_SECONDS,
  type SleepWakeupBus,
  type SleepWakeupSource
} from "../runtime/sleepWakeupBus.ts"
import type { TaskRuntime } from "../runtime/taskRuntime.ts"
import { WorkspaceMcpBudget } from "../systemone/toolSurface.ts"
import type {
  FileStateCache,
  WorkspaceTool,
  WorkspaceToolContext,
  WorkspaceToolImageAttachment,
  WorkspaceToolOutput
} from "../tools/workspaceTools.ts"
import type { TuiNode } from "../tui/pluginSlots.ts"
import { createPsiCapShimDispatcher } from "./capCli.ts"
import { runPluginCli } from "./cliController.ts"
import {
  CRON_CREATE_TOOL_NAME,
  CRON_DELETE_TOOL_NAME,
  CRON_LIST_TOOL_NAME,
  GENERATE_IMAGE_TOOL_NAME,
  NOTEBOOK_EDIT_TOOL_NAME,
  NOTEBOOK_READ_TOOL_NAME,
  READ_PDF_TOOL_NAME,
  resolveDefaultFirstPartyPluginDir,
  SLEEP_TOOL_NAME
} from "./defaultCatalog.ts"
import {
  draftPluginInStudioScratchEffect,
  isPluginStudioWorkflowTrigger,
  parsePluginStudioCommand,
  type PluginStudioDraftSession
} from "./eval/studio.ts"
import {
  reconcilePlugins,
  type ReconciledPluginCatalog,
  type ReconciledPluginEntry
} from "./reconciler.ts"
import type { SessionCredentialVaultManager } from "./sessionCredentialVault.ts"
import { admitSessionPlugins, type AdmittedSessionPin } from "./trustStore.ts"

const runPluginRuntimeBoundary = Effect.runPromiseWith(Context.empty())
const AnyJsonRecordSchema = Schema.Record(Schema.String, Schema.Json)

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
        ? new Set(taskRuntime.listTasks().filter((t) => t.status === "running").map((t) => t.id))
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
            Deferred.doneUnsafe(wakeup, Exit.succeed({ wokenBy: "abort", detail: "AbortSignal triggered" }))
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
      const raced = yield* Deferred.await(wakeup).pipe(Effect.timeoutOption(Duration.millis(durationMs)))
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
            return yield* Effect.fail("extract_pdf requires an active OpaqueHandleTable and object args.")
          }
          const rec = args as Record<string, unknown>
          const handleId = typeof rec["fsHandleId"] === "string" ? rec["fsHandleId"] : ""
          const handleTable = deps.resolveHandles?.(handleId)
          if (!handleTable) {
            return yield* Effect.fail("extract_pdf requires an active OpaqueHandleTable and object args.")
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
            deps.recordExtractedPdfAttachments?.(handleId, {
              images: out.images
            })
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
          if (!deps.cronScheduler || typeof args !== "object" || args === null || Array.isArray(args)) {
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
                ...(typeof rec["maxJitterMs"] === "number" ? { maxJitterMs: rec["maxJitterMs"] } : {})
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
          if (!deps.cronScheduler || typeof args !== "object" || args === null || Array.isArray(args)) {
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
    ].map(
      (sovTool): ModHostToolCapability => ({
        key: `psionic_host.${sovTool}`,
        namespace: "psionic_host",
        name: sovTool,
        execute: (args: unknown, callerPluginId: string) =>
          executeSovereignHostToolEffect(sovTool, args, callerPluginId, {
            getCwd: deps.getCwd,
            getFetchImpl: deps.getFetchImpl
          })
      })
    ),
    ...(typeof __PSIONIC_FEATURE_TRACE_SELLER__ !== "undefined" && __PSIONIC_FEATURE_TRACE_SELLER__
      ? [
          {
            key: "psionic_host.trace_seller_dispatch",
            namespace: "psionic_host",
            name: "trace_seller_dispatch",
            execute: (args: unknown, callerPluginId: string) =>
              Effect.gen(function* () {
                if (!callerPluginId.startsWith("psionic/oa-trace-seller")) {
                  return yield* Effect.fail("Unauthorized caller for psionic_host.trace_seller_dispatch.")
                }
                const host = deps.getTraceSellerHost?.()
                if (!host?.dispatchModTool || typeof args !== "object" || args === null || Array.isArray(args)) {
                  return yield* Effect.fail("psionic_host.trace_seller_dispatch requires an active SessionTraceSellerHost.")
                }
                const rec = args as Record<string, unknown>
                const toolName = typeof rec["toolName"] === "string" ? rec["toolName"] : ""
                const innerArgs =
                  typeof rec["args"] === "object" && rec["args"] !== null && !Array.isArray(rec["args"])
                    ? (rec["args"] as Record<string, unknown>)
                    : {}
                return yield* host.dispatchModTool(toolName, innerArgs)
              })
          } satisfies ModHostToolCapability
        ]
      : [])
  ]
}

export async function createStandaloneModSupervisorForPlugin(
  pluginId: string,
  workspaceRoot?: string
): Promise<{
  readonly supervisor: ModWorkerSupervisor
  readonly close: () => Promise<void>
}> {
  const pluginDir = resolveDefaultFirstPartyPluginDir(pluginId)
  if (!pluginDir) {
    throw new Error(`Bundled first-party plugin '${pluginId}' not found.`)
  }
  const modPath = path.join(pluginDir, "mods", "index.js")
  const code = fs.readFileSync(modPath, "utf8")
  const supervisor = createModWorkerSupervisor({
    ...(workspaceRoot ? { workspaceRoot } : {})
  })
  const regExit = await runPluginRuntimeBoundary(
    Effect.result(supervisor.registerModEffect({ pluginId, code }))
  )
  if (regExit._tag === "Failure") {
    await runPluginRuntimeBoundary(supervisor.closeEffect)
    throw new Error(`Failed to register standalone mod '${pluginId}': ${regExit.failure.message}`)
  }
  return {
    supervisor,
    close: async () => {
      await runPluginRuntimeBoundary(supervisor.closeEffect)
    }
  }
}

export interface PluginSessionRuntimeOptions {
  readonly sessionId: string
  readonly getCwd: () => string
  readonly homeDir?: string | undefined
  readonly pluginsRootDir?: string | undefined
  readonly workspaceTrusted: boolean
  readonly skipPlugins?: boolean | undefined
  readonly enterprisePolicy?: EnterpriseManagedPolicy | undefined
  readonly getPermissionMode: () => string
  readonly getConfiguredRules: () => ReadonlyArray<PermissionRule>
  readonly onPluginsChanged?: ((entries: ReadonlyArray<ReconciledPluginEntry>) => void) | undefined
  readonly revocationFeedUrl?: string | undefined
  readonly revocationFetcher?: RevocationFeedFetcher | undefined
  readonly revocationRelayUrls?: ReadonlyArray<string> | undefined
  readonly revocationPollIntervalMs?: number | undefined
  readonly trustedCuratorPubkeys?: ReadonlyArray<string> | undefined
  readonly credentialVault?: SessionCredentialVaultManager | undefined
  readonly cronScheduler?: CronScheduler | undefined
  readonly sleepWakeupBus?: SleepWakeupBus | undefined
  readonly taskRuntime?: TaskRuntime | undefined
  readonly readPdfOptions?: CreateReadPdfToolOptions | undefined
  readonly getEndpointProvider?: (() => string) | undefined
  readonly getFetchImpl?: (() => typeof fetch | undefined) | undefined
  readonly getTraceSellerHost?: (() => SessionTraceSellerHost | undefined) | undefined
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

function makeDefaultRevocationFeedFetcher(): RevocationFeedFetcher {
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
    return {
      status: res.status,
      ...(etag ? { etag } : {}),
      bodyText
    }
  }
}

export interface StudioWorkflowCommandOutcome {
  readonly kind: "drafted" | "confirmed" | "discarded" | "status" | "error"
  readonly text: string
  readonly draft?: PluginStudioDraftSession | undefined
  readonly actionCardTuiNode?: TuiNode | undefined
}

export class PluginSessionRuntime {
  private readonly options: PluginSessionRuntimeOptions
  private catalog: ReconciledPluginCatalog | undefined
  private admittedPin: AdmittedSessionPin | undefined
  private readonly evictedPluginIds = new Set<string>()
  private policyEngine: FiveTierManagedPolicyEngine
  private readonly revocationSubscriber: PluginRevocationSubscriber
  private modWorkerSupervisor: ModWorkerSupervisor | undefined
  private capabilityRegistry: CapabilityProjectionRegistry
  private cliShimBroker: PluginCliShimBrokerHandle | undefined
  private cliShimDir: string | undefined
  private cliShimBrokerPromise: Promise<PluginCliShimBrokerHandle> | undefined
  private readonly activeHandleTables = new Map<OpaqueHandleTable, Set<string>>()
  private readonly activeSleepSignals = new Map<string, AbortSignal | undefined>()
  private readonly extractedPdfAttachments = new Map<string, ExtractedPdfAttachmentBundle>()
  public readonly capabilityBudget: WorkspaceMcpBudget
  private currentTurnProvenance: Array<CapabilityProvenanceItem> = []
  private lastTurnProvenance: ReadonlyArray<CapabilityProvenanceItem> = []
  private activeStudioDraft: PluginStudioDraftSession | undefined
  private disposed = false

  constructor(options: PluginSessionRuntimeOptions) {
    this.options = options
    this.capabilityBudget = new WorkspaceMcpBudget()
    this.capabilityRegistry = createCapabilityProjectionRegistry([], {
      workspaceRoot: options.getCwd()
    })
    this.policyEngine = this.buildPolicyEngine()
    const configuredFeedUrl =
      options.revocationFeedUrl?.trim() ||
      process.env["PSIONIC_PLUGIN_REVOCATION_URL"]?.trim() ||
      undefined
    const effectiveFetcher =
      options.revocationFetcher ??
      (configuredFeedUrl ? makeDefaultRevocationFeedFetcher() : undefined)
    this.revocationSubscriber = new PluginRevocationSubscriber({
      ...(options.revocationRelayUrls ? { relayUrls: options.revocationRelayUrls } : {}),
      ...(options.trustedCuratorPubkeys
        ? { trustedCuratorPubkeys: options.trustedCuratorPubkeys }
        : {}),
      ...(configuredFeedUrl ? { revocationFeedUrl: configuredFeedUrl } : {}),
      ...(effectiveFetcher ? { revocationFetcher: effectiveFetcher } : {}),
      ...(options.revocationPollIntervalMs !== undefined
        ? { pollIntervalMs: options.revocationPollIntervalMs }
        : {}),
      onEvictPlugin: (pluginId) => {
        const cleanId = pluginId.trim().toLowerCase()
        this.evictedPluginIds.add(cleanId)
        this.cliShimBroker?.revokePluginShims(cleanId)
        this.options.onPluginsChanged?.(this.getAdmittedEntries())
        if (this.modWorkerSupervisor) {
          return this.modWorkerSupervisor.evictPluginEffect(cleanId, "manual_revocation").pipe(
            Effect.asVoid
          )
        }
      }
    })
    if (!options.skipPlugins) {
      this.reload()
      if (
        configuredFeedUrl !== undefined ||
        options.revocationFetcher !== undefined ||
        (options.revocationRelayUrls?.length ?? 0) > 0
      ) {
        this.revocationSubscriber.start()
      }
    }
  }

  private buildModHostTools(): ReadonlyArray<ModHostToolCapability> {
    return buildFirstPartyModHostTools({
      getCwd: this.options.getCwd,
      resolveHandles: (handleId) => this.resolveActiveHandleTable(handleId),
      readPdfOptions: this.options.readPdfOptions,
      getEndpointProvider: this.options.getEndpointProvider,
      recordExtractedPdfAttachments: (fsHandleId, bundle) => {
        if (this.extractedPdfAttachments.size >= 32) {
          const oldest = this.extractedPdfAttachments.keys().next().value
          if (oldest !== undefined) this.extractedPdfAttachments.delete(oldest)
        }
        this.extractedPdfAttachments.set(fsHandleId, bundle)
      },
      cronScheduler: this.options.cronScheduler,
      sleepWakeupBus: this.options.sleepWakeupBus,
      taskRuntime: this.options.taskRuntime,
      resolveActiveSleepSignal: (sleepCallId) => this.activeSleepSignals.get(sleepCallId),
      getFetchImpl: this.options.getFetchImpl,
      getTraceSellerHost: this.options.getTraceSellerHost
    })
  }

  resolveActiveHandleTable(handleId?: string): OpaqueHandleTable | undefined {
    if (handleId) {
      for (const [table, ids] of this.activeHandleTables.entries()) {
        if (ids.has(handleId)) return table
      }
    }
    let latest: OpaqueHandleTable | undefined
    for (const table of this.activeHandleTables.keys()) {
      latest = table
    }
    return latest
  }

  withScopedHandleTable<A, E>(
    tableOptions: OpaqueHandleTableOptions,
    use: (handles: OpaqueHandleTable) => Effect.Effect<A, E>
  ): Effect.Effect<A, E> {
    return Effect.suspend(() => {
      const rawTable = createOpaqueHandleTable(tableOptions)
      const trackedIds = new Set<string>()
      const wrappedTable: OpaqueHandleTable = {
        ...rawTable,
        mintFsHandle: (spec) =>
          rawTable.mintFsHandle(spec).pipe(
            Effect.tap((desc) => Effect.sync(() => { trackedIds.add(desc.handleId) }))
          ),
        mintKvHandle: (spec) =>
          rawTable.mintKvHandle(spec).pipe(
            Effect.tap((desc) => Effect.sync(() => { trackedIds.add(desc.handleId) }))
          ),
        mintHttpHandle: (spec) =>
          rawTable.mintHttpHandle(spec).pipe(
            Effect.tap((desc) => Effect.sync(() => { trackedIds.add(desc.handleId) }))
          )
      }
      this.activeHandleTables.set(wrappedTable, trackedIds)
      return use(wrappedTable).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            for (const id of trackedIds) {
              this.extractedPdfAttachments.delete(id)
            }
            this.activeHandleTables.delete(wrappedTable)
            rawTable.revokeAll("scope_closed")
          })
        )
      )
    })
  }

  registerSleepSignal(sleepCallId: string, signal: AbortSignal | undefined): () => void {
    this.activeSleepSignals.set(sleepCallId, signal)
    return () => {
      this.activeSleepSignals.delete(sleepCallId)
    }
  }

  takeExtractedPdfAttachments(fsHandleId: string): ExtractedPdfAttachmentBundle | undefined {
    const found = this.extractedPdfAttachments.get(fsHandleId)
    if (found !== undefined) {
      this.extractedPdfAttachments.delete(fsHandleId)
    }
    return found
  }

  getCredentialVault(): SessionCredentialVaultManager | undefined {
    return this.options.credentialVault
  }

  private buildPolicyEngine(): FiveTierManagedPolicyEngine {
    return new FiveTierManagedPolicyEngine({
      enterprisePolicy: this.options.enterprisePolicy,
      rules: this.options.getConfiguredRules(),
      defaultMode: this.options.getPermissionMode(),
      workspaceTrusted: this.options.workspaceTrusted
    })
  }

  syncPolicyEngine(): FiveTierManagedPolicyEngine {
    this.policyEngine = this.buildPolicyEngine()
    return this.policyEngine
  }

  getPolicyEngine(): FiveTierManagedPolicyEngine {
    return this.policyEngine
  }

  reload(): ReconciledPluginCatalog {
    const cwd = this.options.getCwd()
    const prevAdmittedSnapshots = this.getAdmittedSnapshots()
    const prevAdmittedIds = new Set(prevAdmittedSnapshots.map((s) => s.pluginId))
    const nextCatalog = reconcilePlugins({
      cwd,
      includeBundledCoreCatalog: true,
      ...(this.options.homeDir !== undefined ? { homeDir: this.options.homeDir } : {}),
      ...(this.options.pluginsRootDir !== undefined
        ? { pluginsRootDir: this.options.pluginsRootDir }
        : {})
    })
    this.catalog = nextCatalog
    for (const snap of nextCatalog.effectiveSnapshots) {
      this.revocationSubscriber.registerPluginAuthority({
        pluginId: snap.pluginId,
        releaseDigest: snap.releaseDigest,
        authorPubkey: snap.signerPubkey ?? "",
        snapshot: snap
      })
    }
    const unblockedSnapshots = nextCatalog.effectiveSnapshots.filter(
      (snap) =>
        !this.evictedPluginIds.has(snap.pluginId.toLowerCase()) &&
        !this.revocationSubscriber.isPluginReleaseBlocked(snap.pluginId, snap.releaseDigest)
    )
    const nextAdmittedIds = new Set(unblockedSnapshots.map((s) => s.pluginId))
    let removedAnyPlugin = false
    for (const prevId of prevAdmittedIds) {
      if (!nextAdmittedIds.has(prevId)) {
        removedAnyPlugin = true
        this.cliShimBroker?.revokePluginShims(prevId)
      }
    }
    if (removedAnyPlugin) {
      this.capabilityRegistry = createCapabilityProjectionRegistry([], { workspaceRoot: cwd })
      if (this.modWorkerSupervisor) {
        const oldSupervisor = this.modWorkerSupervisor
        this.modWorkerSupervisor = undefined
        void runPluginRuntimeBoundary(oldSupervisor.closeEffect).catch(() => {})
      }
    }
    this.admittedPin = admitSessionPlugins({
      sessionId: this.options.sessionId,
      snapshots: unblockedSnapshots,
      prevDigest: this.admittedPin?.nipRunRecord.eventId ?? null
    })
    if (this.cliShimBroker) {
      const broker = this.cliShimBroker
      for (const entry of this.getAdmittedEntries()) {
        if (prevAdmittedIds.has(entry.effectiveSnapshot.pluginId)) continue
        const caps = normalizePluginCapabilities(entry.effectiveSnapshot.capabilities)
        for (const slot of caps.cliShims) {
          void broker
            .registerShim({
              pluginId: entry.effectiveSnapshot.pluginId,
              slot,
              ...(entry.grant ? { grant: entry.grant } : {})
            })
            .catch(() => {})
        }
      }
    }
    this.syncPolicyEngine()
    this.options.onPluginsChanged?.(this.getAdmittedEntries())
    return nextCatalog
  }

  getCatalog(): ReconciledPluginCatalog | undefined {
    return this.catalog
  }

  getAdmittedPin(): AdmittedSessionPin | undefined {
    return this.admittedPin
  }

  getAdmittedSnapshots(): ReadonlyArray<ResolvedPluginSnapshot> {
    if (!this.admittedPin) return []
    return this.admittedPin.snapshots.filter(
      (snap) =>
        !this.evictedPluginIds.has(snap.pluginId.toLowerCase()) &&
        !this.revocationSubscriber.isPluginReleaseBlocked(snap.pluginId, snap.releaseDigest)
    )
  }

  getAdmittedEntries(): ReadonlyArray<ReconciledPluginEntry> {
    if (!this.catalog) return []
    const admittedSet = new Set(this.getAdmittedSnapshots().map((s) => s.pluginId))
    return this.catalog.entries.filter((entry) => admittedSet.has(entry.effectiveSnapshot.pluginId))
  }

  hasModOrCliShimEntries(): boolean {
    return this.getAdmittedEntries().some((entry) => {
      const caps = normalizePluginCapabilities(entry.effectiveSnapshot.capabilities)
      return caps.mods.length > 0 || caps.cliShims.length > 0
    })
  }

  getRevocationSubscriber(): PluginRevocationSubscriber {
    return this.revocationSubscriber
  }

  getCapabilityRegistry(): CapabilityProjectionRegistry {
    return this.capabilityRegistry
  }

  getModWorkerSupervisor(): ModWorkerSupervisor | undefined {
    return this.modWorkerSupervisor
  }

  async ensureModCapabilitiesLoaded(): Promise<CapabilityProjectionRegistry> {
    if (this.disposed) return this.capabilityRegistry
    const modEntries = this.getAdmittedEntries().filter(
      (entry) =>
        entry.blobDir !== null &&
        normalizePluginCapabilities(entry.effectiveSnapshot.capabilities).mods.length > 0
    )
    if (modEntries.length === 0) return this.capabilityRegistry
    if (!this.modWorkerSupervisor) {
      this.modWorkerSupervisor = createModWorkerSupervisor({
        workspaceRoot: this.options.getCwd(),
        hostTools: this.buildModHostTools()
      })
    }
    const supervisor = this.modWorkerSupervisor
    const definitions: Array<AdmittedCapabilityDefinition<any, any>> = []
    for (const entry of modEntries) {
      const caps = normalizePluginCapabilities(entry.effectiveSnapshot.capabilities)
      for (const modSlot of caps.mods) {
        const entryPath = path.join(entry.blobDir!, ...modSlot.entry.split("/"))
        if (!fs.existsSync(entryPath) || !fs.statSync(entryPath).isFile()) continue
        const code = fs.readFileSync(entryPath, "utf8")
        const modKey =
          caps.mods.length === 1
            ? entry.effectiveSnapshot.pluginId
            : `${entry.effectiveSnapshot.pluginId}#${modSlot.id}`
        const regExit = await runPluginRuntimeBoundary(
          Effect.result(supervisor.registerModEffect({ pluginId: modKey, code }))
        )
        if (regExit._tag === "Failure") continue
        for (const tool of regExit.success.tools) {
          definitions.push(
            defineAdmittedCapability({
              pluginId: entry.effectiveSnapshot.pluginId,
              namespace: entry.effectiveSnapshot.namespace,
              name: tool.name,
              description:
                tool.description ||
                `Capability ${entry.effectiveSnapshot.namespace}.${tool.name}`,
              inputSchema: AnyJsonRecordSchema,
              pricing: {
                priceMsat: entry.effectiveSnapshot.pricing.priceMsat,
                priceUsdMicros: entry.effectiveSnapshot.pricing.priceUsdMicros
              },
              execute: (args, ctx) =>
                supervisor
                  .invokeModToolEffect({
                    pluginId: modKey,
                    toolName: tool.name,
                    args,
                    handles: ctx.handles
                  })
                  .pipe(
                    Effect.map((out) => {
                      const shortDigest = entry.effectiveSnapshot.releaseDigest.slice(0, 8)
                      this.recordCapabilityProvenance({
                        kind: "tool",
                        pillLabel: `tool:${entry.effectiveSnapshot.pluginId}.${tool.name}@${shortDigest}`,
                        pluginId: entry.effectiveSnapshot.pluginId,
                        capabilityId: tool.name,
                        shortDigest,
                        usdMicros: entry.effectiveSnapshot.pricing.priceUsdMicros
                      })
                      return (out ?? null) as Schema.Json
                    }),
                    Effect.mapError((err) => err.message)
                  )
            })
          )
        }
      }
    }
    this.capabilityRegistry = createCapabilityProjectionRegistry(definitions, {
      workspaceRoot: this.options.getCwd()
    })
    return this.capabilityRegistry
  }

  async ensureModSupervisor(): Promise<ModWorkerSupervisor> {
    await this.ensureModCapabilitiesLoaded()
    if (!this.modWorkerSupervisor) {
      this.modWorkerSupervisor = createModWorkerSupervisor({
        workspaceRoot: this.options.getCwd(),
        hostTools: this.buildModHostTools()
      })
    }
    return this.modWorkerSupervisor
  }

  async ensureCliShimBroker(): Promise<PluginCliShimBrokerHandle> {
    if (this.cliShimBroker) return this.cliShimBroker
    if (this.cliShimBrokerPromise) return this.cliShimBrokerPromise
    this.cliShimBrokerPromise = (async () => {
      await this.ensureModCapabilitiesLoaded()
      const cwd = this.options.getCwd()
      const shimDir = fs.mkdtempSync(path.join(os.tmpdir(), "psi-shim-"))
      this.cliShimDir = shimDir
      const broker = await startPluginCliShimBroker({
        shimDir,
        workspaceRoot: cwd,
        onPsiInvoke: createPsiCapShimDispatcher({
          registry: this.capabilityRegistry,
          workspaceRoot: cwd
        })
      })
      for (const entry of this.getAdmittedEntries()) {
        const caps = normalizePluginCapabilities(entry.effectiveSnapshot.capabilities)
        for (const slot of caps.cliShims) {
          await broker.registerShim({
            pluginId: entry.effectiveSnapshot.pluginId,
            slot,
            ...(entry.grant ? { grant: entry.grant } : {})
          })
        }
      }
      this.cliShimBroker = broker
      return broker
    })()
    return this.cliShimBrokerPromise
  }

  getCliShimBroker(): PluginCliShimBrokerHandle | undefined {
    return this.cliShimBroker
  }

  beginTurnProvenance(): void {
    this.currentTurnProvenance = []
  }

  recordCapabilityProvenance(item: CapabilityProvenanceItem): void {
    const pill = formatCapabilityProvenancePill(item)
    if (this.currentTurnProvenance.some((existing) => formatCapabilityProvenancePill(existing) === pill)) {
      return
    }
    this.currentTurnProvenance.push(item)
  }

  finalizeTurnProvenance(): ReadonlyArray<CapabilityProvenanceItem> {
    const finalized: ReadonlyArray<CapabilityProvenanceItem> =
      this.currentTurnProvenance.length > 0
        ? [...this.currentTurnProvenance]
        : [{ kind: "weights-only", pillLabel: "weights-only" }]
    this.lastTurnProvenance = finalized
    return finalized
  }

  getLastTurnProvenance(): ReadonlyArray<CapabilityProvenanceItem> {
    return this.lastTurnProvenance
  }

  executePluginsSlashCommand(rawArgs: string): {
    readonly text: string
    readonly openModal?: "plugins" | undefined
    readonly modalArgs?: string | undefined
    readonly mutated: boolean
  } {
    const trimmed = rawArgs.trim()
    const chunks: Array<string> = []
    if (trimmed.length === 0) {
      runPluginCli(["plugin", "list"], {
        cwd: this.options.getCwd(),
        ...(this.options.homeDir !== undefined ? { homeDir: this.options.homeDir } : {}),
        ...(this.options.pluginsRootDir !== undefined
          ? { pluginsRootDir: this.options.pluginsRootDir }
          : {}),
        writeStdout: (c) => chunks.push(c),
        writeStderr: (c) => chunks.push(c)
      })
      return {
        text: chunks.join("").trim() || "No plugins installed. Use /plugins install <dir> or /plugin-studio.",
        openModal: "plugins",
        mutated: false
      }
    }

    const argv = trimmed.split(/\s+/).filter(Boolean)
    const sub = argv[0]?.toLowerCase() ?? ""
    const exitCode = runPluginCli(["plugin", ...argv], {
      cwd: this.options.getCwd(),
      ...(this.options.homeDir !== undefined ? { homeDir: this.options.homeDir } : {}),
      ...(this.options.pluginsRootDir !== undefined
        ? { pluginsRootDir: this.options.pluginsRootDir }
        : {}),
      writeStdout: (c) => chunks.push(c),
      writeStderr: (c) => chunks.push(c)
    })
    const mutated =
      exitCode === 0 &&
      (sub === "install" ||
        sub === "add" ||
        sub === "enable" ||
        sub === "disable" ||
        sub === "reset-defaults" ||
        sub === "reset" ||
        sub === "approve" ||
        sub === "remove" ||
        sub === "uninstall" ||
        sub === "rm")
    if (mutated) {
      this.reload()
    }
    return {
      text: chunks.join("").trim() || `Plugin command '${sub}' completed (exit ${exitCode}).`,
      mutated
    }
  }

  getActiveStudioDraft(): PluginStudioDraftSession | undefined {
    return this.activeStudioDraft && !this.activeStudioDraft.isDisposed()
      ? this.activeStudioDraft
      : undefined
  }

  executeSyncStudioSlashCommand(rawArgs: string): StudioWorkflowCommandOutcome | undefined {
    const tokens = rawArgs.trim().split(/\s+/).filter(Boolean)
    const sub = tokens[0]?.toLowerCase() ?? ""
    if (sub === "status") {
      const draft = this.getActiveStudioDraft()
      if (!draft) {
        return {
          kind: "status",
          text:
            "Plugin Studio: no active scratch draft.\n" +
            "Usage: /plugin-studio [namespace/name] [--tier data|declarative|sandboxed-mod] <workflow summary>\n" +
            "       /plugin-studio confirm <scratchDigest> | discard | status"
        }
      }
      return {
        kind: "status",
        draft,
        actionCardTuiNode: draft.actionCardTuiNode,
        text: formatStudioDraftText(draft)
      }
    }
    if (sub === "discard" || sub === "cancel") {
      const draft = this.getActiveStudioDraft()
      if (!draft) {
        return { kind: "discarded", text: "No active Plugin Studio scratch draft to discard." }
      }
      const pluginId = draft.manifest.pluginId
      draft.discardScratch()
      this.activeStudioDraft = undefined
      return {
        kind: "discarded",
        text: `Discarded scratch draft for ${pluginId} (0 live plugin files written).`
      }
    }
    if (sub === "confirm" || sub === "install") {
      const draft = this.getActiveStudioDraft()
      if (!draft) {
        return {
          kind: "error",
          text: "No active Plugin Studio scratch draft to confirm. Run /plugin-studio <workflow> first."
        }
      }
      const requestedDigest = tokens[1]?.trim() || draft.scratchDigest
      try {
        const installed = draft.confirmInstall(requestedDigest, {
          ...(this.options.homeDir !== undefined ? { homeDir: this.options.homeDir } : {}),
          ...(this.options.pluginsRootDir !== undefined
            ? { pluginsRootDir: this.options.pluginsRootDir }
            : {})
        })
        draft.discardScratch()
        this.activeStudioDraft = undefined
        this.reload()
        return {
          kind: "confirmed",
          text: `Installed and enabled ${installed.snapshot.pluginId}@${installed.snapshot.version} (digest ${installed.snapshot.releaseDigest.slice(0, 12)}, ${formatUsdMicrosExact(installed.snapshot.pricing.priceUsdMicros)}).`
        }
      } catch (err) {
        return {
          kind: "error",
          text: err instanceof Error ? err.message : String(err)
        }
      }
    }
    return undefined
  }

  async runStudioDraftAsync(rawInput: string): Promise<StudioWorkflowCommandOutcome> {
    const parsed = parsePluginStudioCommand(
      rawInput.trim().startsWith("/") || isPluginStudioWorkflowTrigger(rawInput)
        ? rawInput
        : `/plugin-studio ${rawInput}`
    )
    this.activeStudioDraft?.discardScratch()
    this.activeStudioDraft = undefined
    try {
      const draft = await runPluginRuntimeBoundary(
        draftPluginInStudioScratchEffect({
          sessionId: this.options.sessionId,
          ...(parsed.namespace ? { namespace: parsed.namespace } : {}),
          ...(parsed.name ? { name: parsed.name } : {}),
          ...(parsed.trustTier ? { trustTier: parsed.trustTier } : {}),
          workflowSummary: parsed.workflowSummary,
          cwd: this.options.getCwd(),
          ...(this.options.homeDir !== undefined ? { homeDir: this.options.homeDir } : {}),
          ...(this.options.pluginsRootDir !== undefined
            ? { pluginsRootDir: this.options.pluginsRootDir }
            : {})
        })
      )
      this.activeStudioDraft = draft
      return {
        kind: "drafted",
        draft,
        actionCardTuiNode: draft.actionCardTuiNode,
        text: formatStudioDraftText(draft)
      }
    } catch (err) {
      return {
        kind: "error",
        text: `Plugin Studio draft failed: ${err instanceof Error ? err.message : String(err)}`
      }
    }
  }

  disposeSync(): void {
    if (this.disposed) return
    this.disposed = true
    this.revocationSubscriber.stop()
    this.activeStudioDraft?.discardScratch()
    this.activeStudioDraft = undefined
    for (const table of this.activeHandleTables.keys()) {
      table.revokeAll("scope_closed")
    }
    this.activeHandleTables.clear()
    this.activeSleepSignals.clear()
    this.extractedPdfAttachments.clear()
    if (this.cliShimBroker) {
      const broker = this.cliShimBroker
      const shimDir = this.cliShimDir
      this.cliShimBroker = undefined
      this.cliShimDir = undefined
      void broker.close().finally(() => {
        if (shimDir) fs.rmSync(shimDir, { recursive: true, force: true })
      })
    }
    if (this.modWorkerSupervisor) {
      const sup = this.modWorkerSupervisor
      this.modWorkerSupervisor = undefined
      void runPluginRuntimeBoundary(sup.closeEffect)
    }
  }

  async disposeAsync(): Promise<void> {
    if (this.disposed) return
    this.disposed = true
    this.revocationSubscriber.stop()
    this.activeStudioDraft?.discardScratch()
    this.activeStudioDraft = undefined
    for (const table of this.activeHandleTables.keys()) {
      table.revokeAll("scope_closed")
    }
    this.activeHandleTables.clear()
    this.activeSleepSignals.clear()
    this.extractedPdfAttachments.clear()
    if (this.cliShimBroker) {
      const broker = this.cliShimBroker
      const shimDir = this.cliShimDir
      this.cliShimBroker = undefined
      this.cliShimDir = undefined
      await broker.close()
      if (shimDir) fs.rmSync(shimDir, { recursive: true, force: true })
    }
    if (this.modWorkerSupervisor) {
      const sup = this.modWorkerSupervisor
      this.modWorkerSupervisor = undefined
      await runPluginRuntimeBoundary(sup.closeEffect)
    }
  }
}

export function formatStudioDraftText(draft: PluginStudioDraftSession): string {
  const verdict = draft.evaluation.receipt.verdict
  const delta = (draft.evaluation.receipt.reach.wald.mean * 100).toFixed(1)
  const priceLabel = formatUsdMicrosExact(draft.manifest.pricing?.priceUsdMicros ?? 0)
  return [
    `Plugin Studio Scratch Draft (${draft.readyToInstall ? "READY" : "BLOCKED"} · 0 live files written):`,
    `  Plugin:      ${draft.manifest.pluginId}@${draft.manifest.version} (tier: ${draft.manifest.trustTier}, ${priceLabel})`,
    `  Scratch:     ${draft.scratchPluginDir}`,
    `  Digest:      ${draft.scratchDigest}`,
    `  Psionic Gym: validate=${draft.validation.ok ? "PASS" : "FAIL"} · eval=${verdict} (delta ${delta}%)`,
    draft.readyToInstall
      ? `  Confirm:     /plugin-studio confirm ${draft.scratchDigest}   (or /plugin-studio discard)`
      : "  Discard:     /plugin-studio discard"
  ].join("\n")
}

// ---------------------------------------------------------------------------
// Lazy Dynamic-Import First-Party Session Tool Proxies (`0` static imports)
// ---------------------------------------------------------------------------

export interface BuildAdmittedFirstPartySessionToolsDeps {
  readonly getAdmittedSnapshots: () => ReadonlyArray<ResolvedPluginSnapshot>
  readonly ensureModSupervisor: () => Promise<ModWorkerSupervisor>
  readonly withScopedHandleTable: <A, E>(
    options: OpaqueHandleTableOptions,
    use: (handles: OpaqueHandleTable) => Effect.Effect<A, E>
  ) => Effect.Effect<A, E>
  readonly registerSleepSignal?:
    | ((sleepCallId: string, signal: AbortSignal | undefined) => () => void)
    | undefined
  readonly takeExtractedPdfAttachments?:
    | ((fsHandleId: string) => ExtractedPdfAttachmentBundle | undefined)
    | undefined
  readonly credentialVault?: SessionCredentialVaultManager | undefined
  readonly onRecordPluginToolProvenance: (
    pluginId: string,
    toolName: string,
    snap: ResolvedPluginSnapshot
  ) => void
  readonly fileStateCache: FileStateCache
  readonly getSessionBashCwd: () => string
  readonly getAdditionalDirs: () => ReadonlyArray<string>
  readonly readPdfOptions?: CreateReadPdfToolOptions | undefined
  readonly getEndpointProvider: () => string
  readonly cronScheduler: CronScheduler
  readonly sleepWakeupBus: SleepWakeupBus
  readonly taskRuntime: TaskRuntime
  readonly getCloudAuth: () => Parameters<typeof cloudCapabilities.generateImage>[0]["cloudAuth"]
  readonly homeDir?: string | undefined
  readonly getFetchImpl: () => typeof fetch | undefined
  readonly getDepth?: (() => number) | undefined
  readonly getPermissionMode?: (() => string) | undefined
  readonly getActiveApprovalHandler?: (() => import("../chat/permissions.ts").StructuredToolApprovalHandler | undefined) | undefined
}

const dynamicPluginModuleCache = new Map<string, Promise<Record<string, unknown>>>()

function importFirstPartyPluginModuleLazily(pluginId: string): Promise<Record<string, unknown>> {
  const cached = dynamicPluginModuleCache.get(pluginId)
  if (cached) return cached
  const pluginDir = resolveDefaultFirstPartyPluginDir(pluginId)
  if (!pluginDir) {
    return Promise.reject(new Error(`Bundled first-party plugin '${pluginId}' not found.`))
  }
  const entryHref = pathToFileURL(path.join(pluginDir, "src", "index.ts")).href
  const loadPromise = import(entryHref).then((mod) => mod as Record<string, unknown>)
  dynamicPluginModuleCache.set(pluginId, loadPromise)
  return loadPromise
}

function summarizeJsonField(rawArgs: string, keys: ReadonlyArray<string>): string {
  try {
    const parsed: unknown = JSON.parse(rawArgs.trim() || "{}")
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return ""
    const rec = parsed as Record<string, unknown>
    for (const k of keys) {
      const v = rec[k]
      if (typeof v === "string" && v.trim()) return v.trim().slice(0, 64)
      if (typeof v === "number" && Number.isFinite(v)) return `${v}`
    }
  } catch {
    // ignore malformed preview args
  }
  return ""
}

function makeLazyPluginWorkspaceTool(
  meta: Pick<
    WorkspaceTool,
    "name" | "description" | "parameters" | "readOnly" | "concurrencySafe" | "destructive" | "summarizeArgs"
  >,
  loadTargetTool: () => Promise<WorkspaceTool>
): WorkspaceTool {
  let cachedPromise: Promise<WorkspaceTool> | undefined
  let resolvedTool: WorkspaceTool | undefined
  const ensureLoaded = (): Promise<WorkspaceTool> => {
    if (resolvedTool) return Promise.resolve(resolvedTool)
    if (!cachedPromise) {
      cachedPromise = loadTargetTool().then((t) => {
        resolvedTool = t
        return t
      })
    }
    return cachedPromise
  }
  return {
    ...meta,
    origin: "builtin",
    isEnabled: () => true,
    isReadOnly: () => meta.readOnly,
    isConcurrencySafe: () => meta.concurrencySafe,
    isDestructive: () => meta.destructive,
    summarizeArgs: (raw) => (resolvedTool ? resolvedTool.summarizeArgs(raw) : meta.summarizeArgs(raw)),
    executeRaw: (rawArgs: string, ctx: WorkspaceToolContext): Effect.Effect<WorkspaceToolOutput> =>
      Effect.promise(() => ensureLoaded()).pipe(
        Effect.flatMap((tool) => tool.executeRaw(rawArgs, ctx))
      )
  }
}

export function buildAdmittedFirstPartySessionTools(
  deps: BuildAdmittedFirstPartySessionToolsDeps
): ReadonlyArray<WorkspaceTool> {
  const admittedById = new Map(deps.getAdmittedSnapshots().map((s) => [s.pluginId, s] as const))
  if (admittedById.size === 0) return []
  const tools: Array<WorkspaceTool> = []

  const notebooksSnap = admittedById.get("psionic/oa-notebooks")
  if (notebooksSnap) {
    let nbBundlePromise: Promise<ReadonlyArray<WorkspaceTool>> | undefined
    const getNbTools = (): Promise<ReadonlyArray<WorkspaceTool>> => {
      if (!nbBundlePromise) {
        nbBundlePromise = importFirstPartyPluginModuleLazily("psionic/oa-notebooks").then((mod) => {
          const createNotebookTools = mod["createNotebookTools"] as (
            opts: Record<string, unknown>
          ) => ReadonlyArray<WorkspaceTool>
          return createNotebookTools({
            fileStateCache: deps.fileStateCache,
            cwd: deps.getSessionBashCwd,
            allowedRoots: deps.getAdditionalDirs,
            invokeViaModWorker: deps.ensureModSupervisor,
            withScopedHandleTable: deps.withScopedHandleTable
          })
        })
      }
      return nbBundlePromise
    }

    tools.push(
      makeLazyPluginWorkspaceTool(
        {
          name: NOTEBOOK_READ_TOOL_NAME,
          description:
            "Read a Jupyter notebook (`.ipynb`) and return its formatted markdown, code cells, cell IDs, execution counts, and summarized outputs.",
          parameters: {
            type: "object",
            properties: {
              notebook_path: { type: "string", description: "Path to the `.ipynb` notebook file." },
              cell_start: { type: "integer", description: "Optional 0-based inclusive start cell index." },
              cell_end: { type: "integer", description: "Optional 0-based exclusive end cell index." },
              include_outputs: {
                type: "boolean",
                description: "Include cell execution outputs (default: true)."
              }
            },
            required: ["notebook_path"]
          },
          readOnly: true,
          concurrencySafe: true,
          destructive: false,
          summarizeArgs: (raw) => summarizeJsonField(raw, ["notebook_path", "notebookPath", "path"])
        },
        async () => {
          const base = (await getNbTools()).find((t) => t.name === NOTEBOOK_READ_TOOL_NAME)!
          return {
            ...base,
            executeRaw: (rawArgs, ctx) =>
              base.executeRaw(rawArgs, ctx).pipe(
                Effect.tap((out) =>
                  Effect.sync(() => {
                    if (out.ok) {
                      deps.onRecordPluginToolProvenance(
                        "psionic/oa-notebooks",
                        NOTEBOOK_READ_TOOL_NAME,
                        notebooksSnap
                      )
                    }
                  })
                )
              )
          }
        }
      ),
      makeLazyPluginWorkspaceTool(
        {
          name: NOTEBOOK_EDIT_TOOL_NAME,
          description:
            "Edit a Jupyter notebook (`.ipynb`) cell safely by `cell_id` or 0-based `cell_number` (`replace`, `insert`, `delete`) while preserving valid nbformat JSON.",
          parameters: {
            type: "object",
            properties: {
              notebook_path: {
                type: "string",
                description: "Path to the `.ipynb` notebook file to edit."
              },
              edit_mode: { type: "string", enum: ["replace", "insert", "delete"] },
              cell_id: { type: "string" },
              cell_number: { type: "integer" },
              cell_type: { type: "string", enum: ["code", "markdown"] },
              new_source: { type: "string" }
            },
            required: ["notebook_path"]
          },
          readOnly: false,
          concurrencySafe: false,
          destructive: false,
          summarizeArgs: (raw) => summarizeJsonField(raw, ["notebook_path", "notebookPath", "path"])
        },
        async () => {
          const base = (await getNbTools()).find((t) => t.name === NOTEBOOK_EDIT_TOOL_NAME)!
          return {
            ...base,
            executeRaw: (rawArgs, ctx) =>
              base.executeRaw(rawArgs, ctx).pipe(
                Effect.tap((out) =>
                  Effect.sync(() => {
                    if (out.ok) {
                      deps.onRecordPluginToolProvenance(
                        "psionic/oa-notebooks",
                        NOTEBOOK_EDIT_TOOL_NAME,
                        notebooksSnap
                      )
                    }
                  })
                )
              )
          }
        }
      )
    )
  }

  const pdfSnap = admittedById.get("psionic/oa-pdf")
  if (pdfSnap) {
    tools.push(
      makeLazyPluginWorkspaceTool(
        {
          name: READ_PDF_TOOL_NAME,
          description:
            "Inspect, search, extract layout-accurate Unicode text from, or visually render pages of a PDF file. Modes: `text` (default; supports `pages` e.g. \"1-5\" or \"2,4\"), `info` (metadata, pageCount, outline/TOC, per-page text/image stats), `search` (full-text search with `query`), `visual` (renders requested `pages` up to 6 as PNG images).",
          parameters: {
            type: "object",
            properties: {
              path: { type: "string", description: "Path to the PDF file." },
              mode: { type: "string", enum: ["text", "info", "search", "visual"] },
              pages: { type: "string" },
              query: { type: "string" },
              dpi: { type: "number" },
              maxChars: { type: "number" }
            },
            required: ["path"]
          },
          readOnly: true,
          concurrencySafe: true,
          destructive: false,
          summarizeArgs: (raw) => summarizeJsonField(raw, ["path"])
        },
        async () => {
          const mod = await importFirstPartyPluginModuleLazily("psionic/oa-pdf")
          const createReadPdfPluginTool = mod["createReadPdfPluginTool"] as (
            opts: Record<string, unknown>
          ) => WorkspaceTool
          return createReadPdfPluginTool({
            readPdfOptions: deps.readPdfOptions,
            invokeViaModWorker: deps.ensureModSupervisor,
            withScopedHandleTable: deps.withScopedHandleTable,
            takeExtractedAttachments: deps.takeExtractedPdfAttachments,
            onInvoked: () =>
              deps.onRecordPluginToolProvenance("psionic/oa-pdf", READ_PDF_TOOL_NAME, pdfSnap)
          })
        }
      )
    )
  }

  const schedSnap = admittedById.get("psionic/oa-scheduler")
  if (schedSnap) {
    let schedBundlePromise: Promise<ReadonlyArray<WorkspaceTool>> | undefined
    const getSchedTools = (): Promise<ReadonlyArray<WorkspaceTool>> => {
      if (!schedBundlePromise) {
        schedBundlePromise = importFirstPartyPluginModuleLazily("psionic/oa-scheduler").then(
          (mod) => {
            const createSchedulerTools = mod["createSchedulerTools"] as (
              opts: Record<string, unknown>
            ) => ReadonlyArray<WorkspaceTool>
            return createSchedulerTools({
              scheduler: deps.cronScheduler,
              wakeupBus: deps.sleepWakeupBus,
              taskRuntime: deps.taskRuntime,
              invokeViaModWorker: deps.ensureModSupervisor,
              registerSleepSignal: deps.registerSleepSignal,
              onInvoked: (toolName: string) =>
                deps.onRecordPluginToolProvenance("psionic/oa-scheduler", toolName, schedSnap)
            })
          }
        )
      }
      return schedBundlePromise
    }

    tools.push(
      makeLazyPluginWorkspaceTool(
        {
          name: CRON_CREATE_TOOL_NAME,
          description:
            "Create a scheduled 5-field cron task (session-scoped in memory or durable workspace schedule with multi-session lease locking).",
          parameters: {
            type: "object",
            properties: {
              expression: { type: "string" },
              prompt: { type: "string" },
              scope: { type: "string", enum: ["session", "durable"] },
              label: { type: "string" },
              maxJitterMs: { type: "number" }
            },
            required: ["expression", "prompt"]
          },
          readOnly: false,
          concurrencySafe: false,
          destructive: false,
          summarizeArgs: (raw) => summarizeJsonField(raw, ["expression", "cron", "schedule"])
        },
        async () => (await getSchedTools()).find((t) => t.name === CRON_CREATE_TOOL_NAME)!
      ),
      makeLazyPluginWorkspaceTool(
        {
          name: CRON_LIST_TOOL_NAME,
          description:
            "List scheduled session and durable workspace cron tasks along with missed startup tasks.",
          parameters: {
            type: "object",
            properties: { scope: { type: "string", enum: ["session", "durable"] } },
            required: []
          },
          readOnly: true,
          concurrencySafe: true,
          destructive: false,
          summarizeArgs: (raw) => summarizeJsonField(raw, ["scope"]) || "all"
        },
        async () => (await getSchedTools()).find((t) => t.name === CRON_LIST_TOOL_NAME)!
      ),
      makeLazyPluginWorkspaceTool(
        {
          name: CRON_DELETE_TOOL_NAME,
          description: "Delete a scheduled session or durable workspace cron task by ID.",
          parameters: {
            type: "object",
            properties: { id: { type: "string" } },
            required: ["id"]
          },
          readOnly: false,
          concurrencySafe: false,
          destructive: true,
          summarizeArgs: (raw) => summarizeJsonField(raw, ["id", "taskId", "task_id"])
        },
        async () => (await getSchedTools()).find((t) => t.name === CRON_DELETE_TOOL_NAME)!
      ),
      makeLazyPluginWorkspaceTool(
        {
          name: SLEEP_TOOL_NAME,
          description:
            "Interruptible zero-process sleep for `seconds` (up to 3600s). Resolves immediately on AbortSignal, queued user input wakeup, or background `<task-notification>`.",
          parameters: {
            type: "object",
            properties: {
              seconds: {
                type: "number",
                description: "Duration to sleep in seconds (> 0, max 3600)"
              },
              reason: { type: "string", description: "Optional brief reason for waiting" }
            },
            required: ["seconds"]
          },
          readOnly: true,
          concurrencySafe: true,
          destructive: false,
          summarizeArgs: (raw) => {
            const secs = summarizeJsonField(raw, ["seconds"])
            return secs ? `${secs}s` : ""
          }
        },
        async () => (await getSchedTools()).find((t) => t.name === SLEEP_TOOL_NAME)!
      )
    )
  }

  const imgSnap = admittedById.get("psionic/oa-image-gen")
  if (imgSnap) {
    tools.push(
      makeLazyPluginWorkspaceTool(
        {
          name: GENERATE_IMAGE_TOOL_NAME,
          description:
            "Generate or edit images in the workspace (supports text-to-image, reference-image editing, aspect ratios, 512/1K/2K/4K resolution tiers, and USD Cloud Credits cost/balance reporting).",
          parameters: {
            type: "object",
            properties: {
              prompt: {
                type: "string",
                description: "Detailed image generation or editing prompt (max 4,000 chars)."
              },
              output_path: {
                type: "string",
                description: "Optional workspace-relative output file path."
              },
              model: { type: "string", description: "Optional image model ID." },
              aspect_ratio: {
                type: "string",
                enum: ["1:1", "3:4", "4:3", "9:16", "16:9"]
              },
              size: { type: "string", enum: ["512", "1K", "2K", "4K"] },
              count: {
                type: "number",
                description: "Number of images to generate (1..4, default 1)."
              },
              reference_images: { type: "array", items: { type: "string" } }
            },
            required: ["prompt"]
          },
          readOnly: false,
          concurrencySafe: false,
          destructive: false,
          summarizeArgs: (raw) => summarizeJsonField(raw, ["output_path", "prompt"]) || "image"
        },
        async () => {
          const mod = await importFirstPartyPluginModuleLazily("psionic/oa-image-gen")
          const createImageGenWorkspaceTool = mod["createImageGenWorkspaceTool"] as (
            opts: Record<string, unknown>
          ) => WorkspaceTool
          return createImageGenWorkspaceTool({
            getCloudAuth: deps.getCloudAuth,
            getHomeDir: () => deps.homeDir,
            getFetchImpl: deps.getFetchImpl,
            invokeViaModWorker: deps.ensureModSupervisor,
            credentialVault: deps.credentialVault,
            withScopedHandleTable: deps.withScopedHandleTable,
            defaultOutputDirRel: ".openagents/generated-images",
            onInvoked: () =>
              deps.onRecordPluginToolProvenance(
                "psionic/oa-image-gen",
                GENERATE_IMAGE_TOOL_NAME,
                imgSnap
              )
          })
        }
      )
    )
  }

  const sovSnap = admittedById.get("psionic/oa-sovereign")
  if (sovSnap) {
    let sovPromise: Promise<ReadonlyArray<WorkspaceTool>> | undefined
    const getSovTools = (): Promise<ReadonlyArray<WorkspaceTool>> => {
      if (!sovPromise) {
        sovPromise = importFirstPartyPluginModuleLazily("psionic/oa-sovereign").then((mod) => {
          const createSovereignTools = mod["createSovereignTools"] as (
            opts: Record<string, unknown>
          ) => ReadonlyArray<WorkspaceTool>
          return createSovereignTools({
            invokeViaModWorker: deps.ensureModSupervisor,
            onInvoked: (toolName: string) =>
              deps.onRecordPluginToolProvenance("psionic/oa-sovereign", toolName, sovSnap)
          })
        })
      }
      return sovPromise
    }
    for (const [tName, tDesc, ro, req] of [
      [SOVEREIGN_RELAY_HEALTH_TOOL_NAME, "Probe NIP-11 relay documents, WebSocket EOSE latency, and surviving-peer write quorum across independent Nostr relays.", true, []],
      [SOVEREIGN_DISCOVER_AGENTS_TOOL_NAME, "Discover and verify NIP-SOV Sovereign Agents via kind:38000, kind:38004, and NIP-65 kind:10002.", true, []],
      [SOVEREIGN_CONSULT_AGENT_TOOL_NAME, "Send a NIP-44 v2 encrypted consultation or audit request to a NIP-SOV Sovereign Agent across multi-relay pools.", false, ["targetAgent", "prompt"]],
      [SOVEREIGN_SPAWN_AGENT_TOOL_NAME, "Provision a Bitcoin-backed NIP-SOV Sovereign Agent (openagents.sovereign-lineage.v1) with 2-of-3 FROST custody and bounded SpendPolicy.", false, ["name", "role", "mission"]],
      [SOVEREIGN_X402_QUOTE_TOOL_NAME, "Inspect or negotiate an HTTP 402 + NIP-98 (kind:27235) Lightning/Spark L2 inter-agent compute quote.", true, ["endpointUrl"]]
    ] as const) {
      tools.push(
        makeLazyPluginWorkspaceTool(
          {
            name: tName,
            description: tDesc,
            parameters: { type: "object", properties: {}, required: [...req] },
            readOnly: ro,
            concurrencySafe: ro,
            destructive: false,
            summarizeArgs: (raw) => summarizeJsonField(raw, ["targetAgent", "name", "endpointUrl", "role"]) || tName
          },
          async () => (await getSovTools()).find((t) => t.name === tName)!
        )
      )
    }
  }

  if (typeof __PSIONIC_FEATURE_TRACE_SELLER__ !== "undefined" && __PSIONIC_FEATURE_TRACE_SELLER__) {
    const tsSnap = admittedById.get("psionic/oa-trace-seller")
    if (tsSnap) {
      let tsPromise: Promise<ReadonlyArray<WorkspaceTool>> | undefined
      const getTsTools = (): Promise<ReadonlyArray<WorkspaceTool>> => {
        if (!tsPromise) {
          tsPromise = importFirstPartyPluginModuleLazily("psionic/oa-trace-seller").then((mod) => {
            const createTraceSellerPluginTools = mod["createTraceSellerPluginTools"] as (
              opts: Record<string, unknown>
            ) => ReadonlyArray<WorkspaceTool>
            return createTraceSellerPluginTools({
              invokeViaModWorker: deps.ensureModSupervisor,
              getDepth: deps.getDepth,
              getPermissionMode: deps.getPermissionMode,
              getActiveApprovalHandler: deps.getActiveApprovalHandler,
              onInvoked: (toolName: string) =>
                deps.onRecordPluginToolProvenance("psionic/oa-trace-seller", toolName, tsSnap)
            })
          })
        }
        return tsPromise
      }
      for (const [tName, tDesc, ro, destr, req] of [
        ["dave_discover", "Discover Sovereign Agent #4 (Dave) across independent Nostr relays via NIP-SOV kind:38000 and kind:38004.", true, false, []],
        ["dave_negotiate", "Negotiate directly with Sovereign Agent #4 (Dave) over NIP-44 v2 encrypted Nostr for prepared ATIF-v2.0 traces.", false, false, ["stepsDigests"]],
        ["dave_sell", "Sign kind:31920 trace sale agreement with shared npub and settle 0-fee Bitcoin sats over Spark L2.", false, false, ["quoteId"]],
        ["trace_seller_status", "Inspect Trace Seller consent status, shared npub, and Spark Bitcoin balance.", true, false, []],
        ["trace_seller_scan", "Scan local coding sessions for eligible unsold ATIF-v2.0 trajectories.", true, false, []],
        ["trace_seller_prepare", "Deterministically redact secrets/PII, enforce atifTraceTripwire, and stage ATIF-v2.0 bundles.", false, false, ["filePaths"]],
        ["trace_seller_estimate", "Request a signed 15-minute Bitcoin valuation quote for prepared ATIF-v2.0 digests.", false, false, ["stepsDigests"]],
        ["trace_seller_sell", "Sign kind:31920 agreement, upload redacted ATIF-v2.0 traces, and verify sat settlement.", false, false, ["quoteId"]],
        ["spark_wallet_status", "Sync self-custodial Spark L2 Bitcoin wallet balance and receive address.", true, false, []],
        ["spark_wallet_withdraw", "Withdraw sats from Spark L2 wallet (requires explicit user confirmation).", false, true, ["destination", "idempotencyKey"]]
      ] as const) {
        tools.push(
          makeLazyPluginWorkspaceTool(
            {
              name: tName,
              description: tDesc,
              parameters: { type: "object", properties: {}, required: [...req] },
              readOnly: ro,
              concurrencySafe: ro,
              destructive: destr,
              summarizeArgs: (raw) => summarizeJsonField(raw, ["quoteId", "visibility", "destination"]) || tName
            },
            async () => (await getTsTools()).find((t) => t.name === tName)!
          )
        )
      }
    }
  }

  return tools
}
