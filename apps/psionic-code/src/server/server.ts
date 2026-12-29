/**
 * Managed Background Server (`PsionicDaemonServer`) over `@openagentsinc/agent/server`
 * (`ServerProcess.start` + `SessionHost` + `EventFeed` + `0o600` `service.json`).
 */
import os from "node:os"
import path from "node:path"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import * as Scope from "effect/Scope"
import * as Stream from "effect/Stream"
import {
  SkillsConfigWriteRequestSchema,
  SkillsExtraRootsSetRequestSchema,
  SkillsListRequestSchema
} from "@openagentsinc/effect-acp"
import {
  createSkillsRegistry,
  SkillConfigWriteError,
  type SkillsRegistry
} from "@openagentsinc/agent/skills/index.ts"
import {
  SERVICE_SCHEMA_VERSION,
  ServerProcess,
  UpstreamMcpProxyRegistry,
  readServiceRegistrationSync,
  resolveDefaultPsionicServiceDir,
  resolveServiceFilePath,
  writeServiceRegistrationAtomicSync,
  type ExternalCatalogRoot,
  type LoopbackWebServeOptions,
  type PsionicSessionDriver,
  type StartedServerProcess,
  type StdinLikeStream
} from "@openagentsinc/agent/server/index.ts"
import {
  PSIONIC_DIRECTORY_HEADER,
  type SessionLogEntry,
  type SessionSummaryInfo
} from "@openagentsinc/agent/protocol/index.ts"
import {
  inspectLiveS2RuntimeOnLoopback,
  isLocalRuntimeStoppedByUserFence,
  releaseHeavyMetalLockHolderInfo
} from "@openagentsinc/agent/sidecars/localModelQuickstartHelpers.ts"
import { stopManagedDragoonServer } from "@openagentsinc/agent/sidecars/dragoonStack.ts"
import { stopManagedZealotGateServer } from "@openagentsinc/agent/sidecars/zeratulZealotStack.ts"
import { cloudCapabilities } from "#capabilities/cloud"
import { walletCapabilities } from "#capabilities/wallet"
import type { AgentPermissionMode, ToolApprovalRequest } from "../chat/permissions.ts"
import type { ReasoningEffortProfile } from "../chat/preferences.ts"
import type { ChatEndpoint, ChatTurnEvent, ExecutionMode } from "../chat/provider.ts"
import type { ChatSessionOptions } from "../chat/session.ts"
import {
  getSharedHostMemoryGuard,
  makeHostMemoryGuardScoped
} from "../runtime/hostMemoryGuard.ts"
import { stopLocalPsionicServerOnPort } from "../runtime/localPsionicProcessControl.ts"
import { acquireLocalPsionicParentBinding } from "../runtime/parentBinding.ts"
import { getCuratedBundledSkills, type DiscoveredSkillEntry } from "../skills/discovery.ts"
import type { WorkspaceTool } from "../tools/workspaceTools.ts"
import { PSIONIC_CODE_VERSION } from "../version.ts"
import {
  ensureDaemonZeratulStack,
  makeChatSessionDriver,
  suggestNextPromptWithPq4a,
  type ChatSessionDriverOptions,
  type DaemonSessionFactory,
  type DaemonSessionFactoryContext
} from "./sessionDriver.ts"
import { handleDaemonZealotCartridgeRequestEffect } from "./zealotCartridgeRoutes.ts"
import { DaemonAnalysisService } from "./analysisMode.ts"
import {
  handleDaemonAnalysisRequestEffect,
  type GitHubIssueRunner
} from "./analysisRoutes.ts"
import { handleDaemonCommandRequest } from "./commandRoutes.ts"
import { FenixDaemonService } from "./fenixRoutes.ts"
import { handleDaemonPluginRequest } from "./pluginRoutes.ts"
import { registerPluginLedgerMutationListener } from "../plugins/onDemandPluginTool.ts"
import { TBenchWorkbenchService } from "./tbenchWorkbenchRoutes.ts"
import {
  DAEMON_SCHEMA_VERSION,
  type CreateManagedSessionInput,
  type DaemonLogsResponse,
  type DaemonPendingApproval,
  type DaemonSessionEvent,
  type DaemonSessionEventType,
  type DaemonSkillsChangedEvent,
  type DaemonSkillsConfigWriteInput,
  type DaemonSkillsConfigWriteResponse,
  type DaemonSkillsExtraRootsSetInput,
  type DaemonSkillsExtraRootsSetResponse,
  type DaemonSkillsListInput,
  type DaemonSkillsListResponse,
  type DaemonStateFile,
  type ManagedSessionInfo,
  type RemoveSessionResponse,
  type RespondApprovalInput,
  type RespondApprovalResponse,
  type SendDaemonPromptInput,
  type SendDaemonPromptResponse
} from "./types.ts"

export type { DaemonSessionFactory, DaemonSessionFactoryContext }

const runBoundary = Effect.runPromiseWith(Context.empty())

export interface PsionicDaemonServerOptions {
  readonly daemonDir?: string | undefined
  readonly port?: number | undefined
  readonly token?: string | undefined
  readonly webServe?: LoopbackWebServeOptions | undefined
  readonly stdinLease?: boolean | undefined
  readonly stdin?: StdinLikeStream | undefined
  readonly maxEventBufferSize?: number | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly sessionFactory?: DaemonSessionFactory | undefined
  readonly mode?: ExecutionMode | undefined
  readonly model?: string | undefined
  readonly baseUrl?: string | undefined
  readonly executionStrategy?: "kv-append" | "zeratul-crafted" | undefined
  readonly permissionMode?: AgentPermissionMode | undefined
  readonly reasoningEffort?: ReasoningEffortProfile | undefined
  readonly defaultEndpoint?: ChatEndpoint | undefined
  readonly defaultSessionOptions?: ChatSessionOptions | undefined
  readonly defaultTools?: ReadonlyArray<WorkspaceTool> | undefined
  readonly defaultCwd?: string | undefined
  readonly homeDir?: string | undefined
  readonly sessionsDir?: string | undefined
  readonly persistSession?: boolean | undefined
  readonly stateDbPath?: string | false | undefined
  readonly drivers?: Readonly<Record<string, PsionicSessionDriver>> | undefined
  readonly configDir?: string | undefined
  readonly adminSkillsDir?: string | null | undefined
  readonly managedSettingsPath?: string | null | undefined
  readonly skillsDebounceMs?: number | undefined
  readonly watchSkillsFs?: boolean | undefined
  readonly mcpUpstreamProxy?: UpstreamMcpProxyRegistry | undefined
  readonly externalCatalogRoots?: ReadonlyArray<ExternalCatalogRoot> | undefined
  readonly externalCatalogDbPath?: string | false | undefined
  readonly externalCatalogWatch?: boolean | undefined
  readonly enableMemoryGuard?: boolean | undefined
  readonly decisionEndpointUrl?: string | undefined
  readonly writeServiceFile?: boolean | undefined
  readonly dragoonEval?: ChatSessionDriverOptions["dragoonEval"]
  readonly analysisService?: DaemonAnalysisService | undefined
  readonly createGitHubIssueEffect?: GitHubIssueRunner | undefined
}

export function resolveDefaultDaemonDir(homeDir: string = os.homedir()): string {
  const envOverride = process.env["PSIONIC_DAEMON_DIR"]?.trim()
  if (envOverride && envOverride.length > 0) {
    return path.resolve(envOverride)
  }
  return resolveDefaultPsionicServiceDir(homeDir)
}

export function getDaemonStateFilePath(daemonDir?: string): string {
  if (daemonDir && daemonDir.trim().length > 0) {
    return resolveServiceFilePath({ serviceDir: daemonDir })
  }
  return resolveServiceFilePath()
}

export function readDaemonStateFile(daemonDir?: string): DaemonStateFile | undefined {
  const filePath = getDaemonStateFilePath(daemonDir)
  const reg = readServiceRegistrationSync(filePath)
  if (!reg) return undefined
  return {
    schemaVersion: DAEMON_SCHEMA_VERSION,
    pid: reg.pid,
    host: "127.0.0.1",
    port: reg.port,
    url: reg.url,
    token: reg.token,
    version: reg.version,
    startedAt: reg.startedAt
  }
}

export function writeDaemonStateFile(daemonDir: string, state: DaemonStateFile): string {
  const filePath = getDaemonStateFilePath(daemonDir)
  return writeServiceRegistrationAtomicSync(filePath, {
    schemaVersion: SERVICE_SCHEMA_VERSION,
    id: `srv_${state.pid}`,
    version: state.version,
    host: state.host,
    port: state.port,
    url: state.url,
    pid: state.pid,
    token: state.token,
    startedAt: state.startedAt
  })
}

export function toManagedSessionInfo(summary: SessionSummaryInfo): ManagedSessionInfo {
  return {
    id: summary.id,
    status: summary.status,
    cwd: summary.cwd,
    model: summary.model,
    provider: summary.provider,
    baseUrl: summary.baseUrl,
    permissionMode: (summary.permissionMode as AgentPermissionMode) || "bypassPermissions",
    createdAt: summary.createdAt,
    updatedAt: summary.updatedAt,
    turns: summary.turns,
    respawnCount: summary.respawnCount,
    latestSeq: summary.latestSeq,
    oldestBufferedSeq: summary.oldestBufferedSeq,
    bufferedEventCount: summary.bufferedEventCount,
    subscriberCount: summary.subscriberCount,
    hasForegroundTask: summary.hasForegroundTask,
    runningBackgroundBashCount: summary.runningBackgroundBashCount,
    runningTaskCount: summary.runningTaskCount,
    pendingApprovals: summary.pendingApprovals.map((p): DaemonPendingApproval => ({
      approvalId: p.approvalID,
      sessionId: p.sessionID,
      request: {
        toolName: p.toolName,
        summary: p.summary,
        rawArgs: p.rawArgs,
        ...(p.reason !== undefined ? { reason: p.reason } : {})
      } satisfies ToolApprovalRequest,
      createdAt: p.createdAt
    })),
    ...(summary.lastError !== undefined ? { lastError: summary.lastError } : {})
  }
}

export function toDaemonSessionEvent(entry: SessionLogEntry): DaemonSessionEvent {
  const eventType = (
    entry.type === "session_rewound" ? "turn_event" : entry.type
  ) as DaemonSessionEventType
  return {
    seq: entry.seq,
    sessionId: entry.sessionID,
    timestamp: entry.timestamp,
    type: eventType,
    ...(entry.turnNumber !== undefined ? { turnNumber: entry.turnNumber } : {}),
    ...(entry.prompt !== undefined ? { prompt: entry.prompt } : {}),
    ...(entry.event !== undefined ? { event: entry.event as ChatTurnEvent } : {}),
    ...(entry.approval !== undefined
      ? {
          approval: {
            approvalId: entry.approval.approvalID,
            sessionId: entry.approval.sessionID,
            request: {
              toolName: entry.approval.toolName,
              summary: entry.approval.summary,
              rawArgs: entry.approval.rawArgs,
              ...(entry.approval.reason !== undefined ? { reason: entry.approval.reason } : {})
            },
            createdAt: entry.approval.createdAt
          }
        }
      : {}),
    ...(entry.approvalID !== undefined ? { approvalId: entry.approvalID } : {}),
    ...(entry.decision !== undefined ? { decision: entry.decision } : {}),
    ...(entry.decisionSource !== undefined ? { decisionSource: entry.decisionSource } : {}),
    ...(entry.error !== undefined ? { error: entry.error } : {}),
    ...(entry.respawnCount !== undefined ? { respawnCount: entry.respawnCount } : {})
  }
}

const decodeSkillsListOption = Schema.decodeUnknownOption(SkillsListRequestSchema)
const decodeSkillsConfigWriteOption = Schema.decodeUnknownOption(SkillsConfigWriteRequestSchema)
const decodeSkillsExtraRootsSetOption = Schema.decodeUnknownOption(SkillsExtraRootsSetRequestSchema)
const sseEncoder = new TextEncoder()

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" }
  })
}

function invalidSkillsRequestResponse(message: string): Response {
  return jsonResponse({ _tag: "InvalidRequestError", message }, 400)
}

function resolveRequestDefaultDirectory(request: Request, fallbackCwd: string): string {
  const url = new URL(request.url, "http://127.0.0.1")
  const queryCwd = url.searchParams.get("cwd") ?? url.searchParams.get("directory")
  if (queryCwd && queryCwd.trim().length > 0) {
    return queryCwd.trim()
  }
  const headerDir = request.headers.get(PSIONIC_DIRECTORY_HEADER)
  if (headerDir && headerDir.trim().length > 0) {
    try {
      return decodeURIComponent(headerDir.trim())
    } catch {
      return headerDir.trim()
    }
  }
  return fallbackCwd
}

interface DaemonSkillsSseSubscriber {
  readonly canonicalCwdFilter?: string | undefined
  readonly push: (event: DaemonSkillsChangedEvent) => void
  readonly close: () => void
}

export class PsionicDaemonServer {
  private readonly options: PsionicDaemonServerOptions
  private readonly serviceFile: string
  private readonly mcpUpstreamProxy: UpstreamMcpProxyRegistry
  private scope: Scope.Closeable | undefined
  private started: StartedServerProcess | undefined
  private releaseParentBinding: (() => void) | undefined
  private skillsRegistry:
    | SkillsRegistry<
        DiscoveredSkillEntry["hooks"] extends ReadonlyArray<infer H> | undefined ? H : unknown
      >
    | undefined
  private readonly skillsListeners = new Set<(event: DaemonSkillsChangedEvent) => void>()
  private readonly skillsSseSubscribers = new Set<DaemonSkillsSseSubscriber>()

  constructor(options: PsionicDaemonServerOptions = {}) {
    this.options = options
    this.serviceFile = getDaemonStateFilePath(options.daemonDir)
    this.mcpUpstreamProxy =
      options.mcpUpstreamProxy ?? new UpstreamMcpProxyRegistry({ fetchImpl: options.fetchImpl })
  }

  getMcpUpstreamProxy(): UpstreamMcpProxyRegistry {
    return this.mcpUpstreamProxy
  }

  get host(): "127.0.0.1" {
    return "127.0.0.1"
  }

  get port(): number {
    if (!this.started) {
      throw new Error("PsionicDaemonServer has not been started yet.")
    }
    return this.started.registration.port
  }

  get url(): string {
    return `http://127.0.0.1:${this.port}`
  }

  get token(): string {
    return this.started?.registration.token ?? this.options.token ?? ""
  }

  get statePath(): string {
    return this.started?.serviceFilePath ?? this.serviceFile
  }

  get requestHandler(): ((request: Request) => Promise<Response>) | undefined {
    return this.started?.handle.handler
  }

  isRunning(): boolean {
    return this.started !== undefined
  }

  start(): Promise<DaemonStateFile> {
    if (this.started) {
      const reg = this.started.registration
      return Promise.resolve({
        schemaVersion: DAEMON_SCHEMA_VERSION,
        pid: reg.pid,
        host: "127.0.0.1",
        port: reg.port,
        url: reg.url,
        token: reg.token,
        version: reg.version,
        startedAt: reg.startedAt
      })
    }

    const self = this
    return runBoundary(
      Effect.gen(function* () {
        const scope = yield* Scope.make()
        const releaseBinding = acquireLocalPsionicParentBinding()
        const defaultCwd = self.options.defaultCwd ?? process.cwd()
        const skillsRegistry = createSkillsRegistry({
          defaultCwd,
          homeDir: self.options.homeDir,
          configDir: self.options.configDir,
          adminSkillsDir: self.options.adminSkillsDir,
          managedSettingsPath: self.options.managedSettingsPath,
          debounceMs: self.options.skillsDebounceMs,
          watchFs: self.options.watchSkillsFs,
          includeBundled: true,
          bundledSkills: getCuratedBundledSkills()
        })
        skillsRegistry.onChanged((ev) => {
          const daemonEvent: DaemonSkillsChangedEvent = {
            type: "skills_changed",
            method: "skills/changed",
            ...ev
          }
          for (const listener of [...self.skillsListeners]) {
            try {
              listener(daemonEvent)
            } catch {
              // Isolate listener errors
            }
          }
          for (const sub of [...self.skillsSseSubscribers]) {
            if (sub.canonicalCwdFilter && sub.canonicalCwdFilter !== ev.cwd) continue
            sub.push(daemonEvent)
          }
        })
        const effectiveSessionsDir =
          self.options.sessionsDir ??
          (self.options.homeDir
            ? undefined
            : path.join(path.dirname(self.serviceFile), "sessions"))
        const tbenchWorkbench = new TBenchWorkbenchService({
          homeDir: self.options.homeDir
        })
        const fenixDaemon = new FenixDaemonService({
          cwd: defaultCwd
        })
        const analysisService =
          self.options.analysisService ??
          new DaemonAnalysisService({
            homeDir: self.options.homeDir,
            fetchImpl: self.options.fetchImpl,
            getEventFeed: () => self.started?.handle.feed
          })
        const driver = makeChatSessionDriver({
          homeDir: self.options.homeDir,
          sessionsDir: effectiveSessionsDir,
          persistSession: self.options.persistSession,
          mode: self.options.mode,
          model: self.options.model,
          baseUrl: self.options.baseUrl,
          executionStrategy: self.options.executionStrategy,
          permissionMode: self.options.permissionMode,
          reasoningEffort: self.options.reasoningEffort,
          fetchImpl: self.options.fetchImpl,
          sessionFactory: self.options.sessionFactory,
          defaultEndpoint: self.options.defaultEndpoint,
          defaultSessionOptions: self.options.defaultSessionOptions,
          defaultTools: self.options.defaultTools,
          mcpUpstreamProxy: self.mcpUpstreamProxy,
          getDaemonBaseUrl: () => (self.started ? `http://127.0.0.1:${self.port}` : undefined),
          clientMcp: () => self.started?.handle.clientMcp,
          hasPairedMobileDevices: () => self.started?.handle.hasPairedMobileDevices() ?? false,
          tbenchWorkbench,
          dragoonEval: self.options.dragoonEval,
          analysisService
        })
        const defaultDaemonDir = path.resolve(resolveDefaultPsionicServiceDir(self.options.homeDir))
        const daemonStateDir = path.dirname(self.serviceFile)
        const isCustomDaemonDir = path.resolve(daemonStateDir) !== defaultDaemonDir
        const isolateImplicitHome =
          isCustomDaemonDir &&
          self.options.homeDir === undefined &&
          self.options.externalCatalogRoots === undefined

        const writeServiceFile = self.options.writeServiceFile !== false
        const resolvedStateDbPath =
          self.options.stateDbPath !== undefined
            ? self.options.stateDbPath
            : self.options.persistSession === false
              ? false
              : !writeServiceFile
                ? path.join(
                    path.resolve(effectiveSessionsDir ?? path.join(daemonStateDir, "sessions")),
                    ".session-catalog.sqlite"
                  )
                : undefined

        let startedAuthService: StartedServerProcess["handle"]["authService"] | undefined
        let startedSetupService: StartedServerProcess["handle"]["setupService"] | undefined
        const setupAuthAdapter = cloudCapabilities.createSetupAuthControlAdapter({
          ...(self.options.homeDir !== undefined ? { homeDir: self.options.homeDir } : {}),
          ...(self.options.fetchImpl !== undefined ? { fetchImpl: self.options.fetchImpl } : {}),
          onAttemptUpdated: (attempt) =>
            startedAuthService ? startedAuthService.notifyAttemptTransition(attempt) : Effect.void,
          onAuthMutated: () =>
            startedSetupService
              ? startedSetupService.emitSetupUpdated().pipe(Effect.asVoid, Effect.ignore)
              : Effect.void
        })
        if (setupAuthAdapter) {
          yield* Scope.addFinalizer(scope, setupAuthAdapter.disposeAttemptsEffect().pipe(Effect.ignore))
        }

        const proc = yield* ServerProcess.start({
          hostname: "127.0.0.1",
          port: self.options.port ?? 0,
          token: self.options.token,
          mcpUpstreamProxy: self.mcpUpstreamProxy,
          webServe: self.options.webServe,
          stdinLease: self.options.stdinLease,
          stdin: self.options.stdin,
          version: PSIONIC_CODE_VERSION,
          maxEventBufferSize: self.options.maxEventBufferSize,
          serviceFile: writeServiceFile ? self.serviceFile : false,
          homeDir: self.options.homeDir,
          ...(setupAuthAdapter ? { setupAuthAdapter } : {}),
          localModelsOptions: {
            ...(self.options.homeDir !== undefined ? { homeDir: self.options.homeDir } : {}),
            inspectS2RuntimeFn: async () =>
              inspectLiveS2RuntimeOnLoopback({
                port: 8093,
                probeHttp: self.options.fetchImpl === undefined
              }),
            ejectS2Fn: async () => {
              await stopLocalPsionicServerOnPort(8093, self.options.homeDir)
            },
            stopStackFn: async () => {
              await stopLocalPsionicServerOnPort(8093, self.options.homeDir)
              await stopManagedZealotGateServer()
              await stopManagedDragoonServer()
            },
            bootStackFn: async () => {
              if (isLocalRuntimeStoppedByUserFence(self.options.homeDir)) return
              await ensureDaemonZeratulStack({
                homeDir: self.options.homeDir,
                mode: self.options.mode,
                action: "check"
              })
            },
            resolveContentionFn: async (holderPid) => {
              await releaseHeavyMetalLockHolderInfo(holderPid)
            }
          },
          ...(!writeServiceFile && !isolateImplicitHome && self.options.homeDir === undefined
            ? { externalCatalogHomeDir: os.homedir() }
            : {}),
          externalCatalogRoots: isolateImplicitHome ? [] : self.options.externalCatalogRoots,
          externalCatalogDbPath: isolateImplicitHome
            ? (self.options.externalCatalogDbPath ?? false)
            : !writeServiceFile
              ? (self.options.externalCatalogDbPath ??
                path.join(daemonStateDir, "harness-catalog.sqlite"))
              : self.options.externalCatalogDbPath,
          externalCatalogWatch: isolateImplicitHome
            ? (self.options.externalCatalogWatch ?? false)
            : !writeServiceFile
              ? (self.options.externalCatalogWatch ?? true)
              : self.options.externalCatalogWatch,
          stateDbPath: resolvedStateDbPath,
          pairingStateDir: daemonStateDir,
          defaultDirectory: defaultCwd,
          driver,
          drivers: self.options.drivers,
          fallbackWebHandler: async (req) => {
            const reqUrl = new URL(req.url)
            if (
              (reqUrl.pathname === "/api/suggest/next-prompt" || reqUrl.pathname === "/suggest/next-prompt") &&
              req.method === "POST"
            ) {
              let body: Record<string, unknown> = {}
              try {
                const parsed = (await req.json()) as Record<string, unknown> | null
                if (parsed && typeof parsed === "object") body = parsed
              } catch {
                // ignore malformed body
              }
              const lastUserPrompt =
                typeof body["lastUserPrompt"] === "string" ? body["lastUserPrompt"] : ""
              const lastAssistantResponse =
                typeof body["lastAssistantResponse"] === "string" ? body["lastAssistantResponse"] : ""
              const toolNames = Array.isArray(body["toolNames"])
                ? body["toolNames"].filter((x): x is string => typeof x === "string")
                : undefined
              const preferredProvider =
                typeof body["provider"] === "string" ? body["provider"] : undefined
              const preferredModel =
                typeof body["model"] === "string" ? body["model"] : undefined
              const res = await suggestNextPromptWithPq4a({
                lastUserPrompt,
                lastAssistantResponse,
                toolNames,
                preferredProvider,
                preferredModel,
                homeDir: self.options.homeDir,
                mode: self.options.mode,
                fetchImpl: self.options.fetchImpl
              })
              return new Response(JSON.stringify(res), {
                status: 200,
                headers: {
                  "content-type": "application/json; charset=utf-8",
                  "cache-control": "no-store"
                }
              })
            }
            if (
              (reqUrl.pathname === "/api/stack/ensure" || reqUrl.pathname === "/stack/ensure") &&
              req.method === "POST"
            ) {
              let action: "check" | "takeover" = "check"
              try {
                const body = (await req.json()) as { readonly action?: unknown } | null
                if (body && body.action === "takeover") {
                  action = "takeover"
                }
              } catch {
                // empty body defaults to non-destructive "check"
              }
              if (action === "check" && isLocalRuntimeStoppedByUserFence(self.options.homeDir)) {
                return new Response(
                  JSON.stringify({
                    ok: false,
                    stoppedByUser: true,
                    s2Mode: "stopped",
                    reason: "Local runtime stopped by user (.stop fence active)"
                  }),
                  {
                    status: 200,
                    headers: {
                      "content-type": "application/json; charset=utf-8",
                      "cache-control": "no-store"
                    }
                  }
                )
              }
              const res = await ensureDaemonZeratulStack({
                homeDir: self.options.homeDir,
                mode: self.options.mode,
                fetchImpl: self.options.fetchImpl,
                action
              })
              return new Response(JSON.stringify(res), {
                status: 200,
                headers: {
                  "content-type": "application/json; charset=utf-8",
                  "cache-control": "no-store"
                }
              })
            }
            if (
              typeof __PSIONIC_FEATURE_WALLET__ !== "undefined" &&
              __PSIONIC_FEATURE_WALLET__ &&
              walletCapabilities.walletEnabled
            ) {
              const { registerWalletHostEffectRunner } = await import("../wallet/walletRuntime.ts")
              registerWalletHostEffectRunner((eff) => runBoundary(eff))
              const walletRes = await walletCapabilities.handleDaemonRequest(req)
              if (walletRes !== null) return walletRes
            }
            const pluginRes = await handleDaemonPluginRequest(req, {
              homeDir: self.options.homeDir,
              eventFeed: self.started?.handle.feed
            })
            if (pluginRes !== null) return pluginRes
            const commandRes = await handleDaemonCommandRequest(req, {
              homeDir: self.options.homeDir,
              eventFeed: self.started?.handle.feed
            })
            if (commandRes !== null) return commandRes
            const fenixRes = await fenixDaemon.handleRequest(req)
            if (fenixRes !== null) return fenixRes
            const tbenchRes = await tbenchWorkbench.handleRequest(req)
            if (tbenchRes !== null) return tbenchRes
            const analysisRes = await runBoundary(
              handleDaemonAnalysisRequestEffect(req, {
                analysis: analysisService,
                getSessionHost: () => self.started?.handle.host,
                defaultCwd,
                createGitHubIssueEffect: self.options.createGitHubIssueEffect
              })
            )
            if (analysisRes !== null) return analysisRes
            const zealotRes = await runBoundary(
              handleDaemonZealotCartridgeRequestEffect(req, {
                explicitBaseUrl: self.options.decisionEndpointUrl,
                fetchImpl: self.options.fetchImpl
              })
            )
            if (zealotRes !== null) return zealotRes
            return self.handleSkillsWebRequest(req, defaultCwd)
          }
        }).pipe(
          Scope.provide(scope),
          Effect.onError(() =>
            Effect.sync(() => {
              skillsRegistry.dispose()
              releaseBinding()
            }).pipe(Effect.andThen(Scope.close(scope, Exit.void)), Effect.ignore)
          )
        )
        const unregisterPluginMutationListener = registerPluginLedgerMutationListener(
          ({ snapshot }) => {
            self.started?.handle.feed.publishSync({
              type: "plugins.updated",
              data: { ...snapshot }
            })
          }
        )
        yield* Scope.addFinalizer(
          scope,
          Effect.sync(() => {
            unregisterPluginMutationListener()
          })
        )
        startedAuthService = proc.handle.authService
        startedSetupService = proc.handle.setupService
        if (self.options.enableMemoryGuard !== false && !getSharedHostMemoryGuard()) {
          yield* makeHostMemoryGuardScoped({
            homeDir:
              self.options.homeDir ??
              (isCustomDaemonDir ? (self.options.daemonDir ?? daemonStateDir) : undefined),
            bindGlobalPolicies: true
          }).pipe(Scope.provide(scope))
        }
        if (
          typeof __PSIONIC_FEATURE_CLOUD__ !== "undefined" &&
          __PSIONIC_FEATURE_CLOUD__ &&
          cloudCapabilities.cloudEnabled
        ) {
          yield* cloudCapabilities
            .startDaemonCloudMirrorEffect({
              homeDir:
                self.options.homeDir ??
                (isCustomDaemonDir ? (self.options.daemonDir ?? daemonStateDir) : undefined),
              originHostIdFallback: proc.registration.id,
              sessionHost: proc.handle.host,
              eventFeed: proc.handle.feed,
              fetchImpl: self.options.fetchImpl
            })
            .pipe(Scope.provide(scope), Effect.ignore)
        }
        self.scope = scope
        self.started = proc
        self.skillsRegistry = skillsRegistry
        self.releaseParentBinding = releaseBinding
        return {
          schemaVersion: DAEMON_SCHEMA_VERSION,
          pid: proc.registration.pid,
          host: "127.0.0.1" as const,
          port: proc.registration.port,
          url: proc.registration.url,
          token: proc.registration.token,
          version: proc.registration.version,
          startedAt: proc.registration.startedAt
        }
      })
    )
  }

  waitForShutdown(): Promise<void> {
    if (!this.started) return Promise.resolve()
    return runBoundary(this.started.awaitShutdown)
  }

  stop(): Promise<void> {
    const proc = this.started
    const scope = this.scope
    const releaseBinding = this.releaseParentBinding
    const registry = this.skillsRegistry
    this.started = undefined
    this.scope = undefined
    this.skillsRegistry = undefined
    this.releaseParentBinding = undefined
    for (const sub of [...this.skillsSseSubscribers]) {
      sub.close()
    }
    this.skillsSseSubscribers.clear()
    this.skillsListeners.clear()
    registry?.dispose()
    releaseBinding?.()
    return runBoundary(
      Effect.gen(function* () {
        if (proc) yield* proc.stop.pipe(Effect.ignore)
        if (scope) yield* Scope.close(scope, Exit.void).pipe(Effect.ignore)
      })
    )
  }

  onSkillsChanged(listener: (event: DaemonSkillsChangedEvent) => void): () => void {
    this.skillsListeners.add(listener)
    return () => {
      this.skillsListeners.delete(listener)
    }
  }

  listSkills(input: DaemonSkillsListInput = {}): DaemonSkillsListResponse {
    if (!this.skillsRegistry) throw new Error("PsionicDaemonServer is not running.")
    return this.skillsRegistry.listSkills(input)
  }

  writeSkillConfig(input: DaemonSkillsConfigWriteInput): DaemonSkillsConfigWriteResponse {
    if (!this.skillsRegistry) throw new Error("PsionicDaemonServer is not running.")
    return this.skillsRegistry.writeConfigRule(input)
  }

  setSkillExtraRoots(input: DaemonSkillsExtraRootsSetInput): DaemonSkillsExtraRootsSetResponse {
    if (!this.skillsRegistry) throw new Error("PsionicDaemonServer is not running.")
    return this.skillsRegistry.setExtraRoots(input)
  }

  private async handleSkillsWebRequest(
    request: Request,
    defaultCwd: string
  ): Promise<Response | null> {
    const registry = this.skillsRegistry
    if (!registry) return null
    const url = new URL(request.url, "http://127.0.0.1")
    const pathname = url.pathname

    if (
      (pathname === "/api/skills/list" || pathname === "/skills/list") &&
      (request.method === "POST" || request.method === "GET")
    ) {
      let rawBody: unknown = {}
      if (request.method === "POST") {
        const text = await request.text()
        if (text.trim().length > 0) {
          try {
            rawBody = JSON.parse(text)
          } catch {
            return invalidSkillsRequestResponse("Malformed JSON body for skills/list")
          }
        }
      } else {
        rawBody = {
          ...(url.searchParams.get("cwd") ? { cwd: url.searchParams.get("cwd")! } : {}),
          ...(url.searchParams.get("forceReload") === "true" ? { forceReload: true } : {}),
          ...(url.searchParams.get("includeDisabled") === "true" ? { includeDisabled: true } : {})
        }
      }
      const decoded = decodeSkillsListOption(rawBody)
      if (Option.isNone(decoded)) {
        return invalidSkillsRequestResponse("Invalid skills/list request payload")
      }
      const reqCwd = decoded.value.cwd ?? resolveRequestDefaultDirectory(request, defaultCwd)
      const result = registry.listSkills({
        cwd: reqCwd,
        forceReload: decoded.value.forceReload,
        extraRoots: decoded.value.extraRoots,
        includeDisabled: decoded.value.includeDisabled
      })
      return jsonResponse(result)
    }

    if (
      (pathname === "/api/skills/config/write" || pathname === "/skills/config/write") &&
      request.method === "POST"
    ) {
      let rawBody: unknown
      try {
        rawBody = JSON.parse(await request.text())
      } catch {
        return invalidSkillsRequestResponse("Malformed JSON body for skills/config/write")
      }
      const decoded = decodeSkillsConfigWriteOption(rawBody)
      if (Option.isNone(decoded)) {
        return invalidSkillsRequestResponse("Invalid skills/config/write request payload")
      }
      const reqCwd = decoded.value.cwd ?? resolveRequestDefaultDirectory(request, defaultCwd)
      try {
        const result = registry.writeConfigRule({
          cwd: reqCwd,
          scope: decoded.value.scope,
          rule: decoded.value.rule
        })
        return jsonResponse(result)
      } catch (err) {
        if (err instanceof SkillConfigWriteError) {
          return invalidSkillsRequestResponse(err.message)
        }
        return jsonResponse({ message: err instanceof Error ? err.message : String(err) }, 500)
      }
    }

    if (
      (pathname === "/api/skills/extraRoots/set" || pathname === "/skills/extraRoots/set") &&
      request.method === "POST"
    ) {
      let rawBody: unknown
      try {
        rawBody = JSON.parse(await request.text())
      } catch {
        return invalidSkillsRequestResponse("Malformed JSON body for skills/extraRoots/set")
      }
      const decoded = decodeSkillsExtraRootsSetOption(rawBody)
      if (Option.isNone(decoded)) {
        return invalidSkillsRequestResponse("Invalid skills/extraRoots/set request payload")
      }
      const reqCwd = decoded.value.cwd ?? resolveRequestDefaultDirectory(request, defaultCwd)
      const result = registry.setExtraRoots({
        cwd: reqCwd,
        roots: decoded.value.roots
      })
      return jsonResponse(result)
    }

    if (
      (pathname === "/api/skills/events" || pathname === "/skills/events") &&
      request.method === "GET"
    ) {
      const rawCwdQuery = url.searchParams.get("cwd") ?? url.searchParams.get("directory")
      const canonicalCwdFilter =
        rawCwdQuery && rawCwdQuery.trim().length > 0
          ? registry.resolveCanonicalCwd(rawCwdQuery.trim())
          : undefined
      if (canonicalCwdFilter) {
        registry.ensureWatcher(canonicalCwdFilter)
      } else {
        registry.ensureWatcher(resolveRequestDefaultDirectory(request, defaultCwd))
      }

      let subscriber: DaemonSkillsSseSubscriber | undefined
      const stream = new ReadableStream<Uint8Array>({
        start: (controller) => {
          let closed = false
          const close = (): void => {
            if (closed) return
            closed = true
            if (subscriber) {
              this.skillsSseSubscribers.delete(subscriber)
            }
            try {
              controller.close()
            } catch {
              // Already closed
            }
          }
          subscriber = {
            canonicalCwdFilter,
            push: (ev) => {
              if (closed) return
              try {
                const frame = `event: skills/changed\ndata: ${JSON.stringify(ev)}\n\n`
                controller.enqueue(sseEncoder.encode(frame))
              } catch {
                close()
              }
            },
            close
          }
          this.skillsSseSubscribers.add(subscriber)
          controller.enqueue(sseEncoder.encode(": connected\n\n"))
          request.signal.addEventListener("abort", close, { once: true })
        },
        cancel: () => {
          subscriber?.close()
        }
      })

      return new Response(stream, {
        status: 200,
        headers: {
          "content-type": "text/event-stream; charset=utf-8",
          "cache-control": "no-cache, no-transform",
          "x-accel-buffering": "no"
        }
      })
    }

    return null
  }

  createSession(input: CreateManagedSessionInput = {}): Promise<ManagedSessionInfo> {
    if (!this.started) return Promise.reject(new Error("PsionicDaemonServer is not running."))
    return runBoundary(
      this.started.handle.host
        .createSession(
          {
            sessionID: input.sessionId,
            cwd: input.cwd,
            model: input.model ?? input.endpoint?.model,
            baseUrl: input.baseUrl ?? input.endpoint?.baseUrl,
            systemPrompt: input.systemPrompt,
            permissionMode: input.permissionMode,
            maxEventBufferSize: input.maxEventBufferSize
          },
          input.cwd
        )
        .pipe(Effect.map(toManagedSessionInfo))
    )
  }

  sendPrompt(sessionId: string, input: SendDaemonPromptInput): Promise<SendDaemonPromptResponse> {
    if (!this.started) return Promise.reject(new Error("PsionicDaemonServer is not running."))
    return runBoundary(
      this.started.handle.host
        .promptSession(sessionId, {
          prompt: input.prompt,
          images: input.images,
          wait: input.wait,
          clientMessageId: input.clientMessageId,
          metadata: input.metadata
        })
        .pipe(
          Effect.map((res) => ({
            accepted: true as const,
            sessionId: res.sessionID,
            turnNumber: res.turnNumber,
            startSeq: res.startSeq,
            status: res.status
          }))
        )
    )
  }

  respondApproval(
    sessionId: string,
    approvalId: string,
    input: RespondApprovalInput
  ): Promise<RespondApprovalResponse> {
    if (!this.started) return Promise.reject(new Error("PsionicDaemonServer is not running."))
    return runBoundary(
      this.started.handle.host
        .settleApproval(sessionId, approvalId, {
          decision: input.decision,
          source: input.source
        })
        .pipe(
          Effect.match({
            onSuccess: (okRes): RespondApprovalResponse => ({
              ok: true,
              sessionId: okRes.sessionID,
              approvalId: okRes.approvalID,
              decision: okRes.decision
            }),
            onFailure: (err): RespondApprovalResponse => ({
              ok: false,
              sessionId,
              approvalId,
              alreadyResolved: err._tag === "ApprovalAlreadySettledError"
            })
          })
        )
    )
  }

  getSessionLogs(
    sessionId: string,
    options: { readonly sinceSeq?: number | undefined; readonly limit?: number | undefined } = {}
  ): Promise<DaemonLogsResponse> {
    if (!this.started) return Promise.reject(new Error("PsionicDaemonServer is not running."))
    const host = this.started.handle.host
    return runBoundary(
      Effect.scoped(
        Effect.gen(function* () {
          const summary = yield* host.getSession(sessionId)
          const stream = yield* host.followSessionLog(sessionId, {
            after: options.sinceSeq ?? 0,
            follow: false,
            limit: options.limit
          })
          const collected = yield* Stream.runCollect(stream)
          return {
            sessionId,
            latestSeq: summary.latestSeq,
            oldestBufferedSeq: summary.oldestBufferedSeq,
            events: Array.from(collected, toDaemonSessionEvent)
          }
        })
      )
    )
  }

  removeSession(sessionId: string): Promise<RemoveSessionResponse> {
    if (!this.started) return Promise.reject(new Error("PsionicDaemonServer is not running."))
    return runBoundary(
      this.started.handle.host
        .removeSession(sessionId)
        .pipe(Effect.map((res) => ({ removed: true as const, sessionId: res.sessionID })))
    )
  }
}
