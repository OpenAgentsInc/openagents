export * from "@openagentsinc/agent/psionic-engine/turn/turnHelpers.ts"
import {
  type ChatSessionStats,
  type DisablePersistentResult,
  type EnablePersistentResult,
  type Qwen4WorkspaceContextTracker,
  type RichToolCallResultMetadata
} from "@openagentsinc/agent/psionic-engine/turn/turnHelpers.ts"
/**
 * Shared `ChatSession` option types, exported pure helpers (loop detection, bash inspection
 * classifier, harness metric merging, round effort resolution, malformed tool-call sanitization),
 * and `TurnLoopHost` contract.
 */
import crypto from "node:crypto"
import type {
  CapabilityProvenanceItem,
  ResolvedPluginSnapshot
} from "@openagentsinc/shared/plugin-vnext.ts"
import type { DecisionEndpoint } from "@openagentsinc/agent/providers/systemOneDecision.ts"
import type { SessionContainerBinding } from "@openagentsinc/agent/sandbox/containerToolRouter.ts"
import type { ShellOutputWatchdog } from "@openagentsinc/agent/sandbox/shellOutputWatchdog.ts"
import type * as Effect from "effect/Effect"
import { cloudCapabilities } from "#capabilities/cloud"
import { tbenchCapabilities } from "#capabilities/tbench"
import type { CustomAgentProfile } from "../agents/customProfiles.ts"
import type { ImplicitTeamManager } from "../agents/team.ts"
import type { OpenAgentsStoredAuth } from "../auth/openagentsAuth.ts"
import type { CloudOtelExporterLike } from "../capabilities/cloud.types.ts"
import type { SessionDelegationHost } from "../capabilities/delegates.types.ts"
import type { SessionTraceSellerHost } from "../capabilities/traceSeller.types.ts"
import {
  makeAgentId,
  makeSessionId,
  type AgentId,
  type SessionId,
  type TurnId
} from "../contracts/ids.ts"
import { isWorkspaceTrustFeatureEnabled } from "../features.ts"
import type { HookDefinition, HookReloadResult } from "../hooks/index.ts"
import type { McpManager } from "../mcp/client.ts"
import {
  createPeriodicConsolidationScheduler,
  MemoryConsolidator,
  type LegacyMemoryEntry,
  type LocalLlmMemoryCaller,
  type MemoryConsolidatorOptions,
  type PeriodicConsolidationScheduler
} from "../memory/index.ts"
import type { DoctorReport, RunDoctorChecksOptions } from "../modes/doctorCli.ts"
import type { OutputStyleDefinition } from "../outputStyles/loader.ts"
import {
  loadLocalEnterpriseManagedPolicySync,
  type EnterpriseManagedPolicy,
  type ModelGovernanceCheckResult
} from "../policy/managedPolicy.ts"
import type { RemoteControlStatus } from "../remote/remoteControl.ts"
import { CronScheduler } from "../runtime/scheduler.ts"
import {
  getActiveCliSettingsContext,
  loadSettingsCascade,
  type PsionicSettings,
  type SettingsCascadeResult
} from "../runtime/settingsCascade.ts"
import { TaskRuntime } from "../runtime/taskRuntime.ts"
import { isWorkspaceTrusted } from "../runtime/trust.ts"
import type {
  DiscoveredCustomCommand,
  DiscoveredSkillEntry,
  InvokedSkillSource
} from "../skills/discovery.ts"
import type { UserSkillMention } from "../skills/mentions.ts"
import type { TrustedSkillProvenance } from "../permissions/trustedSkills.ts"
import type { TurnSkillsPreFlightResult } from "./turnSkillsPipeline.ts"
import type { ContainerTacticProfile } from "../systemone/containerTactics.ts"
import type { PolicyManifest } from "../systemone/manifest.ts"
import type { TaskRouteDecision } from "../systemone/router.ts"
import type { DiscoveredGotchaFile, ToolSurfaceMode } from "../systemone/toolSurface.ts"
import type { TurnBriefingResult } from "../systemone/turnBriefing.ts"
import { PromptCacheTracker } from "../telemetry/cacheForensics.ts"
import { CostLedger } from "../telemetry/costLedger.ts"
import type { LazyOtlpExporter } from "../telemetry/otel.ts"
import type { AskUserQuestionHandler } from "../tools/askUserQuestionTool.ts"
import type { SessionAccentColor } from "../tools/configTool.ts"
import { TodoStore, type WebFetchDnsLookup } from "../tools/extraTools.ts"
import type { SessionLspBridge } from "../tools/lspTools.ts"
import type { CreateReadPdfToolOptions } from "@openagentsinc/agent/tools/readPdf.ts"
import { SleepWakeupBus } from "../runtime/sleepWakeupBus.ts"
import {
  createSyntheticOutputTool,
  TaskDagStore,
  type JsonSchemaObject
} from "../tools/taskDagTools.ts"
import type { CreateWebSearchToolOptions } from "../tools/webSearchTool.ts"
import { FileStateCache, type WorkspaceTool } from "../tools/workspaceTools.ts"
import type { MainSessionWorktreeManager } from "../tools/worktreeTools.ts"
import type {
  WorkspaceCorpusManager,
  WorkspaceCorpusManagerOptions
} from "./workspaceCorpusManager.ts"
import { resolveWorkflowsRoot } from "../workflows/journal.ts"
import type {
  AttachmentMcpServerState,
  TurnAttachmentTracker,
  TurnStartAttachmentResult
} from "./attachments.ts"
import type { CommandSessionAdapter } from "./commandRegistry.ts"
import type { CompactionHostState, MidTurnCompactionOptions } from "./compaction.ts"
import type { EditAutoRepairCaller } from "./editAutoRepair.ts"
import {
  DEFAULT_MAX_TOOL_ROUNDS,
  normalizeConfiguredRoundCeiling,
  type StallWatchdogOptions
} from "./stallWatchdog.ts"
import type { TtsrCoordinatorOptions } from "./ttsrRules.ts"
import type { ContextBreakdownReport } from "./contextBreakdown.ts"
import {
  DecisionAuditStore,
  resolveInitialDecisionGateSettings,
  type DecisionGateSettings
} from "./decisionGate.ts"
import { GoalStore } from "./goalMode.ts"
import {
  getCachedPsionicHealthGenerate,
  getCachedPsionicServerInfo,
  type PsionicHealthGenerateResult,
  type PsionicServerInfo
} from "./localPsionic.ts"
import type { NestedInstructionTracker } from "./instructions.ts"
import { PsionicMemoryStore } from "./memoryStore.ts"
import type { MicroCompactResult, MicroCompactState } from "./compaction.ts"
import {
  enforcePermissionFloor,
  normalizeToolApprovalDecision,
  type AgentPermissionMode,
  type PermissionDecision,
  type PermissionRule,
  type StructuredToolApprovalHandler,
  type ToolApprovalHandler
} from "./permissions.ts"
import {
  type AbortedTurnCommitResult,
  type AvailableModelOption,
  type ChatEndpoint,
  type ChatImageAttachment,
  type ChatMessage,
  type ExecutionMode,
  type ProviderRetryNotice,
  type ProviderRetryOptions,
  type ReasoningEffortProfile
} from "./provider.ts"
import { RsiLoopStore } from "./rsiMode.ts"
import type { MailboxApprovalConfig, SessionHooksBridge } from "./sessionHooksBridge.ts"
import {
  PsionicSpeculativeCompactionController,
  type PsionicSpeculativeCompactionOptions
} from "./speculativeCompaction.ts"
import { ContentReplacementState } from "./toolOutputSpill.ts"
import type { SessionTranscriptWriter } from "./transcript.ts"
import {
  TurnSnapshotStore,
  type RewindMode,
  type RewindSelector,
  type TurnRewindResult
} from "./turnSnapshots.ts"
import type { LiveSteeringChannel, LiveSteeringQueue } from "./liveSteering.ts"
export function toLegacyToolApprovalHandler(
  handler: StructuredToolApprovalHandler | undefined
): ToolApprovalHandler | undefined {
  if (!handler) return undefined
  return async (request) => normalizeToolApprovalDecision(await handler(request)).kind
}
export function makeInactiveRemoteControlStatus(sessionId: string): RemoteControlStatus {
  return {
    active: false,
    sessionId,
    epoch: 0,
    pendingApprovals: 0,
    activeTurns: 0,
    transport: {
      sessionId,
      connected: false,
      currentEpoch: 0,
      nextOutboundSeq: 0,
      lastAckedSeq: 0,
      lastReceivedSeq: 0,
      bufferedReplayCount: 0,
      pendingBatchCount: 0,
      acceptedInboundCount: 0,
      rejectedStaleEpochCount: 0,
      rejectedEchoCount: 0,
      rejectedDuplicateCount: 0,
      replayedCount: 0,
      batchesUploadedCount: 0
    }
  }
}
export const BUILTIN_LEARNING_OUTPUT_STYLE: OutputStyleDefinition = {
  name: "learning",
  description:
    "Collaborative learning style explaining trade-offs with occasional TODO(human) exercises",
  instructions: [
    "Adopt a collaborative, hands-on learning style.",
    "- Explain key architecture, invariants, and trade-offs alongside code changes.",
    "- For small meaningful decisions or short functions, offer concise `TODO(human)` prompts when helpful.",
    "- Ground every explanation in exact file paths, symbols, and verification commands."
  ].join("\n"),
  keepCodingInstructions: true,
  source: "built-in"
}
export function mergeBuiltinLearningOutputStyle(
  styles: ReadonlyArray<OutputStyleDefinition>
): ReadonlyArray<OutputStyleDefinition> {
  if (styles.some((s) => s.name.toLowerCase() === "learning")) {
    return styles
  }
  const next = [...styles, BUILTIN_LEARNING_OUTPUT_STYLE]
  return next.sort((a, b) => {
    if (a.name.toLowerCase() === "default") return -1
    if (b.name.toLowerCase() === "default") return 1
    return a.name.localeCompare(b.name)
  })
}
export interface ChatSessionOptions {
  readonly depth?: number | undefined
  readonly bareModel?: boolean | undefined
  readonly inheritedActivePluginIds?: ReadonlySet<string> | undefined
  readonly maxToolRounds?: number | undefined
  readonly enableSubagents?: boolean | undefined
  readonly reasoningEffort?: ReasoningEffortProfile | undefined
  readonly subagentModel?: string | undefined
  readonly subagentEffort?: ReasoningEffortProfile | undefined
  readonly persistentMode?: boolean | undefined
  readonly maxGoalContinuations?: number | undefined
  readonly homeDir?: string | undefined
  readonly persistGoal?: boolean | undefined
  readonly decisionSettings?: Partial<DecisionGateSettings> | undefined
  readonly containerTacticProfile?: ContainerTacticProfile | undefined
  readonly turnBudgetMs?: number | undefined
  readonly policyManifest?: PolicyManifest | undefined
  readonly toolSurfaceMode?: ToolSurfaceMode | undefined
  readonly headless?: boolean | undefined
  readonly contextWindowTokens?: number | undefined
  readonly contentReplacementState?: ContentReplacementState | undefined
  readonly spillBaseTmpDir?: string | undefined
  readonly lspBridge?: SessionLspBridge | undefined
  readonly inheritedSkills?: ReadonlyArray<DiscoveredSkillEntry> | undefined
  readonly permissionMode?: AgentPermissionMode | undefined
  readonly permissionModeFloor?: AgentPermissionMode | undefined
  readonly permissionRules?: ReadonlyArray<PermissionRule> | undefined
  readonly loadSettingsPermissions?: boolean | undefined
  readonly agentId?: AgentId | string | undefined
  readonly initialHistory?: ReadonlyArray<ChatMessage> | undefined
  readonly worktreeRoot?: string | undefined
  readonly maxOutputBytes?: number | undefined
  readonly watchdogPollIntervalMs?: number | undefined
  readonly watchdog?: ShellOutputWatchdog | undefined
  readonly fileStateCache?: FileStateCache | undefined
  readonly turnSnapshots?: TurnSnapshotStore | undefined
  readonly goalStore?: GoalStore | undefined
  readonly snapshotDir?: string | undefined
  readonly speculativeCompaction?: PsionicSpeculativeCompactionOptions | undefined
  readonly midTurnCompaction?: MidTurnCompactionOptions | undefined
  readonly memoryDir?: string | undefined
  readonly enableMemory?: boolean | undefined
  readonly enableMemoryExtraction?: boolean | undefined
  readonly enableMemoryConsolidation?: boolean | undefined
  readonly memoryConsolidationOptions?:
    | Partial<Omit<MemoryConsolidatorOptions, "memoryStore">>
    | undefined
  readonly managedInstructionsPath?: string | undefined
  readonly durableCronStorePath?: string | undefined
  readonly cronLeaseDir?: string | undefined
  readonly sleepWakeupBus?: SleepWakeupBus | undefined
  readonly readPdfOptions?: CreateReadPdfToolOptions | undefined
  readonly webSearchOptions?: CreateWebSearchToolOptions | undefined
  readonly enableCodeMode?: boolean | undefined
  readonly codeModeMaxToolCalls?: number | undefined
  readonly trustedWorkspace?: boolean | undefined
  readonly enforceWorkspaceTrust?: boolean | undefined
  readonly cliSettingsFlags?: Partial<PsionicSettings> | undefined
  readonly managedSettingsPath?: string | undefined
  readonly watchSettings?: boolean | undefined
  readonly onSettingsChange?:
    | ((changedFiles: ReadonlyArray<string>, merged: SettingsCascadeResult) => void)
    | undefined
  readonly scrubEnv?: boolean | undefined
  readonly envAllowlist?: ReadonlyArray<string> | undefined
  readonly tasksDir?: string | undefined
  readonly taskRuntime?: TaskRuntime | undefined
  readonly workflowsDir?: string | undefined
  readonly enableBackgroundReviews?: boolean | undefined
  readonly hooks?: ReadonlyArray<HookDefinition> | undefined
  readonly loadSettingsHooks?: boolean | undefined
  readonly trustWorkspaceHooks?: boolean | undefined
  readonly hookFetchImpl?: typeof fetch | undefined
  readonly hookLookupImpl?: WebFetchDnsLookup | undefined
  readonly managedAgentDirs?: ReadonlyArray<string> | undefined
  readonly cliAgentDirs?: ReadonlyArray<string> | undefined
  readonly cliAgentProfiles?: ReadonlyArray<CustomAgentProfile> | undefined
  readonly mcpManager?: McpManager | undefined
  readonly initialOutputStyle?: string | undefined
  readonly allowedToolsPolicy?: ReadonlyArray<string> | undefined
  readonly disallowedToolsPolicy?: ReadonlyArray<string> | undefined
  readonly coordinatorMode?: boolean | undefined
  readonly teamsDir?: string | undefined
  readonly teamId?: string | undefined
  readonly leaderAgentId?: string | undefined
  readonly agentName?: string | undefined
  readonly agentRole?: string | undefined
  readonly registerInTeamDirectory?: boolean | undefined
  readonly mailboxPermissionTimeoutMs?: number | undefined
  readonly mailboxPermissionPollIntervalMs?: number | undefined
  readonly enterprisePolicy?: EnterpriseManagedPolicy | undefined
  readonly costLedger?: CostLedger | undefined
  readonly promptCacheTracker?: PromptCacheTracker | undefined
  readonly otelExporter?: CloudOtelExporterLike | LazyOtlpExporter | undefined
  readonly fallbackModel?: string | undefined
  readonly fallbackEndpoints?: ReadonlyArray<ChatEndpoint> | undefined
  readonly retryOptions?: ProviderRetryOptions | undefined
  readonly onRetry?: ((info: ProviderRetryNotice) => void) | undefined
  readonly commitAbortedTurns?: boolean | undefined
  readonly microCompactEnabled?: boolean | undefined
  readonly enableTurnAttachments?: boolean | undefined
  readonly onAskUserQuestion?: AskUserQuestionHandler | undefined
  readonly worktreeManager?: MainSessionWorktreeManager | undefined
  readonly worktreesBaseDir?: string | undefined
  readonly additionalDirs?: ReadonlyArray<string> | undefined
  readonly sessionName?: string | undefined
  readonly appendSystemPrompt?: string | undefined
  readonly bare?: boolean | undefined
  readonly apiTimeoutMs?: number | undefined
  readonly toolsFilter?: ReadonlyArray<string> | undefined
  readonly activeAgent?: string | undefined
  readonly explicitModel?: boolean | undefined
  readonly inlineAgents?: Readonly<Record<string, unknown>> | undefined
  readonly jsonSchema?: JsonSchemaObject | undefined
  readonly watchSkills?: boolean | undefined
  readonly skillsWatcherDebounceMs?: number | undefined
  readonly adminSkillsDir?: string | null | undefined
  readonly enableLocalLlmMemory?: boolean | undefined
  readonly localLlmMemoryCaller?: LocalLlmMemoryCaller | undefined
  readonly enableEditAutoRepair?: boolean | undefined
  readonly editAutoRepairCaller?: EditAutoRepairCaller | undefined
  readonly stallWatchdog?: StallWatchdogOptions | undefined
  readonly ttsr?: TtsrCoordinatorOptions | undefined
  readonly taskDagDir?: string | undefined
  readonly taskDagStore?: TaskDagStore | undefined
  readonly sessionColor?: SessionAccentColor | undefined
  readonly prefersReducedMotion?: boolean | undefined
  readonly workspaceCorpusOptions?:
    | Partial<Omit<WorkspaceCorpusManagerOptions, "sessionId" | "worktreePath">>
    | undefined
  readonly engineAmbientContext?: import("effect/Context").Context<never> | undefined
  readonly engineParentScope?: import("effect/Scope").Scope | undefined
  readonly engineReplacements?:
    | import("@openagentsinc/shared/effect").LayerNode.Replacements
    | undefined
  readonly runGoalVerificationCommand?:
    | ((
        command: string,
        cwd: string
      ) => Effect.Effect<import("./goalMode.ts").GoalGateCommandOutput>)
    | undefined
  readonly runGoalVerifySubagent?:
    | ((
        req: import("./goalMode.ts").VerifySubagentRequest
      ) => Effect.Effect<import("./goalMode.ts").VerifySubagentOutcome>)
    | undefined
}
export interface StreamTurnOptions {
  readonly signal?: AbortSignal | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly onApprovalRequest?: StructuredToolApprovalHandler | undefined
  readonly onApprovalRequestEffect?:
    | ((
        request: import("./permissions.ts").ToolApprovalRequest
      ) => Effect.Effect<import("./permissions.ts").ToolApprovalResult>)
    | undefined
  readonly images?: ReadonlyArray<ChatImageAttachment> | undefined
  readonly turnBudgetMs?: number | undefined
  readonly commitPartialOnAbort?: boolean | undefined
  readonly liveSteering?: LiveSteeringQueue | LiveSteeringChannel | undefined
  readonly structuredMentions?: ReadonlyArray<UserSkillMention> | undefined
  /**
   * Hard cap on model invocations (LLM round-trips) executed within this turn.
   * When a round completes and would otherwise continue to another model call at
   * `round + 1 >= hardMaxModelRounds`, the turn stops cleanly without issuing
   * an extra synthesis call and invokes `onHardMaxModelRoundsReached`.
   */
  readonly hardMaxModelRounds?: number | undefined
  readonly onHardMaxModelRoundsReached?: (() => void) | undefined
}
export interface TurnLoopHost {
  readonly depth: number
  readonly agentId: AgentId
  readonly workspaceSessionId: SessionId
  readonly spillSessionId: SessionId
  readonly spillBaseTmpDir: string | undefined
  readonly maxToolRounds: number
  readonly turnBudgetMs: number | undefined
  readonly apiTimeoutMs: number | undefined
  readonly homeDir: string | undefined
  readonly worktreeRoot: string | undefined
  readonly commitAbortedTurns: boolean
  readonly microCompactEnabled: boolean
  readonly turnAttachmentsEnabled: boolean
  readonly enableBackgroundReviews: boolean | undefined
  readonly enableMemoryExtraction: boolean
  readonly enableMemoryConsolidation: boolean
  readonly enableLocalLlmMemory: boolean
  readonly localLlmMemoryCaller: LocalLlmMemoryCaller | undefined
  readonly enableEditAutoRepair?: boolean | undefined
  readonly editAutoRepairCaller?: EditAutoRepairCaller | undefined
  readonly stallWatchdogOptions?: StallWatchdogOptions | undefined
  readonly ttsrOptions?: TtsrCoordinatorOptions | undefined
  readonly mailboxApprovalConfig: MailboxApprovalConfig | undefined
  readonly compactionHost: CompactionHostState<
    ChatMessage,
    ChatEndpoint,
    OpenAgentsStoredAuth,
    FileStateCache,
    TodoStore,
    GoalStore
  >
  readonly hooks: SessionHooksBridge
  readonly decisionStore: DecisionAuditStore
  readonly turnSnapshots: TurnSnapshotStore
  readonly taskRuntime: TaskRuntime
  readonly turnAttachmentTracker: TurnAttachmentTracker
  readonly todoStore: TodoStore
  readonly fileStateCache: FileStateCache
  readonly cachedFileContents: ReadonlyMap<string, string>
  readonly microCompactState: MicroCompactState
  readonly memoryStore: PsionicMemoryStore
  readonly memoryConsolidator: MemoryConsolidator
  readonly nestedInstructionTracker: NestedInstructionTracker
  readonly lspBridge: SessionLspBridge
  readonly contentReplacementState: ContentReplacementState
  readonly workspaceContext: Qwen4WorkspaceContextTracker
  readonly workspaceCorpus: WorkspaceCorpusManager
  readonly promptCacheTracker: PromptCacheTracker
  readonly costLedger: CostLedger
  readonly otelExporter: CloudOtelExporterLike
  readonly getSessionId: () => SessionId
  readonly getCwd: () => string
  readonly getAdditionalDirs: () => ReadonlyArray<string>
  readonly getEndpoint: () => ChatEndpoint
  readonly getCatalog: () => ReadonlyArray<AvailableModelOption>
  readonly getMode: () => ExecutionMode
  readonly getCloudAuth: () => OpenAgentsStoredAuth | undefined
  readonly getReasoningEffort: () => ReasoningEffortProfile
  readonly setReasoningEffortRaw: (effort: ReasoningEffortProfile) => void
  readonly getPermissionMode: () => AgentPermissionMode
  readonly setPermissionMode: (mode: AgentPermissionMode) => void
  readonly addPermissionRule: (rule: PermissionRule) => void
  readonly removePermissionRule: (
    rule: Pick<PermissionRule, "toolName" | "behavior"> & {
      readonly pattern?: string | undefined
    }
  ) => boolean
  readonly addSessionAllowRule: (toolName: string, pattern?: string) => void
  readonly evaluateToolPermission: (
    toolName: string,
    opts: {
      readonly isReadOnly: boolean
      readonly rawArgs?: string | undefined
      readonly parsedInput?: unknown
    }
  ) => PermissionDecision
  readonly getCoordinatorMode: () => boolean
  readonly getContainerBinding: () => SessionContainerBinding | null
  readonly getContainerTacticProfile: () => ContainerTacticProfile
  readonly getDecisionSettings: () => DecisionGateSettings
  readonly getLastDecisionEndpoint: () => DecisionEndpoint | undefined
  readonly setLastDecisionEndpoint: (ep: DecisionEndpoint | undefined) => void
  readonly getLastTurnBriefing: () => TurnBriefingResult | undefined
  readonly setLastTurnBriefing: (briefing: TurnBriefingResult | undefined) => void
  readonly setLastTaskRoute: (route: TaskRouteDecision | undefined) => void
  readonly getPinnedGotchas: () => ReadonlyArray<DiscoveredGotchaFile>
  readonly setPinnedGotchas: (gotchas: ReadonlyArray<DiscoveredGotchaFile>) => void
  readonly getSkills: () => ReadonlyArray<DiscoveredSkillEntry>
  readonly getDynamicTools: () => ReadonlyArray<WorkspaceTool>
  readonly getBaseTools: () => ReadonlyArray<WorkspaceTool>
  readonly getTranscript: () => SessionTranscriptWriter | undefined
  readonly getHistory: () => Array<ChatMessage>
  readonly setHistory: (next: Array<ChatMessage>) => void
  readonly getTurns: () => number
  readonly incrementTurns: () => void
  readonly incrementModelRounds?: ((count?: number) => void) | undefined
  readonly getGoalBudgetLiveTokens?: (() => number) | undefined
  readonly getActiveGoal?:
    | (() =>
        | {
            readonly status: string
            readonly tokensUsed: number
            readonly tokenBudget?: number | undefined
          }
        | undefined)
    | undefined
  readonly addTokenUsage: (input: number, output: number, cachedInput?: number) => void
  readonly noteMidTurnCompacted?: (() => void) | undefined
  readonly getSystemPrompt: () => string
  readonly getEffectiveContextWindowTokens: () => number
  readonly getRetryOptionsForEndpoint: (endpoint: ChatEndpoint) => ProviderRetryOptions
  readonly getBackgroundRetryOptions: () => ProviderRetryOptions
  readonly collectMcpServerAttachments: () => ReadonlyArray<AttachmentMcpServerState>
  readonly persistSessionTitleIfNeeded: () => void
  readonly setActiveTurnId: (id: TurnId) => void
  readonly setActiveTurnFetchImpl: (fetchImpl: typeof fetch | undefined) => void
  readonly getTodoUpdatedSinceLastTurn: () => boolean
  readonly setTodoUpdatedSinceLastTurn: (value: boolean) => void
  readonly setLastTurnAttachments: (res: TurnStartAttachmentResult | undefined) => void
  readonly setLastMicroCompactResult: (res: MicroCompactResult | undefined) => void
  readonly getActiveTurnMessages: () => ReadonlyArray<ChatMessage> | undefined
  readonly setActiveTurnTracking: (
    messages: ReadonlyArray<ChatMessage> | undefined,
    usageReader:
      | (() => {
          readonly inputTokens: number
          readonly outputTokens: number
          readonly cachedInputTokens?: number | undefined
        })
      | undefined
  ) => void
  readonly setIncompleteTurnSnapshot: (
    messages: ReadonlyArray<ChatMessage> | undefined,
    usage:
      | {
          readonly inputTokens: number
          readonly outputTokens: number
          readonly cachedInputTokens?: number | undefined
        }
      | undefined
  ) => void
  readonly setLastAbortedTurnCommit: (commit: AbortedTurnCommitResult | undefined) => void
  readonly setObservedContext: (tokens: number | undefined, chars: number) => void
  readonly skipInstructions: () => boolean
  readonly skipAutoMemory: () => boolean
  readonly getRecordedMemorySessionActivity: () => boolean
  readonly setRecordedMemorySessionActivity: (value: boolean) => void
  readonly recordCachedFileContent: (filePath: string, content: string) => void
  readonly activateMatchingPathSkills: (
    targetFilePath: string,
    toolCwd: string
  ) => ReadonlyArray<{ readonly skill: DiscoveredSkillEntry; readonly block: string }>
  readonly isWorkspaceTrusted: () => boolean
  readonly getTrustedSkills: () => ReadonlyArray<TrustedSkillProvenance>
  readonly hasSkillToolSurface: () => boolean
  readonly collectSkillCatalogTurnBlock: () => string
  readonly runSkillsTurnPreFlight: (input: {
    readonly userPrompt: string
    readonly options: StreamTurnOptions
  }) => Effect.Effect<TurnSkillsPreFlightResult>
  readonly recordImplicitSkillToolAccess: (input: {
    readonly toolName: string
    readonly rawArgs: string
    readonly parsedInput: Readonly<Record<string, unknown>>
    readonly toolCwd: string
  }) => void
  readonly recordToolCallResultMeta: (toolCallId: string, meta: RichToolCallResultMetadata) => void
  readonly getAdmittedPlugins?: (() => ReadonlyArray<ResolvedPluginSnapshot>) | undefined
  readonly getActivePluginSnapshot?:
    | (() => import("../plugins/corePluginContributors.ts").SessionActivePluginSnapshot)
    | undefined
  readonly isInHistorySelectToolsEnabled?: (() => boolean) | undefined
  readonly beginTurnProvenance?: (() => void) | undefined
  readonly recordCapabilityProvenance?: ((item: CapabilityProvenanceItem) => void) | undefined
  readonly finalizeTurnProvenance?: (() => ReadonlyArray<CapabilityProvenanceItem>) | undefined
  readonly applyTurnCapabilityProvenance?:
    | ((items: ReadonlyArray<CapabilityProvenanceItem>) => ReadonlyArray<CapabilityProvenanceItem>)
    | undefined
  readonly contextNotesStore?: import("./contextNotes.ts").ContextNotesStore | undefined
  readonly consumeModelSwitchRecalibrationNotice?: (() => string | undefined) | undefined
  readonly runContainerHybridDiagnosis: (input: {
    readonly binding: SessionContainerBinding
    readonly diagPrompt: string
    readonly signal: AbortSignal | undefined
  }) => Effect.Effect<string>
}
export interface SessionCommandAdapterTarget {
  getCwd(): string
  getEndpoint(): ChatEndpoint
  setEndpoint(ep: ChatEndpoint): void
  setModel(m: string): void
  getCatalog(): ReadonlyArray<AvailableModelOption>
  getMode(): ExecutionMode
  getCloudAuth(): OpenAgentsStoredAuth | undefined
  getReasoningEffort(): ReasoningEffortProfile
  setReasoningEffort(effort: ReasoningEffortProfile): void
  getSubagentModel(): string | undefined
  setSubagentModel(model: string | undefined): void
  getSubagentEffort(): ReasoningEffortProfile | undefined
  setSubagentEffort(effort: ReasoningEffortProfile | undefined): void
  getDelegationHost(): SessionDelegationHost | undefined
  getTraceSellerHost(): SessionTraceSellerHost | undefined
  getToolSurfaceMode(): ToolSurfaceMode
  getTools(): ReadonlyArray<WorkspaceTool>
  getHistory(): ReadonlyArray<ChatMessage>
  getStats(): ChatSessionStats
  getCostLedger(): CostLedger
  getPromptCacheTracker(): PromptCacheTracker
  checkModelAllowedByPolicy(model: string, provider?: string): ModelGovernanceCheckResult
  getEstimatedContextTokens(): number
  isPersistentMode(): boolean
  enablePersistentMode(): EnablePersistentResult
  disablePersistentMode(): DisablePersistentResult
  isCoordinatorMode(): boolean
  setCoordinatorMode(enabled: boolean): boolean
  getPermissionMode(): AgentPermissionMode
  setPermissionMode(mode: AgentPermissionMode): void
  getPermissionRules(): ReadonlyArray<PermissionRule>
  reloadHooks(): HookReloadResult
  getGoalStore(): GoalStore
  getRsiStore(): RsiLoopStore
  getTodoStore(): TodoStore
  getContextNotesStore?(): import("./contextNotes.ts").ContextNotesStore | undefined
  consumeModelSwitchRecalibrationNotice?(): string | undefined
  getTaskRuntime(): TaskRuntime
  getCronScheduler(): CronScheduler
  getWorkflowsDir(): string
  getDecisionSettings(): DecisionGateSettings
  setDecisionSettings(patch: Partial<DecisionGateSettings>): DecisionGateSettings
  getSkills(): ReadonlyArray<DiscoveredSkillEntry>
  getCustomAgentProfiles(): ReadonlyArray<CustomAgentProfile>
  getOutputStyles(): ReadonlyArray<OutputStyleDefinition>
  getActiveOutputStyle(): string
  setOutputStyle(name: string): {
    readonly ok: boolean
    readonly style?: OutputStyleDefinition | undefined
    readonly message: string
  }
  recordInvokedSkill(skill: DiscoveredSkillEntry, body: string, source: InvokedSkillSource): void
  formatSavedSessionsList(homeDir?: string): string
  searchTranscript(query: string): string
  getTurnSnapshots(): TurnSnapshotStore
  rewind(options?: {
    readonly selector?: RewindSelector | undefined
    readonly mode?: RewindMode | undefined
    readonly force?: boolean | undefined
  }): TurnRewindResult
  getMemoryStore(): PsionicMemoryStore
  refreshMemoryPromptSection(): void
  isCodeModeEnabled(): boolean
  setCodeModeEnabled(enabled: boolean): boolean
  isWorkspaceTrusted(): boolean
  grantWorkspaceTrust(): {
    readonly trusted: boolean
    readonly canonicalPath: string
    readonly text: string
  }
  revokeWorkspaceTrust(): {
    readonly trusted: boolean
    readonly canonicalPath: string
    readonly text: string
  }
  formatWorkspaceTrustStatus(): string
  formatRemoteControlStatus(): string
  startRemoteControl(): RemoteControlStatus
  stopRemoteControl(): RemoteControlStatus
  getContextBreakdown(): ContextBreakdownReport
  getLastDoctorReport(): DoctorReport | undefined
  runDoctorDiagnostics(
    options?: RunDoctorChecksOptions
  ): Promise<{ readonly report: DoctorReport; readonly formatted: string }>
  getServerInfo?(): PsionicServerInfo | undefined
  getLastHealthGenerate?(): PsionicHealthGenerateResult | undefined
  getCachedInputTokens(): number
  getSessionDurationMs(): number
  getFileStateCache(): FileStateCache
  getSessionName(): string | undefined
  setSessionName(name: string | undefined): string | undefined
  getAdditionalDirs(): ReadonlyArray<string>
  addDirectory(dirPath: string): {
    readonly ok: boolean
    readonly path?: string | undefined
    readonly alreadyAdded?: boolean | undefined
    readonly error?: string | undefined
  }
  getLastAssistantResponse(): string | undefined
  getTaskDagStore(): TaskDagStore
  getTeamManager(): ImplicitTeamManager | undefined
  getSessionColor(): SessionAccentColor
  setSessionColor(color: SessionAccentColor): SessionAccentColor
  getPrefersReducedMotion(): boolean
  setPrefersReducedMotion(enabled: boolean): boolean
  getLegacyMemoryEntries(): ReadonlyArray<LegacyMemoryEntry>
  executePluginsCommand?(args: string): {
    readonly text: string
    readonly openModal?: "plugins" | undefined
    readonly modalArgs?: string | undefined
  }
  executeSyncStudioCommand?(args: string): { readonly text: string } | undefined
  clear(): void
  disposeLsp(): void
}
export function buildSessionCommandAdapter(
  session: SessionCommandAdapterTarget,
  priv: {
    readonly getAvailableCloudSubagentModels: () => ReadonlyArray<string>
    readonly setToolSurfaceModeRaw: (mode: ToolSurfaceMode) => void
    readonly getVisibleTools: () => ReadonlyArray<WorkspaceTool>
    readonly getTranscript: () => SessionTranscriptWriter | undefined
    readonly formatHooksStatus: () => string
    readonly getDecisionStore: () => DecisionAuditStore
    readonly getLastDecisionEndpoint: () => DecisionEndpoint | undefined
    readonly getCustomCommands: () => ReadonlyArray<DiscoveredCustomCommand>
    readonly formatModelList: () => string
    readonly getWorkspaceSessionId: () => string
    readonly getHomeDir: () => string | undefined
    readonly isHeadless: () => boolean
  }
): CommandSessionAdapter {
  return {
    cwd: session.getCwd(),
    getEndpoint: () => session.getEndpoint(),
    setEndpoint: (ep) => session.setEndpoint(ep),
    setModel: (m) => session.setModel(m),
    getCatalog: () => session.getCatalog(),
    getMode: () => session.getMode(),
    getCloudAuth: () => session.getCloudAuth(),
    getReasoningEffort: () => session.getReasoningEffort(),
    setReasoningEffort: (effort) => session.setReasoningEffort(effort),
    getSubagentModel: () => session.getSubagentModel(),
    setSubagentModel: (model) => session.setSubagentModel(model),
    getSubagentEffort: () => session.getSubagentEffort(),
    setSubagentEffort: (effort) => session.setSubagentEffort(effort),
    getDelegationHost: () => session.getDelegationHost(),
    getTraceSellerHost: () => session.getTraceSellerHost(),
    getAvailableCloudSubagentModels: priv.getAvailableCloudSubagentModels,
    getToolSurfaceMode: () => session.getToolSurfaceMode(),
    setToolSurfaceMode: priv.setToolSurfaceModeRaw,
    getTools: () => session.getTools(),
    getVisibleTools: priv.getVisibleTools,
    getTranscript: priv.getTranscript,
    ...(session.getContextNotesStore
      ? { getContextNotesStore: () => session.getContextNotesStore!() }
      : {}),
    ...(session.consumeModelSwitchRecalibrationNotice
      ? {
          consumeModelSwitchRecalibrationNotice: () =>
            session.consumeModelSwitchRecalibrationNotice!()
        }
      : {}),
    getHistoryLength: () => session.getHistory().length,
    getStats: () => session.getStats(),
    getCostLedger: () => session.getCostLedger(),
    getPromptCacheTracker: () => session.getPromptCacheTracker(),
    checkModelAllowed: (m, p) => session.checkModelAllowedByPolicy(m, p),
    getEstimatedContextTokens: () => session.getEstimatedContextTokens(),
    isPersistentMode: () => session.isPersistentMode(),
    enablePersistentMode: () => session.enablePersistentMode(),
    disablePersistentMode: () => session.disablePersistentMode(),
    isCoordinatorMode: () => session.isCoordinatorMode(),
    setCoordinatorMode: (enabled) => session.setCoordinatorMode(enabled),
    getPermissionMode: () => session.getPermissionMode(),
    setPermissionMode: (mode) => session.setPermissionMode(mode),
    getPermissionRules: () => session.getPermissionRules(),
    formatHooksStatus: priv.formatHooksStatus,
    reloadHooks: () => session.reloadHooks(),
    getGoalStore: () => session.getGoalStore(),
    getRsiStore: () => session.getRsiStore(),
    getTodoStore: () => session.getTodoStore(),
    getTaskRuntime: () => session.getTaskRuntime(),
    getCronScheduler: () => session.getCronScheduler(),
    getWorkflowsDir: () => session.getWorkflowsDir(),
    getDecisionStore: priv.getDecisionStore,
    getDecisionSettings: () => session.getDecisionSettings(),
    setDecisionSettings: (patch) => session.setDecisionSettings(patch),
    getLastDecisionEndpoint: priv.getLastDecisionEndpoint,
    getSkills: () => session.getSkills(),
    getCustomCommands: priv.getCustomCommands,
    getCustomAgentProfiles: () => session.getCustomAgentProfiles(),
    getOutputStyles: () => session.getOutputStyles(),
    getActiveOutputStyle: () => session.getActiveOutputStyle(),
    setOutputStyle: (name) => session.setOutputStyle(name),
    recordInvokedSkill: (skill, body, source) => session.recordInvokedSkill(skill, body, source),
    formatModelList: priv.formatModelList,
    formatSavedSessionsList: () => session.formatSavedSessionsList(),
    searchTranscript: (q) => session.searchTranscript(q),
    getTurnSnapshots: () => session.getTurnSnapshots(),
    rewind: (opts) => session.rewind(opts),
    getMemoryStore: () => session.getMemoryStore(),
    refreshMemoryPromptSection: () => session.refreshMemoryPromptSection(),
    getWorkspaceSessionId: priv.getWorkspaceSessionId,
    isCodeModeEnabled: () => session.isCodeModeEnabled(),
    setCodeModeEnabled: (enabled) => session.setCodeModeEnabled(enabled),
    isWorkspaceTrusted: () => session.isWorkspaceTrusted(),
    grantWorkspaceTrust: () => session.grantWorkspaceTrust(),
    revokeWorkspaceTrust: () => session.revokeWorkspaceTrust(),
    formatWorkspaceTrustStatus: () => session.formatWorkspaceTrustStatus(),
    formatRemoteControlStatus: () => session.formatRemoteControlStatus(),
    startRemoteControl: () => {
      const status = session.startRemoteControl()
      return `Remote control bridge started for session ${status.sessionId} (epoch ${status.epoch}).\n${session.formatRemoteControlStatus()}`
    },
    stopRemoteControl: () => {
      const status = session.stopRemoteControl()
      return `Remote control bridge stopped for session ${status.sessionId}.\n${session.formatRemoteControlStatus()}`
    },
    getHomeDir: priv.getHomeDir,
    getContextBreakdown: () => session.getContextBreakdown(),
    getLastDoctorReport: () => session.getLastDoctorReport(),
    runDoctorDiagnostics: (opts) => session.runDoctorDiagnostics(opts),
    getServerInfo: () =>
      session.getServerInfo
        ? session.getServerInfo()
        : getCachedPsionicServerInfo(session.getEndpoint().baseUrl)?.info,
    getLastHealthGenerate: () =>
      session.getLastHealthGenerate
        ? session.getLastHealthGenerate()
        : getCachedPsionicHealthGenerate(session.getEndpoint().baseUrl),
    getCachedInputTokens: () => session.getCachedInputTokens(),
    getSessionDurationMs: () => session.getSessionDurationMs(),
    getFileStateCache: () => session.getFileStateCache(),
    getSessionName: () => session.getSessionName(),
    setSessionName: (name) => session.setSessionName(name),
    getAdditionalDirs: () => session.getAdditionalDirs(),
    addDirectory: (dirPath) => session.addDirectory(dirPath),
    getLastAssistantResponse: () => session.getLastAssistantResponse(),
    getTaskDagStore: () => session.getTaskDagStore(),
    getTeamManager: () => session.getTeamManager(),
    getSessionColor: () => session.getSessionColor(),
    setSessionColor: (color) => session.setSessionColor(color),
    getPrefersReducedMotion: () => session.getPrefersReducedMotion(),
    setPrefersReducedMotion: (enabled) => session.setPrefersReducedMotion(enabled),
    getLegacyMemoryEntries: () => session.getLegacyMemoryEntries(),
    ...(session.executePluginsCommand
      ? { executePluginsCommand: (args: string) => session.executePluginsCommand!(args) }
      : {}),
    ...(session.executeSyncStudioCommand
      ? { executeSyncStudioCommand: (args: string) => session.executeSyncStudioCommand!(args) }
      : {}),
    isHeadless: priv.isHeadless,
    clear: () => session.clear(),
    disposeLsp: () => session.disposeLsp()
  }
}
export function initSessionCoreStores(deps: {
  readonly cwd: string
  readonly transcript: SessionTranscriptWriter | undefined
  readonly sessionOptions: ChatSessionOptions | undefined
  readonly onTaskCreated: (task: {
    readonly id: string
    readonly subject: string
    readonly owner?: string | undefined
  }) => void
  readonly onTaskCompleted: (task: {
    readonly id: string
    readonly subject: string
    readonly createdAt: string
    readonly updatedAt: string
  }) => void
}) {
  const { cwd, transcript, sessionOptions } = deps
  const depth = sessionOptions?.depth ?? 0
  const homeDir = sessionOptions?.homeDir
  const spillSessionId =
    transcript?.sessionId ?? makeSessionId(`psionic-${crypto.randomBytes(6).toString("hex")}`)
  const workspaceSessionId =
    transcript?.sessionId ?? (depth > 0 ? spillSessionId : makeSessionId("psionic-session"))
  const agentId = makeAgentId(
    sessionOptions?.agentId?.trim() || (depth === 0 ? "psionic-main" : `psionic-subagent-${depth}`)
  )
  const contentReplacementState =
    sessionOptions?.contentReplacementState ?? new ContentReplacementState()
  const fileStateCache = sessionOptions?.fileStateCache ?? new FileStateCache()
  const turnSnapshots =
    sessionOptions?.turnSnapshots ??
    new TurnSnapshotStore({
      sessionId: spillSessionId,
      homeDir,
      snapshotDir: sessionOptions?.snapshotDir
    })
  const taskRuntime =
    sessionOptions?.taskRuntime ??
    new TaskRuntime({
      sessionId: spillSessionId,
      defaultOwnerAgentId: agentId,
      homeDir,
      tasksDir: sessionOptions?.tasksDir,
      maxOutputBytes: sessionOptions?.maxOutputBytes,
      ambientContext: sessionOptions?.engineAmbientContext,
      parentScope: sessionOptions?.engineParentScope
    })
  const workflowsDir = resolveWorkflowsRoot({ workflowsDir: sessionOptions?.workflowsDir, homeDir })
  const todoStore = new TodoStore()
  const envDisableMemory = process.env["PSIONIC_CODE_DISABLE_MEMORY"] === "1"
  const envMemoryDir = process.env["PSIONIC_CODE_MEMORY_DIR"]?.trim() || undefined
  const memoryStore = new PsionicMemoryStore({
    cwd,
    sessionId: workspaceSessionId,
    memoryDir: sessionOptions?.memoryDir ?? envMemoryDir,
    homeDir,
    enabled: depth === 0 && sessionOptions?.enableMemory !== false && !envDisableMemory
  })
  const derivedConsolidationLocalLlm =
    sessionOptions?.memoryConsolidationOptions?.localLlm ??
    (sessionOptions?.localLlmMemoryCaller !== undefined
      ? { callLocalLlm: sessionOptions.localLlmMemoryCaller }
      : undefined)
  const memoryConsolidator = new MemoryConsolidator({
    memoryStore,
    ...(homeDir !== undefined ? { homeDir } : {}),
    ...(derivedConsolidationLocalLlm !== undefined
      ? { localLlm: derivedConsolidationLocalLlm }
      : {}),
    ...sessionOptions?.memoryConsolidationOptions
  })
  const cronScheduler = new CronScheduler({
    cwd,
    sessionId: workspaceSessionId,
    durableStorePath: sessionOptions?.durableCronStorePath,
    leaseDir: sessionOptions?.cronLeaseDir
  })
  const sleepWakeupBus = sessionOptions?.sleepWakeupBus ?? new SleepWakeupBus()
  const speculativeCompaction = new PsionicSpeculativeCompactionController(
    sessionOptions?.speculativeCompaction
  )
  speculativeCompaction.idleCompactor.setOnArmed(() => {
    void cronScheduler.evaluatePreWakeupWarmCache()
  })
  cronScheduler.setPreWakeupWarmCacheCheck((event) =>
    speculativeCompaction.idleCompactor.evaluatePreCronWakeup(event)
  )
  cronScheduler.onDispose(() => {
    speculativeCompaction.dispose()
  })
  const periodicConsolidationScheduler: PeriodicConsolidationScheduler | undefined =
    memoryStore.enabled && depth === 0 && sessionOptions?.enableMemoryConsolidation !== false
      ? createPeriodicConsolidationScheduler({
          consolidator: memoryConsolidator,
          intervalMs: sessionOptions?.memoryConsolidationOptions?.periodicIntervalMs,
          shouldStop: () => taskRuntime.isDisposed()
        })
      : undefined
  if (periodicConsolidationScheduler) {
    cronScheduler.onDispose(() => {
      periodicConsolidationScheduler.dispose()
    })
  }
  const persistGoal =
    depth === 0 && sessionOptions?.persistGoal !== false && transcript !== undefined
  const goalStore =
    sessionOptions?.goalStore ??
    new GoalStore({ sessionId: workspaceSessionId, homeDir, persist: persistGoal })
  const rsiStore = new RsiLoopStore({
    sessionId: workspaceSessionId,
    homeDir,
    persist: persistGoal
  })
  const decisionStore = new DecisionAuditStore(128, sessionOptions?.policyManifest)
  const decisionSettings = resolveInitialDecisionGateSettings(sessionOptions?.decisionSettings, {
    cloudEnabled: cloudCapabilities.cloudEnabled
  })
  const containerTacticProfile =
    sessionOptions?.containerTacticProfile ??
    tbenchCapabilities.parseContainerTacticProfile(
      process.env["PSIONIC_TBENCH_NEMOTRON_TACTIC"],
      tbenchCapabilities.DEFAULT_CONTAINER_TACTIC_PROFILE
    )
  const workspaceTrusted =
    sessionOptions?.trustedWorkspace ??
    (sessionOptions?.enforceWorkspaceTrust === true && isWorkspaceTrustFeatureEnabled()
      ? isWorkspaceTrusted(cwd, { homeDir })
      : true)
  const activeCliContext = getActiveCliSettingsContext()
  const mergedCliFlags: Partial<PsionicSettings> | undefined =
    activeCliContext?.cliFlags || sessionOptions?.cliSettingsFlags
      ? { ...activeCliContext?.cliFlags, ...sessionOptions?.cliSettingsFlags }
      : undefined
  const settingsCascade = loadSettingsCascade({
    cwd,
    homeDir,
    configDir: activeCliContext?.configDir,
    trustedWorkspace: workspaceTrusted,
    cliFlags: mergedCliFlags,
    extraSettings: activeCliContext?.extraSettings,
    settingSources: activeCliContext?.settingSources,
    bare: sessionOptions?.bare ?? activeCliContext?.bare,
    managedSettingsPath: sessionOptions?.managedSettingsPath
  })
  const cascadedSettings = settingsCascade.settings
  const taskDagStore =
    sessionOptions?.taskDagStore ??
    new TaskDagStore({
      boardId: workspaceSessionId,
      homeDir,
      ...(sessionOptions?.taskDagDir ? { boardDir: sessionOptions.taskDagDir } : {}),
      onTaskCreated: deps.onTaskCreated,
      onTaskCompleted: deps.onTaskCompleted
    })
  const syntheticOutputTool =
    depth === 0 && sessionOptions?.jsonSchema !== undefined
      ? createSyntheticOutputTool({ schema: sessionOptions.jsonSchema })
      : undefined
  const permissionModeFloor = sessionOptions?.permissionModeFloor
  const permissionMode = enforcePermissionFloor(
    permissionModeFloor ?? "bypassPermissions",
    sessionOptions?.permissionMode ??
      cascadedSettings.permissionMode ??
      permissionModeFloor ??
      "bypassPermissions"
  )
  const enterprisePolicy =
    sessionOptions?.enterprisePolicy ??
    loadLocalEnterpriseManagedPolicySync({
      cwd,
      homeDir,
      managedSettingsPath: sessionOptions?.managedSettingsPath
    })
  const costLedger = sessionOptions?.costLedger ?? new CostLedger()
  const promptCacheTracker = sessionOptions?.promptCacheTracker ?? new PromptCacheTracker()
  const otelExporter =
    sessionOptions?.otelExporter ??
    cloudCapabilities.createOtelExporter({
      trustedWorkspace: workspaceTrusted,
      endpoint: enterprisePolicy?.telemetry?.otlpEndpoint,
      headers: enterprisePolicy?.telemetry?.headers,
      optedIn: enterprisePolicy?.telemetry?.enabled
    })
  return {
    depth,
    homeDir,
    workspaceSessionId,
    spillSessionId,
    agentId,
    contentReplacementState,
    fileStateCache,
    turnSnapshots,
    taskRuntime,
    workflowsDir,
    todoStore,
    memoryStore,
    memoryConsolidator,
    periodicConsolidationScheduler,
    cronScheduler,
    sleepWakeupBus,
    speculativeCompaction,
    goalStore,
    rsiStore,
    decisionStore,
    decisionSettings,
    containerTacticProfile,
    workspaceTrusted,
    mergedCliFlags,
    settingsCascade,
    taskDagStore,
    syntheticOutputTool,
    permissionModeFloor,
    permissionMode,
    enterprisePolicy,
    costLedger,
    promptCacheTracker,
    otelExporter,
    turnBudgetMs:
      sessionOptions?.turnBudgetMs !== undefined &&
      Number.isFinite(sessionOptions.turnBudgetMs) &&
      sessionOptions.turnBudgetMs > 0
        ? Math.round(sessionOptions.turnBudgetMs)
        : undefined,
    explicitModelOverride:
      sessionOptions?.explicitModel === true || Boolean(mergedCliFlags?.model?.trim()),
    enableLocalLlmMemory:
      sessionOptions?.enableLocalLlmMemory ?? cascadedSettings.enableLocalLlmMemory ?? false,
    fallbackModel:
      sessionOptions?.fallbackModel?.trim() || cascadedSettings.fallbackModel?.trim() || undefined,
    appendSystemPromptText:
      sessionOptions?.appendSystemPrompt?.trim() ||
      cascadedSettings.appendSystemPrompt?.trim() ||
      undefined,
    apiTimeoutMs: sessionOptions?.apiTimeoutMs ?? cascadedSettings.apiTimeoutMs,
    toolsFilter: sessionOptions?.toolsFilter ?? cascadedSettings.tools,
    activeAgentName:
      sessionOptions?.activeAgent?.trim() || cascadedSettings.agent?.trim() || undefined,
    scrubEnvEnabled:
      sessionOptions?.scrubEnv ??
      !(cascadedSettings.allowAllEnvVars === true || cascadedSettings.scrubSubprocessEnv === false),
    envAllowlist: sessionOptions?.envAllowlist ?? cascadedSettings.envAllowlist,
    maxToolRounds: normalizeConfiguredRoundCeiling(
      sessionOptions?.maxToolRounds ?? cascadedSettings.maxToolRounds,
      DEFAULT_MAX_TOOL_ROUNDS
    ),
    maxGoalContinuations: normalizeConfiguredRoundCeiling(
      sessionOptions?.maxGoalContinuations ?? cascadedSettings.maxContinuations,
      Number.POSITIVE_INFINITY
    ),
    stallWatchdogOptions:
      sessionOptions?.stallWatchdog !== undefined ||
      cascadedSettings.stallWatchdog !== undefined ||
      cascadedSettings.maxUnsteeredRounds !== undefined
        ? {
            ...(cascadedSettings.maxUnsteeredRounds !== undefined
              ? { level3MaxUnsteeredRounds: cascadedSettings.maxUnsteeredRounds }
              : {}),
            ...(cascadedSettings.stallWatchdog?.enabled !== undefined
              ? { enabled: cascadedSettings.stallWatchdog.enabled }
              : {}),
            ...(cascadedSettings.stallWatchdog?.maxUnsteeredRounds !== undefined
              ? { level3MaxUnsteeredRounds: cascadedSettings.stallWatchdog.maxUnsteeredRounds }
              : {}),
            ...(cascadedSettings.stallWatchdog?.pauseOnStall !== undefined
              ? { pauseOnStall: cascadedSettings.stallWatchdog.pauseOnStall }
              : {}),
            ...sessionOptions?.stallWatchdog
          }
        : undefined
  }
}
