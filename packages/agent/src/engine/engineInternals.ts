import path from "node:path"
import type { AcpMcpServer } from "@openagentsinc/effect-acp"
import type { Session } from "@opencode/schema"
import { Effect, Layer, ManagedRuntime, type Scope } from "effect"
import type { PsionicRuntimeBackend } from "./psionic-backend/index.ts"
import { DynamicToolRegistry } from "../dynamicTools.ts"
import { LspWorkspaceManager } from "../lspNamespace.ts"
import { AGENT_Q_MODEL_OPTION_ID } from "../agentQProviderPlugin.ts"
import { DEFAULT_NEON_MODEL_ID } from "../neonProviderPlugin.ts"
import {
  createEmptyHarnessDiagnostics,
  resolveOaWorkerHarnessConfig,
  type OaHarnessDiagnostics
} from "../oaHarnessCore.ts"
import type { ActiveProviderAndContext } from "../oaWorkerHarnessPlugin.ts"
import type { ProviderTurnTelemetry } from "../providers/openAiCompatiblePlugin.ts"
import type { QSplitSessionBinding } from "@openagentsinc/shared/agent-q-routing.ts"
import type { SessionContainerBinding } from "../sandbox/containerToolRouter.ts"
import type { RemoteHostExecutionWorldBinding } from "../sandbox/remoteHostToolRouter.ts"
import { OlmicroShadowSidecarCoordinator } from "../sidecars/olmicroLayer2Sidecars.ts"
import type {
  QExternalCodingDelegateTarget,
  QSovereignDelegateOrchestrator
} from "../q/delegates/sovereignDelegates.ts"
import type { GitHubToolsAuthConfig } from "../tools/githubTools.ts"
import type {
  TrackedBackgroundJobState,
  TrackedShellMeta,
  TrackedSubagentState,
  TrackedToolCall
} from "./engineHelpers.ts"
import type {
  EngineTurnStats,
  EngineUsageSnapshot,
  ExternalSubagentAdapter,
  InferencePrewarmResult,
  OpenAgentsEngineEvent,
  OpenAgentsEngineOptions
} from "./engineTypes.ts"
import { canonicalDir, defaultConfigBaseDir } from "./sessionContextParsers.ts"

export interface EngineRuntimeRunner {
  readonly managedRuntime: ManagedRuntime.ManagedRuntime<never, never>
  readonly runPromise: <A, E>(effect: Effect.Effect<A, E, never>) => Promise<A>
  readonly runSync: <A, E>(effect: Effect.Effect<A, E, never>) => A
  readonly runFork: <A, E>(effect: Effect.Effect<A, E, never>) => void
  readonly dispose: () => Promise<void>
}

export const createEngineRuntimeRunner = (): EngineRuntimeRunner => {
  const managedRuntime = ManagedRuntime.make(Layer.empty)
  let fallbackRuntime: ManagedRuntime.ManagedRuntime<never, never> | null = null
  let disposed = false
  const activeRuntime = (): ManagedRuntime.ManagedRuntime<never, never> => {
    if (!disposed) return managedRuntime
    if (!fallbackRuntime) fallbackRuntime = ManagedRuntime.make(Layer.empty)
    return fallbackRuntime
  }
  return {
    managedRuntime,
    runPromise: <A, E>(effect: Effect.Effect<A, E, never>): Promise<A> =>
      activeRuntime().runPromise(effect),
    runSync: <A, E>(effect: Effect.Effect<A, E, never>): A =>
      activeRuntime().runSync(effect),
    runFork: <A, E>(effect: Effect.Effect<A, E, never>): void => {
      if (disposed) return
      void managedRuntime.runPromise(effect).catch(() => undefined)
    },
    dispose: async (): Promise<void> => {
      if (disposed) return
      disposed = true
      await managedRuntime.dispose().catch(() => undefined)
    }
  }
}

export interface TurnPerfState {
  startPerfMs: number
  firstDeltaPerfMs: number | null
  lastDeltaPerfMs: number | null
  deltaChunks: number
  llmCalls: number
  firstTtftMs: number
  sumDecodeMs: number
  sumOutputTokens: number
  sumReasoningTokens: number
  promptTokens: number
  cachedTokens: number
  dsparkActive: boolean
  avgAccept?: number | undefined
  draftK?: number | undefined
  xmlSkippedTokens?: number | undefined
  visionTokens?: number | undefined
  sumRequestRawBytes: number
  sumRequestWireBytes: number
  sumCompressMs: number
  model: string
  usageOutputTokens: number
  usageReasoningTokens: number
  usagePromptTokens: number
  usageCachedTokens: number
}

export interface OpenAgentsEngineCallbacks {
  start(): Promise<PsionicRuntimeBackend>
  setAuthHeader(header: string | null): void
  emit(event: OpenAgentsEngineEvent): void
  resolveActiveProviderAndContext(sessionID?: string): ActiveProviderAndContext
  resolveConversationForSession(sessionID: string): string
  getTrackedTools(sessionID: string): Map<string, TrackedToolCall>
  beginActiveTurn(sessionId: string, autonomous?: boolean): void
  recordHttpTurnTelemetry(telemetry: ProviderTurnTelemetry): void
  recordTurnDeltaTiming(sessionId: string): void
  finalizeTurnStats(sessionId: string): EngineTurnStats | undefined
  markTurnInactive(sessionId: string): void
  resolveTurnDone(sessionId: string): void
  finishActiveTurn(sessionId?: string): void
}

export interface OpenAgentsEngineContext extends OpenAgentsEngineCallbacks {
  readonly runtime: EngineRuntimeRunner
  readonly runPromise: EngineRuntimeRunner["runPromise"]
  readonly runSync: EngineRuntimeRunner["runSync"]
  readonly runFork: EngineRuntimeRunner["runFork"]

  readonly options: OpenAgentsEngineOptions
  apiOrigin: string
  readonly databasePath: string
  readonly configDir: string
  readonly effectiveSessionsDir: string | undefined
  readonly effectiveProjectsDir: string | undefined
  readonly effectiveSearchDbPath: string | undefined
  readonly requireAuth: boolean

  cwd: string
  selectedModel: string
  lastRequestedModel: string
  authHeader: string | null
  billingTeamId: string | null
  pinnedContext: string
  timezoneOverride: string

  hostScope: Scope.Closeable | null
  opencode: PsionicRuntimeBackend | null
  bootPromise: Promise<PsionicRuntimeBackend> | null
  closed: boolean

  activeConversationId: string
  activeSessionId: Session.ID | null
  nextTicket: number

  readonly managedSessions: Set<string>
  readonly activeSessions: Set<string>
  readonly autonomousSessions: Set<string>
  readonly acknowledgedSessions: Set<string>
  readonly activeTurnDoneBySession: Map<
    string,
    { readonly promise: Promise<void>; readonly resolve: () => void }
  >
  readonly convToSession: Map<string, Session.ID>
  readonly sessionToConv: Map<string, string>
  readonly sessionCwd: Map<string, string>
  readonly sessionModel: Map<string, string>
  readonly seededRecallConversations: Set<string>
  readonly trackedToolsBySession: Map<string, Map<string, TrackedToolCall>>
  readonly subagents: Map<string, TrackedSubagentState>
  readonly subagentTrackedTools: Map<string, Map<string, TrackedToolCall>>
  readonly externalSubagentAdapters: Array<ExternalSubagentAdapter>
  readonly pendingExternalContextNotesByConv: Map<string, Array<string>>
  readonly backgroundJobs: Map<string, TrackedBackgroundJobState>
  readonly shellInfoById: Map<string, TrackedShellMeta>
  readonly recentTools: Array<{
    readonly name: string
    readonly command: string
    readonly ok: boolean
    readonly atMs: number
  }>
  readonly harnessDiagnostics: OaHarnessDiagnostics
  readonly dynamicToolRegistry: DynamicToolRegistry
  readonly lspWorkspaceManager: LspWorkspaceManager
  readonly sidecarCoordinator: OlmicroShadowSidecarCoordinator
  readonly ownsSidecarCoordinator: boolean
  sovereignDelegateOrchestrator: QSovereignDelegateOrchestrator | null
  enabledExternalDelegatesGetter:
    | ((sessionID?: string) => ReadonlyArray<QExternalCodingDelegateTarget>)
    | null
  gitHubAuth: GitHubToolsAuthConfig | null
  gitHubAuthGetter: ((sessionID?: string) => GitHubToolsAuthConfig | null) | null
  readonly gitHubFetchImpl: typeof fetch | undefined
  readonly manualCompactionSessions: Set<string>
  readonly manualCompactionWaiters: Map<string, () => void>
  readonly samplingRepeatBumpLevelBySession: Map<string, 1 | 2>
  readonly activeStreamPhaseBySession: Map<
    string,
    "no_output" | "thinking" | "tool_call" | "streaming"
  >
  readonly activeStreamCancellerBySession: Map<string, () => void>
  readonly preemptedSteerSessions: Set<string>
  readonly authLostSessions: Set<string>
  readonly latestStepReasoningTokensBySession: Map<string, number>
  readonly pendingApprovalSessions: Set<string>
  readonly containerByConv: Map<string, SessionContainerBinding>
  readonly remoteExecutionByConv: Map<string, RemoteHostExecutionWorldBinding>
  readonly splitBindingByConv: Map<string, QSplitSessionBinding>
  clearAgentQWorkspaceContext: ((sessionId: string) => void) | null
  localQwenPrewarmBuilder:
    | ((input: {
        readonly providerID: string
        readonly modelID?: string | undefined
        readonly cwd?: string | undefined
        readonly contextTokens?: number | undefined
      }) => Promise<{
        readonly systemPrompt: string
        readonly tools: ReadonlyArray<import("../harness/prefixStability.ts").CanonicalOpenAiFunctionTool>
      }>)
    | null
  readonly suppressEndedSessions: Set<string>
  readonly heldEndedBySession: Map<
    string,
    Extract<OpenAgentsEngineEvent, { readonly kind: "ended" }>
  >
  readonly eventListeners: Set<(event: OpenAgentsEngineEvent) => void>
  localTelemetry: ProviderTurnTelemetry | null
  readonly lastPrewarmAtByEndpoint: Map<string, number>
  readonly inFlightPrewarmByEndpoint: Map<string, Promise<InferencePrewarmResult>>
  readonly turnPerfBySession: Map<string, TurnPerfState>
  usage: EngineUsageSnapshot
  managedMcpDeclarations: ReadonlyArray<AcpMcpServer>
  readonly syncedManagedMcpNames: Set<string>
}

export const createOpenAgentsEngineContext = (
  options: OpenAgentsEngineOptions,
  callbacks: OpenAgentsEngineCallbacks
): OpenAgentsEngineContext => {
  const baseCfg = defaultConfigBaseDir()
  const defaultConfigDir = path.join(baseCfg, "opencode")
  const cwd = options.cwd.trim().length > 0 ? canonicalDir(options.cwd) : process.cwd()
  const apiOrigin = (options.apiOrigin?.trim() || "https://openagents.com").replace(/\/+$/, "")
  const databasePath = options.databasePath ?? path.join(baseCfg, "opencode.db")
  const configDir =
    typeof options.configDir === "string" && options.configDir.trim().length > 0
      ? options.configDir.trim()
      : defaultConfigDir
  const isCustomConfigDir = path.resolve(configDir) !== path.resolve(defaultConfigDir)
  const effectiveSessionsDir =
    options.sessionsDir ?? (isCustomConfigDir ? path.join(configDir, "sessions") : undefined)
  const effectiveProjectsDir =
    options.projectsDir ?? (isCustomConfigDir ? path.join(configDir, "projects") : undefined)
  const effectiveSearchDbPath =
    options.searchDbPath ??
    (isCustomConfigDir
      ? path.join(configDir, "agent", "conversation-search.sqlite")
      : undefined)
  const requireAuth = options.requireAuth !== false
  const authHeader = options.initialAuthHeader?.trim() || null
  const ownsSidecarCoordinator = options.sidecarCoordinator === undefined
  const sidecarCoordinator =
    options.sidecarCoordinator ??
    new OlmicroShadowSidecarCoordinator({
      initialMode: resolveOaWorkerHarnessConfig(options.harness).olmicroSidecarMode,
      databasePath
    })
  const runtime = createEngineRuntimeRunner()

  return {
    ...callbacks,
    runtime,
    runPromise: runtime.runPromise,
    runSync: runtime.runSync,
    runFork: runtime.runFork,
    options,
    apiOrigin,
    databasePath,
    configDir,
    effectiveSessionsDir,
    effectiveProjectsDir,
    effectiveSearchDbPath,
    requireAuth,
    cwd,
    selectedModel: options.enforceAgentQOnly === true ? AGENT_Q_MODEL_OPTION_ID : DEFAULT_NEON_MODEL_ID,
    lastRequestedModel: options.enforceAgentQOnly === true ? AGENT_Q_MODEL_OPTION_ID : DEFAULT_NEON_MODEL_ID,
    authHeader,
    billingTeamId: null,
    pinnedContext: "",
    timezoneOverride: "",
    hostScope: null,
    opencode: null,
    bootPromise: null,
    closed: false,
    activeConversationId: "",
    activeSessionId: null,
    nextTicket: 1,
    managedSessions: new Set<string>(),
    activeSessions: new Set<string>(),
    autonomousSessions: new Set<string>(),
    acknowledgedSessions: new Set<string>(),
    activeTurnDoneBySession: new Map(),
    convToSession: new Map<string, Session.ID>(),
    sessionToConv: new Map<string, string>(),
    sessionCwd: new Map<string, string>(),
    sessionModel: new Map<string, string>(),
    seededRecallConversations: new Set<string>(),
    trackedToolsBySession: new Map<string, Map<string, TrackedToolCall>>(),
    subagents: new Map<string, TrackedSubagentState>(),
    subagentTrackedTools: new Map<string, Map<string, TrackedToolCall>>(),
    externalSubagentAdapters: [],
    pendingExternalContextNotesByConv: new Map<string, Array<string>>(),
    backgroundJobs: new Map<string, TrackedBackgroundJobState>(),
    shellInfoById: new Map<string, TrackedShellMeta>(),
    recentTools: [],
    harnessDiagnostics: createEmptyHarnessDiagnostics(),
    dynamicToolRegistry: new DynamicToolRegistry(),
    lspWorkspaceManager: new LspWorkspaceManager(),
    sidecarCoordinator,
    ownsSidecarCoordinator,
    sovereignDelegateOrchestrator: options.sovereignDelegateOrchestrator ?? null,
    enabledExternalDelegatesGetter: options.getEnabledExternalDelegates ?? null,
    gitHubAuth:
      options.github?.token && options.github.token.trim().length > 0
        ? {
            token: options.github.token.trim(),
            ...(options.github.login ? { login: options.github.login } : {}),
            ...(options.github.apiBaseUrl ? { apiBaseUrl: options.github.apiBaseUrl } : {})
          }
        : null,
    gitHubAuthGetter: options.github?.getAuth ?? null,
    gitHubFetchImpl: options.github?.fetchImpl,
    manualCompactionSessions: new Set<string>(),
    manualCompactionWaiters: new Map<string, () => void>(),
    samplingRepeatBumpLevelBySession: new Map<string, 1 | 2>(),
    activeStreamPhaseBySession: new Map(),
    activeStreamCancellerBySession: new Map<string, () => void>(),
    preemptedSteerSessions: new Set<string>(),
    authLostSessions: new Set<string>(),
    latestStepReasoningTokensBySession: new Map<string, number>(),
    pendingApprovalSessions: new Set<string>(),
    containerByConv: new Map<string, SessionContainerBinding>(),
    remoteExecutionByConv: new Map<string, RemoteHostExecutionWorldBinding>(),
    splitBindingByConv: new Map<string, QSplitSessionBinding>(),
    clearAgentQWorkspaceContext: null,
    localQwenPrewarmBuilder: null,
    suppressEndedSessions: new Set<string>(),
    heldEndedBySession: new Map(),
    eventListeners: new Set<(event: OpenAgentsEngineEvent) => void>(),
    localTelemetry: null,
    lastPrewarmAtByEndpoint: new Map<string, number>(),
    inFlightPrewarmByEndpoint: new Map<string, Promise<InferencePrewarmResult>>(),
    turnPerfBySession: new Map<string, TurnPerfState>(),
    usage: {
      sessionId: "",
      model: DEFAULT_NEON_MODEL_ID,
      inputTokens: 0,
      outputTokens: 0,
      reasoningTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      costUsd: 0
    },
    managedMcpDeclarations: [],
    syncedManagedMcpNames: new Set<string>()
  }
}
