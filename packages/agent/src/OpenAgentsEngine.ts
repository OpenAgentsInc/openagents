import fs from "node:fs"
import path from "node:path"
import {
  AbsolutePath,
  Location,
  OpenCode
} from "@opencode/sdk/effect"
import {
  Agent,
  Session
} from "@opencode/schema"
import {
  Duration,
  Effect,
  Scope
} from "effect"
import {
  DynamicToolRegistry,
  type DynamicNamespaceRegistration
} from "./dynamicTools.ts"
import { LspWorkspaceManager } from "./lspNamespace.ts"
import { DEFAULT_NEON_MODEL_ID } from "./neonProviderPlugin.ts"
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
  createEmptyHarnessDiagnostics,
  DEFAULT_NEON_CONTEXT_TOKENS,
  type OaHarnessDiagnostics
} from "./oaHarnessCore.ts"
import {
  ConversationSearchIndex,
  resolveOpenAgentsSearchDbPath,
  type IndexConversationInput
} from "./conversationSearch.ts"
import { type ActiveProviderAndContext } from "./oaWorkerHarnessPlugin.ts"
import {
  makeFireLoopMonitor,
  type FireLoopMonitorApi
} from "./FireLoopMonitor.ts"
import {
  type TrackedBackgroundJobState,
  type TrackedShellMeta,
  type TrackedSubagentState,
  type TrackedToolCall
} from "./engine/engineHelpers.ts"
import {
  type EngineBackgroundJobDetail,
  type EngineBackgroundJobKind,
  type EngineBackgroundJobSnapshot,
  type EngineDiagnosticsSnapshot,
  type EngineImageAttachment,
  type EngineRecallPair,
  type EngineSubagentActivityDelta,
  type EngineSubagentDetail,
  type EngineSubagentSnapshot,
  type EngineTurnStats,
  type EngineUsageSnapshot,
  type ExternalSubagentAdapter,
  type ExternalSubagentEvent,
  type InferencePrewarmResult,
  type OpenAgentsEngineEvent,
  type OpenAgentsEngineOptions
} from "./engine/engineTypes.ts"
import {
  normalizeBase64ForAttachment,
  parseModelRef,
  resolvePsionicActiveContextTokens
} from "./engine/openCodeLayer.ts"
import {
  canonicalDir,
  defaultConfigBaseDir
} from "./engine/sessionContextParsers.ts"
import {
  bootEffect as bootEffectFn,
  prewarmInferenceConnection as prewarmInferenceConnectionFn,
  waitForProviderReady as waitForProviderReadyFn
} from "./engine/bootAndPrewarm.ts"
import {
  close as closeFn,
  closeEffect as closeEffectFn,
  detailBackgroundJob as detailBackgroundJobFn,
  emitBackgroundJobUpdate as emitBackgroundJobUpdateFn,
  fetchShellMetaAndTail as fetchShellMetaAndTailFn,
  findBackgroundJobByShellId as findBackgroundJobByShellIdFn,
  getActiveLspProcessCount as getActiveLspProcessCountFn,
  getActiveLspServiceCount as getActiveLspServiceCountFn,
  getJobDetail as getJobDetailFn,
  hydrateJobsForConversation as hydrateJobsForConversationFn,
  listJobs as listJobsFn,
  recordShellInfo as recordShellInfoFn,
  refreshShellJobMetadataAndTail as refreshShellJobMetadataAndTailFn,
  snapshotBackgroundJob as snapshotBackgroundJobFn,
  stopJob as stopJobFn,
  syncBackgroundShellTerminalMirror as syncBackgroundShellTerminalMirrorFn,
  upsertBackgroundJob as upsertBackgroundJobFn,
  upsertBackgroundJobFromInfo as upsertBackgroundJobFromInfoFn
} from "./engine/backgroundJobTracker.ts"
import type { OpenAgentsEngineInternals } from "./engine/engineInternals.ts"
import { handleOpenCodeEvent as handleOpenCodeEventFn } from "./engine/eventProjector.ts"
import {
  askSideQuestion as askSideQuestionFn,
  compactSession as compactSessionFn,
  exportSessionMarkdown as exportSessionMarkdownFn,
  forkSession as forkSessionFn,
  getConfigFilePath as getConfigFilePathFn,
  getSessionContext as getSessionContextFn,
  listMcpServers as listMcpServersFn,
  listSavedPermissions as listSavedPermissionsFn,
  persistSessionTranscriptMirrorEffect as persistSessionTranscriptMirrorEffectFn,
  removeSavedPermission as removeSavedPermissionFn,
  replyPermission as replyPermissionFn,
  replyQuestion as replyQuestionFn,
  revertLastTurn as revertLastTurnFn,
  toggleMcpServer as toggleMcpServerFn,
  waitForIdle as waitForIdleFn,
  waitForIdleEffect as waitForIdleEffectFn,
  waitForIdleTree as waitForIdleTreeFn
} from "./engine/sessionOperations.ts"
import {
  getSubagentDetail as getSubagentDetailFn,
  hydrateSubagentsForConversation as hydrateSubagentsForConversationFn,
  listSubagents as listSubagentsFn,
  resolveParentSessionId as resolveParentSessionIdFn,
  sendSubagentMessage as sendSubagentMessageFn,
  stopSubagent as stopSubagentFn,
  syncBackgroundParentWakeups as syncBackgroundParentWakeupsFn
} from "./engine/subagentQueries.ts"
import {
  belongsToActiveSession as belongsToActiveSessionFn,
  closeSubagentRunningThoughts as closeSubagentRunningThoughtsFn,
  detailSubagent as detailSubagentFn,
  emitSubagentActivityIfActive as emitSubagentActivityIfActiveFn,
  emitSubagentUpdateIfActive as emitSubagentUpdateIfActiveFn,
  handleSubagentEvent as handleSubagentEventFn,
  promoteSubagentInterimReply as promoteSubagentInterimReplyFn,
  snapshotSubagent as snapshotSubagentFn,
  upsertSubagent as upsertSubagentFn
} from "./engine/subagentTracker.ts"

export * from "./engine/engineTypes.ts"
export * from "./engine/sessionContextParsers.ts"
export * from "./engine/openCodeLayer.ts"

export class OpenAgentsEngine {
  private readonly options: OpenAgentsEngineOptions
  /** @internal */ readonly apiOrigin: string
  /** @internal */ readonly databasePath: string
  /** @internal */ readonly configDir: string
  /** @internal */ readonly effectiveSessionsDir: string | undefined
  /** @internal */ readonly effectiveProjectsDir: string | undefined
  /** @internal */ readonly effectiveSearchDbPath: string | undefined
  /** @internal */ readonly requireAuth: boolean

  private cwd: string
  private selectedModel: string = DEFAULT_NEON_MODEL_ID
  private lastRequestedModel: string = DEFAULT_NEON_MODEL_ID
  private authHeader: string | null
  /** @internal */ pinnedContext = ""
  /** @internal */ timezoneOverride = ""

  /** @internal */ hostScope: Scope.Closeable | null = null
  private opencode: OpenCode.Interface | null = null
  private bootPromise: Promise<OpenCode.Interface> | null = null
  private closed = false

  private activeConversationId = ""
  private activeSessionId: Session.ID | null = null
  /** @internal */ nextTicket = 1

  private readonly managedSessions = new Set<string>()
  private readonly activeSessions = new Set<string>()
  private readonly autonomousSessions = new Set<string>()
  /** @internal */ readonly acknowledgedSessions = new Set<string>()
  private readonly activeTurnDoneBySession = new Map<
    string,
    { readonly promise: Promise<void>; readonly resolve: () => void }
  >()
  private readonly convToSession = new Map<string, Session.ID>()
  private readonly sessionToConv = new Map<string, string>()
  private readonly sessionCwd = new Map<string, string>()
  private readonly sessionModel = new Map<string, string>()
  /** @internal */ readonly seededRecallConversations = new Set<string>()
  private readonly trackedToolsBySession = new Map<string, Map<string, TrackedToolCall>>()
  /** @internal */ readonly subagents = new Map<string, TrackedSubagentState>()
  /** @internal */ readonly subagentTrackedTools = new Map<string, Map<string, TrackedToolCall>>()
  /** @internal */ readonly externalSubagentAdapters: Array<ExternalSubagentAdapter> = []
  /** @internal */ readonly pendingExternalContextNotesByConv = new Map<string, Array<string>>()
  /** @internal */ readonly backgroundJobs = new Map<string, TrackedBackgroundJobState>()
  /** @internal */ readonly shellInfoById = new Map<string, TrackedShellMeta>()
  private readonly recentTools: Array<{ readonly name: string; readonly command: string; readonly ok: boolean; readonly atMs: number }> = []
  private readonly harnessDiagnostics: OaHarnessDiagnostics = createEmptyHarnessDiagnostics()
  private readonly dynamicToolRegistry = new DynamicToolRegistry()
  /** @internal */ readonly lspWorkspaceManager = new LspWorkspaceManager()
  /** @internal */ readonly manualCompactionSessions = new Set<string>()
  /** @internal */ readonly manualCompactionWaiters = new Map<string, () => void>()
  private readonly fireLoopMonitor: FireLoopMonitorApi
  private readonly fireLoopHaltedSessions = new Set<string>()
  private readonly fireLoopHaltReasonBySession = new Map<string, string>()
  private readonly fireLoopHaltSummaryBySession = new Map<string, string>()
  private readonly fireLoopReplyEmittedSessions = new Set<string>()
  private readonly emptyOutputStreakBySession = new Map<string, { sig: string; count: number }>()
  /** @internal */ readonly samplingRepeatBumpLevelBySession = new Map<string, 1 | 2>()
  private readonly activeStreamPhaseBySession = new Map<
    string,
    "no_output" | "thinking" | "tool_call" | "streaming"
  >()
  private readonly activeStreamCancellerBySession = new Map<string, () => void>()
  private readonly preemptedSteerSessions = new Set<string>()
  private readonly latestStepReasoningTokensBySession = new Map<string, number>()
  private readonly pendingApprovalSessions = new Set<string>()
  private harnessTurnHaltResetter: ((sessionID: string) => void) | null = null
  private localTelemetry: PsionicTurnTelemetry | null = null
  /** @internal */ readonly lastPrewarmAtByEndpoint = new Map<string, number>()
  /** @internal */ readonly inFlightPrewarmByEndpoint = new Map<string, Promise<InferencePrewarmResult>>()
  private readonly turnPerfBySession = new Map<
    string,
    {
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
      sumRequestRawBytes: number
      sumRequestWireBytes: number
      sumCompressMs: number
      model: string
      usageOutputTokens: number
      usageReasoningTokens: number
      usagePromptTokens: number
      usageCachedTokens: number
    }
  >()
  private usage: EngineUsageSnapshot = {
    sessionId: "",
    model: DEFAULT_NEON_MODEL_ID,
    inputTokens: 0,
    outputTokens: 0,
    reasoningTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    costUsd: 0
  }

  constructor(options: OpenAgentsEngineOptions) {
    this.options = options
    const baseCfg = defaultConfigBaseDir()
    const defaultConfigDir = path.join(baseCfg, "opencode")
    this.cwd = options.cwd.trim().length > 0 ? canonicalDir(options.cwd) : process.cwd()
    this.apiOrigin = (options.apiOrigin?.trim() || "https://openagents.com").replace(/\/+$/, "")
    this.databasePath = options.databasePath ?? path.join(baseCfg, "opencode.db")
    this.configDir =
      typeof options.configDir === "string" && options.configDir.trim().length > 0
        ? options.configDir.trim()
        : defaultConfigDir
    const isCustomConfigDir = path.resolve(this.configDir) !== path.resolve(defaultConfigDir)
    this.effectiveSessionsDir =
      options.sessionsDir ?? (isCustomConfigDir ? path.join(this.configDir, "sessions") : undefined)
    this.effectiveProjectsDir =
      options.projectsDir ?? (isCustomConfigDir ? path.join(this.configDir, "projects") : undefined)
    this.effectiveSearchDbPath =
      options.searchDbPath ??
      (isCustomConfigDir
        ? path.join(this.configDir, "agent", "conversation-search.sqlite")
        : undefined)
    this.requireAuth = options.requireAuth !== false
    this.authHeader = options.initialAuthHeader?.trim() || null
    this.fireLoopMonitor = makeFireLoopMonitor(options.fireLoop)
    if (options.externalSubagentAdapters && options.externalSubagentAdapters.length > 0) {
      for (const adapter of options.externalSubagentAdapters) {
        this.registerExternalSubagentAdapter(adapter)
      }
    }
  }

  registerExternalSubagentAdapter(adapter: ExternalSubagentAdapter): () => void {
    const cleanPrefix = adapter.idPrefix.trim()
    if (cleanPrefix.length === 0) {
      throw new Error("ExternalSubagentAdapter.idPrefix must be non-empty.")
    }
    const existingIdx = this.externalSubagentAdapters.findIndex((a) => a.idPrefix === cleanPrefix)
    if (existingIdx >= 0) {
      this.externalSubagentAdapters[existingIdx] = adapter
    } else {
      this.externalSubagentAdapters.push(adapter)
    }
    return () => {
      const idx = this.externalSubagentAdapters.indexOf(adapter)
      if (idx >= 0) this.externalSubagentAdapters.splice(idx, 1)
    }
  }

  /** @internal */
  findExternalSubagentAdapter(subagentId: string): ExternalSubagentAdapter | null {
    const clean = subagentId.trim()
    if (clean.length === 0) return null
    for (const adapter of this.externalSubagentAdapters) {
      if (clean.startsWith(adapter.idPrefix)) return adapter
    }
    return null
  }

  emitExternalSubagentEvent(event: ExternalSubagentEvent): void {
    this.emit(event)
  }

  nextExternalTicket(): number {
    const ticket = this.nextTicket
    this.nextTicket += 1
    return ticket
  }

  getActiveConversationId(): string {
    return this.activeConversationId
  }

  getActiveSessionId(): string | null {
    return this.activeSessionId
  }

  /**
   * Queues an append-only context handoff note (e.g. from a direct `/claude` delegation)
   * to be prepended to the next user prompt in `conversationId` without mutating the
   * frozen session-start system prompt (preserving Law 1 prefix-cache immutability).
   */
  queueConversationContextNote(conversationId: string, note: string): void {
    const conv = conversationId.trim() || this.activeConversationId
    const text = note.trim()
    if (text.length === 0) return
    const key = conv || "__default__"
    const existing = this.pendingExternalContextNotesByConv.get(key)
    if (existing) {
      existing.push(text)
    } else {
      this.pendingExternalContextNotesByConv.set(key, [text])
    }
  }

  getCwd(): string {
    return this.cwd
  }

  getModel(): string {
    return this.selectedModel
  }

  setModel(model: string): void {
    const clean = model.trim()
    if (clean.length > 0) {
      this.selectedModel = clean
      this.lastRequestedModel = clean
      this.usage = { ...this.usage, model: clean }
    }
  }

  getDynamicToolRegistry(): DynamicToolRegistry {
    return this.dynamicToolRegistry
  }

  async connectDynamicNamespace(registration: DynamicNamespaceRegistration): Promise<void> {
    await this.dynamicToolRegistry.connectNamespace(registration)
  }

  async disconnectDynamicNamespace(namespace: string): Promise<boolean> {
    return this.dynamicToolRegistry.disconnectNamespace(namespace)
  }

  /**
   * Reconciles Convex-synced cloud conversations into the local SQLite FTS5 search index
   * (`source: 'cloud'`), skipping unchanged `content_fingerprint` rows (#14256).
   */
  syncCloudConversationsToSearchIndex(
    conversations: ReadonlyArray<Omit<IndexConversationInput, "source">>
  ): { readonly total: number; readonly reindexedCount: number } {
    const dbPath = resolveOpenAgentsSearchDbPath(this.effectiveSearchDbPath)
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
      cwd: this.cwd,
      model: this.selectedModel,
      activeConversationId: this.activeConversationId,
      activeSessionId: this.activeSessionId,
      turnActive: this.activeSessionId
        ? this.activeSessions.has(this.activeSessionId)
        : this.activeSessions.size > 0,
      usage: this.usage,
      recentTools: [...this.recentTools],
      harness: { ...this.harnessDiagnostics },
      localTelemetry: this.localTelemetry
    }
  }

  getLocalTelemetry(): PsionicTurnTelemetry | null {
    return this.localTelemetry
  }

  getHarnessDiagnostics(): OaHarnessDiagnostics {
    return { ...this.harnessDiagnostics }
  }

  isTurnActive(conversationId?: string): boolean {
    if (conversationId !== undefined) {
      const clean = conversationId.trim()
      if (clean.length === 0) return false
      const sid = this.convToSession.get(clean)
      return sid !== undefined && this.activeSessions.has(sid)
    }
    return this.activeSessions.size > 0
  }

  setAuthHeader(header: string | null): void {
    const clean = header?.trim() ?? ""
    this.authHeader = clean.length > 0 ? clean : null
  }

  setAccessToken(token: string | null): void {
    const clean = token?.trim() ?? ""
    this.authHeader = clean.length > 0 ? `Bearer ${clean}` : null
  }

  setPinnedContext(pinned: string): void {
    this.pinnedContext = pinned
  }

  setTimezone(timezone: string): void {
    this.timezoneOverride = timezone.trim()
  }

  setCwd(nextCwd: string): boolean {
    if (this.activeSessionId && this.activeSessions.has(this.activeSessionId)) return false
    const trimmed = nextCwd.trim()
    if (trimmed.length === 0) return false
    const canonical = canonicalDir(trimmed)
    try {
      if (!fs.statSync(canonical).isDirectory()) return false
    } catch {
      return false
    }
    if (canonical === this.cwd) return true
    this.cwd = canonical
    if (this.activeConversationId.length === 0) {
      this.activeSessionId = null
    }
    return true
  }

  setConversation(conversationId: string): void {
    const clean = conversationId.trim()
    this.activeConversationId = clean
    this.activeSessionId = clean.length > 0 ? (this.convToSession.get(clean) ?? null) : null
    if (clean.length === 0) {
      this.emit({ kind: "subagents_sync", parentSessionId: "", subagents: [] })
    }
    if (this.options.autoPrewarmOnSessionSwitch === true) {
      void this.prewarmInferenceConnection().catch(() => undefined)
    }
  }

  /**
   * Proactively establishes TLS/HTTP2 & keep-alive pooling to `/api/v1/inference` ahead of `req#1`
   * without sending billable inference tokens or throwing when offline/signed out (#14257).
   */
  private emit(event: OpenAgentsEngineEvent): void {
    if (event.kind === "permission_asked" || event.kind === "question_asked") {
      if (event.sessionId) this.pendingApprovalSessions.add(event.sessionId)
    } else if (event.kind === "permission_replied" || event.kind === "ended") {
      const sid = "sessionId" in event && typeof event.sessionId === "string" ? event.sessionId : this.activeSessionId
      if (sid) this.pendingApprovalSessions.delete(String(sid))
    }
    this.options.onEvent?.(event)
  }

  /** Effect-native start using `@opencode/sdk/effect` `OpenCode.create` inside an owned `Scope`. */
  readonly startEffect: Effect.Effect<OpenCode.Interface, Error> = Effect.tryPromise({
    try: () => this.start(),
    catch: (cause) => (cause instanceof Error ? cause : new Error(String(cause)))
  })

  async start(): Promise<OpenCode.Interface> {
    if (this.closed) throw new Error("OpenAgentsEngine is closed.")
    if (this.opencode) return this.opencode
    if (this.bootPromise) return this.bootPromise

    this.bootPromise = Effect.runPromise(this.bootEffect())
    try {
      const oc = await this.bootPromise
      this.opencode = oc
      this.emit({ kind: "ready" })
      return oc
    } catch (err) {
      this.bootPromise = null
      throw err
    }
  }

  /** @internal */ resolveActiveProviderAndContext(sessionID?: string): ActiveProviderAndContext {
    const rawModel =
      (sessionID ? this.sessionModel.get(sessionID) : undefined) ??
      (this.lastRequestedModel || this.selectedModel)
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
          this.options.psionic,
          this.options.harness?.contextWindowTokens
        )
      }
    }
    if (ref.providerID === SUBQ_PROVIDER_ID) {
      return {
        providerID: SUBQ_PROVIDER_ID,
        contextTokens: SUBQ_CONTEXT_TOKENS
      }
    }
    return {
      providerID: String(ref.providerID),
      contextTokens: this.options.harness?.contextWindowTokens ?? DEFAULT_NEON_CONTEXT_TOKENS
    }
  }

  private resolveConversationForSession(sessionID: string): string {
    if (sessionID.length > 0) {
      const mapped = this.sessionToConv.get(sessionID)
      if (mapped !== undefined) return mapped
      if (sessionID === this.activeSessionId) return this.activeConversationId
      return ""
    }
    return this.activeConversationId
  }

  /** @internal */ getTrackedTools(sessionID: string): Map<string, TrackedToolCall> {
    const key = sessionID.length > 0 ? sessionID : "__default__"
    let map = this.trackedToolsBySession.get(key)
    if (!map) {
      map = new Map<string, TrackedToolCall>()
      this.trackedToolsBySession.set(key, map)
    }
    return map
  }

  private emitFireLoopSummaryReplyOnce(
    sessionID: string,
    convField: { readonly conversationId?: string }
  ): void {
    const cleanSid = sessionID.trim()
    if (!cleanSid || !this.fireLoopHaltedSessions.has(cleanSid)) return
    if (this.fireLoopReplyEmittedSessions.has(cleanSid)) return
    const summary = this.fireLoopHaltSummaryBySession.get(cleanSid) ?? ""
    if (summary.length === 0) return
    this.fireLoopReplyEmittedSessions.add(cleanSid)
    this.emit({
      kind: "reply",
      text: summary,
      ...convField
    })
  }

  private triggerFireLoopHalt(
    sessionID: string,
    triggerKind: string,
    reason: string,
    summary: string
  ): void {
    const cleanSid = sessionID.trim()
    if (!cleanSid || this.fireLoopHaltedSessions.has(cleanSid)) return
    this.fireLoopHaltedSessions.add(cleanSid)
    this.fireLoopHaltReasonBySession.set(cleanSid, reason)
    this.fireLoopHaltSummaryBySession.set(cleanSid, summary)
    const convId = this.resolveConversationForSession(cleanSid)
    const convField = convId ? { conversationId: convId } : {}
    this.emit({
      kind: "fire_loop_halted",
      sessionId: cleanSid,
      triggerKind,
      reason,
      summary,
      ...convField
    })
    if (this.opencode) {
      const oc = this.opencode
      // Defer `sessions.interrupt` past the current turn so `execute.before`'s `Tool.Error`
      // settles with the real halt reason before OpenCode aborts the session, and emit the
      // summary `reply` right before `ended` so trailing `command` failures never bury it.
      const runInterrupt = () => {
        void Effect.runPromise(
          oc.sessions.interrupt({ sessionID: Session.ID.make(cleanSid), resume: false }).pipe(Effect.ignore)
        )
      }
      if (typeof setImmediate === "function") {
        setImmediate(runInterrupt)
      } else {
        queueMicrotask(runInterrupt)
      }
    } else {
      this.emitFireLoopSummaryReplyOnce(cleanSid, convField)
    }
  }

  /** @internal */ evaluateEngineFireLoopToolOutcome(
    sessionID: string,
    toolName: string,
    toolArgs: string,
    output: string,
    failed: boolean,
    exitCode: number,
    nowMs: number
  ): void {
    if (!sessionID || this.fireLoopHaltedSessions.has(sessionID)) return
    if (this.options.fireLoop?.enabled === false) return

    // Catch repeated identical empty-output commands even if harness loop breaker is disabled
    const cleanOut = output.trim()
    const isEmptyShell =
      !failed &&
      (toolName === "shell" || toolName === "bash") &&
      (cleanOut === "" || cleanOut === "(no output)")
    if (isEmptyShell) {
      const sig = `${toolName}::${toolArgs.replace(/\s+/g, " ").trim()}`
      const prev = this.emptyOutputStreakBySession.get(sessionID)
      const count = prev && prev.sig === sig ? prev.count + 1 : 1
      this.emptyOutputStreakBySession.set(sessionID, { sig, count })
      if (count >= 4) {
        this.harnessDiagnostics.fireLoopHalts += 1
        this.triggerFireLoopHalt(
          sessionID,
          "empty_output_loop",
          `Shell command "${toolArgs.slice(0, 80)}" returned empty output ${count} consecutive times.`,
          `[FireLoop] Stopped this turn automatically after "${toolArgs.slice(0, 80)}" returned empty output ${count} consecutive times without progress. How would you like to proceed?`
        )
        return
      }
    } else {
      this.emptyOutputStreakBySession.delete(sessionID)
    }

    const verdict = this.fireLoopMonitor.recordEventSync(sessionID, {
      kind: "tool_result",
      toolName,
      toolArgs,
      output,
      failed,
      exitCode,
      createdAtMs: nowMs
    })
    if (verdict.shouldHalt) {
      this.harnessDiagnostics.fireLoopHalts += 1
      const summary = [
        `[FireLoop] Stopped this turn automatically (${verdict.triggerKind ?? "loop"}).`,
        `- ${verdict.summary}`,
        ...(verdict.rootCause ? [`- Root cause: ${verdict.rootCause}`] : []),
        ...(verdict.suggestedNextStep ? [`- Next step: ${verdict.suggestedNextStep}`] : [])
      ].join("\n")
      this.triggerFireLoopHalt(
        sessionID,
        verdict.triggerKind ?? "fire_loop",
        verdict.rootCause || verdict.summary,
        summary
      )
    }
  }

  private beginActiveTurn(sessionId: string, autonomous = false): void {
    this.managedSessions.add(sessionId)
    this.activeSessions.add(sessionId)
    if (autonomous) {
      this.autonomousSessions.add(sessionId)
    } else {
      this.autonomousSessions.delete(sessionId)
    }
    this.acknowledgedSessions.delete(sessionId)
    const activeModel =
      this.sessionModel.get(sessionId) ?? (this.lastRequestedModel || this.selectedModel)
    this.turnPerfBySession.set(sessionId, {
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
    this.fireLoopMonitor.resetRunSync(sessionId)
    this.fireLoopHaltedSessions.delete(sessionId)
    this.fireLoopHaltReasonBySession.delete(sessionId)
    this.fireLoopHaltSummaryBySession.delete(sessionId)
    this.fireLoopReplyEmittedSessions.delete(sessionId)
    this.emptyOutputStreakBySession.delete(sessionId)
    const prev = this.activeTurnDoneBySession.get(sessionId)
    if (prev) {
      prev.resolve()
    }
    let resolveFn: () => void = () => {}
    const promise = new Promise<void>((resolve) => {
      resolveFn = resolve
    })
    this.activeTurnDoneBySession.set(sessionId, { promise, resolve: resolveFn })
  }

  /** @internal */ recordHttpTurnTelemetry(telemetry: PsionicTurnTelemetry): void {
    const sid = telemetry.sessionId || this.activeSessionId || ""
    if (!sid) return
    const acc = this.turnPerfBySession.get(sid)
    if (!acc) return
    if (acc.llmCalls === 0) {
      acc.firstTtftMs = Math.max(0, Math.round(telemetry.prefillMs))
    }
    acc.llmCalls += 1
    acc.sumDecodeMs += Math.max(1, Math.round(telemetry.decodeMs))
    acc.sumOutputTokens += Math.max(0, Math.round(telemetry.completionTokens))
    acc.sumReasoningTokens += Math.max(0, Math.round(telemetry.reasoningTokens))
    if (telemetry.reasoningTokens > 0) {
      this.latestStepReasoningTokensBySession.set(sid, Math.round(telemetry.reasoningTokens))
    }
    if (telemetry.promptTokens > 0) acc.promptTokens = telemetry.promptTokens
    if (telemetry.cachedTokens > 0) acc.cachedTokens = telemetry.cachedTokens
    if (telemetry.dsparkActive) acc.dsparkActive = true
    if (telemetry.avgAccept !== undefined) acc.avgAccept = telemetry.avgAccept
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

  /** @internal */ recordTurnDeltaTiming(sessionId: string): void {
    const sid = sessionId || this.activeSessionId || ""
    if (!sid) return
    const acc = this.turnPerfBySession.get(sid)
    if (!acc) return
    const now = performance.now()
    if (acc.firstDeltaPerfMs === null) acc.firstDeltaPerfMs = now
    acc.lastDeltaPerfMs = now
    acc.deltaChunks += 1
  }

  /** @internal */ finalizeTurnStats(sessionId: string): EngineTurnStats | undefined {
    const sid = sessionId || this.activeSessionId || ""
    if (!sid) return undefined
    const acc = this.turnPerfBySession.get(sid)
    this.turnPerfBySession.delete(sid)
    if (!acc) return undefined

    const model = this.sessionModel.get(sid) ?? acc.model ?? this.selectedModel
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
      this.activeSessions.delete(sessionId)
      this.autonomousSessions.delete(sessionId)
      this.acknowledgedSessions.delete(sessionId)
      this.trackedToolsBySession.delete(sessionId)
      this.fireLoopHaltedSessions.delete(sessionId)
      this.fireLoopHaltReasonBySession.delete(sessionId)
      this.fireLoopHaltSummaryBySession.delete(sessionId)
      this.fireLoopReplyEmittedSessions.delete(sessionId)
      this.emptyOutputStreakBySession.delete(sessionId)
      this.harnessTurnHaltResetter?.(sessionId)
    }
  }

  private resolveTurnDone(sessionId: string): void {
    if (sessionId.length > 0) {
      const entry = this.activeTurnDoneBySession.get(sessionId)
      if (entry) {
        this.activeTurnDoneBySession.delete(sessionId)
        entry.resolve()
      }
    }
  }

  /** @internal */ finishActiveTurn(sessionId?: string): void {
    if (sessionId !== undefined && sessionId.length > 0) {
      this.markTurnInactive(sessionId)
      this.resolveTurnDone(sessionId)
      return
    }
    this.activeSessions.clear()
    this.trackedToolsBySession.clear()
    const entries = Array.from(this.activeTurnDoneBySession.values())
    this.activeTurnDoneBySession.clear()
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
      readonly recall?: ReadonlyArray<EngineRecallPair> | undefined
    }
  ): Effect.Effect<Session.ID, unknown> {
    const self = this
    return Effect.gen(function* () {
      const explicitConvId = opts?.conversationId?.trim() ?? ""
      const convId = explicitConvId.length > 0 ? explicitConvId : self.activeConversationId

      let sessionId: Session.ID | null =
        convId.length > 0
          ? (self.convToSession.get(convId) ?? null)
          : self.activeSessionId && !self.sessionToConv.has(self.activeSessionId)
            ? self.activeSessionId
            : null

      if (!sessionId && convId.length > 0) {
        const listed = yield* oc.sessions
          .list({ directory: AbsolutePath.make(self.cwd), limit: 50 })
          .pipe(Effect.catch(() => Effect.succeed(null)))
        const sessions = listed && Array.isArray(listed.data) ? listed.data : []
        const matched = sessions.find((item) => {
          const meta = item.metadata as Record<string, unknown> | undefined
          return meta?.["openagentsConversationId"] === convId
        })
        if (matched && typeof matched.id === "string") {
          sessionId = Session.ID.make(matched.id)
          self.convToSession.set(convId, sessionId)
          self.sessionToConv.set(sessionId, convId)
        }
      }

      const requestedModel = opts?.model ?? self.selectedModel
      const modelRef = parseModelRef(requestedModel)
      const requestedAgent = opts?.agent?.trim() ?? ""

      if (!sessionId) {
        const autoTitle = self.options.autoTitle === true
        const created = yield* oc.sessions.create({
          location: Location.Ref.make({ directory: AbsolutePath.make(self.cwd) }),
          ...(!autoTitle
            ? { title: convId ? `OpenAgents ${convId.slice(0, 12)}` : "OpenAgents" }
            : {}),
          ...(convId ? { metadata: { openagentsConversationId: convId } } : {}),
          ...(requestedAgent.length > 0 ? { agent: Agent.ID.make(requestedAgent) } : {}),
          model: modelRef
        })
        sessionId = created.id
        if (convId.length > 0) {
          self.convToSession.set(convId, sessionId)
          self.sessionToConv.set(sessionId, convId)
        }
      }

      self.managedSessions.add(sessionId)
      self.sessionCwd.set(sessionId, self.cwd)
      self.sessionModel.set(sessionId, requestedModel)
      if (self.activeConversationId === "" || self.activeConversationId === convId) {
        if (convId.length > 0) {
          self.activeConversationId = convId
        }
        self.activeSessionId = sessionId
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
      if (recall.length > 0 && (!convId || !self.seededRecallConversations.has(convId))) {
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
        if (convId) self.seededRecallConversations.add(convId)
      }

      return sessionId
    })
  }

  sendPromptEffect(
    prompt: string,
    opts?: {
      readonly conversationId?: string | undefined
      readonly model?: string | undefined
      readonly agent?: string | undefined
      readonly attachments?: ReadonlyArray<EngineImageAttachment> | undefined
      readonly recall?: ReadonlyArray<EngineRecallPair> | undefined
      readonly delivery?: "steer" | "queue" | undefined
    }
  ): Effect.Effect<void> {
    const self = this
    const targetConvId = opts?.conversationId?.trim() || self.activeConversationId
    const convField = targetConvId.length > 0 ? { conversationId: targetConvId } : {}
    let boundSessionId: Session.ID | null = null
    return Effect.gen(function* () {
      const requestedModel = opts?.model ?? self.selectedModel
      const targetRef = parseModelRef(requestedModel)
      if (
        self.requireAuth &&
        !self.authHeader &&
        targetRef.providerID !== PSIONIC_PROVIDER_ID &&
        targetRef.providerID !== SUBQ_PROVIDER_ID &&
        targetRef.providerID !== FIREWORKS_PROVIDER_ID
      ) {
        self.emit({
          kind: "ended",
          ending: "auth_required",
          text: "Sign in to OpenAgents to send messages.",
          ...convField
        })
        return
      }
      self.lastRequestedModel = requestedModel

      const oc = yield* self.startEffect
      const sessionID = yield* self.ensureSessionEffect(oc, {
        conversationId: targetConvId || undefined,
        model: opts?.model,
        agent: opts?.agent,
        recall: opts?.recall
      })
      boundSessionId = sessionID

      const files = (opts?.attachments ?? [])
        .filter((att) => att.data.trim().length > 0 && att.mimeType.trim().length > 0)
        .slice(0, 4)
        .map((att, idx) => {
          const mime = att.mimeType.trim().toLowerCase()
          const b64 = normalizeBase64ForAttachment(att.data)
          return {
            uri: `data:${mime};base64,${b64}`,
            source: { type: "inline" as const },
            name: att.name?.trim() || `image-${idx + 1}.png`
          }
        })

      const noteKey = targetConvId || "__default__"
      const queuedNotes = self.pendingExternalContextNotesByConv.get(noteKey)
      let effectivePrompt = prompt
      if (queuedNotes && queuedNotes.length > 0) {
        self.pendingExternalContextNotesByConv.delete(noteKey)
        effectivePrompt = `${queuedNotes.join("\n\n")}\n\n${prompt}`
      }

      self.beginActiveTurn(sessionID)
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
            self.markTurnInactive(boundSessionId)
          }
          self.emit({
            kind: "ended",
            ending: "error",
            text: err instanceof Error ? err.message : String(err),
            ...convField
          })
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
      readonly attachments?: ReadonlyArray<EngineImageAttachment> | undefined
      readonly recall?: ReadonlyArray<EngineRecallPair> | undefined
      readonly delivery?: "steer" | "queue" | undefined
    }
  ): Promise<void> {
    await Effect.runPromise(this.sendPromptEffect(prompt, opts))
  }

  steerEffect(text: string): Effect.Effect<void, unknown> {
    const self = this
    return Effect.gen(function* () {
      if (!self.opencode || !self.activeSessionId) return
      const sidStr = String(self.activeSessionId)
      self.autonomousSessions.delete(sidStr)
      self.acknowledgedSessions.delete(sidStr)
      const phase = self.activeStreamPhaseBySession.get(sidStr)
      const canceller = self.activeStreamCancellerBySession.get(sidStr)
      if (canceller && (phase === "no_output" || phase === "thinking")) {
        self.preemptedSteerSessions.add(sidStr)
        self.harnessDiagnostics.steerPreemptions += 1
        self.activeStreamCancellerBySession.delete(sidStr)
        self.activeStreamPhaseBySession.delete(sidStr)
        try {
          canceller()
        } catch {
          // ignore stream abort errors
        }
        yield* self.opencode.sessions
          .wait({ sessionID: self.activeSessionId })
          .pipe(Effect.timeoutOption(Duration.millis(500)), Effect.ignore)
        self.preemptedSteerSessions.delete(sidStr)
      }
      yield* self.opencode.sessions.prompt({
        sessionID: self.activeSessionId,
        text,
        delivery: "steer"
      })
    })
  }

  async steer(text: string): Promise<void> {
    await Effect.runPromise(this.steerEffect(text))
  }

  interruptEffect(conversationId?: string): Effect.Effect<void> {
    const self = this
    return Effect.gen(function* () {
      if (!self.opencode) return
      const clean = conversationId?.trim() ?? ""
      const target =
        clean.length > 0 ? (self.convToSession.get(clean) ?? null) : self.activeSessionId
      if (!target) return
      yield* self.opencode.sessions
        .interrupt({ sessionID: target, resume: false })
        .pipe(Effect.ignore)
    })
  }

  async interrupt(conversationId?: string): Promise<void> {
    await Effect.runPromise(this.interruptEffect(conversationId))
  }

  interruptAllEffect(): Effect.Effect<void> {
    const self = this
    return Effect.gen(function* () {
      if (!self.opencode) return
      const targets = new Set<string>(self.activeSessions)
      if (self.activeSessionId) {
        targets.add(self.activeSessionId)
      }
      for (const sid of targets) {
        yield* self.opencode.sessions
          .interrupt({ sessionID: Session.ID.make(sid), resume: false })
          .pipe(Effect.ignore)
      }
    })
  }

  async interruptAll(): Promise<void> {
    await Effect.runPromise(this.interruptAllEffect())
  }


  async prewarmInferenceConnection(opts?: {
    readonly force?: boolean
    readonly model?: string
  }): Promise<InferencePrewarmResult> {
    return prewarmInferenceConnectionFn.call(this as unknown as OpenAgentsEngineInternals, opts)
  }

  private bootEffect(): Effect.Effect<OpenCode.Interface, Error> {
    return bootEffectFn.call(this as unknown as OpenAgentsEngineInternals)
  }

  /** @internal */
  waitForProviderReady(oc: OpenCode.Interface): Effect.Effect<void> {
    return waitForProviderReadyFn.call(this as unknown as OpenAgentsEngineInternals, oc)
  }

  /** @internal */
  snapshotSubagent(sub: TrackedSubagentState): EngineSubagentSnapshot {
    return snapshotSubagentFn.call(this as unknown as OpenAgentsEngineInternals, sub)
  }

  /** @internal */
  detailSubagent(sub: TrackedSubagentState): EngineSubagentDetail {
    return detailSubagentFn.call(this as unknown as OpenAgentsEngineInternals, sub)
  }

  /** @internal */
  belongsToActiveSession(parentSessionId: string): boolean {
    return belongsToActiveSessionFn.call(this as unknown as OpenAgentsEngineInternals, parentSessionId)
  }

  /** @internal */
  upsertSubagent(
    id: string,
    patch: Parameters<OpenAgentsEngineInternals["upsertSubagent"]>[1]
  ): TrackedSubagentState {
    return upsertSubagentFn.call(this as unknown as OpenAgentsEngineInternals, id, patch)
  }

  /** @internal */
  emitSubagentUpdateIfActive(sub: TrackedSubagentState): void {
    emitSubagentUpdateIfActiveFn.call(this as unknown as OpenAgentsEngineInternals, sub)
  }

  /** @internal */
  emitSubagentActivityIfActive(sub: TrackedSubagentState, delta: EngineSubagentActivityDelta): void {
    emitSubagentActivityIfActiveFn.call(this as unknown as OpenAgentsEngineInternals, sub, delta)
  }

  /** @internal */
  closeSubagentRunningThoughts(sub: TrackedSubagentState, nowMs: number): void {
    closeSubagentRunningThoughtsFn.call(this as unknown as OpenAgentsEngineInternals, sub, nowMs)
  }

  /** @internal */
  promoteSubagentInterimReply(sub: TrackedSubagentState): void {
    promoteSubagentInterimReplyFn.call(this as unknown as OpenAgentsEngineInternals, sub)
  }

  /** @internal */
  handleSubagentEvent(
    sub: TrackedSubagentState,
    eventType: string,
    data: Record<string, unknown>
  ): void {
    handleSubagentEventFn.call(this as unknown as OpenAgentsEngineInternals, sub, eventType, data)
  }

  /** @internal */
  handleOpenCodeEvent(event: { readonly type: string; readonly data: unknown }): void {
    handleOpenCodeEventFn.call(this as unknown as OpenAgentsEngineInternals, event)
  }

  async replyPermission(
    requestId: string,
    decision: "once" | "always" | "reject",
    sessionId?: string,
    message?: string
  ): Promise<boolean> {
    return replyPermissionFn.call(this as unknown as OpenAgentsEngineInternals, requestId, decision, sessionId, message)
  }

  async replyQuestion(
    formId: string,
    answer: Record<string, string | ReadonlyArray<string>>,
    sessionId?: string
  ): Promise<boolean> {
    return replyQuestionFn.call(this as unknown as OpenAgentsEngineInternals, formId, answer, sessionId)
  }

  getConfigFilePath(): string {
    return getConfigFilePathFn.call(this as unknown as OpenAgentsEngineInternals)
  }

  async compactSession(): Promise<{ readonly ok: boolean; readonly error?: string }> {
    return compactSessionFn.call(this as unknown as OpenAgentsEngineInternals)
  }

  async forkSession(): Promise<{ readonly ok: boolean; readonly sessionId?: string; readonly error?: string }> {
    return forkSessionFn.call(this as unknown as OpenAgentsEngineInternals)
  }

  async revertLastTurn(includeFiles = true): Promise<{ readonly ok: boolean; readonly error?: string }> {
    return revertLastTurnFn.call(this as unknown as OpenAgentsEngineInternals, includeFiles)
  }

  async exportSessionMarkdown(): Promise<{ readonly ok: boolean; readonly markdown: string; readonly error?: string }> {
    return exportSessionMarkdownFn.call(this as unknown as OpenAgentsEngineInternals)
  }

  async listSavedPermissions(): Promise<
    ReadonlyArray<{ readonly id: string; readonly action: string; readonly resource: string }>
  > {
    return listSavedPermissionsFn.call(this as unknown as OpenAgentsEngineInternals)
  }

  async removeSavedPermission(id: string): Promise<boolean> {
    return removeSavedPermissionFn.call(this as unknown as OpenAgentsEngineInternals, id)
  }

  async listMcpServers(): Promise<
    ReadonlyArray<{ readonly name: string; readonly status: string; readonly error: string }>
  > {
    return listMcpServersFn.call(this as unknown as OpenAgentsEngineInternals)
  }

  async toggleMcpServer(name: string, connect: boolean): Promise<{ readonly ok: boolean; readonly error?: string }> {
    return toggleMcpServerFn.call(this as unknown as OpenAgentsEngineInternals, name, connect)
  }

  async askSideQuestion(
    question: string
  ): Promise<{ readonly ok: boolean; readonly answer: string; readonly error?: string }> {
    return askSideQuestionFn.call(this as unknown as OpenAgentsEngineInternals, question)
  }

  /** @internal */
  persistSessionTranscriptMirrorEffect(
    oc: OpenCode.Interface,
    sid: Session.ID,
    knownParentSessionId?: string
  ): Effect.Effect<void, never> {
    return persistSessionTranscriptMirrorEffectFn.call(
      this as unknown as OpenAgentsEngineInternals,
      oc,
      sid,
      knownParentSessionId
    )
  }

  waitForIdleEffect(conversationId?: string): Effect.Effect<void, unknown> {
    return waitForIdleEffectFn.call(this as unknown as OpenAgentsEngineInternals, conversationId)
  }

  async waitForIdle(conversationId?: string): Promise<void> {
    return waitForIdleFn.call(this as unknown as OpenAgentsEngineInternals, conversationId)
  }

  async waitForIdleTree(conversationId?: string): Promise<void> {
    return waitForIdleTreeFn.call(this as unknown as OpenAgentsEngineInternals, conversationId)
  }

  async getSessionContext(sessionId?: Session.ID): Promise<ReadonlyArray<unknown>> {
    return getSessionContextFn.call(this as unknown as OpenAgentsEngineInternals, sessionId)
  }

  /** @internal */
  async resolveParentSessionId(
    oc: OpenCode.Interface,
    conversationId?: string,
    knownChildIds?: ReadonlyArray<string>
  ): Promise<Session.ID | null> {
    return resolveParentSessionIdFn.call(
      this as unknown as OpenAgentsEngineInternals,
      oc,
      conversationId,
      knownChildIds
    )
  }

  async getSubagentDetail(childSessionId: string): Promise<EngineSubagentDetail | null> {
    return getSubagentDetailFn.call(this as unknown as OpenAgentsEngineInternals, childSessionId)
  }

  async hydrateSubagentsForConversation(
    conversationId?: string,
    knownChildIds?: ReadonlyArray<string>
  ): Promise<ReadonlyArray<EngineSubagentDetail>> {
    return hydrateSubagentsForConversationFn.call(
      this as unknown as OpenAgentsEngineInternals,
      conversationId,
      knownChildIds
    )
  }

  /** @internal */
  async syncBackgroundParentWakeups(
    parentSessionId: string,
    knownConversationId: string,
    notify: boolean
  ): Promise<void> {
    return syncBackgroundParentWakeupsFn.call(
      this as unknown as OpenAgentsEngineInternals,
      parentSessionId,
      knownConversationId,
      notify
    )
  }

  async listSubagents(): Promise<ReadonlyArray<EngineSubagentDetail>> {
    return listSubagentsFn.call(this as unknown as OpenAgentsEngineInternals)
  }

  async stopSubagent(childSessionId: string): Promise<{ readonly ok: boolean; readonly error?: string }> {
    return stopSubagentFn.call(this as unknown as OpenAgentsEngineInternals, childSessionId)
  }

  async sendSubagentMessage(
    childSessionId: string,
    text: string
  ): Promise<{ readonly ok: boolean; readonly error?: string }> {
    return sendSubagentMessageFn.call(this as unknown as OpenAgentsEngineInternals, childSessionId, text)
  }

  /** @internal */
  snapshotBackgroundJob(job: TrackedBackgroundJobState): EngineBackgroundJobSnapshot {
    return snapshotBackgroundJobFn.call(this as unknown as OpenAgentsEngineInternals, job)
  }

  /** @internal */
  detailBackgroundJob(job: TrackedBackgroundJobState): EngineBackgroundJobDetail {
    return detailBackgroundJobFn.call(this as unknown as OpenAgentsEngineInternals, job)
  }

  /** @internal */
  findBackgroundJobByShellId(shellId: string): TrackedBackgroundJobState | null {
    return findBackgroundJobByShellIdFn.call(this as unknown as OpenAgentsEngineInternals, shellId)
  }

  /** @internal */
  recordShellInfo(info: Record<string, unknown>): void {
    recordShellInfoFn.call(this as unknown as OpenAgentsEngineInternals, info)
  }

  /** @internal */
  upsertBackgroundJob(
    id: string,
    patch: Parameters<OpenAgentsEngineInternals["upsertBackgroundJob"]>[1]
  ): TrackedBackgroundJobState {
    return upsertBackgroundJobFn.call(this as unknown as OpenAgentsEngineInternals, id, patch)
  }

  /** @internal */
  upsertBackgroundJobFromInfo(
    info: Record<string, unknown>,
    kind: EngineBackgroundJobKind
  ): TrackedBackgroundJobState | null {
    return upsertBackgroundJobFromInfoFn.call(this as unknown as OpenAgentsEngineInternals, info, kind)
  }

  /** @internal */
  syncBackgroundShellTerminalMirror(job: TrackedBackgroundJobState): void {
    syncBackgroundShellTerminalMirrorFn.call(this as unknown as OpenAgentsEngineInternals, job)
  }

  /** @internal */
  emitBackgroundJobUpdate(job: TrackedBackgroundJobState): void {
    emitBackgroundJobUpdateFn.call(this as unknown as OpenAgentsEngineInternals, job)
  }

  /** @internal */
  async fetchShellMetaAndTail(oc: OpenCode.Interface, job: TrackedBackgroundJobState): Promise<void> {
    return fetchShellMetaAndTailFn.call(this as unknown as OpenAgentsEngineInternals, oc, job)
  }

  /** @internal */
  async refreshShellJobMetadataAndTail(jobId: string): Promise<void> {
    return refreshShellJobMetadataAndTailFn.call(this as unknown as OpenAgentsEngineInternals, jobId)
  }

  async hydrateJobsForConversation(
    conversationId?: string
  ): Promise<ReadonlyArray<EngineBackgroundJobSnapshot>> {
    return hydrateJobsForConversationFn.call(this as unknown as OpenAgentsEngineInternals, conversationId)
  }

  async listJobs(): Promise<ReadonlyArray<EngineBackgroundJobSnapshot>> {
    return listJobsFn.call(this as unknown as OpenAgentsEngineInternals)
  }

  async getJobDetail(jobId: string): Promise<EngineBackgroundJobDetail | null> {
    return getJobDetailFn.call(this as unknown as OpenAgentsEngineInternals, jobId)
  }

  async stopJob(jobId: string): Promise<{ readonly ok: boolean; readonly error?: string }> {
    return stopJobFn.call(this as unknown as OpenAgentsEngineInternals, jobId)
  }

  getActiveLspServiceCount(): number {
    return getActiveLspServiceCountFn.call(this as unknown as OpenAgentsEngineInternals)
  }

  getActiveLspProcessCount(): number {
    return getActiveLspProcessCountFn.call(this as unknown as OpenAgentsEngineInternals)
  }

  closeEffect(): Effect.Effect<void> {
    return closeEffectFn.call(this as unknown as OpenAgentsEngineInternals)
  }

  async close(): Promise<void> {
    return closeFn.call(this as unknown as OpenAgentsEngineInternals)
  }
}
