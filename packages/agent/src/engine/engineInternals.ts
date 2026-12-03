import type { OpenCode } from "@opencode/sdk/effect"
import type { Session } from "@opencode/schema"
import type { Effect, Scope } from "effect"
import type { DynamicToolRegistry } from "../dynamicTools.ts"
import type { FireLoopMonitorApi } from "../FireLoopMonitor.ts"
import type { LspWorkspaceManager } from "../lspNamespace.ts"
import type { OaHarnessDiagnostics } from "../oaHarnessCore.ts"
import type { ActiveProviderAndContext } from "../oaWorkerHarnessPlugin.ts"
import type { PsionicTurnTelemetry } from "../psionicProviderPlugin.ts"
import type { OlmicroShadowSidecarCoordinator } from "../sidecars/olmicroLayer2Sidecars.ts"
import type {
  TrackedBackgroundJobState,
  TrackedShellMeta,
  TrackedSubagentState,
  TrackedToolCall
} from "./engineHelpers.ts"
import type {
  EngineBackgroundJobDetail,
  EngineBackgroundJobKind,
  EngineBackgroundJobSnapshot,
  EngineBackgroundJobStatus,
  EngineSubagentActivityDelta,
  EngineSubagentDetail,
  EngineSubagentSnapshot,
  EngineTurnStats,
  EngineUsageSnapshot,
  ExternalSubagentAdapter,
  ExternalSubagentEvent,
  InferencePrewarmResult,
  OpenAgentsEngineEvent,
  OpenAgentsEngineOptions
} from "./engineTypes.ts"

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
  sumRequestRawBytes: number
  sumRequestWireBytes: number
  sumCompressMs: number
  model: string
  usageOutputTokens: number
  usageReasoningTokens: number
  usagePromptTokens: number
  usageCachedTokens: number
}

export interface OpenAgentsEngineInternals {
  readonly options: OpenAgentsEngineOptions
  readonly apiOrigin: string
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
  pinnedContext: string
  timezoneOverride: string

  hostScope: Scope.Closeable | null
  opencode: OpenCode.Interface | null
  bootPromise: Promise<OpenCode.Interface> | null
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
  readonly manualCompactionSessions: Set<string>
  readonly manualCompactionWaiters: Map<string, () => void>
  readonly fireLoopMonitor: FireLoopMonitorApi
  readonly fireLoopHaltedSessions: Set<string>
  readonly fireLoopHaltReasonBySession: Map<string, string>
  readonly fireLoopHaltSummaryBySession: Map<string, string>
  readonly fireLoopReplyEmittedSessions: Set<string>
  readonly emptyOutputStreakBySession: Map<string, { sig: string; count: number }>
  readonly samplingRepeatBumpLevelBySession: Map<string, 1 | 2>
  readonly activeStreamPhaseBySession: Map<
    string,
    "no_output" | "thinking" | "tool_call" | "streaming"
  >
  readonly activeStreamCancellerBySession: Map<string, () => void>
  readonly preemptedSteerSessions: Set<string>
  readonly latestStepReasoningTokensBySession: Map<string, number>
  readonly pendingApprovalSessions: Set<string>
  harnessTurnHaltResetter: ((sessionID: string) => void) | null
  localTelemetry: PsionicTurnTelemetry | null
  readonly lastPrewarmAtByEndpoint: Map<string, number>
  readonly inFlightPrewarmByEndpoint: Map<string, Promise<InferencePrewarmResult>>
  readonly turnPerfBySession: Map<string, TurnPerfState>
  usage: EngineUsageSnapshot

  start(): Promise<OpenCode.Interface>
  setAuthHeader(header: string | null): void
  closeEffect(): Effect.Effect<void>
  waitForIdle(conversationId?: string): Promise<void>
  getSubagentDetail(childSessionId: string): Promise<EngineSubagentDetail | null>
  hydrateSubagentsForConversation(conversationId?: string, knownChildIds?: ReadonlyArray<string>): Promise<ReadonlyArray<EngineSubagentDetail>>
  hydrateJobsForConversation(conversationId?: string): Promise<ReadonlyArray<EngineBackgroundJobSnapshot>>
  emit(event: OpenAgentsEngineEvent): void
  emitExternalSubagentEvent(event: ExternalSubagentEvent): void
  findExternalSubagentAdapter(subagentId: string): ExternalSubagentAdapter | null
  resolveActiveProviderAndContext(sessionID?: string): ActiveProviderAndContext
  waitForProviderReady(oc: OpenCode.Interface): Effect.Effect<void>
  resolveConversationForSession(sessionID: string): string
  getTrackedTools(sessionID: string): Map<string, TrackedToolCall>
  emitFireLoopSummaryReplyOnce(
    sessionID: string,
    convField: { readonly conversationId?: string }
  ): void
  triggerFireLoopHalt(
    sessionID: string,
    triggerKind: string,
    reason: string,
    summary: string
  ): void
  evaluateEngineFireLoopToolOutcome(
    sessionID: string,
    toolName: string,
    toolArgs: string,
    output: string,
    failed: boolean,
    exitCode: number,
    nowMs: number
  ): void
  beginActiveTurn(sessionId: string, autonomous?: boolean): void
  recordHttpTurnTelemetry(telemetry: PsionicTurnTelemetry): void
  recordTurnDeltaTiming(sessionId: string): void
  finalizeTurnStats(sessionId: string): EngineTurnStats | undefined
  markTurnInactive(sessionId: string): void
  resolveTurnDone(sessionId: string): void
  finishActiveTurn(sessionId?: string): void
  snapshotSubagent(sub: TrackedSubagentState): EngineSubagentSnapshot
  detailSubagent(sub: TrackedSubagentState): EngineSubagentDetail
  belongsToActiveSession(parentSessionId: string): boolean
  upsertSubagent(
    id: string,
    patch: Partial<Omit<TrackedSubagentState, "id">>
  ): TrackedSubagentState
  emitSubagentUpdateIfActive(sub: TrackedSubagentState): void
  emitSubagentActivityIfActive(sub: TrackedSubagentState, delta: EngineSubagentActivityDelta): void
  closeSubagentRunningThoughts(sub: TrackedSubagentState, nowMs: number): void
  promoteSubagentInterimReply(sub: TrackedSubagentState): void
  handleSubagentEvent(
    sub: TrackedSubagentState,
    eventType: string,
    data: Record<string, unknown>
  ): void
  handleOpenCodeEvent(event: { readonly type: string; readonly data: unknown }): void
  persistSessionTranscriptMirrorEffect(
    oc: OpenCode.Interface,
    sid: Session.ID,
    knownParentSessionId?: string
  ): Effect.Effect<void, never>
  waitForIdleEffect(conversationId?: string): Effect.Effect<void, unknown>
  getSessionContext(sessionId?: Session.ID): Promise<ReadonlyArray<unknown>>
  resolveParentSessionId(
    oc: OpenCode.Interface,
    conversationId?: string,
    knownChildIds?: ReadonlyArray<string>
  ): Promise<Session.ID | null>
  syncBackgroundParentWakeups(
    parentSessionId: string,
    knownConversationId: string,
    notify: boolean
  ): Promise<void>
  snapshotBackgroundJob(job: TrackedBackgroundJobState): EngineBackgroundJobSnapshot
  detailBackgroundJob(job: TrackedBackgroundJobState): EngineBackgroundJobDetail
  findBackgroundJobByShellId(shellId: string): TrackedBackgroundJobState | null
  recordShellInfo(info: Record<string, unknown>): void
  upsertBackgroundJob(
    id: string,
    patch: {
      readonly sessionId?: string | undefined
      readonly conversationId?: string | undefined
      readonly kind: EngineBackgroundJobKind
      readonly status: EngineBackgroundJobStatus
      readonly title?: string | undefined
      readonly command?: string | undefined
      readonly cwd?: string | undefined
      readonly shellId?: string | undefined
      readonly path?: string | undefined
      readonly model?: string | undefined
      readonly outputPath?: string | undefined
      readonly output?: string | undefined
      readonly outputBytes?: number | undefined
      readonly outputTruncated?: boolean | undefined
      readonly tailPreview?: string | undefined
      readonly exitCode?: number | null | undefined
      readonly signal?: string | undefined
      readonly startedAtMs?: number | undefined
      readonly endedAtMs?: number | null | undefined
    }
  ): TrackedBackgroundJobState
  upsertBackgroundJobFromInfo(
    info: Record<string, unknown>,
    kind: EngineBackgroundJobKind
  ): TrackedBackgroundJobState | null
  syncBackgroundShellTerminalMirror(job: TrackedBackgroundJobState): void
  emitBackgroundJobUpdate(job: TrackedBackgroundJobState): void
  fetchShellMetaAndTail(oc: OpenCode.Interface, job: TrackedBackgroundJobState): Promise<void>
  refreshShellJobMetadataAndTail(jobId: string): Promise<void>
}
