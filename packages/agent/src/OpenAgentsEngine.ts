import fs from "node:fs"
import {
  AbsolutePath,
  Location,
  type OpenCode
} from "@opencode/sdk/effect"
import {
  Agent,
  Session
} from "@opencode/schema"
import {
  Duration,
  Effect
} from "effect"
import { AgentEngineBootError, AgentTurnError, toAgentTurnError } from "./engine/agentRuntimeErrors.ts"
import {
  type DynamicNamespaceRegistration,
  type DynamicToolRegistry
} from "./dynamicTools.ts"
import {
  AGENT_Q_CONTEXT_TOKENS,
  AGENT_Q_MODEL_OPTION_ID,
  AGENT_Q_PROVIDER_ID
} from "./agentQProviderPlugin.ts"
import {
  loadPersistedSymbolicLedger,
  resolveSessionSymbolicLedgerPath
} from "./q/liveSymbolicHarness.ts"
import {
  applyInteractionResolutionToPersistedSession,
  type ApplyAgentQInteractionResolutionResult
} from "./q/symbolicInteractions.ts"
import {
  renderEpochCompiledLedgerPrompt,
  type QSymbolicStateLedger
} from "./q/symbolicLedger.ts"
import { QFastPathRouter, type FastPathRuntimeLookupContext } from "./q/fastpath/index.ts"
import { attemptEngineFastPathTurn, buildEngineFastPathLookupContext } from "./q/fastpath/engineTurnHelper.ts"
import { resolveOpenAgentsSessionsRoot } from "./sessionArtifacts.ts"
import type { QSplitSessionBinding } from "@openagentsinc/shared/agent-q-routing.ts"
import type { SessionContainerBinding } from "./sandbox/containerToolRouter.ts"
import {
  buildExecutionHostChangedContextDelta,
  type RemoteHostExecutionWorldBinding
} from "./sandbox/remoteHostToolRouter.ts"
import type { RemoteStepZeroProbeResult } from "./q/remoteExecutionWorld.ts"
import {
  PSIONIC_PROVIDER_ID,
  type PsionicTurnTelemetry
} from "./psionicProviderPlugin.ts"
import {
  SUBQ_CONTEXT_TOKENS,
  SUBQ_PROVIDER_ID
} from "./subqProviderPlugin.ts"
import {
  DEFAULT_FIREWORKS_CONTEXT_TOKENS,
  FIREWORKS_PROVIDER_ID
} from "./fireworksProviderPlugin.ts"
import {
  DEFAULT_NEON_CONTEXT_TOKENS,
  type OaHarnessDiagnostics
} from "./oaHarnessCore.ts"
import {
  type OlmicroShadowSidecarCoordinator,
  type ShadowSidecarObservation
} from "./sidecars/olmicroLayer2Sidecars.ts"
import {
  ConversationSearchIndex,
  resolveOpenAgentsSearchDbPath,
  type IndexConversationInput
} from "./conversationSearch.ts"
import type {
  QExternalCodingDelegateTarget,
  QSovereignDelegateOrchestrator
} from "./q/delegates/sovereignDelegates.ts"
import type { GitHubToolsAuthConfig } from "./tools/githubTools.ts"
import { type ActiveProviderAndContext } from "./oaWorkerHarnessPlugin.ts"
import { type TrackedToolCall } from "./engine/engineHelpers.ts"
import { resolveAgentQTurnRouteOrFailEffect } from "./engine/agentQTurnFallback.ts"
import type { EngineBackgroundJobDetail, EngineBackgroundJobSnapshot, EngineDiagnosticsSnapshot, EngineImageAttachment, EngineRecallPair, EngineSubagentDetail, EngineTurnStats, ExternalSubagentAdapter, ExternalSubagentEvent, InferencePrewarmResult, OpenAgentsEngineEvent, OpenAgentsEngineOptions } from "./engine/engineTypes.ts"
import {
  normalizeBase64ForAttachment,
  parseModelRef,
  resolvePsionicActiveContextTokens
} from "./engine/openCodeLayer.ts"
import { canonicalDir } from "./engine/sessionContextParsers.ts"
import {
  bootEffect as bootEffectFn,
  buildLocalQwen4PrewarmPayload as buildLocalQwen4PrewarmPayloadFn,
  prewarmInferenceConnection as prewarmInferenceConnectionFn,
  type LocalQwen4PrewarmPayload
} from "./engine/bootAndPrewarm.ts"
import {
  close as closeFn,
  closeEffect as closeEffectFn,
  getActiveLspProcessCount as getActiveLspProcessCountFn,
  getActiveLspServiceCount as getActiveLspServiceCountFn,
  getJobDetail as getJobDetailFn,
  hydrateJobsForConversation as hydrateJobsForConversationFn,
  listJobs as listJobsFn,
  stopJob as stopJobFn
} from "./engine/backgroundJobTracker.ts"
import {
  createOpenAgentsEngineContext,
  type OpenAgentsEngineContext
} from "./engine/engineInternals.ts"
import {
  askSideQuestion as askSideQuestionFn,
  cancelQuestion as cancelQuestionFn,
  compactSession as compactSessionFn,
  exportSessionMarkdown as exportSessionMarkdownFn,
  forkSession as forkSessionFn,
  getConfigFilePath as getConfigFilePathFn,
  getSessionContext as getSessionContextFn,
  listMcpServers as listMcpServersFn,
  listSavedPermissions as listSavedPermissionsFn,
  removeSavedPermission as removeSavedPermissionFn,
  replyPermission as replyPermissionFn,
  replyQuestion as replyQuestionFn,
  revertLastTurn as revertLastTurnFn,
  syncManagedMcpServers as syncManagedMcpServersFn,
  toggleMcpServer as toggleMcpServerFn,
  type SyncManagedMcpResult,
  waitForIdle as waitForIdleFn,
  waitForIdleEffect as waitForIdleEffectFn,
  waitForIdleTree as waitForIdleTreeFn
} from "./engine/sessionOperations.ts"
import {
  findExternalSubagentAdapter as findExternalSubagentAdapterFn,
  getSubagentDetail as getSubagentDetailFn,
  hydrateSubagentsForConversation as hydrateSubagentsForConversationFn,
  listSubagents as listSubagentsFn,
  queueConversationContextNote as queueConversationContextNoteFn,
  registerExternalSubagentAdapter as registerExternalSubagentAdapterFn,
  sendSubagentMessage as sendSubagentMessageFn,
  stopSubagent as stopSubagentFn
} from "./engine/subagentQueries.ts"

export * from "./engine/engineTypes.ts"
export * from "./engine/sessionContextParsers.ts"
export * from "./engine/openCodeLayer.ts"

export class OpenAgentsEngine {
  private readonly ctx: OpenAgentsEngineContext
  readonly fastPath: QFastPathRouter
  private fastPathLookupContextProvider:
    | ((opts: { readonly conversationId?: string | undefined; readonly cwd: string; readonly modelId: string }) => Partial<FastPathRuntimeLookupContext>)
    | null
  private onFastPathPrewarmSnapshotA:
    | ((opts: { readonly conversationId?: string | undefined; readonly cwd: string }) => Promise<void> | void)
    | null
  private readonly fastPathTurnCountByConv = new Map<string, number>()

  /** Effect-native start using `@opencode/sdk/effect` `OpenCode.create` inside an owned `Scope`. */
  readonly startEffect: Effect.Effect<OpenCode.Interface, AgentEngineBootError>

  constructor(options: OpenAgentsEngineOptions) {
    this.fastPath =
      options.fastPath instanceof QFastPathRouter
        ? options.fastPath
        : new QFastPathRouter(
            options.fastPath === false
              ? { enabled: false, telemetryFilePath: null }
              : {
                  telemetryFilePath:
                    options.databasePath === ":memory:" ? null : undefined,
                  ...(options.fastPath ?? {})
                }
          )
    this.fastPathLookupContextProvider = options.fastPathLookupContextProvider ?? null
    this.onFastPathPrewarmSnapshotA = options.onFastPathPrewarmSnapshotA ?? null
    this.ctx = createOpenAgentsEngineContext(options, {
      start: () => this.start(),
      setAuthHeader: (header) => this.setAuthHeader(header),
      emit: (event) => this.emit(event),
      resolveActiveProviderAndContext: (sessionID) =>
        this.resolveActiveProviderAndContext(sessionID),
      resolveConversationForSession: (sessionID) =>
        this.resolveConversationForSession(sessionID),
      getTrackedTools: (sessionID) => this.getTrackedTools(sessionID),
      beginActiveTurn: (sessionId, autonomous) => this.beginActiveTurn(sessionId, autonomous),
      recordHttpTurnTelemetry: (telemetry) => this.recordHttpTurnTelemetry(telemetry),
      recordTurnDeltaTiming: (sessionId) => this.recordTurnDeltaTiming(sessionId),
      finalizeTurnStats: (sessionId) => this.finalizeTurnStats(sessionId),
      markTurnInactive: (sessionId) => this.markTurnInactive(sessionId),
      resolveTurnDone: (sessionId) => this.resolveTurnDone(sessionId),
      finishActiveTurn: (sessionId) => this.finishActiveTurn(sessionId)
    })

    this.startEffect = Effect.tryPromise({
      try: () => this.start(),
      catch: (cause) =>
        cause instanceof AgentEngineBootError
          ? cause
          : new AgentEngineBootError({
              message: cause instanceof Error ? cause.message : String(cause),
              cause
            })
    })

    if (options.externalSubagentAdapters) {
      for (const adapter of options.externalSubagentAdapters) {
        this.registerExternalSubagentAdapter(adapter)
      }
    }
  }

  registerExternalSubagentAdapter(adapter: ExternalSubagentAdapter): () => void {
    return registerExternalSubagentAdapterFn(this.ctx, adapter)
  }

  setSovereignDelegateOrchestrator(orchestrator: QSovereignDelegateOrchestrator | null): void {
    this.ctx.sovereignDelegateOrchestrator = orchestrator
  }

  getSovereignDelegateOrchestrator(): QSovereignDelegateOrchestrator | null {
    return this.ctx.sovereignDelegateOrchestrator
  }

  setEnabledExternalDelegatesGetter(
    getter: ((sessionID?: string) => ReadonlyArray<QExternalCodingDelegateTarget>) | null
  ): void {
    this.ctx.enabledExternalDelegatesGetter = getter
  }

  setGitHubToken(token: string | null, meta?: { readonly login?: string | undefined; readonly apiBaseUrl?: string | undefined }): void {
    const clean = token?.trim() ?? ""
    const apiBaseUrl = meta?.apiBaseUrl?.trim() || this.ctx.options.github?.apiBaseUrl?.trim()
    const login = meta?.login?.trim()
    this.ctx.gitHubAuth = clean.length === 0 ? null : { token: clean, ...(login ? { login } : {}), ...(apiBaseUrl ? { apiBaseUrl } : {}) }
  }
  setGitHubAuthGetter(getter: ((sessionID?: string) => GitHubToolsAuthConfig | null) | null): void { this.ctx.gitHubAuthGetter = getter }
  getGitHubAuth(sessionID?: string): GitHubToolsAuthConfig | null { return this.ctx.gitHubAuthGetter ? this.ctx.gitHubAuthGetter(sessionID) : this.ctx.gitHubAuth }
  hasGitHubToken(sessionID?: string): boolean { return Boolean(this.getGitHubAuth(sessionID)?.token.trim()) }
  setApiOrigin(origin: string): void { const clean = origin.trim().replace(/\/+$/, ""); if (clean) this.ctx.apiOrigin = clean }

  getFastPathRouter(): QFastPathRouter { return this.fastPath }
  setFastPathLookupContextProvider(
    provider: ((opts: { readonly conversationId?: string | undefined; readonly cwd: string; readonly modelId: string }) => Partial<FastPathRuntimeLookupContext>) | null
  ): void { this.fastPathLookupContextProvider = provider }
  setFastPathPrewarmHandler(
    handler: ((opts: { readonly conversationId?: string | undefined; readonly cwd: string }) => Promise<void> | void) | null
  ): void { this.onFastPathPrewarmSnapshotA = handler }
  buildFastPathLookupContext(opts?: {
    readonly conversationId?: string | undefined
    readonly cwd?: string | undefined
    readonly modelId?: string | undefined
  }): FastPathRuntimeLookupContext {
    const convId = opts?.conversationId?.trim() || this.ctx.activeConversationId || ""
    const ledgerSnap = convId ? this.getAgentQSymbolicLedger(convId) : { ledger: null }
    return buildEngineFastPathLookupContext({
      convId,
      cwd: opts?.cwd?.trim() || this.ctx.cwd,
      modelId: opts?.modelId?.trim() || this.ctx.selectedModel,
      ledger: ledgerSnap.ledger,
      provider: this.fastPathLookupContextProvider
    })
  }

  /** @internal */
  findExternalSubagentAdapter(subagentId: string): ExternalSubagentAdapter | null {
    return findExternalSubagentAdapterFn(this.ctx, subagentId)
  }

  emitExternalSubagentEvent(event: ExternalSubagentEvent): void {
    this.emit(event)
  }

  emitEngineEvent(event: OpenAgentsEngineEvent): void {
    this.emit(event)
  }

  nextExternalTicket(): number {
    return this.ctx.nextTicket++
  }

  getActiveConversationId(): string {
    return this.ctx.activeConversationId
  }

  getActiveSessionId(): string | null {
    return this.ctx.activeSessionId
  }

  /**
   * Subscribes an additional observer to live `OpenAgentsEngineEvent` emissions
   * (used by programmatic control servers, SSE stream taps, and evaluation harnesses
   * without displacing the primary Desktop `onEvent` callback).
   */
  addEventListener(listener: (event: OpenAgentsEngineEvent) => void): () => void {
    this.ctx.eventListeners.add(listener)
    return () => {
      this.ctx.eventListeners.delete(listener)
    }
  }

  /**
   * Resolves the OpenCode `Session.ID` associated with a `conversationId` or raw `sessionId`.
   */
  resolveSessionIdForConversation(conversationOrSessionId?: string): string | null {
    const clean = conversationOrSessionId?.trim() ?? ""
    if (clean.length === 0) {
      return this.ctx.activeSessionId ? String(this.ctx.activeSessionId) : null
    }
    const mapped = this.ctx.convToSession.get(clean)
    if (mapped) return String(mapped)
    if (this.ctx.managedSessions.has(clean) || this.ctx.sessionToConv.has(clean)) {
      return clean
    }
    return null
  }

  /**
   * Reads the persisted `QSymbolicStateLedger` and compiled `<epoch_ledger>` XML
   * for an Agent Q conversation or OpenCode session ID.
   */
  getAgentQSymbolicLedger(conversationOrSessionId?: string): {
    readonly sessionId: string | null
    readonly conversationId: string | null
    readonly ledgerPath: string | null
    readonly ledger: QSymbolicStateLedger | null
    readonly epochLedgerXml: string | null
  } {
    const sessionId = this.resolveSessionIdForConversation(conversationOrSessionId)
    if (!sessionId) {
      return {
        sessionId: null,
        conversationId: conversationOrSessionId?.trim() || null,
        ledgerPath: null,
        ledger: null,
        epochLedgerXml: null
      }
    }
    const sessionsRoot = resolveOpenAgentsSessionsRoot(this.ctx.effectiveSessionsDir)
    const ledgerPath = resolveSessionSymbolicLedgerPath(sessionsRoot, sessionId)
    const ledger = loadPersistedSymbolicLedger(ledgerPath)
    const conversationId =
      this.ctx.sessionToConv.get(sessionId) ??
      (conversationOrSessionId?.trim() || this.ctx.activeConversationId || null)
    return {
      sessionId,
      conversationId,
      ledgerPath,
      ledger,
      epochLedgerXml: ledger ? renderEpochCompiledLedgerPrompt(ledger) : null
    }
  }

  /**
   * Resolves an OpenAgents Protocol `Interaction` (`ixn_`) into the session's
   * persisted `QSymbolicStateLedger` (`compactionImmuneConstraints` + hypothesis pruning)
   * and queues a context note for the next turn boundary.
   */
  resolveAgentQSymbolicInteraction(input: {
    readonly conversationOrSessionId?: string | undefined
    readonly interaction: {
      readonly interactionId: string
      readonly title: string
      readonly prompt: string
      readonly choices: ReadonlyArray<{
        readonly id: string
        readonly label: string
        readonly description?: string | undefined
        readonly recommended?: boolean | undefined
        readonly requireReason?: boolean | undefined
      }>
    }
    readonly resolution: {
      readonly channel: "in_app" | "email" | "slack" | "sms" | "mcp_push"
      readonly respondentLabel: string
      readonly choiceId?: string | undefined
      readonly choiceLabel?: string | undefined
      readonly freeformText?: string | undefined
    }
  }): ApplyAgentQInteractionResolutionResult & {
    readonly sessionId: string
    readonly conversationId: string
  } {
    const convKey =
      input.conversationOrSessionId?.trim() || this.ctx.activeConversationId || "__default__"
    const resolvedSessionId = this.resolveSessionIdForConversation(convKey) ?? convKey
    const sessionsRoot = resolveOpenAgentsSessionsRoot(this.ctx.effectiveSessionsDir)
    const applied = applyInteractionResolutionToPersistedSession({
      sessionsRoot,
      sessionId: resolvedSessionId,
      interaction: input.interaction,
      resolution: input.resolution
    })
    this.queueConversationContextNote(convKey, applied.resumePrompt)
    return {
      ...applied,
      sessionId: resolvedSessionId,
      conversationId: convKey
    }
  }

  queueConversationContextNote(conversationId: string, note: string): void {
    queueConversationContextNoteFn(this.ctx, conversationId, note)
  }

  bindConversationContainer(conversationId: string, binding: SessionContainerBinding): void {
    const key = conversationId.trim() || "__default__"
    this.ctx.containerByConv.set(key, binding)
    const sid = this.ctx.convToSession.get(key)
    if (sid) {
      this.ctx.sessionCwd.set(sid, binding.hostMirrorDir)
    }
  }

  unbindConversationContainer(conversationId: string): void {
    const key = conversationId.trim() || "__default__"
    this.ctx.containerByConv.delete(key)
  }

  getConversationContainer(conversationId?: string): SessionContainerBinding | null {
    const key = conversationId?.trim() || this.ctx.activeConversationId || "__default__"
    return this.ctx.containerByConv.get(key) ?? null
  }

  setConversationSplitBinding(conversationId: string, binding: QSplitSessionBinding): void {
    const key = conversationId.trim() || "__default__"
    this.ctx.splitBindingByConv.set(key, binding)
  }

  getConversationSplitBinding(conversationId?: string): QSplitSessionBinding | null {
    const key = conversationId?.trim() || this.ctx.activeConversationId || "__default__"
    return this.ctx.splitBindingByConv.get(key) ?? null
  }

  clearConversationWorkspaceContext(conversationId?: string): void {
    const key = conversationId?.trim() || this.ctx.activeConversationId || "__default__"
    const sid = this.resolveSessionIdForConversation(key) ?? key
    this.ctx.clearAgentQWorkspaceContext?.(sid)
  }

  /**
   * Binds (or unbinds back to local when `binding === null`) a connected remote execution host
   * (`world.remote-host`) for a conversation. On mid-conversation host/cwd switch, clears stale
   * workspace-context snippets, runs `StepZeroProbe` on the new host, and queues an immutable-prefix-safe
   * `<context_delta kind="execution_host_changed">` cue for the next turn (#14392 Wave S3).
   */
  async bindConversationRemoteExecution(
    conversationId: string,
    binding: RemoteHostExecutionWorldBinding | null,
    opts?: { readonly probeOnSwitch?: boolean | undefined; readonly emitContextDelta?: boolean | undefined }
  ): Promise<RemoteStepZeroProbeResult | null> {
    const key = conversationId.trim() || this.ctx.activeConversationId || "__default__"
    const prev = this.ctx.remoteExecutionByConv.get(key) ?? null
    const fromHostId = prev?.hostId ?? "local"
    const fromHostLabel = prev?.hostLabel ?? "This Computer"
    const fromCwd = prev?.cwd ?? this.ctx.cwd

    const toHostId = binding?.hostId ?? "local"
    const toHostLabel = binding?.hostLabel ?? "This Computer"
    const toCwd = binding?.cwd ?? this.ctx.cwd

    if (binding) {
      this.ctx.remoteExecutionByConv.set(key, binding)
    } else {
      this.ctx.remoteExecutionByConv.delete(key)
    }

    const changed = fromHostId !== toHostId || fromCwd !== toCwd
    let probe: RemoteStepZeroProbeResult | null = null
    if (changed) {
      const sid = this.resolveSessionIdForConversation(key)
      if (sid) {
        this.ctx.clearAgentQWorkspaceContext?.(sid)
      }
      if (binding && opts?.probeOnSwitch !== false) {
        probe = await binding.bundle.client.stepZeroProbe(binding.cwd).catch(() => null)
      }
      if (opts?.emitContextDelta !== false) {
        this.queueConversationContextNote(
          key,
          buildExecutionHostChangedContextDelta({
            fromHostLabel,
            toHostLabel,
            toHostId,
            cwd: toCwd,
            probe
          })
        )
      }
    }
    return probe
  }

  getConversationRemoteExecution(conversationId?: string): RemoteHostExecutionWorldBinding | null {
    const key = conversationId?.trim() || this.ctx.activeConversationId || "__default__"
    return this.ctx.remoteExecutionByConv.get(key) ?? this.ctx.remoteExecutionByConv.get("__default__") ?? null
  }

  consumeHeldEndedEvent(
    conversationOrSessionId?: string
  ): Extract<OpenAgentsEngineEvent, { readonly kind: "ended" }> | null {
    const sid = this.resolveSessionIdForConversation(conversationOrSessionId)
    if (!sid) return null
    const held = this.ctx.heldEndedBySession.get(sid) ?? null
    if (held) {
      this.ctx.heldEndedBySession.delete(sid)
    }
    return held
  }

  getCwd(): string {
    return this.ctx.cwd
  }

  getModel(): string {
    return this.ctx.selectedModel
  }

  setModel(model: string): void {
    const clean = this.ctx.options.enforceAgentQOnly === true ? AGENT_Q_MODEL_OPTION_ID : model.trim()
    if (clean.length > 0) {
      this.ctx.selectedModel = clean
      this.ctx.lastRequestedModel = clean
      this.ctx.usage = { ...this.ctx.usage, model: clean }
    }
  }

  getDynamicToolRegistry(): DynamicToolRegistry {
    return this.ctx.dynamicToolRegistry
  }

  async connectDynamicNamespace(registration: DynamicNamespaceRegistration): Promise<void> {
    await this.ctx.dynamicToolRegistry.connectNamespace(registration)
  }

  async disconnectDynamicNamespace(namespace: string): Promise<boolean> {
    return this.ctx.dynamicToolRegistry.disconnectNamespace(namespace)
  }

  /**
   * Reconciles Convex-synced cloud conversations into the local SQLite FTS5 search index
   * (`source: 'cloud'`), skipping unchanged `content_fingerprint` rows (#14256).
   */
  syncCloudConversationsToSearchIndex(
    conversations: ReadonlyArray<Omit<IndexConversationInput, "source">>
  ): { readonly total: number; readonly reindexedCount: number } {
    const dbPath = resolveOpenAgentsSearchDbPath(this.ctx.effectiveSearchDbPath)
    const idx = new ConversationSearchIndex(dbPath)
    try {
      return idx.upsertBatch(
        conversations.map((c) => ({
          ...c,
          source: "cloud" as const
        }))
      )
    } finally {
      idx.close()
    }
  }

  getDiagnostics(): EngineDiagnosticsSnapshot {
    return {
      cwd: this.ctx.cwd,
      model: this.ctx.selectedModel,
      activeConversationId: this.ctx.activeConversationId,
      activeSessionId: this.ctx.activeSessionId,
      turnActive: this.ctx.activeSessionId
        ? this.ctx.activeSessions.has(this.ctx.activeSessionId)
        : this.ctx.activeSessions.size > 0,
      usage: this.ctx.usage,
      recentTools: [...this.ctx.recentTools],
      harness: { ...this.ctx.harnessDiagnostics },
      localTelemetry: this.ctx.localTelemetry
    }
  }

  getLocalTelemetry(): PsionicTurnTelemetry | null {
    return this.ctx.localTelemetry
  }

  getHarnessDiagnostics(): OaHarnessDiagnostics {
    return { ...this.ctx.harnessDiagnostics }
  }

  getSidecarCoordinator(): OlmicroShadowSidecarCoordinator {
    return this.ctx.sidecarCoordinator
  }

  getSidecarShadowObservations(
    sessionId?: string | undefined
  ): ReadonlyArray<ShadowSidecarObservation> {
    return this.ctx.sidecarCoordinator.listObservations(sessionId)
  }

  isTurnActive(conversationId?: string): boolean {
    if (conversationId !== undefined) {
      const clean = conversationId.trim()
      if (clean.length === 0) return false
      const sid = this.ctx.convToSession.get(clean)
      return sid !== undefined && this.ctx.activeSessions.has(sid)
    }
    return this.ctx.activeSessions.size > 0
  }

  setAuthHeader(header: string | null): void {
    const clean = header?.trim() ?? ""
    this.ctx.authHeader = clean.length > 0 ? clean : null
  }

  setAccessToken(token: string | null): void {
    const clean = token?.trim() ?? ""
    this.ctx.authHeader = clean.length > 0 ? `Bearer ${clean}` : null
  }

  setBillingTeamId(teamId: string | null): void {
    const clean = teamId?.trim() ?? ""
    this.ctx.billingTeamId = clean.length > 0 ? clean : null
  }

  setPinnedContext(pinned: string): void {
    this.ctx.pinnedContext = pinned
  }

  setTimezone(timezone: string): void {
    this.ctx.timezoneOverride = timezone.trim()
  }

  setCwd(nextCwd: string): boolean {
    if (this.ctx.activeSessionId && this.ctx.activeSessions.has(this.ctx.activeSessionId)) {
      return false
    }
    const trimmed = nextCwd.trim()
    if (trimmed.length === 0) return false
    const canonical = canonicalDir(trimmed)
    try {
      if (!fs.statSync(canonical).isDirectory()) return false
    } catch {
      return false
    }
    if (canonical === this.ctx.cwd) return true
    this.ctx.cwd = canonical
    if (this.ctx.activeConversationId.length === 0) {
      this.ctx.activeSessionId = null
    }
    return true
  }

  setConversation(conversationId: string): void {
    const clean = conversationId.trim()
    this.ctx.activeConversationId = clean
    this.ctx.activeSessionId =
      clean.length > 0 ? (this.ctx.convToSession.get(clean) ?? null) : null
    if (clean.length === 0) {
      this.emit({ kind: "subagents_sync", parentSessionId: "", subagents: [] })
    }
    if (this.ctx.options.autoPrewarmOnSessionSwitch === true) {
      void this.prewarmInferenceConnection().catch(() => undefined)
    }
  }

  private emit(event: OpenAgentsEngineEvent): void {
    if (event.kind === "permission_asked" || event.kind === "question_asked") {
      if (event.sessionId) this.ctx.pendingApprovalSessions.add(event.sessionId)
    } else if (
      event.kind === "permission_replied" ||
      event.kind === "question_resolved" ||
      event.kind === "ended"
    ) {
      const sid =
        "sessionId" in event && typeof event.sessionId === "string"
          ? event.sessionId
          : this.ctx.activeSessionId
      if (sid) this.ctx.pendingApprovalSessions.delete(String(sid))
    }
    this.ctx.options.onEvent?.(event)
    for (const listener of this.ctx.eventListeners) {
      try {
        listener(event)
      } catch {
        // Never allow an external listener error to disrupt engine turn execution.
      }
    }
  }

  async start(): Promise<OpenCode.Interface> {
    if (this.ctx.closed) throw new Error("OpenAgentsEngine is closed.")
    if (this.ctx.opencode) return this.ctx.opencode
    if (this.ctx.bootPromise) return this.ctx.bootPromise

    this.ctx.bootPromise = this.ctx.runPromise(bootEffectFn(this.ctx))
    try {
      const oc = await this.ctx.bootPromise
      this.ctx.opencode = oc
      this.emit({ kind: "ready" })
      return oc
    } catch (err) {
      this.ctx.bootPromise = null
      throw err
    }
  }

  private resolveActiveProviderAndContext(sessionID?: string): ActiveProviderAndContext {
    const rawModel =
      (sessionID ? this.ctx.sessionModel.get(sessionID) : undefined) ??
      (this.ctx.lastRequestedModel || this.ctx.selectedModel)
    const ref = parseModelRef(rawModel)
    if (ref.providerID === FIREWORKS_PROVIDER_ID) {
      return {
        providerID: FIREWORKS_PROVIDER_ID,
        contextTokens: DEFAULT_FIREWORKS_CONTEXT_TOKENS
      }
    }
    if (ref.providerID === PSIONIC_PROVIDER_ID) {
      return {
        providerID: PSIONIC_PROVIDER_ID,
        contextTokens: resolvePsionicActiveContextTokens(
          String(ref.id),
          this.ctx.options.psionic,
          this.ctx.options.harness?.contextWindowTokens
        )
      }
    }
    if (ref.providerID === SUBQ_PROVIDER_ID) {
      return {
        providerID: SUBQ_PROVIDER_ID,
        contextTokens: SUBQ_CONTEXT_TOKENS
      }
    }
    if (ref.providerID === AGENT_Q_PROVIDER_ID) {
      const overrideLimit =
        this.ctx.options.harness?.contextWindowTokens ??
        this.ctx.options.agentQ?.getContextLimit?.() ??
        this.ctx.options.psionic?.getQwen4ContextLimit?.()
      return {
        providerID: AGENT_Q_PROVIDER_ID,
        contextTokens:
          typeof overrideLimit === "number" && Number.isFinite(overrideLimit) && overrideLimit > 0
            ? Math.max(1024, Math.floor(overrideLimit))
            : AGENT_Q_CONTEXT_TOKENS
      }
    }
    return {
      providerID: String(ref.providerID),
      contextTokens: this.ctx.options.harness?.contextWindowTokens ?? DEFAULT_NEON_CONTEXT_TOKENS
    }
  }

  private resolveConversationForSession(sessionID: string): string {
    if (sessionID.length > 0) {
      const mapped = this.ctx.sessionToConv.get(sessionID)
      if (mapped !== undefined) return mapped
      if (sessionID === this.ctx.activeSessionId) return this.ctx.activeConversationId
      return ""
    }
    return this.ctx.activeConversationId
  }

  private getTrackedTools(sessionID: string): Map<string, TrackedToolCall> {
    const key = sessionID.length > 0 ? sessionID : "__default__"
    let map = this.ctx.trackedToolsBySession.get(key)
    if (!map) {
      map = new Map<string, TrackedToolCall>()
      this.ctx.trackedToolsBySession.set(key, map)
    }
    return map
  }

  private beginActiveTurn(sessionId: string, autonomous = false): void {
    this.ctx.managedSessions.add(sessionId)
    this.ctx.activeSessions.add(sessionId)
    if (autonomous) {
      this.ctx.autonomousSessions.add(sessionId)
    } else {
      this.ctx.autonomousSessions.delete(sessionId)
    }
    this.ctx.acknowledgedSessions.delete(sessionId)
    const activeModel =
      this.ctx.sessionModel.get(sessionId) ??
      (this.ctx.lastRequestedModel || this.ctx.selectedModel)
    this.ctx.turnPerfBySession.set(sessionId, {
      startPerfMs: performance.now(),
      firstDeltaPerfMs: null,
      lastDeltaPerfMs: null,
      deltaChunks: 0,
      llmCalls: 0,
      firstTtftMs: 0,
      sumDecodeMs: 0,
      sumOutputTokens: 0,
      sumReasoningTokens: 0,
      promptTokens: 0,
      cachedTokens: 0,
      dsparkActive: false,
      sumRequestRawBytes: 0,
      sumRequestWireBytes: 0,
      sumCompressMs: 0,
      model: activeModel,
      usageOutputTokens: 0,
      usageReasoningTokens: 0,
      usagePromptTokens: 0,
      usageCachedTokens: 0
    })
    const prev = this.ctx.activeTurnDoneBySession.get(sessionId)
    if (prev) {
      prev.resolve()
    }
    let resolveFn: () => void = () => {}
    const promise = new Promise<void>((resolve) => {
      resolveFn = resolve
    })
    this.ctx.activeTurnDoneBySession.set(sessionId, { promise, resolve: resolveFn })
  }

  private recordHttpTurnTelemetry(telemetry: PsionicTurnTelemetry): void {
    const sid = telemetry.sessionId || this.ctx.activeSessionId || ""
    if (!sid) return
    const acc = this.ctx.turnPerfBySession.get(sid)
    if (!acc) return
    if (acc.llmCalls === 0) {
      acc.firstTtftMs = Math.max(0, Math.round(telemetry.prefillMs))
    }
    acc.llmCalls += 1
    acc.sumDecodeMs += Math.max(1, Math.round(telemetry.decodeMs))
    acc.sumOutputTokens += Math.max(0, Math.round(telemetry.completionTokens))
    acc.sumReasoningTokens += Math.max(0, Math.round(telemetry.reasoningTokens))
    if (telemetry.reasoningTokens > 0) {
      this.ctx.latestStepReasoningTokensBySession.set(sid, Math.round(telemetry.reasoningTokens))
    }
    if (telemetry.promptTokens > 0) acc.promptTokens = telemetry.promptTokens
    if (telemetry.cachedTokens > 0) acc.cachedTokens = telemetry.cachedTokens
    if (telemetry.dsparkActive) acc.dsparkActive = true
    if (telemetry.avgAccept !== undefined) acc.avgAccept = telemetry.avgAccept
    if (telemetry.draftK !== undefined && telemetry.draftK > 0) acc.draftK = telemetry.draftK
    if (telemetry.xmlSkippedTokens !== undefined && telemetry.xmlSkippedTokens > 0) {
      acc.xmlSkippedTokens = (acc.xmlSkippedTokens ?? 0) + telemetry.xmlSkippedTokens
    }
    if (telemetry.visionTokens !== undefined && telemetry.visionTokens > 0) {
      acc.visionTokens = telemetry.visionTokens
    }
    if (telemetry.requestRawBytes !== undefined && telemetry.requestRawBytes > 0) {
      acc.sumRequestRawBytes += Math.round(telemetry.requestRawBytes)
      acc.sumRequestWireBytes += Math.round(
        telemetry.requestWireBytes ?? telemetry.requestRawBytes
      )
      acc.sumCompressMs += Math.max(0, telemetry.compressMs ?? 0)
    }
    if (telemetry.modelId && telemetry.modelId.trim().length > 0) {
      acc.model = telemetry.modelId.trim()
    }
  }

  private recordTurnDeltaTiming(sessionId: string): void {
    const sid = sessionId || this.ctx.activeSessionId || ""
    if (!sid) return
    const acc = this.ctx.turnPerfBySession.get(sid)
    if (!acc) return
    const now = performance.now()
    if (acc.firstDeltaPerfMs === null) acc.firstDeltaPerfMs = now
    acc.lastDeltaPerfMs = now
    acc.deltaChunks += 1
  }

  private finalizeTurnStats(sessionId: string): EngineTurnStats | undefined {
    const sid = sessionId || this.ctx.activeSessionId || ""
    if (!sid) return undefined
    const acc = this.ctx.turnPerfBySession.get(sid)
    this.ctx.turnPerfBySession.delete(sid)
    if (!acc) return undefined

    const model = this.ctx.sessionModel.get(sid) ?? acc.model ?? this.ctx.selectedModel
    if (acc.llmCalls > 0) {
      const outputTokens =
        acc.sumOutputTokens > 0
          ? acc.sumOutputTokens
          : acc.usageOutputTokens + acc.usageReasoningTokens > 0
            ? acc.usageOutputTokens + acc.usageReasoningTokens
            : acc.deltaChunks
      const ttftMs =
        acc.firstTtftMs > 0
          ? acc.firstTtftMs
          : acc.firstDeltaPerfMs !== null
            ? Math.max(0, Math.round(acc.firstDeltaPerfMs - acc.startPerfMs))
            : 0
      const decodeMs = Math.max(1, Math.round(acc.sumDecodeMs))
      if (outputTokens <= 0 && ttftMs <= 0) return undefined
      const tokPerSec =
        outputTokens > 0
          ? acc.llmCalls === 1 && outputTokens > 1 && decodeMs >= 5
            ? Math.round(((outputTokens - 1) / (decodeMs / 1000)) * 10) / 10
            : Math.round((outputTokens / (decodeMs / 1000)) * 10) / 10
          : 0
      const promptTokens = acc.promptTokens > 0 ? acc.promptTokens : acc.usagePromptTokens
      const cachedTokens = acc.cachedTokens > 0 ? acc.cachedTokens : acc.usageCachedTokens
      const reasoningTokens =
        acc.sumReasoningTokens > 0 ? acc.sumReasoningTokens : acc.usageReasoningTokens
      return {
        model,
        ttftMs,
        decodeMs,
        outputTokens,
        tokPerSec,
        ...(reasoningTokens > 0 ? { reasoningTokens } : {}),
        ...(promptTokens > 0 ? { promptTokens } : {}),
        ...(cachedTokens > 0 ? { cachedTokens } : {}),
        ...(acc.dsparkActive ? { dsparkActive: true } : {}),
        ...(acc.avgAccept !== undefined ? { avgAccept: acc.avgAccept } : {}),
        ...(acc.draftK !== undefined ? { draftK: acc.draftK } : {}),
        ...(acc.xmlSkippedTokens !== undefined && acc.xmlSkippedTokens > 0
          ? { xmlSkippedTokens: acc.xmlSkippedTokens }
          : {}),
        ...(acc.visionTokens !== undefined ? { visionTokens: acc.visionTokens } : {}),
        ...(acc.sumRequestRawBytes > 0
          ? {
              requestRawBytes: acc.sumRequestRawBytes,
              requestWireBytes: acc.sumRequestWireBytes,
              compressMs: Math.round(acc.sumCompressMs * 100) / 100
            }
          : {})
      }
    }

    if (acc.firstDeltaPerfMs !== null) {
      const now = performance.now()
      const ttftMs = Math.max(0, Math.round(acc.firstDeltaPerfMs - acc.startPerfMs))
      const rawDecode = Math.max(0, (acc.lastDeltaPerfMs ?? now) - acc.firstDeltaPerfMs)
      const decodeMs = Math.max(1, Math.round(rawDecode > 0 ? rawDecode : now - acc.startPerfMs))
      const outputTokens =
        acc.usageOutputTokens + acc.usageReasoningTokens > 0
          ? acc.usageOutputTokens + acc.usageReasoningTokens
          : acc.deltaChunks
      const tokPerSec =
        outputTokens > 1 && rawDecode >= 5
          ? Math.round(((outputTokens - 1) / (rawDecode / 1000)) * 10) / 10
          : outputTokens > 0
            ? Math.round((outputTokens / (decodeMs / 1000)) * 10) / 10
            : 0
      return {
        model,
        ttftMs,
        decodeMs,
        outputTokens,
        tokPerSec,
        ...(acc.usageReasoningTokens > 0 ? { reasoningTokens: acc.usageReasoningTokens } : {}),
        ...(acc.usagePromptTokens > 0 ? { promptTokens: acc.usagePromptTokens } : {}),
        ...(acc.usageCachedTokens > 0 ? { cachedTokens: acc.usageCachedTokens } : {})
      }
    }

    return undefined
  }

  private markTurnInactive(sessionId: string): void {
    if (sessionId.length > 0) {
      this.ctx.activeSessions.delete(sessionId)
      this.ctx.autonomousSessions.delete(sessionId)
      this.ctx.acknowledgedSessions.delete(sessionId)
      this.ctx.trackedToolsBySession.delete(sessionId)
    }
  }

  private resolveTurnDone(sessionId: string): void {
    if (sessionId.length > 0) {
      const entry = this.ctx.activeTurnDoneBySession.get(sessionId)
      if (entry) {
        this.ctx.activeTurnDoneBySession.delete(sessionId)
        entry.resolve()
      }
    }
  }

  private finishActiveTurn(sessionId?: string): void {
    if (sessionId !== undefined && sessionId.length > 0) {
      this.markTurnInactive(sessionId)
      this.resolveTurnDone(sessionId)
      return
    }
    this.ctx.activeSessions.clear()
    this.ctx.trackedToolsBySession.clear()
    const entries = Array.from(this.ctx.activeTurnDoneBySession.values())
    this.ctx.activeTurnDoneBySession.clear()
    for (const entry of entries) {
      entry.resolve()
    }
  }

  private ensureSessionEffect(
    oc: OpenCode.Interface,
    opts?: {
      readonly conversationId?: string | undefined
      readonly model?: string | undefined
      readonly agent?: string | undefined
      readonly cwd?: string | undefined
      readonly recall?: ReadonlyArray<EngineRecallPair> | undefined
    }
  ): Effect.Effect<Session.ID, AgentTurnError> {
    const ctx = this.ctx
    return Effect.gen(function* () {
      const explicitConvId = opts?.conversationId?.trim() ?? ""
      const convId = explicitConvId.length > 0 ? explicitConvId : ctx.activeConversationId
      const targetCwd =
        opts?.cwd && opts.cwd.trim().length > 0 ? canonicalDir(opts.cwd) : ctx.cwd

      let sessionId: Session.ID | null =
        convId.length > 0
          ? (ctx.convToSession.get(convId) ?? null)
          : ctx.activeSessionId && !ctx.sessionToConv.has(ctx.activeSessionId)
            ? ctx.activeSessionId
            : null

      if (!sessionId && convId.length > 0) {
        const listed = yield* oc.sessions
          .list({ directory: AbsolutePath.make(targetCwd), limit: 50 })
          .pipe(Effect.catch(() => Effect.succeed(null)))
        const sessions = listed && Array.isArray(listed.data) ? listed.data : []
        const matched = sessions.find((item) => {
          const meta = item.metadata as Record<string, unknown> | undefined
          return meta?.["openagentsConversationId"] === convId
        })
        if (matched && typeof matched.id === "string") {
          sessionId = Session.ID.make(matched.id)
          ctx.convToSession.set(convId, sessionId)
          ctx.sessionToConv.set(sessionId, convId)
        }
      }

      const requestedModel = ctx.options.enforceAgentQOnly === true ? AGENT_Q_MODEL_OPTION_ID : (opts?.model ?? ctx.selectedModel)
      const modelRef = parseModelRef(requestedModel)
      const requestedAgent = opts?.agent?.trim() ?? ""

      if (!sessionId) {
        const autoTitle = ctx.options.autoTitle === true
        const created = yield* oc.sessions.create({
          location: Location.Ref.make({ directory: AbsolutePath.make(targetCwd) }),
          ...(!autoTitle
            ? { title: convId ? `OpenAgents ${convId.slice(0, 12)}` : "OpenAgents" }
            : {}),
          ...(convId ? { metadata: { openagentsConversationId: convId } } : {}),
          ...(requestedAgent.length > 0 ? { agent: Agent.ID.make(requestedAgent) } : {}),
          model: modelRef
        })
        sessionId = created.id
        if (convId.length > 0) {
          ctx.convToSession.set(convId, sessionId)
          ctx.sessionToConv.set(sessionId, convId)
        }
      }

      ctx.managedSessions.add(sessionId)
      ctx.sessionCwd.set(sessionId, targetCwd)
      ctx.sessionModel.set(sessionId, requestedModel)
      if (ctx.activeConversationId === "" || ctx.activeConversationId === convId) {
        if (convId.length > 0) {
          ctx.activeConversationId = convId
        }
        ctx.activeSessionId = sessionId
      }

      if (requestedAgent.length > 0) {
        yield* oc.sessions
          .switchAgent({
            sessionID: sessionId,
            agent: Agent.ID.make(requestedAgent)
          })
          .pipe(Effect.ignore)
      }

      yield* oc.sessions.switchModel({
        sessionID: sessionId,
        model: modelRef
      })

      const recall = opts?.recall ?? []
      if (recall.length > 0 && (!convId || !ctx.seededRecallConversations.has(convId))) {
        const existingCtx = yield* oc.sessions
          .context({ sessionID: sessionId })
          .pipe(Effect.catch(() => Effect.succeed([])))
        const hasUserTurns = Array.isArray(existingCtx)
          ? existingCtx.some((m) => (m as { type?: string }).type === "user")
          : false
        if (!hasUserTurns) {
          const transcriptLines: Array<string> = [
            "Prior conversation history synced from OpenAgents Cloud:"
          ]
          for (const pair of recall) {
            if (pair.task.trim().length > 0) {
              transcriptLines.push(`User: ${pair.task.trim()}`)
            }
            if (pair.reply.trim().length > 0) {
              transcriptLines.push(`Assistant: ${pair.reply.trim()}`)
            }
          }
          yield* oc.sessions.synthetic({
            sessionID: sessionId,
            text: transcriptLines.join("\n\n"),
            resume: false
          })
        }
        if (convId) ctx.seededRecallConversations.add(convId)
      }

      return sessionId
    }).pipe(Effect.mapError(toAgentTurnError))
  }

  sendPromptEffect(
    prompt: string,
    opts?: {
      readonly conversationId?: string | undefined
      readonly model?: string | undefined
      readonly agent?: string | undefined
      readonly cwd?: string | undefined
      readonly attachments?: ReadonlyArray<EngineImageAttachment> | undefined
      readonly recall?: ReadonlyArray<EngineRecallPair> | undefined
      readonly delivery?: "steer" | "queue" | undefined
      readonly suppressEndedEvent?: boolean | undefined
      readonly bypassFastPath?: boolean | undefined
    }
  ): Effect.Effect<void> {
    const self = this
    const ctx = this.ctx
    const targetConvId = opts?.conversationId?.trim() || ctx.activeConversationId
    const convField = targetConvId.length > 0 ? { conversationId: targetConvId } : {}
    let boundSessionId: Session.ID | null = null
    return Effect.gen(function* () {
      const requestedModel = ctx.options.enforceAgentQOnly === true ? AGENT_Q_MODEL_OPTION_ID : (opts?.model ?? ctx.selectedModel)
      const targetRef = parseModelRef(requestedModel)
      if (
        ctx.requireAuth &&
        !ctx.authHeader &&
        targetRef.providerID !== AGENT_Q_PROVIDER_ID &&
        targetRef.providerID !== PSIONIC_PROVIDER_ID &&
        targetRef.providerID !== SUBQ_PROVIDER_ID &&
        targetRef.providerID !== FIREWORKS_PROVIDER_ID
      ) {
        self.emit({
          kind: "ended",
          ending: "auth_required",
          text: "Log in to OpenAgents to send messages.",
          ...convField
        })
        return
      }
      ctx.lastRequestedModel = requestedModel

      let promptForLlm = prompt
      if (targetRef.providerID === AGENT_Q_PROVIDER_ID && self.fastPath.isEnabled()) {
        const convKey = targetConvId || "__default__"
        const boundContainer = targetConvId ? self.getConversationContainer(targetConvId) : null
        const ledgerSnap = targetConvId ? self.getAgentQSymbolicLedger(targetConvId) : { ledger: null }
        const fpAttempt = yield* Effect.promise(() =>
          attemptEngineFastPathTurn({
            fastPath: self.fastPath,
            prompt,
            requestedModel,
            targetConvId,
            cwd: opts?.cwd ?? ctx.cwd,
            convField,
            hasAttachments: (opts?.attachments?.length ?? 0) > 0,
            hasActiveSubgoals: Boolean(
              ledgerSnap.ledger?.subgoals.some((s) => s.status === "in_progress")
            ),
            evalOrTbenchProfile: boundContainer !== null,
            userBypassRequested: opts?.bypassFastPath === true,
            suppressEndedEvent: opts?.suppressEndedEvent === true,
            turnIndex: self.fastPathTurnCountByConv.get(convKey) ?? 0,
            lookupContext: self.buildFastPathLookupContext({
              conversationId: targetConvId || undefined,
              cwd: opts?.cwd ?? ctx.cwd,
              modelId: requestedModel
            }),
            onRecordTurnCount: (nextCount) => {
              self.fastPathTurnCountByConv.set(convKey, nextCount)
            },
            onQueueContextNote: (cid, note) => self.queueConversationContextNote(cid, note),
            onEmit: (ev) => self.emit(ev),
            onPrewarmSnapshotA: self.onFastPathPrewarmSnapshotA
          })
        )
        promptForLlm = fpAttempt.promptForLlm
        if (fpAttempt.intercepted) return
      }

      const oc = yield* self.startEffect
      const sessionID = yield* self.ensureSessionEffect(oc, {
        conversationId: targetConvId || undefined,
        model: opts?.model,
        agent: opts?.agent,
        cwd: opts?.cwd,
        recall: opts?.recall
      })
      boundSessionId = sessionID

      yield* resolveAgentQTurnRouteOrFailEffect({ ctx, oc, sessionID, targetProviderID: targetRef.providerID, targetConvId, convField, emit: (ev) => self.emit(ev) })

      const files = (opts?.attachments ?? [])
        .filter((att) => att.data.trim().length > 0 && att.mimeType.trim().length > 0)
        .slice(0, 6)
        .map((att, idx) => {
          const mime = att.mimeType.trim().toLowerCase()
          const b64 = normalizeBase64ForAttachment(att.data)
          const fallbackName =
            mime === "application/pdf" ? `document-${idx + 1}.pdf` : `image-${idx + 1}.png`
          return {
            uri: `data:${mime};base64,${b64}`,
            source: { type: "inline" as const },
            name: att.name?.trim() || fallbackName
          }
        })

      const noteKey = targetConvId || "__default__"
      const queuedNotes = ctx.pendingExternalContextNotesByConv.get(noteKey)
      let effectivePrompt = promptForLlm
      if (queuedNotes && queuedNotes.length > 0) {
        ctx.pendingExternalContextNotesByConv.delete(noteKey)
        effectivePrompt = `${queuedNotes.join("\n\n")}\n\n${prompt}`
      }

      self.beginActiveTurn(sessionID)
      if (opts?.suppressEndedEvent === true) {
        ctx.suppressEndedSessions.add(sessionID)
        ctx.heldEndedBySession.delete(sessionID)
      }
      yield* oc.sessions.prompt({
        sessionID,
        text: effectivePrompt,
        delivery: opts?.delivery ?? "steer",
        ...(files.length > 0 ? { files } : {})
      })
    }).pipe(
      Effect.catch((err) =>
        Effect.sync(() => {
          if (boundSessionId) {
            ctx.suppressEndedSessions.delete(boundSessionId)
            self.markTurnInactive(boundSessionId)
          }
          const errEnded = {
            kind: "ended" as const,
            ending: "error" as const,
            text: err instanceof Error ? err.message : String(err),
            ...convField
          }
          if (opts?.suppressEndedEvent === true && boundSessionId) {
            ctx.heldEndedBySession.set(boundSessionId, errEnded)
          } else {
            self.emit(errEnded)
          }
          if (boundSessionId) {
            self.resolveTurnDone(boundSessionId)
          }
        })
      )
    )
  }

  async sendPrompt(
    prompt: string,
    opts?: {
      readonly conversationId?: string | undefined
      readonly model?: string | undefined
      readonly agent?: string | undefined
      readonly cwd?: string | undefined
      readonly attachments?: ReadonlyArray<EngineImageAttachment> | undefined
      readonly recall?: ReadonlyArray<EngineRecallPair> | undefined
      readonly delivery?: "steer" | "queue" | undefined
      readonly suppressEndedEvent?: boolean | undefined
      readonly bypassFastPath?: boolean | undefined
    }
  ): Promise<void> {
    await this.ctx.runPromise(this.sendPromptEffect(prompt, opts))
  }

  steerEffect(
    text: string,
    opts?: {
      readonly conversationId?: string | undefined
      readonly model?: string | undefined
    }
  ): Effect.Effect<void, AgentTurnError> {
    const self = this
    const ctx = this.ctx
    const targetConvId = opts?.conversationId?.trim() ?? ""
    return Effect.gen(function* () {
      const targetSid =
        targetConvId.length > 0
          ? (ctx.convToSession.get(targetConvId) ?? ctx.activeSessionId)
          : ctx.activeSessionId
      if (!ctx.opencode || !targetSid) {
        yield* self.sendPromptEffect(text, {
          ...(targetConvId.length > 0 ? { conversationId: targetConvId } : {}),
          ...(opts?.model ? { model: opts.model } : {}),
          delivery: "steer"
        })
        return
      }
      const oc = ctx.opencode
      const sidStr = String(targetSid)
      ctx.autonomousSessions.delete(sidStr)
      ctx.acknowledgedSessions.delete(sidStr)
      const canceller = ctx.activeStreamCancellerBySession.get(sidStr)
      if (canceller) {
        ctx.preemptedSteerSessions.add(sidStr)
        ctx.harnessDiagnostics.steerPreemptions += 1
        ctx.activeStreamCancellerBySession.delete(sidStr)
        ctx.activeStreamPhaseBySession.delete(sidStr)
        try {
          canceller()
        } catch {
          // ignore stream abort errors
        }
        yield* oc.sessions
          .wait({ sessionID: targetSid })
          .pipe(Effect.timeoutOption(Duration.millis(600)), Effect.ignore)
        ctx.preemptedSteerSessions.delete(sidStr)
      }
      self.beginActiveTurn(targetSid)
      yield* oc.sessions.prompt({
        sessionID: targetSid,
        text,
        delivery: "steer"
      })
    }).pipe(Effect.mapError(toAgentTurnError))
  }

  async steer(
    text: string,
    opts?: {
      readonly conversationId?: string | undefined
      readonly model?: string | undefined
    }
  ): Promise<void> {
    await this.ctx.runPromise(this.steerEffect(text, opts))
  }

  interruptEffect(conversationId?: string): Effect.Effect<void> {
    const ctx = this.ctx
    return Effect.gen(function* () {
      if (!ctx.opencode) return
      const clean = conversationId?.trim() ?? ""
      const target =
        clean.length > 0 ? (ctx.convToSession.get(clean) ?? null) : ctx.activeSessionId
      if (!target) return
      yield* ctx.opencode.sessions
        .interrupt({ sessionID: target, resume: false })
        .pipe(Effect.ignore)
    })
  }

  async interrupt(conversationId?: string): Promise<void> {
    await this.ctx.runPromise(this.interruptEffect(conversationId))
  }

  interruptAllEffect(): Effect.Effect<void> {
    const ctx = this.ctx
    return Effect.gen(function* () {
      if (!ctx.opencode) return
      const oc = ctx.opencode
      const targets = new Set<string>(ctx.activeSessions)
      if (ctx.activeSessionId) {
        targets.add(ctx.activeSessionId)
      }
      for (const sid of targets) {
        yield* oc.sessions
          .interrupt({ sessionID: Session.ID.make(sid), resume: false })
          .pipe(Effect.ignore)
      }
    })
  }

  async interruptAll(): Promise<void> {
    await this.ctx.runPromise(this.interruptAllEffect())
  }

  async prewarmInferenceConnection(opts?: {
    readonly force?: boolean
    readonly model?: string
    readonly timeoutMs?: number
  }): Promise<InferencePrewarmResult> {
    return prewarmInferenceConnectionFn(this.ctx, opts)
  }

  async buildLocalQwen4PrewarmPayload(opts?: {
    readonly providerID?: string | undefined
    readonly cwd?: string | undefined
    readonly contextTokens?: number | undefined
  }): Promise<LocalQwen4PrewarmPayload> {
    if (!this.ctx.opencode && !this.ctx.closed) {
      await this.start().catch(() => null)
    }
    return buildLocalQwen4PrewarmPayloadFn(this.ctx, opts)
  }

  async replyPermission(
    requestId: string,
    decision: "once" | "always" | "reject",
    sessionId?: string,
    message?: string
  ): Promise<boolean> {
    return replyPermissionFn(this.ctx, requestId, decision, sessionId, message)
  }

  async replyQuestion(
    formId: string,
    answer: Record<string, string | number | boolean | ReadonlyArray<string>>,
    sessionId?: string
  ): Promise<boolean> {
    return replyQuestionFn(this.ctx, formId, answer, sessionId)
  }

  async cancelQuestion(
    formId: string,
    sessionId?: string,
    message?: string
  ): Promise<boolean> {
    return cancelQuestionFn(this.ctx, formId, sessionId, message)
  }

  getConfigFilePath(): string {
    return getConfigFilePathFn(this.ctx)
  }

  async compactSession(): Promise<{ readonly ok: boolean; readonly error?: string }> {
    return compactSessionFn(this.ctx)
  }

  async forkSession(): Promise<{ readonly ok: boolean; readonly sessionId?: string; readonly error?: string }> {
    return forkSessionFn(this.ctx)
  }

  async revertLastTurn(includeFiles = true): Promise<{ readonly ok: boolean; readonly error?: string }> {
    return revertLastTurnFn(this.ctx, includeFiles)
  }

  async exportSessionMarkdown(): Promise<{ readonly ok: boolean; readonly markdown: string; readonly error?: string }> {
    return exportSessionMarkdownFn(this.ctx)
  }

  async listSavedPermissions(): Promise<
    ReadonlyArray<{ readonly id: string; readonly action: string; readonly resource: string }>
  > {
    return listSavedPermissionsFn(this.ctx)
  }

  async removeSavedPermission(id: string): Promise<boolean> {
    return removeSavedPermissionFn(this.ctx, id)
  }

  async listMcpServers(): Promise<ReadonlyArray<{ readonly name: string; readonly status: string; readonly error: string }>> { return listMcpServersFn(this.ctx) }
  async toggleMcpServer(name: string, connect: boolean): Promise<{ readonly ok: boolean; readonly error?: string }> { return toggleMcpServerFn(this.ctx, name, connect) }
  async syncManagedMcpServers(servers: ReadonlyArray<import("@openagentsinc/effect-acp").AcpMcpServer>): Promise<SyncManagedMcpResult> { return syncManagedMcpServersFn(this.ctx, servers) }
  async askSideQuestion(question: string): Promise<{ readonly ok: boolean; readonly answer: string; readonly error?: string }> { return askSideQuestionFn(this.ctx, question) }
  waitForIdleEffect(conversationId?: string): Effect.Effect<void, AgentTurnError> { return waitForIdleEffectFn(this.ctx, conversationId) }
  async waitForIdle(conversationId?: string): Promise<void> { return waitForIdleFn(this.ctx, conversationId) }
  async waitForIdleTree(conversationId?: string): Promise<void> { return waitForIdleTreeFn(this.ctx, conversationId) }

  async getSessionContext(sessionId?: Session.ID): Promise<ReadonlyArray<unknown>> {
    return getSessionContextFn(this.ctx, sessionId)
  }

  async getSubagentDetail(childSessionId: string): Promise<EngineSubagentDetail | null> {
    return getSubagentDetailFn(this.ctx, childSessionId)
  }

  async hydrateSubagentsForConversation(
    conversationId?: string,
    knownChildIds?: ReadonlyArray<string>
  ): Promise<ReadonlyArray<EngineSubagentDetail>> {
    return hydrateSubagentsForConversationFn(this.ctx, conversationId, knownChildIds)
  }

  async listSubagents(): Promise<ReadonlyArray<EngineSubagentDetail>> {
    return listSubagentsFn(this.ctx)
  }

  async stopSubagent(childSessionId: string): Promise<{ readonly ok: boolean; readonly error?: string }> {
    return stopSubagentFn(this.ctx, childSessionId)
  }

  async sendSubagentMessage(
    childSessionId: string,
    text: string
  ): Promise<{ readonly ok: boolean; readonly error?: string }> {
    return sendSubagentMessageFn(this.ctx, childSessionId, text)
  }

  async hydrateJobsForConversation(
    conversationId?: string
  ): Promise<ReadonlyArray<EngineBackgroundJobSnapshot>> {
    return hydrateJobsForConversationFn(this.ctx, conversationId)
  }

  async listJobs(): Promise<ReadonlyArray<EngineBackgroundJobSnapshot>> {
    return listJobsFn(this.ctx)
  }

  async getJobDetail(jobId: string): Promise<EngineBackgroundJobDetail | null> {
    return getJobDetailFn(this.ctx, jobId)
  }

  async stopJob(jobId: string): Promise<{ readonly ok: boolean; readonly error?: string }> {
    return stopJobFn(this.ctx, jobId)
  }

  getActiveLspServiceCount(): number {
    return getActiveLspServiceCountFn(this.ctx)
  }

  getActiveLspProcessCount(): number {
    return getActiveLspProcessCountFn(this.ctx)
  }

  closeEffect(): Effect.Effect<void> {
    return closeEffectFn(this.ctx)
  }

  async close(): Promise<void> {
    return closeFn(this.ctx)
  }
}
