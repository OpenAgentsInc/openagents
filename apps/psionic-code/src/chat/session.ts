/**
 * Layer 2 — In-memory chat session state and Cloud + Local slash-command controller.
 *
 * Delegates tool surface assembly, compaction coordination, hook/permission arbitration,
 * subsystem formatting, and multi-round turn streaming to focused sibling modules under `src/chat/`.
 */
import {
  compilePsionicEngineLayer,
  PsionicProviderStreamError,
  SessionEventBus,
  SessionRunner,
  type PsionicEngineServices,
  type QueuedSessionPrompt,
  type SessionBusEnvelope,
  type SessionEventBusShape,
  type SessionInterruptReason,
  type SessionRunnerShape
} from "@openagentsinc/agent/psionic-engine/index.ts"
import type { DecisionEndpoint } from "@openagentsinc/agent/providers/systemOneDecision.ts"
import { createQwen4WorkspaceContextTracker } from "@openagentsinc/agent/providers/qwen4WorkspaceContext.ts"
import { WorkspaceCorpusManager } from "./workspaceCorpusManager.ts"
export * from "./workspaceCorpusManager.ts"
import type { SessionContainerBinding } from "@openagentsinc/agent/sandbox/containerToolRouter.ts"
import type { ShellOutputWatchdog } from "@openagentsinc/agent/sandbox/shellOutputWatchdog.ts"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as FiberSet from "effect/FiberSet"
import * as Layer from "effect/Layer"
import * as Scheduler from "effect/Scheduler"
import * as Scope from "effect/Scope"
import * as Stream from "effect/Stream"
import { cloudCapabilities } from "#capabilities/cloud"
import { delegatesCapabilities } from "#capabilities/delegates"
import { tbenchCapabilities } from "#capabilities/tbench"
import { traceSellerCapabilities } from "#capabilities/trace-seller"
import type { SessionDelegationHost } from "../capabilities/delegates.types.ts"
import type { SessionTraceSellerHost } from "../capabilities/traceSeller.types.ts"
import {
  ensureCloudPrimaryModelsInCatalog,
  selectNextPrimaryModel,
  type CyclePrimaryModelResult
} from "./primaryModelCycle.ts"
import { computeSessionActivePluginSnapshot, filterWorkspaceToolsByPluginSnapshot, type SessionActivePluginSnapshot } from "../plugins/corePluginContributors.ts"
import { applyLiveSessionPluginRebind, computePluginExcludedBuiltins, rebuildSessionNestedInstructionTracker, rebuildSessionToolsWithPlugins } from "./sessionPluginRebind.ts"
import { discoverCustomAgentProfiles, type CustomAgentProfile } from "../agents/customProfiles.ts"
import type { ImplicitTeamManager } from "../agents/team.ts"
import type { OpenAgentsStoredAuth } from "../auth/openagentsAuth.ts"
import type { CloudOtelExporterLike } from "../capabilities/cloud.types.ts"
import type { CommandModalId } from "../contracts/command.ts"
import { makeTaskId, type AgentId, type SessionId, type TurnId } from "../contracts/ids.ts"
import { assembleToolPool } from "../contracts/tool.ts"
import {
  HookRunner,
  type HookDefinition,
  type HookDispatchResult,
  type HookReloadResult
} from "../hooks/index.ts"
import type { McpManager } from "../mcp/client.ts"
import {
  planLocalLlmMemoryConsolidation,
  type LegacyMemoryEntry,
  type LocalLlmMemoryCaller,
  type MemoryConsolidator,
  type PlanLocalLlmConsolidationOutcome
} from "../memory/index.ts"
import {
  formatDoctorReport,
  runDoctorChecks,
  type DoctorReport,
  type RunDoctorChecksOptions
} from "../modes/doctorCli.ts"
import { findOutputStyle, type OutputStyleDefinition } from "../outputStyles/loader.ts"
import {
  EnterprisePolicyError,
  checkModelAllowed,
  evaluateEnterprisePolicyConstraints,
  extractManagedHooks,
  extractManagedMcpServerNames,
  filterPermissionRulesForPolicy,
  type EnterpriseManagedPolicy,
  type EnterprisePolicyEvaluation,
  type ModelGovernanceCheckResult
} from "../policy/managedPolicy.ts"
import type {
  RemoteControlBridge,
  RemoteControlBridgeOptions,
  RemoteControlStatus
} from "../remote/remoteControl.ts"
import type { CronScheduler } from "../runtime/scheduler.ts"
import {
  getActiveCliSettingsContext,
  loadSettingsCascade,
  watchSettingsCascade,
  type BareIsolationPolicy,
  type PsionicSettings,
  type SettingsCascadeResult,
  type SettingsCascadeWatcherHandle,
  type SettingsWarning
} from "../runtime/settingsCascade.ts"
import type { PromotedForegroundTaskResult, TaskRuntime } from "../runtime/taskRuntime.ts"
import {
  canonicalizeWorkspacePath,
  revokeWorkspaceTrust as revokeWorkspaceTrustStore,
  trustWorkspace as trustWorkspaceStore
} from "../runtime/trust.ts"
import type { SkillsWatcher } from "@openagentsinc/agent/skills/index.ts"
import {
  buildDynamicSlashDescriptors,
  type DiscoveredCustomCommand,
  type DiscoveredSkillEntry,
  type InvokedSkillRecord,
  type InvokedSkillSource
} from "../skills/discovery.ts"
import {
  appendBoundedSkillInvocationEvent,
  buildSkillInvocationTelemetryEvent,
  createSkillCatalogSessionTracker,
  discoverCascadeAwareSessionSkills,
  evaluateRequiredSkillsGate,
  mapInvokedSourceToTelemetryTrigger,
  recordImplicitToolSkillInvocations,
  registerTrustedSkillIfEligible,
  runTurnSkillsPreFlight,
  syncSkillCatalogTrackerWithHistory,
  type CatalogDeltaResult,
  type SkillCatalogSessionTracker,
  type SkillInvocationTelemetryEvent,
  type SkillInvocationTrigger,
  type SkillMcpOnboardingResult,
  type TrustedSkillProvenance
} from "./turnSkillsPipeline.ts"
import type { ContainerTacticProfile } from "../systemone/containerTactics.ts"
import type { ComponentTraceSpan, PolicyManifest } from "../systemone/manifest.ts"
import type { TaskRouteDecision } from "../systemone/router.ts"
import type { DiscoveredGotchaFile, ToolSurfaceMode } from "../systemone/toolSurface.ts"
import type { TurnBriefingResult } from "../systemone/turnBriefing.ts"
import type { VerificationJudgeResult } from "../systemone/verification.ts"
import type { PromptCacheTracker } from "../telemetry/cacheForensics.ts"
import type { CostLedger } from "../telemetry/costLedger.ts"
import type { AskUserQuestionHandler } from "../tools/askUserQuestionTool.ts"
import type { SessionAccentColor } from "../tools/configTool.ts"
import { isCodeModeEnvEnabled, type ExecuteBatchWorkspaceTool } from "../tools/executeBatchTool.ts"
import type { TodoStore, WebFetchDnsLookup } from "../tools/extraTools.ts"
import { LSP_TOOL_NAME, SessionLspBridge } from "../tools/lspTools.ts"
import type { CreateReadPdfToolOptions } from "@openagentsinc/agent/tools/readPdf.ts"
import type { SleepWakeupBus } from "../runtime/sleepWakeupBus.ts"
import type { SyntheticOutputWorkspaceTool, TaskDagStore } from "../tools/taskDagTools.ts"
import type { CreateWebSearchToolOptions } from "../tools/webSearchTool.ts"
import {
  createDefaultWorkspaceTools,
  toWireToolDefinitions,
  type FileStateCache,
  type WorkspaceTool
} from "../tools/workspaceTools.ts"
import type { MainSessionWorktreeManager } from "../tools/worktreeTools.ts"
import {
  SessionCredentialVaultManager,
  type SessionCredentialVaultOptions,
  type SessionSecretSpec
} from "../plugins/sessionCredentialVault.ts"
import { PSIONIC_CODE_VERSION } from "../version.ts"
import {
  TurnAttachmentTracker,
  type AttachmentMcpServerState,
  type TurnStartAttachmentResult
} from "./attachments.ts"
import {
  CommandRegistry,
  type CommandModalDispatcher,
  type CommandSessionAdapter,
  type SlashActionResult
} from "./commandRegistry.ts"
import {
  resolveModelContextWindowTokens,
  type CompactionResult,
  type DecisionCompactionResult,
  type MidTurnCompactionOptions
} from "./compaction.ts"
import {
  applyManualCompaction,
  buildSessionCompactionHost,
  compactHistoryWithDecision as compactHistoryWithDecisionFlow,
  estimateSessionContextTokens,
  executeSessionRewind,
  formatBashEscapeMessage,
  prepareLoadedSessionRestore,
  recalibrateSessionHistoryForEndpointSwitch,
  type CompactionHostState,
  type ManualCompactionOptions,
  type ModelSwitchRecalibrationResult
} from "./compactionCoordinator.ts"
import {
  ContextNotesStore,
  type ContextNotesEntry
} from "./contextNotes.ts"
import { formatContextBreakdownText, type ContextBreakdownReport } from "./contextBreakdown.ts"
import { applyDecisionGateSettingsPatch, type DecisionAuditReceipt, type DecisionAuditStore, type DecisionGateSettings } from "./decisionGate.ts"
import type { GoalStore } from "./goalMode.ts"
import { NestedInstructionTracker, type DiscoveredInstructionFile } from "./instructions.ts"
import type { PsionicMemoryStore } from "./memoryStore.ts"
import { MicroCompactState, type MicroCompactResult } from "./microCompact.ts"
import {
  enforcePermissionFloor,
  extractBlanketDeniedToolNames,
  type AgentPermissionMode,
  type PermissionDecision,
  type PermissionRule,
  type StructuredToolApprovalHandler
} from "./permissions.ts"
import {
  BACKGROUND_SIDE_INFERENCE_RETRY_OPTIONS,
  ChatProviderError,
  DEFAULT_REASONING_EFFORT,
  abortInFlightPsionicPrewarm,
  isLocalPsionicGlimmerEndpoint,
  isLocalPsionicQwen4Endpoint,
  matchCatalogModel,
  resolveKnownCloudModel,
  optionToEndpoint,
  prewarmPsionicQwen4Prefix,
  resolveCanonicalLocalPsionicEndpoint,
  streamChatTurn,
  ChatTurnEvent,
  type AbortedTurnCommitResult,
  type AvailableModelOption,
  type ChatEndpoint,
  type ChatMessage,
  type ExecutionMode,
  type ProviderRetryNotice,
  type ProviderRetryOptions,
  type ReasoningEffortProfile
} from "./provider.ts"
import type { RsiLoopStore } from "./rsiMode.ts"
import {
  SessionHooksBridge,
  evaluateSessionToolPermission,
  type MailboxApprovalConfig
} from "./sessionHooksBridge.ts"
import {
  SessionContextDeltaTracker,
  buildSessionContextBreakdown,
  buildSessionSystemPrompt,
  captureSessionContextDeltaSnapshot,
  computeConfiguredSessionPermissionRules,
  computeSessionRetryOptions,
  createSessionTeamAndSubagentSubsystems,
  discoverSessionStartupArtifacts,
  evaluateAutonomousContinuation,
  forkSessionHistoryToTranscript,
  formatSessionModelList,
  formatSessionSavedList,
  formatSessionWorkspaceTrustStatus,
  reconstructContextDeltaBaselineFromTranscript,
  resolveActiveModelLabel,
  resolveAvailableCloudSubagentModels,
  searchSessionTranscriptHistory,
  type SessionContextDeltaSnapshot
} from "./sessionSubsystems.ts"
import {
  buildSessionCommandAdapter,
  initSessionCoreStores,
  makeInactiveRemoteControlStatus,
  type AutonomousContinuationStep,
  type ChatSessionOptions,
  type ChatSessionStats,
  type DisablePersistentResult,
  type EnablePersistentResult,
  type RichToolCallResultMetadata,
  type StreamTurnOptions,
  type TurnLoopHost
} from "./sessionTypes.ts"
import type {
  PsionicSpeculativeCompactionController,
  SpeculativeCompactionSnapshot
} from "./speculativeCompaction.ts"
import {
  SubagentRegistry,
  isLocalSubagentEndpoint,
  isSameLocalSubagentModel,
  type SubagentSessionFactoryInput,
  type SubagentWorkspaceTool
} from "./subagent.ts"
import {
  isPluginStudioWorkflowTrigger
} from "../plugins/eval/studio.ts"
import {
  PluginSessionRuntime,
  type StudioWorkflowCommandOutcome
} from "../plugins/sessionRuntime.ts"
import { extractPluginMcpRegistrations } from "../plugins/mcpLoader.ts"
import type {
  CapabilityProvenanceItem,
  ResolvedPluginSnapshot
} from "@openagentsinc/shared/plugin-vnext.ts"
import type { ContentReplacementState } from "./toolOutputSpill.ts"
import {
  activateMatchingPathSkillsForSession,
  addSessionDirectory,
  applySessionConfigSetting,
  buildManagedChildSessionOptions,
  buildWorkspaceToolContext,
  canonicalizeDirForSession,
  combineSessionDynamicAndPluginTools,
  computeActiveAgentPermissionRules,
  createSessionShellOutputWatchdog,
  createSessionWorktreeManager,
  createStaticExtraBuiltins,
  dedupePermissionRules,
  getActiveContainerExtraTools,
  parseInlineAgentProfiles,
  removeSessionDirectory,
  removeSessionPermissionRule,
  resolveTurnToolSurface,
  runForkedSkillForSession,
  shouldAllowAutoSkillTool,
  type ContainerExtraToolSlots,
  type EpochPinnedSurfaceCache,
  type TurnToolSurface
} from "./toolSurfaceAssembler.ts"
import type { CompactionTrigger, LoadedSession, SessionTranscriptWriter } from "./transcript.ts"
import { runMultiStepTurn } from "./turnLoop.ts"
import {
  buildSessionTurnLoopHost,
  runSessionContainerHybridDiagnosis,
  runSessionPostTurnVerification
} from "./turnSystemOne.ts"
import type { RewindMode, RewindSelector, TurnRewindResult, TurnSnapshotStore } from "./turnSnapshots.ts"

export type { SlashActionResult } from "./commandRegistry.ts"
export {
  extractRichToolCallResultMetadata,
  hasMalformedToolCallLeak,
  hashToolResultForLoopDetection,
  isNonMutatingInspectionBashCommand,
  mergeHarnessMetrics,
  parseBashToolResultMetadata,
  resolveRoundReasoningEffort,
  sanitizeAssistantOutputText,
  stripMalformedToolCallTags,
  type AutonomousContinuationStep,
  type ChatSessionOptions,
  type ChatSessionStats,
  type DisablePersistentResult,
  type EnablePersistentResult,
  type RichToolCallResultMetadata,
  type RoundEffortState
} from "./sessionTypes.ts"
export {
  StreamingToolExecutor,
  type FinishedToolEntry,
  type StreamingToolExecutionInput,
  type StreamingToolExecutionOutcome,
  type StreamingToolExecutorOptions,
  type StreamingToolMetadata,
  type StreamingToolStatus
} from "./streamingToolExecutor.ts"
export {
  ContentReplacementState,
  MAX_TOOL_CONCURRENCY,
  partitionToolCalls,
  spillToolOutputIfNeeded,
  type ToolCallBatch
} from "./toolOutputSpill.ts"

export {
  SessionCredentialVaultManager,
  type SessionCredentialVaultOptions,
  type SessionSecretSpec
}

export class ChatSession {
  private endpoint: ChatEndpoint
  private readonly explicitSystemPrompt: string | undefined
  private catalog: ReadonlyArray<AvailableModelOption>
  private mode: ExecutionMode
  private reasoningEffort: ReasoningEffortProfile
  private effortBeforePersistent: ReasoningEffortProfile | undefined
  private persistentMode: boolean
  private readonly maxGoalContinuations: number
  private persistentFollowUpTurns = 0
  private subagentModel: string | undefined
  private subagentEffort: ReasoningEffortProfile | undefined
  private cloudAuth: OpenAgentsStoredAuth | undefined
  private containerBinding: SessionContainerBinding | null = null
  private readonly containerExtraSlots: ContainerExtraToolSlots
  private readonly baseTools: ReadonlyArray<WorkspaceTool>
  private readonly staticExtraBuiltins: ReadonlyArray<WorkspaceTool>
  private allAssembledTools: ReadonlyArray<WorkspaceTool> = []
  private tools: ReadonlyArray<WorkspaceTool>
  private subagentTool: SubagentWorkspaceTool | undefined
  private readonly allowAutoSkillTool: boolean
  private readonly allowAutoLspTool: boolean
  private readonly executeBatchTool: ExecuteBatchWorkspaceTool | undefined
  private codeModeEnabled: boolean
  private dynamicTools: ReadonlyArray<WorkspaceTool> = []
  private cwd: string
  private sessionBashCwd: string
  private readonly additionalDirs: Array<string> = []
  private sessionTitle: string | undefined
  private sessionTitlePersisted = false
  private askUserQuestionHandler: AskUserQuestionHandler | undefined
  private readonly worktreeManager: MainSessionWorktreeManager
  private readonly microCompactState = new MicroCompactState()
  private readonly microCompactEnabled: boolean
  private lastMicroCompactResult: MicroCompactResult | undefined
  private readonly contextNotesStore: ContextNotesStore
  private pendingModelSwitchRecalibrationNotice: string | undefined
  private lastModelSwitchRecalibration: ModelSwitchRecalibrationResult | undefined
  private readonly turnAttachmentTracker = new TurnAttachmentTracker()
  private readonly turnAttachmentsEnabled: boolean
  private lastTurnAttachments: TurnStartAttachmentResult | undefined
  private todoUpdatedSinceLastTurn = false
  private suppressTodoTranscriptSync = false
  private readonly cachedFileContents = new Map<string, string>()
  private readonly fallbackModel: string | undefined
  private readonly fallbackEndpoints: ReadonlyArray<ChatEndpoint> | undefined
  private readonly retryOptionsOverride: ProviderRetryOptions | undefined
  private readonly onRetryCallback: ((info: ProviderRetryNotice) => void) | undefined
  private readonly appendSystemPromptText: string | undefined
  private readonly apiTimeoutMs: number | undefined
  private readonly toolsFilter: ReadonlyArray<string> | undefined
  private readonly activeAgentName: string | undefined
  private readonly explicitModelOverride: boolean
  private readonly bareMode: boolean
  private activeTurnFetchImpl: typeof fetch | undefined
  private activeTurnApprovalHandler: StructuredToolApprovalHandler | undefined
  private readonly delegationHost: SessionDelegationHost | undefined
  private readonly traceSellerHost: SessionTraceSellerHost | undefined
  private readonly taskDagStore: TaskDagStore
  private readonly syntheticOutputTool: SyntheticOutputWorkspaceTool | undefined
  private skillsWatcher: SkillsWatcher | undefined
  private readonly adminSkillsDir: string | null | undefined
  private readonly enableLocalLlmMemory: boolean
  private readonly localLlmMemoryCaller: LocalLlmMemoryCaller | undefined
  private readonly enableEditAutoRepair: boolean | undefined
  private readonly editAutoRepairCaller: import("./editAutoRepair.ts").EditAutoRepairCaller | undefined
  private readonly stallWatchdogOptions: import("./stallWatchdog.ts").StallWatchdogOptions | undefined
  private readonly ttsrOptions: import("./ttsrRules.ts").TtsrCoordinatorOptions | undefined
  private legacyMemoryEntries: ReadonlyArray<LegacyMemoryEntry> = []
  private sessionColor: SessionAccentColor = "default"
  private prefersReducedMotion: boolean = false
  private readonly commitAbortedTurns: boolean
  private lastAbortedTurnCommit: AbortedTurnCommitResult | undefined
  private lastDoctorReport: DoctorReport | undefined
  private readonly toolCallResultMeta = new Map<string, RichToolCallResultMetadata>()
  private readonly sessionCreatedAtMs = Date.now()
  private transcript: SessionTranscriptWriter | undefined
  private readonly depth: number
  private readonly maxToolRounds: number
  private readonly subagents: SubagentRegistry
  private readonly teamManager: ImplicitTeamManager | undefined
  private coordinatorMode: boolean
  private readonly mailboxApprovalConfig: MailboxApprovalConfig | undefined
  private readonly taskRuntime: TaskRuntime
  private readonly cronScheduler: CronScheduler
  private readonly sleepWakeupBus: SleepWakeupBus
  private readonly workflowsDir: string
  private readonly enableBackgroundReviews: boolean | undefined
  private readonly todoStore: TodoStore
  private lspBridge: SessionLspBridge
  private readonly memoryStore: PsionicMemoryStore
  private memoryPromptSectionSnapshot: string
  private readonly memoryConsolidator: MemoryConsolidator
  private readonly enableMemoryExtraction: boolean
  private readonly enableMemoryConsolidation: boolean
  private recordedMemorySessionActivity = false
  private nestedInstructionTracker: NestedInstructionTracker
  private readonly speculativeCompaction: PsionicSpeculativeCompactionController
  private readonly midTurnCompactionOptions: MidTurnCompactionOptions
  private readonly goalStore: GoalStore
  private readonly rsiStore: RsiLoopStore
  private readonly decisionStore: DecisionAuditStore
  private decisionSettings: DecisionGateSettings
  private containerTacticProfile: ContainerTacticProfile
  private readonly turnBudgetMs: number | undefined
  private lastDecisionEndpoint: DecisionEndpoint | undefined
  private lastTurnBriefing: TurnBriefingResult | undefined
  private lastTaskRoute: TaskRouteDecision | undefined
  private verificationRepairCount = 0
  private toolSurfaceMode: ToolSurfaceMode = "lean"
  private readonly headlessMode: boolean
  private pinnedGotchas: ReadonlyArray<DiscoveredGotchaFile> = []
  private permissionMode: AgentPermissionMode = "bypassPermissions"
  private readonly permissionModeFloor: AgentPermissionMode | undefined
  private readonly explicitPermissionRules: ReadonlyArray<PermissionRule>
  private readonly loadSettingsPermissionsEnabled: boolean
  private readonly cliSettingsFlags: Partial<PsionicSettings> | undefined
  private readonly managedSettingsPath: string | undefined
  private workspaceTrusted: boolean
  private settingsCascade: SettingsCascadeResult
  private settingsWatcher: SettingsCascadeWatcherHandle | undefined
  private scrubEnvEnabled: boolean
  private envAllowlist: ReadonlyArray<string> | undefined
  private configuredPermissionRules: Array<PermissionRule>
  private readonly sessionAllowRules: Array<PermissionRule> = []
  private readonly worktreeRoot: string | undefined
  private readonly homeDir: string | undefined
  private readonly maxOutputBytes: number | undefined
  private readonly watchdogPollIntervalMs: number | undefined
  private readonly externalWatchdog: ShellOutputWatchdog | undefined
  private shellOutputWatchdog: ShellOutputWatchdog | undefined
  private readonly workspaceInstructions: ReadonlyArray<DiscoveredInstructionFile>
  private readonly managedAgentDirs: ReadonlyArray<string> | undefined
  private readonly cliAgentDirs: ReadonlyArray<string> | undefined
  private readonly cliAgentProfiles: ReadonlyArray<CustomAgentProfile> | undefined
  private readonly enterprisePolicy: EnterpriseManagedPolicy | undefined
  private readonly costLedger: CostLedger
  private readonly promptCacheTracker: PromptCacheTracker
  private readonly otelExporter: CloudOtelExporterLike
  private mcpManager: McpManager | undefined
  private customAgentProfiles: ReadonlyArray<CustomAgentProfile>
  private outputStyles: ReadonlyArray<OutputStyleDefinition>
  private activeOutputStyleName: string
  private skills: ReadonlyArray<DiscoveredSkillEntry>
  private allDiscoveredSkills: ReadonlyArray<DiscoveredSkillEntry>
  private readonly skillCatalogTracker: SkillCatalogSessionTracker
  private lastSkillCatalogDelta: CatalogDeltaResult | undefined
  private readonly trustedSkillsByDir = new Map<string, TrustedSkillProvenance>()
  private readonly skillInvocationEvents: Array<SkillInvocationTelemetryEvent> = []
  private readonly pendingSlashSkills = new Map<string, DiscoveredSkillEntry>()
  private lastSkillMcpOnboarding: SkillMcpOnboardingResult | undefined
  private customCommands: ReadonlyArray<DiscoveredCustomCommand>
  private commandRegistry: CommandRegistry
  private readonly invokedSkills = new Map<string, InvokedSkillRecord>()
  private readonly activatedPathSkills = new Set<string>()
  private readonly workspaceContext = createQwen4WorkspaceContextTracker()
  private readonly workspaceCorpus: WorkspaceCorpusManager
  private readonly workspaceSessionId: SessionId
  private readonly spillSessionId: SessionId
  private readonly agentId: AgentId
  private activeTurnId: TurnId | undefined
  private readonly spillBaseTmpDir: string | undefined
  private readonly contentReplacementState: ContentReplacementState
  private readonly fileStateCache: FileStateCache
  private readonly turnSnapshots: TurnSnapshotStore
  private readonly hookRunner: HookRunner
  private readonly hooks: SessionHooksBridge
  private readonly pluginRuntime: PluginSessionRuntime
  private readonly bareModelOption: boolean
  private readonly inheritedActivePluginIds: ReadonlySet<string> | undefined
  private readonly explicitCallerToolNames: ReadonlySet<string> | undefined
  private readonly credentialVault: SessionCredentialVaultManager
  private projectedPluginModTools: ReadonlyArray<WorkspaceTool> = []
  private readonly getFirstPartyPluginTools: () => ReadonlyArray<WorkspaceTool>
  private pluginSubsystemsReady = false
  private pluginSubsystemsInitPromise: Promise<void> | null = null
  private sessionEpoch = 0
  private pluginEpoch = 0
  private readonly epochPinnedSurfaceCache: { current?: EpochPinnedSurfaceCache | undefined } = {}
  private turn0SentSystemPrompt: string | undefined = undefined
  private turn0SentPluginEpoch: number | undefined = undefined
  private turn0SentInlineTools:
    | ReadonlyArray<ReturnType<typeof toWireToolDefinitions>[number]>
    | undefined = undefined
  private turn0SentToolsEpoch: number | undefined = undefined
  private readonly contextDeltaTracker = new SessionContextDeltaTracker()
  private readonly refreshSystemPromptOnRestore: boolean
  private readonly hookFetchImpl: typeof fetch | undefined
  private readonly hookLookupImpl: WebFetchDnsLookup | undefined
  private history: Array<ChatMessage> = []
  private sessionStartedAt: string = new Date().toISOString()
  private activeTurnMessages: ReadonlyArray<ChatMessage> | undefined = undefined
  private activeTurnUsageReader:
    | (() => {
        readonly inputTokens: number
        readonly outputTokens: number
        readonly cachedInputTokens?: number | undefined
      })
    | undefined = undefined
  private lastIncompleteTurnMessages: ReadonlyArray<ChatMessage> | undefined = undefined
  private lastIncompleteTurnUsage:
    | {
        readonly inputTokens: number
        readonly outputTokens: number
        readonly cachedInputTokens?: number | undefined
      }
    | undefined = undefined
  private turns = 0
  private totalInputTokens = 0
  private totalOutputTokens = 0
  private totalCachedInputTokens = 0
  private readonly contextWindowTokensOverride: number | undefined
  private learnedContextWindowTokens: number | undefined
  private lastObservedContextTokens: number | undefined = undefined
  private lastObservedContextChars = 0
  private consecutiveCompactionFailures = 0
  private rapidCompactionCount = 0
  private lastCompactedAtTurn = -10
  private remoteSessionBridge: RemoteControlBridge | undefined
  private readonly engineAmbientContext: Context.Context<never>
  private readonly engineScope: Scope.Closeable
  private readonly engineContext: Context.Context<PsionicEngineServices>
  private readonly engineRunner: SessionRunnerShape
  private readonly engineBus: SessionEventBusShape
  private readonly runEngineEffectPromise: <A, E>(eff: Effect.Effect<A, E>) => Promise<A>
  private engineScopeClosed = false
  private readonly agentRole: string | undefined

  constructor(
    endpoint: ChatEndpoint,
    systemPrompt?: string,
    catalog: ReadonlyArray<AvailableModelOption> = [],
    mode: ExecutionMode = "auto",
    cloudAuth?: OpenAgentsStoredAuth,
    tools?: ReadonlyArray<WorkspaceTool>,
    cwd: string = process.cwd(),
    transcript?: SessionTranscriptWriter,
    sessionOptions?: ChatSessionOptions & {
      readonly refreshSystemPrompt?: boolean | undefined
      readonly credentialVault?:
        | SessionCredentialVaultManager
        | SessionCredentialVaultOptions
        | undefined
    }
  ) {
    this.endpoint = endpoint ?? { provider: "psionic-pq4a", protocol: "openai", baseUrl: "http://127.0.0.1:8093/v1", model: "local/pq4a" }
    this.cwd = cwd
    this.sessionBashCwd = cwd
    this.refreshSystemPromptOnRestore = sessionOptions?.refreshSystemPrompt === true
    this.sessionTitle = sessionOptions?.sessionName?.trim() || undefined
    for (const rawDir of sessionOptions?.additionalDirs ?? []) {
      const canonical = canonicalizeDirForSession(this.cwd, rawDir)
      if (canonical && !this.additionalDirs.includes(canonical)) this.additionalDirs.push(canonical)
    }
    this.explicitCallerToolNames = tools !== undefined ? new Set(tools.map((t) => t.name)) : undefined
    const resolvedTools: ReadonlyArray<WorkspaceTool> =
      tools ?? createDefaultWorkspaceTools({ allowedRoots: () => this.additionalDirs })
    this.fallbackEndpoints = sessionOptions?.fallbackEndpoints
    this.retryOptionsOverride = sessionOptions?.retryOptions
    this.onRetryCallback = sessionOptions?.onRetry
    this.localLlmMemoryCaller = sessionOptions?.localLlmMemoryCaller
    this.enableEditAutoRepair = sessionOptions?.enableEditAutoRepair
    this.editAutoRepairCaller = sessionOptions?.editAutoRepairCaller
    this.ttsrOptions = sessionOptions?.ttsr
    this.sessionColor = sessionOptions?.sessionColor ?? "default"
    this.prefersReducedMotion =
      sessionOptions?.prefersReducedMotion ??
      (process.env["PSIONIC_REDUCED_MOTION"] === "1" || process.env["REDUCE_MOTION"] === "1")
    this.commitAbortedTurns = sessionOptions?.commitAbortedTurns ?? true
    this.microCompactEnabled = sessionOptions?.microCompactEnabled !== false
    this.explicitSystemPrompt = systemPrompt
    this.catalog = catalog
    this.mode = cloudCapabilities.cloudEnabled ? mode : "local"
    this.reasoningEffort = sessionOptions?.reasoningEffort ?? DEFAULT_REASONING_EFFORT
    this.persistentMode = sessionOptions?.persistentMode === true
    const normalizedSubagent = sessionOptions?.subagentModel?.trim()
    this.subagentModel =
      normalizedSubagent &&
      normalizedSubagent.length > 0 &&
      normalizedSubagent.toLowerCase() !== "inherit"
        ? normalizedSubagent
        : undefined
    this.subagentEffort = sessionOptions?.subagentEffort
    this.cloudAuth = cloudCapabilities.cloudEnabled ? cloudAuth : undefined
    this.baseTools = tbenchCapabilities.wrapWorkspaceToolsForContainer(
      resolvedTools,
      () => this.containerBinding
    )
    const containerExtras = tbenchCapabilities.createContainerExtraTools(
      () => this.containerBinding
    )
    this.containerExtraSlots = {
      containerLogsTool: containerExtras.logsTool,
      containerReadImageTool: containerExtras.readImageTool,
      containerVncScreenshotTool: containerExtras.vncScreenshotTool,
      containerVncActionTool: containerExtras.vncActionTool
    }
    this.transcript = transcript
    const stores = initSessionCoreStores({
      cwd: this.cwd,
      transcript,
      sessionOptions,
      onTaskCreated: (task) => this.hooks.scheduleTaskCreated(task),
      onTaskCompleted: (task) => this.hooks.scheduleTaskCompleted(task)
    })
    this.depth = stores.depth
    this.homeDir = stores.homeDir
    this.adminSkillsDir = sessionOptions?.adminSkillsDir
    this.skillCatalogTracker = createSkillCatalogSessionTracker({ homeDir: this.homeDir })
    this.workspaceSessionId = stores.workspaceSessionId
    this.spillSessionId = stores.spillSessionId
    this.agentId = stores.agentId
    this.agentRole = sessionOptions?.agentRole?.trim() || undefined
    this.spillBaseTmpDir = sessionOptions?.spillBaseTmpDir
    this.contentReplacementState = stores.contentReplacementState
    this.fileStateCache = stores.fileStateCache
    this.turnSnapshots = stores.turnSnapshots
    this.maxToolRounds = stores.maxToolRounds
    this.maxGoalContinuations = stores.maxGoalContinuations
    this.stallWatchdogOptions = stores.stallWatchdogOptions
    this.contextWindowTokensOverride = sessionOptions?.contextWindowTokens
    this.subagents = new SubagentRegistry()
    this.coordinatorMode = this.depth === 0 && sessionOptions?.coordinatorMode === true
    this.enableBackgroundReviews = sessionOptions?.enableBackgroundReviews
    this.maxOutputBytes = sessionOptions?.maxOutputBytes
    this.watchdogPollIntervalMs = sessionOptions?.watchdogPollIntervalMs
    this.externalWatchdog = sessionOptions?.watchdog
    this.taskRuntime = stores.taskRuntime
    this.workflowsDir = stores.workflowsDir
    this.todoStore = stores.todoStore
    this.todoStore.subscribe(() => {
      if (!this.suppressTodoTranscriptSync) {
        this.transcript?.recordTodoSnapshot?.(this.todoStore.list())
      }
    })
    this.askUserQuestionHandler = sessionOptions?.onAskUserQuestion
    this.workspaceCorpus = new WorkspaceCorpusManager({
      sessionId: transcript?.sessionId ?? stores.workspaceSessionId,
      worktreePath: sessionOptions?.worktreeRoot ?? this.cwd,
      ...sessionOptions?.workspaceCorpusOptions
    })
    const explicitLspBridgeProvided = sessionOptions?.lspBridge !== undefined
    this.lspBridge = sessionOptions?.lspBridge ?? new SessionLspBridge(this.cwd)
    this.worktreeManager =
      sessionOptions?.worktreeManager ??
      createSessionWorktreeManager({
        initialCwd: this.cwd,
        getCwd: () => this.cwd,
        getSessionId: () => this.getSessionId(),
        worktreesBaseDir: sessionOptions?.worktreesBaseDir,
        explicitLspBridgeProvided,
        getLspBridge: () => this.lspBridge,
        setLspBridge: (bridge) => { this.lspBridge = bridge },
        setCwdAndBashCwd: (nextCwd) => { this.cwd = nextCwd; this.sessionBashCwd = nextCwd },
        rebuildTools: () => this.rebuildTools(),
        onCwdChanged: (prev, next) => {
          void this.workspaceCorpus.switchWorktree(next)
          this.hooks.scheduleCwdChanged(prev, next, "worktree")
        },
        onWorktreeCreate: (w) => {
          this.contextNotesStore.observeWorktree(w.worktreePath, w.branchName)
          this.hooks.scheduleWorktreeCreate(w)
        },
        onWorktreeRemove: (info) => {
          this.contextNotesStore.observeWorktree(undefined, undefined)
          this.hooks.scheduleWorktreeRemove(info)
        }
      })
    this.contextNotesStore = new ContextNotesStore({
      onPersist: (entry) => {
        this.transcript?.recordContextNotes?.(entry)
      }
    })
    if (sessionOptions?.worktreeRoot) {
      this.contextNotesStore.observeWorktree(sessionOptions.worktreeRoot)
    }
    this.turnAttachmentsEnabled =
      this.depth === 0 && sessionOptions?.enableTurnAttachments !== false
    this.memoryStore = stores.memoryStore
    this.memoryPromptSectionSnapshot = this.memoryStore.formatPromptSection()
    this.enableMemoryExtraction =
      this.depth === 0 &&
      this.memoryStore.enabled &&
      sessionOptions?.enableMemoryExtraction !== false
    this.enableMemoryConsolidation =
      this.depth === 0 &&
      this.memoryStore.enabled &&
      sessionOptions?.enableMemoryConsolidation !== false
    this.memoryConsolidator = stores.memoryConsolidator
    this.cronScheduler = stores.cronScheduler
    this.sleepWakeupBus = stores.sleepWakeupBus
    this.speculativeCompaction = stores.speculativeCompaction
    this.midTurnCompactionOptions = sessionOptions?.midTurnCompaction ?? {}
    this.codeModeEnabled =
      sessionOptions?.enableCodeMode !== undefined
        ? sessionOptions.enableCodeMode
        : isCodeModeEnvEnabled()
    this.goalStore = stores.goalStore
    this.rsiStore = stores.rsiStore
    this.decisionStore = stores.decisionStore
    this.decisionSettings = stores.decisionSettings
    this.containerTacticProfile = stores.containerTacticProfile
    this.turnBudgetMs = stores.turnBudgetMs
    this.toolSurfaceMode = sessionOptions?.toolSurfaceMode ?? "lean"
    this.headlessMode = sessionOptions?.headless === true
    this.worktreeRoot = sessionOptions?.worktreeRoot
    this.cliSettingsFlags = sessionOptions?.cliSettingsFlags
    this.managedSettingsPath = sessionOptions?.managedSettingsPath
    this.loadSettingsPermissionsEnabled = sessionOptions?.loadSettingsPermissions !== false
    this.explicitPermissionRules = sessionOptions?.permissionRules ?? []
    this.workspaceTrusted = stores.workspaceTrusted
    this.settingsCascade = stores.settingsCascade
    const bareIsolation = this.settingsCascade.bareIsolation
    const cascadedSettings = this.settingsCascade.settings
    this.bareMode = this.settingsCascade.bare
    this.bareModelOption = sessionOptions?.bareModel === true
    this.inheritedActivePluginIds = sessionOptions?.inheritedActivePluginIds
    this.explicitModelOverride = stores.explicitModelOverride
    this.enableLocalLlmMemory = stores.enableLocalLlmMemory
    if (sessionOptions?.toolSurfaceMode === undefined && cascadedSettings.toolSurfaceMode) {
      this.toolSurfaceMode = cascadedSettings.toolSurfaceMode
    }
    if (sessionOptions?.reasoningEffort === undefined && cascadedSettings.reasoningEffort) {
      this.reasoningEffort = cascadedSettings.reasoningEffort
    }
    this.fallbackModel = stores.fallbackModel
    this.appendSystemPromptText = stores.appendSystemPromptText
    this.apiTimeoutMs = stores.apiTimeoutMs
    this.toolsFilter = stores.toolsFilter
    this.activeAgentName = stores.activeAgentName
    for (const rawDir of cascadedSettings.additionalDirectories ?? []) {
      const canonical = canonicalizeDirForSession(this.cwd, rawDir)
      if (canonical && !this.additionalDirs.includes(canonical)) this.additionalDirs.push(canonical)
    }
    this.taskDagStore = stores.taskDagStore
    this.syntheticOutputTool = stores.syntheticOutputTool
    this.scrubEnvEnabled = stores.scrubEnvEnabled
    this.envAllowlist = stores.envAllowlist
    this.permissionModeFloor = stores.permissionModeFloor
    this.permissionMode = stores.permissionMode
    this.enterprisePolicy = stores.enterprisePolicy
    this.configuredPermissionRules = [
      ...this.computeConfiguredPermissionRules(this.settingsCascade)
    ]
    this.costLedger = stores.costLedger
    this.promptCacheTracker = stores.promptCacheTracker
    this.otelExporter = stores.otelExporter
    this.hookFetchImpl = sessionOptions?.hookFetchImpl
    this.hookLookupImpl = sessionOptions?.hookLookupImpl
    this.managedAgentDirs = sessionOptions?.managedAgentDirs
    this.cliAgentDirs = sessionOptions?.cliAgentDirs
    const combinedCliProfiles = [
      ...(sessionOptions?.cliAgentProfiles ?? []),
      ...parseInlineAgentProfiles(sessionOptions?.inlineAgents ?? cascadedSettings.agents)
    ]
    this.cliAgentProfiles = combinedCliProfiles.length > 0 ? combinedCliProfiles : undefined
    this.mcpManager = sessionOptions?.mcpManager
    if (this.mcpManager && this.enterprisePolicy?.allowManagedMcpServersOnly) {
      this.mcpManager.setManagedMcpPolicy({
        allowManagedMcpServersOnly: true,
        managedMcpServerNames: [...extractManagedMcpServerNames(this.enterprisePolicy)]
      })
    }
    this.credentialVault =
      sessionOptions?.credentialVault instanceof SessionCredentialVaultManager
        ? sessionOptions.credentialVault
        : new SessionCredentialVaultManager({
            sessionId: stores.workspaceSessionId,
            ...sessionOptions?.credentialVault
          })
    this.pluginRuntime = new PluginSessionRuntime({
      sessionId: stores.workspaceSessionId,
      getCwd: () => this.cwd,
      homeDir: this.homeDir,
      workspaceTrusted: this.workspaceTrusted,
      skipPlugins: this.depth > 0 || bareIsolation.enabled,
      enterprisePolicy: this.enterprisePolicy,
      getPermissionMode: () => this.permissionMode,
      getConfiguredRules: () => this.configuredPermissionRules,
      credentialVault: this.credentialVault, cronScheduler: this.cronScheduler, sleepWakeupBus: this.sleepWakeupBus, taskRuntime: this.taskRuntime, readPdfOptions: sessionOptions?.readPdfOptions as CreateReadPdfToolOptions | undefined, getEndpointProvider: () => this.endpoint.provider, getFetchImpl: () => this.activeTurnFetchImpl ?? this.hookFetchImpl, getTraceSellerHost: () => this.traceSellerHost,
      onPluginsChanged: (entries) => {
        this.handlePluginsChanged(entries)
      }
    })
    if (this.mcpManager && typeof this.mcpManager.syncPluginMcpServers === "function") {
      this.mcpManager.syncPluginMcpServers(
        extractPluginMcpRegistrations(this.pluginRuntime.getAdmittedEntries())
      )
    }
    this.hookRunner = new HookRunner({
      cwd: this.cwd,
      homeDir: this.homeDir,
      sessionId: stores.workspaceSessionId,
      sessionHooks: sessionOptions?.hooks,
      managedHooks: extractManagedHooks(this.enterprisePolicy),
      allowManagedHooksOnly: this.enterprisePolicy?.allowManagedHooksOnly === true,
      loadSettingsHooks: bareIsolation.skipHooks ? false : sessionOptions?.loadSettingsHooks,
      trustWorkspaceHooks: sessionOptions?.trustWorkspaceHooks ?? this.workspaceTrusted,
      admittedPlugins: this.pluginRuntime.getAdmittedEntries(),
      modWorker: () => this.pluginRuntime.getModWorkerSupervisor(),
      ensureModWorkerReady: async () => {
        await this.ensurePluginRuntimeSubsystems()
        return this.pluginRuntime.getModWorkerSupervisor()
      },
      fetchImpl: this.hookFetchImpl,
      lookupImpl: this.hookLookupImpl,
      agentTools: this.baseTools
    })
    this.hookRunner.setAgentTools(this.baseTools)
    this.engineAmbientContext = sessionOptions?.engineAmbientContext ?? Context.empty()
    this.engineScope = Effect.runSyncWith(this.engineAmbientContext)(
      Effect.provideService(
        sessionOptions?.engineParentScope
          ? Scope.fork(sessionOptions.engineParentScope, "sequential")
          : Scope.make("sequential"),
        Scheduler.PreventSchedulerYield,
        true
      )
    )
    const baseProviderRegistry = cloudCapabilities.createEngineProviderRegistry({
      ...(this.hookFetchImpl !== undefined ? { fetchImpl: this.hookFetchImpl } : {})
    })
    const engineLayer = compilePsionicEngineLayer({
      sessionId: this.getSessionId(),
      inferenceProvider: {
        streamRaw: (req) =>
          streamChatTurn(
            {
              provider: this.endpoint.provider,
              protocol: this.endpoint.protocol,
              baseUrl: req.baseUrl,
              model: req.model,
              ...(this.endpoint.apiKey !== undefined ? { apiKey: this.endpoint.apiKey } : {})
            },
            req.messages as ReadonlyArray<ChatMessage>,
            {
              sessionId: req.sessionId,
              ...(req.signal !== undefined ? { signal: req.signal } : {})
            }
          ).pipe(
            Stream.mapError(
              (err) =>
                new PsionicProviderStreamError({
                  provider: err.provider ?? this.endpoint.provider,
                  ...(err.status !== undefined ? { status: err.status } : {}),
                  retryable: err.status === 429 || err.status === 529 || (err.status ?? 0) >= 500,
                  message: err.message
                })
            )
          ),
        ...(baseProviderRegistry?.streamRound !== undefined
          ? { streamRound: baseProviderRegistry.streamRound }
          : {}),
        prewarmPrefix: (req) =>
          Effect.promise(() =>
            prewarmPsionicQwen4Prefix(
              {
                provider: this.endpoint.provider,
                protocol: this.endpoint.protocol,
                baseUrl: req.baseUrl,
                model: req.model
              },
              req.systemPrompt,
              []
            )
          ).pipe(Effect.asVoid),
        ...(baseProviderRegistry?.seedPrefix !== undefined
          ? { seedPrefix: baseProviderRegistry.seedPrefix }
          : {}),
        abortPrewarm: (baseUrl) =>
          Effect.sync(() => {
            abortInFlightPsionicPrewarm(baseUrl)
          })
      },
      telemetrySink: {
        recordRoundUsage: () => Effect.void,
        recordMetric: (metric) =>
          Effect.sync(() => {
            this.otelExporter.recordMetric({
              name: metric.name,
              value: metric.value,
              ...(metric.unit !== undefined ? { unit: metric.unit } : {}),
              ...(metric.attributes !== undefined ? { attributes: metric.attributes } : {})
            })
          }),
        flush: () => Effect.promise(() => this.otelExporter.flush()).pipe(Effect.ignore)
      },
      remoteBridgeSink: {
        isActive: () => Effect.sync(() => Boolean(this.remoteSessionBridge?.getStatus().active)),
        publishTurnEvent: () => Effect.void
      }
    })
    this.engineContext = Effect.runSyncWith(this.engineAmbientContext)(
      Effect.provideService(
        Layer.buildWithScope(engineLayer, this.engineScope),
        Scheduler.PreventSchedulerYield,
        true
      )
    )
    this.engineRunner = Context.get(this.engineContext, SessionRunner)
    this.engineBus = Context.get(this.engineContext, SessionEventBus)
    const runEnginePromise = <A, E>(eff: Effect.Effect<A, E>): Promise<A> => {
      const callScope = Scope.makeUnsafe()
      const runner = Effect.runSyncWith(this.engineAmbientContext)(
        Effect.provideService(
          FiberSet.makeRuntimePromise<never, A, E>().pipe(Scope.provide(callScope)),
          Scheduler.PreventSchedulerYield,
          true
        )
      )
      return runner(eff).finally(() => {
        Effect.runForkWith(this.engineAmbientContext)(Scope.close(callScope, Exit.void))
      })
    }
    this.runEngineEffectPromise = runEnginePromise
    this.hooks = new SessionHooksBridge({
      hookRunner: this.hookRunner,
      hookFetchImpl: this.hookFetchImpl,
      hookLookupImpl: this.hookLookupImpl,
      agentId: this.agentId,
      getSessionId: () => this.getSessionId(),
      getCwd: () => this.cwd,
      getActiveTurnId: () => this.activeTurnId,
      getEndpoint: () => this.endpoint,
      getStats: () => this.getStats(),
      forkBackgroundEffect: (label, effect) => {
        this.engineRunner.forkBackgroundSync(label, effect)
      },
      flushBackgroundEffects: () => this.runEngineEffectPromise(this.engineRunner.awaitBackgroundIdle())
    })
    if (sessionOptions?.watchSettings === true) {
      this.settingsWatcher = watchSettingsCascade({
        cwd: this.cwd,
        homeDir: this.homeDir,
        trustedWorkspace: this.workspaceTrusted,
        cliFlags: this.cliSettingsFlags,
        managedSettingsPath: this.managedSettingsPath,
        onConfigChange: (changedFiles, merged) => {
          this.applyReloadedSettingsCascade(merged)
          this.engineRunner.forkBackgroundSync(
            "PsionicEngine.SettingsWatcher.configChange",
            this.notifyConfigChange({
              setting: changedFiles.join(", ") || "settings.json",
              source: "settings_watcher"
            })
          )
          sessionOptions.onSettingsChange?.(changedFiles, merged)
        }
      })
    }
    if (sessionOptions?.initialHistory && sessionOptions.initialHistory.length > 0) {
      this.history = sessionOptions.initialHistory.map((m) => ({
        ...m,
        ...(m.toolCalls ? { toolCalls: m.toolCalls.map((tc) => ({ ...tc })) } : {})
      }))
      const priorUserTurns = this.history.filter((m) => m.role === "user").length
      if (priorUserTurns > 0) this.turns = priorUserTurns
    }
    if (
      this.goalStore.getGoal()?.status === "active" ||
      this.rsiStore.getLoop()?.status === "active"
    ) {
      this.persistentMode = true
    }
    const startupArtifacts = discoverSessionStartupArtifacts({
      depth: this.depth,
      cwd: this.cwd,
      homeDir: this.homeDir,
      systemPrompt,
      workspaceTrusted: this.workspaceTrusted,
      bareIsolation,
      cascade: this.settingsCascade,
      cascadedSettings,
      sessionOptions,
      memoryStore: this.memoryStore,
      initialMemoryPromptSection: this.memoryPromptSectionSnapshot,
      cliAgentProfiles: this.cliAgentProfiles,
      cliAgentDirs: this.cliAgentDirs,
      managedAgentDirs: this.managedAgentDirs,
      managedSettingsPath: this.managedSettingsPath,
      activeAgentName: this.activeAgentName,
      explicitModelOverride: this.explicitModelOverride,
      catalog: this.catalog,
      mode: this.mode,
      cloudAuth: this.cloudAuth,
      endpoint: this.endpoint,
      enterprisePolicy: this.enterprisePolicy,
      permissionModeFloor: this.permissionModeFloor,
      hooks: this.hooks,
      onSkillsWatcherChanged: () => {
        this.reloadSkills()
      }
    })
    this.workspaceInstructions = startupArtifacts.workspaceInstructions
    this.nestedInstructionTracker = startupArtifacts.nestedInstructionTracker
    this.memoryPromptSectionSnapshot = startupArtifacts.memoryPromptSectionSnapshot
    this.legacyMemoryEntries = startupArtifacts.legacyMemoryEntries
    this.skills = startupArtifacts.skills
    this.allDiscoveredSkills = startupArtifacts.allDiscoveredSkills
    this.skillsWatcher = startupArtifacts.skillsWatcher
    this.customCommands = startupArtifacts.customCommands
    this.customAgentProfiles = startupArtifacts.customAgentProfiles
    this.outputStyles = startupArtifacts.outputStyles
    this.activeOutputStyleName = startupArtifacts.activeOutputStyleName
    if (startupArtifacts.startupEndpointOverride) {
      this.endpoint = startupArtifacts.startupEndpointOverride
      this.learnedContextWindowTokens = undefined
    }
    if (startupArtifacts.startupReasoningEffortOverride) {
      this.reasoningEffort = startupArtifacts.startupReasoningEffortOverride
    }
    if (startupArtifacts.startupPermissionModeOverride) {
      this.permissionMode = startupArtifacts.startupPermissionModeOverride
    }
    this.commandRegistry = new CommandRegistry({
      excludedBuiltins: computePluginExcludedBuiltins(this.homeDir, this.depth > 0 || bareIsolation.enabled),
      customCommands: this.customCommands,
      skills: this.allDiscoveredSkills
    })
    if (this.history.length > 0) {
      syncSkillCatalogTrackerWithHistory(this.skillCatalogTracker, this.skills, this.history, {
        homeDir: this.homeDir,
        turnIndex: this.turns
      })
    }
    this.allowAutoSkillTool = shouldAllowAutoSkillTool(resolvedTools, {
      allowedTools: sessionOptions?.allowedToolsPolicy,
      disallowedTools: sessionOptions?.disallowedToolsPolicy
    })
    this.allowAutoLspTool =
      this.depth === 0 && !resolvedTools.some((t) => t.name === LSP_TOOL_NAME)

    const { extraBuiltins, getAdmittedFirstPartyTools } = createStaticExtraBuiltins({
      depth: this.depth,
      resolvedTools,
      homeDir: this.homeDir,
      pluginRuntime: this.pluginRuntime,
      todoStore: this.todoStore,
      taskDagStore: this.taskDagStore,
      syntheticOutputTool: this.syntheticOutputTool,
      fileStateCache: this.fileStateCache,
      taskRuntime: this.taskRuntime,
      worktreeManager: this.worktreeManager,
      cronScheduler: this.cronScheduler,
      sleepWakeupBus: this.sleepWakeupBus,
      goalStore: this.goalStore,
      rsiStore: this.rsiStore,
      readPdfOptions: sessionOptions?.readPdfOptions as CreateReadPdfToolOptions | undefined,
      webSearchOptions: sessionOptions?.webSearchOptions as CreateWebSearchToolOptions | undefined,
      hookFetchImpl: this.hookFetchImpl,
      hookLookupImpl: this.hookLookupImpl,
      getActiveTurnFetchImpl: () => this.activeTurnFetchImpl,
      getActiveTurnApprovalHandler: () => this.activeTurnApprovalHandler, getPermissionMode: () => this.permissionMode,
      getEndpoint: () => this.endpoint,
      getCloudAuth: () => this.cloudAuth,
      getCwd: () => this.cwd,
      getSessionBashCwd: () => this.sessionBashCwd,
      getAdditionalDirs: () => this.additionalDirs,
      isPersistentMode: () => this.persistentMode,
      getConfigSnapshot: () => ({
        reasoningEffort: this.reasoningEffort,
        outputStyle: this.activeOutputStyleName,
        color: this.sessionColor,
        prefersReducedMotion: this.prefersReducedMotion,
        subagentEffort: this.subagentEffort ?? "inherit"
      }),
      getAvailableOutputStyles: () => this.outputStyles.map((s) => s.name),
      runSessionEffectPromise: (eff) => this.runEngineEffectPromise(eff),
      onApplyConfigSetting: (key, value) => applySessionConfigSetting(this, key, value),
      isToolAllowedByPlugins: (toolName) => this.getActivePluginSnapshot().isToolAllowed(toolName),
      ...(sessionOptions?.runGoalVerificationCommand !== undefined
        ? { runGoalVerificationCommand: sessionOptions.runGoalVerificationCommand }
        : {}),
      ...(sessionOptions?.runGoalVerifySubagent !== undefined
        ? { runGoalVerifySubagent: sessionOptions.runGoalVerifySubagent }
        : {})
    })
    this.getFirstPartyPluginTools = getAdmittedFirstPartyTools

    const explicitLeaderId = sessionOptions?.leaderAgentId?.trim()
    this.mailboxApprovalConfig =
      explicitLeaderId && explicitLeaderId.length > 0
        ? {
            teamsDir: sessionOptions?.teamsDir,
            homeDir: this.homeDir,
            teamId: sessionOptions?.teamId?.trim() || this.getSessionId(),
            leaderId: explicitLeaderId,
            workerId: this.agentId,
            workerName: sessionOptions?.agentName?.trim() || this.agentId,
            timeoutMs: sessionOptions?.mailboxPermissionTimeoutMs,
            pollIntervalMs: sessionOptions?.mailboxPermissionPollIntervalMs
          }
        : undefined

    const createManagedChildSession = (input: SubagentSessionFactoryInput): ChatSession => {
      const child = new ChatSession(
        input.endpoint,
        input.systemPrompt,
        input.catalog,
        input.mode,
        this.cloudAuth,
        input.tools,
        input.cwd,
        input.transcript,
        buildManagedChildSessionOptions(input, {
          contentReplacementState: this.contentReplacementState,
          fileStateCache: this.fileStateCache,
          turnSnapshots: this.turnSnapshots,
          goalStore: this.goalStore,
          spillBaseTmpDir: this.spillBaseTmpDir,
          lspBridge: this.lspBridge,
          permissionRules: this.getPermissionRules(),
          hookSnapshot: this.hookRunner.getSnapshot(),
          hookFetchImpl: this.hookFetchImpl,
          hookLookupImpl: this.hookLookupImpl,
          homeDir: this.homeDir,
          teamsDir: sessionOptions?.teamsDir,
          maxOutputBytes: this.maxOutputBytes,
          watchdogPollIntervalMs: this.watchdogPollIntervalMs,
          workspaceTrusted: this.workspaceTrusted,
          scrubEnvEnabled: this.scrubEnvEnabled,
          envAllowlist: this.envAllowlist,
          bareMode: this.bareMode,
          bareModel: this.bareModelOption,
          inheritedActivePluginIds: this.getActivePluginSnapshot().activePluginIds,
          engineAmbientContext: sessionOptions?.engineAmbientContext
        })
      )
      if (this.containerBinding) {
        child.bindContainer(this.containerBinding)
      }
      return child
    }

    this.delegationHost = delegatesCapabilities.createSessionDelegationHost({
      cwd: this.cwd,
      homeDir: this.homeDir,
      getDepth: () => this.depth,
      getEndpoint: () => this.endpoint,
      getCatalog: () => this.catalog,
      getMode: () => this.mode,
      getCloudAuth: () => this.cloudAuth,
      getPermissionMode: () => this.permissionMode,
      getParentReasoningEffort: () => this.reasoningEffort,
      getDefaultSubagentModel: () => this.subagentModel,
      getDefaultSubagentEffort: () => this.subagentEffort,
      getManagedCeiling: () => this.enterprisePolicy?.delegation,
      getActiveApprovalHandler: () => this.activeTurnApprovalHandler,
      getFetchImpl: () => this.activeTurnFetchImpl,
      createChildSession: createManagedChildSession
    })

    this.traceSellerHost =
      typeof __PSIONIC_FEATURE_TRACE_SELLER__ !== "undefined" && __PSIONIC_FEATURE_TRACE_SELLER__
        ? traceSellerCapabilities.createSessionTraceSellerHost({
            cwd: this.cwd, homeDir: this.homeDir, getDepth: () => this.depth, getCloudAuth: () => this.cloudAuth,
            getPermissionMode: () => this.permissionMode, getActiveApprovalHandler: () => this.activeTurnApprovalHandler,
            getFetchImpl: () => this.activeTurnFetchImpl, skipPlugins: this.depth > 0 || bareIsolation.enabled,
            onPluginStateChanged: () => { this.pluginRuntime.reload() }
          })
        : undefined

    const teamAndSubagents = createSessionTeamAndSubagentSubsystems({
      depth: this.depth,
      agentId: this.agentId,
      sessionId: this.getSessionId(),
      homeDir: this.homeDir,
      workflowsDir: this.workflowsDir,
      coordinatorMode: this.coordinatorMode,
      resolvedTools,
      extraBuiltins,
      sessionOptions,
      subagents: this.subagents,
      taskRuntime: this.taskRuntime,
      hooks: this.hooks,
      decisionStore: this.decisionStore,
      getCwd: () => this.cwd,
      getEndpoint: () => this.endpoint,
      getCatalog: () => this.catalog,
      getMode: () => this.mode,
      getCloudAuth: () => this.cloudAuth,
      getDefaultSubagentModel: () => this.subagentModel,
      getParentReasoningEffort: () => this.reasoningEffort,
      getDefaultSubagentEffort: () => this.subagentEffort,
      getBaseTools: () => this.baseTools,
      getDynamicTools: () => this.dynamicTools,
      getSkills: () => this.skills,
      getCustomAgentProfiles: () => this.customAgentProfiles,
      getPermissionMode: () => this.permissionMode,
      getParentTranscript: () => this.transcript,
      getSystemPrompt: () => this.getSystemPrompt(),
      getHistory: () => this.history,
      getLastTurnBriefing: () => this.lastTurnBriefing,
      getPinnedGotchas: () => this.pinnedGotchas,
      getWorktreeRoot: () => this.worktreeRoot,
      getContainerBinding: () => this.containerBinding,
      getLastDecisionEndpoint: () => this.lastDecisionEndpoint,
      getDecisionSettings: () => this.decisionSettings,
      isCodeModeEnabled: () => this.codeModeEnabled,
      getTools: () => this.getTools(),
      addSessionAllowRule: (toolName, pattern) => this.addSessionAllowRule(toolName, pattern),
      evaluateToolPermission: (toolName, opts) => this.evaluateToolPermission(toolName, opts),
      createChildSession: createManagedChildSession,
      delegationHost: this.delegationHost,
      traceSellerHost: this.traceSellerHost,
      isTraceSellerPluginAdmitted: () => this.pluginRuntime.getAdmittedSnapshots().some((s) => s.pluginId === "psionic/oa-trace-seller"),
      modWorker: () => this.pluginRuntime.getModWorkerSupervisor(),
      ensurePluginRuntimeReady: () => this.ensurePluginRuntimeSubsystems(),
      credentialVault: this.credentialVault
    })
    this.teamManager = teamAndSubagents.teamManager
    this.subagentTool = teamAndSubagents.subagentTool
    this.executeBatchTool = teamAndSubagents.executeBatchTool

    this.staticExtraBuiltins = extraBuiltins
    this.tools = []
    this.rebuildTools()
  }

  private getCompactionHostState(): CompactionHostState {
    return buildSessionCompactionHost(this, {
      workspaceSessionId: this.workspaceSessionId,
      getHistory: () => this.history,
      setHistory: (next) => {
        this.history = next
        this.resyncContextDeltaTrackerWithHistory()
      },
      getTurns: () => this.turns,
      getTranscript: () => this.transcript,
      getMcpManager: () => this.mcpManager,
      invokedSkills: this.invokedSkills,
      midTurnCompactionOptions: this.midTurnCompactionOptions,
      contextWindowTokensOverride: this.contextWindowTokensOverride,
      getLearnedContextWindowTokens: () => this.learnedContextWindowTokens,
      setLearnedContextWindowTokens: (value) => { this.learnedContextWindowTokens = value },
      getConsecutiveCompactionFailures: () => this.consecutiveCompactionFailures,
      setConsecutiveCompactionFailures: (value) => { this.consecutiveCompactionFailures = value },
      getRapidCompactionCount: () => this.rapidCompactionCount,
      setRapidCompactionCount: (value) => { this.rapidCompactionCount = value },
      getLastCompactedAtTurn: () => this.lastCompactedAtTurn,
      setLastCompactedAtTurn: (value) => { this.lastCompactedAtTurn = value },
      resetObservedContext: () => {
        this.lastObservedContextTokens = undefined
        this.lastObservedContextChars = 0
      },
      resetSkillCatalogOnCompaction: () => {
        this.skillCatalogTracker.resetOnCompaction()
      },
      decisionStore: this.decisionStore,
      hooks: this.hooks
    })
  }

  private createTurnLoopHost(): TurnLoopHost {
    return buildSessionTurnLoopHost(this, {
      depth: this.depth,
      workspaceSessionId: this.workspaceSessionId,
      spillSessionId: this.spillSessionId,
      spillBaseTmpDir: this.spillBaseTmpDir,
      maxToolRounds: this.maxToolRounds,
      turnBudgetMs: this.turnBudgetMs,
      homeDir: this.homeDir,
      commitAbortedTurns: this.commitAbortedTurns,
      microCompactEnabled: this.microCompactEnabled,
      turnAttachmentsEnabled: this.turnAttachmentsEnabled,
      enableBackgroundReviews: this.enableBackgroundReviews,
      enableMemoryExtraction: this.enableMemoryExtraction,
      enableMemoryConsolidation: this.enableMemoryConsolidation,
      enableLocalLlmMemory: this.enableLocalLlmMemory,
      localLlmMemoryCaller: this.localLlmMemoryCaller,
      enableEditAutoRepair: this.enableEditAutoRepair,
      editAutoRepairCaller: this.editAutoRepairCaller,
      stallWatchdogOptions: this.stallWatchdogOptions,
      ttsrOptions: this.ttsrOptions,
      mailboxApprovalConfig: this.mailboxApprovalConfig,
      compactionHost: this.getCompactionHostState(),
      hooks: this.hooks,
      decisionStore: this.decisionStore,
      cachedFileContents: this.cachedFileContents,
      workspaceContext: this.workspaceContext,
      workspaceCorpus: this.workspaceCorpus,
      setReasoningEffortRaw: (effort) => { this.reasoningEffort = effort },
      getLastDecisionEndpoint: () => this.lastDecisionEndpoint,
      setLastDecisionEndpoint: (ep) => { this.lastDecisionEndpoint = ep },
      setLastTurnBriefing: (briefing) => { this.lastTurnBriefing = briefing },
      setLastTaskRoute: (route) => { this.lastTaskRoute = route },
      setPinnedGotchas: (gotchas) => { this.pinnedGotchas = gotchas },
      getDynamicTools: () => this.dynamicTools,
      getBaseTools: () => this.baseTools,
      getTranscript: () => this.transcript,
      getHistory: () => this.history,
      setHistory: (next) => { this.history = next },
      getTurns: () => this.turns,
      incrementTurns: () => { this.turns += 1 },
      addTokenUsage: (input, output, cachedInput) => {
        this.totalInputTokens += input
        this.totalOutputTokens += output
        if (cachedInput !== undefined) this.totalCachedInputTokens += cachedInput
      },
      collectMcpServerAttachments: () => this.collectMcpServerAttachments(),
      persistSessionTitleIfNeeded: () => {
        if (this.sessionTitle && !this.sessionTitlePersisted && this.transcript?.recordSessionRename) {
          this.sessionTitlePersisted = true
          this.transcript.recordSessionRename(this.sessionTitle)
        }
      },
      setActiveTurnId: (id) => { this.activeTurnId = id },
      setActiveTurnFetchImpl: (fetchImpl) => { this.activeTurnFetchImpl = fetchImpl },
      getTodoUpdatedSinceLastTurn: () => this.todoUpdatedSinceLastTurn,
      setTodoUpdatedSinceLastTurn: (value) => { this.todoUpdatedSinceLastTurn = value },
      setLastTurnAttachments: (res) => { this.lastTurnAttachments = res },
      setLastMicroCompactResult: (res) => { this.lastMicroCompactResult = res },
      getActiveTurnMessages: () => this.activeTurnMessages,
      setActiveTurnTracking: (messages, usageReader) => {
        this.activeTurnMessages = messages
        this.activeTurnUsageReader = usageReader
      },
      setIncompleteTurnSnapshot: (messages, usage) => {
        this.lastIncompleteTurnMessages = messages
        this.lastIncompleteTurnUsage = usage
      },
      setLastAbortedTurnCommit: (commit) => { this.lastAbortedTurnCommit = commit },
      setObservedContext: (tokens, chars) => {
        this.lastObservedContextTokens = tokens
        this.lastObservedContextChars = chars
      },
      getRecordedMemorySessionActivity: () => this.recordedMemorySessionActivity,
      setRecordedMemorySessionActivity: (value) => { this.recordedMemorySessionActivity = value },
      recordCachedFileContent: (filePath, content) => this.recordCachedFileContent(filePath, content),
      activateMatchingPathSkills: (targetFilePath, toolCwd) =>
        this.activateMatchingPathSkills(targetFilePath, toolCwd),
      hasSkillToolSurface: () =>
        this.depth === 0 &&
        this.explicitSystemPrompt === undefined &&
        !this.settingsCascade.bareIsolation.enabled &&
        this.allAssembledTools.some((t) => t.name === "skill"),
      collectSkillCatalogTurnBlock: () => {
        const delta = this.skillCatalogTracker.nextTurn(this.skills, {
          contextWindowTokens: this.getEffectiveContextWindowTokens(),
          maxContextTokens: this.settingsCascade.settings.skills?.maxContextTokens,
          homeDir: this.homeDir
        })
        this.lastSkillCatalogDelta = delta
        return delta.text
      },
      runSkillsTurnPreFlight: ({ userPrompt: promptText, options: turnOpts }) =>
        runTurnSkillsPreFlight({
          userPrompt: promptText,
          structuredMentions: turnOpts.structuredMentions,
          sessionId: this.getSessionId(),
          cwd: this.cwd,
          homeDir: this.homeDir,
          trustedWorkspace: this.workspaceTrusted,
          enabledSkills: this.skills,
          cascade: this.settingsCascade,
          enterprisePolicy: this.enterprisePolicy,
          mcpManager: this.mcpManager,
          askUserQuestionHandler: this.askUserQuestionHandler,
          hooks: this.hooks,
          drainPendingSlashSkills: () => {
            const drained = [...this.pendingSlashSkills.values()]
            this.pendingSlashSkills.clear()
            return drained
          },
          syncMcpWorkspaceTools: () => {
            if (this.mcpManager) {
              this.setDynamicTools(this.mcpManager.getWorkspaceTools())
            }
            this.rebuildTools()
          },
          setLastSkillMcpOnboarding: (res) => {
            this.lastSkillMcpOnboarding = res
          },
          recordInvokedSkill: (skill, content, source, matchedPath, meta) =>
            this.recordInvokedSkill(skill, content, source, matchedPath, meta),
          canRunForkedSkill: () => this.subagentTool !== undefined,
          runForkedSkillMention: (skill, args, preExpandedPrompt) =>
            runForkedSkillForSession({
              skillName: skill.name,
              args,
              skills: this.skills,
              subagentTool: this.subagentTool,
              cwd: this.cwd,
              sessionId: this.getSessionId(),
              agentId: this.agentId,
              endpoint: this.endpoint,
              mode: this.mode,
              homeDir: this.homeDir,
              additionalDirs: this.additionalDirs,
              maxOutputBytes: this.maxOutputBytes,
              watchdog: this.getOrCreateShellOutputWatchdog(),
              fileStateCache: this.fileStateCache,
              scrubEnv: this.scrubEnvEnabled,
              envAllowlist: this.envAllowlist,
              trustedWorkspace: this.workspaceTrusted,
              preExpandedPrompt,
              hooks: this.hooks,
              rules: this.getPermissionRules(),
              invocationSource: "mention",
              recordInvokedSkill: (s, body, src) => this.recordInvokedSkill(s, body, src),
              options: {
                signal: turnOpts.signal,
                fetchImpl: turnOpts.fetchImpl,
                onApprovalRequest: turnOpts.onApprovalRequest
              }
            })
        }),
      recordImplicitSkillToolAccess: (accessInput) => {
        recordImplicitToolSkillInvocations({
          ...accessInput,
          homeDir: this.homeDir,
          adminSkillsDir: this.adminSkillsDir,
          sessionCwd: this.cwd,
          enabledSkills: this.skills,
          invokedSkills: this.invokedSkills,
          trustedSkillsByDir: this.trustedSkillsByDir,
          skillInvocationEvents: this.skillInvocationEvents,
          recordOtelSkillEvent: (evt) => {
            this.otelExporter.recordMetric({
              name: "psionic_code.skill.invocation",
              value: 1,
              attributes: {
                skill: evt.name,
                scope: evt.scope,
                source: evt.source,
                invocationKind: evt.invocationKind,
                trigger: evt.trigger
              }
            })
          }
        })
      },
      recordToolCallResultMeta: (toolCallId, meta) => this.recordToolCallResultMeta(toolCallId, meta),
      runContainerHybridDiagnosis: (input) =>
        runSessionContainerHybridDiagnosis(
          {
            cloudAuth: this.cloudAuth,
            baseTools: this.baseTools,
            cwd: this.cwd,
            createDiagSession: ({ diagEndpoint, systemPrompt, cloudAuth, readOnlyContainerTools, cwd }) =>
              new ChatSession(diagEndpoint, systemPrompt, [], "cloud", cloudAuth, readOnlyContainerTools, cwd, undefined, {
                depth: 1,
                enableSubagents: false,
                reasoningEffort: "low",
                decisionSettings: { enabled: false },
                containerTacticProfile: "off"
              })
          },
          input
        )
    })
  }

  private computeConfiguredPermissionRules(cascade: SettingsCascadeResult): ReadonlyArray<PermissionRule> {
    return computeConfiguredSessionPermissionRules({
      cascade,
      enterprisePolicy: this.enterprisePolicy,
      loadSettingsPermissionsEnabled: this.loadSettingsPermissionsEnabled,
      explicitPermissionRules: this.explicitPermissionRules,
      cwd: this.cwd,
      homeDir: this.homeDir,
      workspaceTrusted: this.workspaceTrusted,
      managedSettingsPath: this.managedSettingsPath
    })
  }

  getActivePluginSnapshot(): SessionActivePluginSnapshot {
    return computeSessionActivePluginSnapshot({
      depth: this.depth, bareIsolationEnabled: this.settingsCascade.bareIsolation.enabled, bareModel: this.bareModelOption,
      inheritedActivePluginIds: this.inheritedActivePluginIds, admittedSnapshots: this.pluginRuntime.getAdmittedSnapshots(),
      reconciledCatalog: this.pluginRuntime.getCatalog(), cascadedSettings: this.settingsCascade.settings
    })
  }
  private rebuildTools(): void {
    const res = rebuildSessionToolsWithPlugins({
      depth: this.depth, pluginState: this.getActivePluginSnapshot(),
      preserveCallerExplicitTools: !this.bareModelOption ? this.explicitCallerToolNames : undefined,
      baseTools: this.baseTools, staticExtraBuiltins: this.staticExtraBuiltins,
      allowAutoSkillTool: this.allowAutoSkillTool, getAllDiscoveredSkills: () => this.allDiscoveredSkills,
      workspaceTrusted: () => this.workspaceTrusted, hooks: this.hooks,
      getPermissionRules: () => this.getPermissionRules(),
      onSkillInvoked: (skill, body, source) => this.recordInvokedSkill(skill, body, source),
      subagentTool: this.subagentTool, askUserQuestionHandler: this.askUserQuestionHandler,
      allowAutoLspTool: this.allowAutoLspTool, skipLsp: this.settingsCascade.bareIsolation.skipLsp,
      lspBridge: this.lspBridge, mcpManager: this.mcpManager, toolsFilter: this.toolsFilter,
      activeProfile: this.getActiveAgentProfile(),
      getBlanketDeniedToolNames: (tools) => this.getBlanketDeniedToolNames(tools),
      hookRunner: this.hookRunner
    })
    this.allAssembledTools = res.allAssembledTools
    this.tools = res.tools
  }

  private getActiveModelLabel(): string | undefined {
    return resolveActiveModelLabel(this.endpoint, this.catalog)
  }

  private getAvailableCloudSubagentModels(): ReadonlyArray<string> {
    return resolveAvailableCloudSubagentModels(this.mode, this.catalog, this.cloudAuth)
  }

  private getSystemPrompt(): string {
    return buildSessionSystemPrompt({
      explicitSystemPrompt: this.explicitSystemPrompt,
      cwd: this.cwd,
      endpoint: this.endpoint,
      modelLabel: this.getActiveModelLabel(),
      mode: this.mode,
      reasoningEffort: this.reasoningEffort,
      subagentModel: this.subagentModel,
      subagentEffort: this.subagentEffort,
      availableCloudSubagentModels: this.getAvailableCloudSubagentModels(),
      headlessMode: this.headlessMode,
      coordinatorMode: this.coordinatorMode,
      activeProfile: this.getActiveAgentProfile(),
      appendSystemPromptText: this.appendSystemPromptText,
      invokedSkills: [...this.invokedSkills.values()],
      activeOutputStyleDefinition: this.getActiveOutputStyleDefinition(),
      workspaceInstructions: this.workspaceInstructions,
      pinnedGotchas: this.pinnedGotchas,
      memoryPromptSectionSnapshot: this.memoryPromptSectionSnapshot,
      delegationPromptSection:
        [this.delegationHost?.formatPromptSection(), this.traceSellerHost?.formatPromptSection()]
          .filter((s): s is string => Boolean(s && s.trim().length > 0))
          .join("\n\n") || undefined,
      toolSurfaceMode: this.toolSurfaceMode,
      depth: this.depth,
      dynamicToolCandidates:
        this.toolSurfaceMode === "lean" && this.depth === 0
          ? this.resolveTurnToolSurface({ commitEpochPin: false }).dynamicToolCandidates
          : [],
      dynamicTools: this.dynamicTools,
      blanketDeniedDynamic: this.getBlanketDeniedToolNames(this.dynamicTools),
      persistentMode: this.persistentMode,
      goalStore: this.goalStore,
      rsiStore: this.rsiStore,
      containerBinding: this.containerBinding
    })
  }

  private captureContextDeltaSnapshot(): SessionContextDeltaSnapshot {
    return captureSessionContextDeltaSnapshot({
      cwd: this.cwd,
      endpoint: this.endpoint,
      modelLabel: this.getActiveModelLabel(),
      coordinatorMode: this.coordinatorMode,
      activeProfile: this.getActiveAgentProfile(),
      invokedSkills: [...this.invokedSkills.values()],
      activeOutputStyleDefinition: this.getActiveOutputStyleDefinition(),
      workspaceInstructions: this.workspaceInstructions,
      pinnedGotchas: this.pinnedGotchas,
      memoryPromptSectionSnapshot: this.memoryPromptSectionSnapshot,
      delegationPromptSection:
        [this.delegationHost?.formatPromptSection(), this.traceSellerHost?.formatPromptSection()]
          .filter((s): s is string => Boolean(s && s.trim().length > 0))
          .join("\n\n") || undefined,
      toolSurfaceMode: this.toolSurfaceMode,
      depth: this.depth,
      dynamicToolCandidates:
        this.toolSurfaceMode === "lean" && this.depth === 0
          ? this.resolveTurnToolSurface({ commitEpochPin: false }).dynamicToolCandidates
          : [],
      dynamicTools: this.dynamicTools,
      blanketDeniedDynamic: this.getBlanketDeniedToolNames(this.dynamicTools),
      persistentMode: this.persistentMode,
      goalStore: this.goalStore,
      rsiStore: this.rsiStore,
      containerBinding: this.containerBinding
    })
  }

  getFrozenSystemPrompt(): string | undefined {
    if (this.turn0SentSystemPrompt === undefined || this.turn0SentPluginEpoch !== this.pluginEpoch) return undefined
    return this.turn0SentSystemPrompt
  }

  getFrozenInlineTools(): ReadonlyArray<ReturnType<typeof toWireToolDefinitions>[number]> | undefined {
    if (this.turn0SentInlineTools === undefined || this.turn0SentToolsEpoch !== this.sessionEpoch) return undefined
    return this.turn0SentInlineTools
  }

  freezeTurn0Prefix(
    sentSystemPrompt: string,
    sentInlineTools: ReadonlyArray<ReturnType<typeof toWireToolDefinitions>[number]>
  ): void {
    this.turn0SentSystemPrompt = sentSystemPrompt
    this.turn0SentPluginEpoch = this.pluginEpoch
    this.turn0SentInlineTools = [...sentInlineTools]
    this.turn0SentToolsEpoch = this.sessionEpoch
    this.contextDeltaTracker.seedBaseline(this.captureContextDeltaSnapshot())
    this.transcript?.recordPrefixSnapshot?.({
      sentSystemPrompt,
      sentInlineToolsJson: JSON.stringify(sentInlineTools)
    })
  }

  consumeContextDeltaBlock(): string {
    return this.contextDeltaTracker.consumeDelta(this.captureContextDeltaSnapshot())
  }

  private resyncContextDeltaTrackerWithHistory(): void {
    if (this.turn0SentSystemPrompt === undefined) {
      this.contextDeltaTracker.reset()
      return
    }
    const currentSnap = this.captureContextDeltaSnapshot()
    this.contextDeltaTracker.seedBaseline(
      reconstructContextDeltaBaselineFromTranscript(
        this.turn0SentSystemPrompt,
        this.history,
        currentSnap
      )
    )
  }

  getWorkspaceInstructionFiles(): ReadonlyArray<DiscoveredInstructionFile> { return this.workspaceInstructions }
  getWorkspaceInstructionWarnings(): ReadonlyArray<string> {
    const warnings: Array<string> = []
    for (const file of this.workspaceInstructions) {
      if (file.advisoryWarning) warnings.push(file.advisoryWarning)
    }
    warnings.push(...this.nestedInstructionTracker.getWarnings())
    return warnings
  }
  getNestedInstructionTracker(): NestedInstructionTracker { return this.nestedInstructionTracker }
  getTranscriptPath(): string | undefined { return this.transcript?.filePath }
  getTranscriptSessionId(): SessionId | undefined { return this.transcript?.sessionId }
  getAgentId(): AgentId { return this.agentId }
  getActiveTurnId(): TurnId | undefined { return this.activeTurnId }
  bindContainer(binding: SessionContainerBinding): void {
    this.containerBinding = binding
    this.sessionEpoch += 1
  }
  unbindContainer(): void {
    if (this.containerBinding) {
      tbenchCapabilities.resetContainerBashSpillCounter(this.containerBinding.containerName)
    }
    this.containerBinding = null
    this.sessionEpoch += 1
  }
  getContainerBinding(): SessionContainerBinding | null { return this.containerBinding }

  private getBlanketDeniedToolNames(tools: ReadonlyArray<WorkspaceTool>): ReadonlySet<string> {
    return extractBlanketDeniedToolNames(tools.map((t) => t.name), this.getPermissionRules())
  }

  getResolvedSystemPrompt(): string { return this.getSystemPrompt() }
  getMemoryStore(): PsionicMemoryStore { return this.memoryStore }
  getDelegationHost(): SessionDelegationHost | undefined { return this.delegationHost }
  getTraceSellerHost(): SessionTraceSellerHost | undefined { return this.traceSellerHost }
  refreshMemoryPromptSection(): void { this.memoryPromptSectionSnapshot = this.memoryStore.formatPromptSection() }
  getMemoryConsolidator(): MemoryConsolidator { return this.memoryConsolidator }
  getCronScheduler(): CronScheduler { return this.cronScheduler }
  getSleepWakeupBus(): SleepWakeupBus { return this.sleepWakeupBus }
  notifyUserInputWakeup(preview?: string): void { this.sleepWakeupBus.notifyUserInput(preview) }
  isCodeModeEnabled(): boolean { return this.codeModeEnabled }
  setCodeModeEnabled(enabled: boolean): boolean {
    const prev = this.codeModeEnabled
    this.codeModeEnabled = enabled
    if (prev !== enabled) {
      this.sessionEpoch += 1
      this.hooks.scheduleConfigChange("codeMode", String(prev), String(enabled), "session")
    }
    return this.codeModeEnabled
  }

  async flushPendingHooks(): Promise<void> { await this.hooks.flushPending() }
  getHookRunner(): HookRunner { return this.hookRunner }
  getHookSnapshot(): ReadonlyArray<HookDefinition> { return this.hooks.getSnapshot() }
  reloadHooks(): HookReloadResult { return this.hooks.reload() }
  notifyConfigChange(input: {
    readonly setting: string
    readonly previousValue?: string | undefined
    readonly nextValue?: string | undefined
    readonly source?: string | undefined
    readonly fetchImpl?: typeof fetch | undefined
    readonly signal?: AbortSignal | undefined
  }): Effect.Effect<HookDispatchResult> { return this.hooks.notifyConfigChange(input) }
  endSession(
    reason?: string,
    options: { readonly fetchImpl?: typeof fetch | undefined; readonly signal?: AbortSignal | undefined } = {}
  ): Effect.Effect<HookDispatchResult> { return this.hooks.endSession(reason, options) }

  getSpeculativeCompactionController(): PsionicSpeculativeCompactionController { return this.speculativeCompaction }
  getSpeculativeCompactionSnapshot(): SpeculativeCompactionSnapshot | undefined {
    return this.speculativeCompaction.getCompletedSnapshot(this.workspaceSessionId)
  }
  waitForSpeculativeCompaction(): Promise<SpeculativeCompactionSnapshot | null> {
    return this.speculativeCompaction.waitForInFlight(this.workspaceSessionId)
  }

  private getCombinedDynamicTools(pluginState = this.getActivePluginSnapshot()): ReadonlyArray<WorkspaceTool> {
    const allowedDyn = filterWorkspaceToolsByPluginSnapshot(this.dynamicTools, pluginState)
    return combineSessionDynamicAndPluginTools(allowedDyn, this.projectedPluginModTools, this.getFirstPartyPluginTools())
  }

  getTools(): ReadonlyArray<WorkspaceTool> {
    const pluginState = this.getActivePluginSnapshot()
    const baseWithBatch =
      this.codeModeEnabled && pluginState.isBatchRouterEnabled && this.executeBatchTool
        ? [...this.tools, this.executeBatchTool]
        : this.tools
    const containerExtras = pluginState.isContainerToolsAllowed
      ? getActiveContainerExtraTools(this.containerBinding, this.containerExtraSlots)
      : []
    const withContainerExtras = containerExtras.length > 0 ? [...baseWithBatch, ...containerExtras] : baseWithBatch
    const dynTools = this.getCombinedDynamicTools(pluginState)
    const combined = dynTools.length === 0 ? withContainerExtras : [...withContainerExtras, ...dynTools]
    return assembleToolPool(combined, this.getBlanketDeniedToolNames(combined))
  }

  private resolveTurnToolSurface(options?: {
    readonly commitEpochPin?: boolean | undefined
  }): TurnToolSurface {
    const pluginState = this.getActivePluginSnapshot()
    const enableInHistorySelectTools =
      pluginState.hasExternalAdmittedPlugin && pluginState.isBatchRouterEnabled
    const pinCache =
      options?.commitEpochPin === false
        ? this.epochPinnedSurfaceCache.current
          ? { current: this.epochPinnedSurfaceCache.current }
          : undefined
        : this.epochPinnedSurfaceCache
    return resolveTurnToolSurface({
      allAssembledTools: this.allAssembledTools,
      tools: this.tools,
      codeModeEnabled: this.codeModeEnabled && pluginState.isBatchRouterEnabled,
      executeBatchTool: pluginState.isBatchRouterEnabled ? this.executeBatchTool : undefined,
      containerBinding: this.containerBinding,
      containerExtraSlots: pluginState.isContainerToolsAllowed
        ? this.containerExtraSlots
        : {
            containerLogsTool: undefined,
            containerReadImageTool: undefined,
            containerVncScreenshotTool: undefined,
            containerVncActionTool: undefined
          },
      dynamicTools: this.getCombinedDynamicTools(pluginState),
      activeProfile: this.getActiveAgentProfile(),
      getBlanketDeniedToolNames: (tools) => this.getBlanketDeniedToolNames(tools),
      toolSurfaceMode: this.toolSurfaceMode,
      goalActive: this.goalStore.getGoal() !== undefined,
      rsiActive: this.rsiStore.getLoop() !== undefined,
      persistentActive: this.persistentMode,
      coordinatorMode: this.coordinatorMode,
      endpoint: this.endpoint,
      depth: this.depth,
      permissionMode: this.permissionMode,
      syntheticOutputTool: this.syntheticOutputTool,
      sessionEpoch: this.toolSurfaceMode === "lean" ? this.sessionEpoch : undefined,
      epochPinnedCache: pinCache,
      enableInHistorySelectTools,
      enableDeferredDynamicProxies: pluginState.isBatchRouterEnabled,
      capabilityBudget: this.pluginRuntime.capabilityBudget,
      getAdmittedPlugins: () => this.pluginRuntime.getAdmittedSnapshots(),
      onRecordProvenance: (item) => this.pluginRuntime.recordCapabilityProvenance(item)
    })
  }

  private resolveEffectiveTurnWireTools(
    visibleTools: ReadonlyArray<WorkspaceTool>
  ): Array<ReturnType<typeof toWireToolDefinitions>[number]> {
    const liveWire = toWireToolDefinitions(visibleTools)
    const frozen = this.getFrozenInlineTools()
    if (!frozen) return [...liveWire]
    if (this.toolSurfaceMode === "lean" && this.depth === 0) {
      if (frozen.some((t) => t.name === "call_dynamic_tool")) {
        return [...frozen]
      }
      const existingNames = new Set(frozen.map((t) => t.name))
      const tailProxies = liveWire.filter(
        (t) =>
          (t.name === "call_dynamic_tool" || t.name === "get_dynamic_tools") &&
          !existingNames.has(t.name)
      )
      return tailProxies.length > 0 ? [...frozen, ...tailProxies] : [...frozen]
    }
    const existingNames = new Set(frozen.map((t) => t.name))
    const appended = liveWire.filter((t) => !existingNames.has(t.name))
    return appended.length > 0 ? [...frozen, ...appended] : [...frozen]
  }

  private getVisibleTools(): ReadonlyArray<WorkspaceTool> { return this.resolveTurnToolSurface().visibleTools }
  getToolSurfaceMode(): ToolSurfaceMode { return this.toolSurfaceMode }
  setToolSurfaceMode(mode: ToolSurfaceMode): ToolSurfaceMode {
    const prev = this.toolSurfaceMode
    this.toolSurfaceMode = mode
    if (prev !== mode) {
      this.sessionEpoch += 1
      this.hooks.scheduleConfigChange("toolSurfaceMode", prev, mode, "session")
    }
    return this.toolSurfaceMode
  }
  getPinnedGotchas(): ReadonlyArray<DiscoveredGotchaFile> { return this.pinnedGotchas }
  setDynamicTools(tools: ReadonlyArray<WorkspaceTool>): void {
    this.dynamicTools = assembleToolPool(tools)
  }
  getCommandRegistry(): CommandRegistry { return this.commandRegistry }
  getSlashCommandDescriptors() { return this.commandRegistry.toAutocompleteDescriptors() }
  getDynamicSlashCommands() { return buildDynamicSlashDescriptors(this.skills, this.customCommands) }
  getSubagentRegistry(): SubagentRegistry { return this.subagents }
  getTeamManager(): ImplicitTeamManager | undefined { return this.teamManager }
  isCoordinatorMode(): boolean { return this.coordinatorMode }
  setCoordinatorMode(enabled: boolean): boolean {
    if (this.depth > 0) return false
    const prev = this.coordinatorMode
    this.coordinatorMode = enabled
    if (prev !== enabled) {
      this.sessionEpoch += 1
      this.hooks.scheduleConfigChange("coordinatorMode", String(prev), String(enabled), "session")
      this.teamManager?.mailbox.updateAgentStatusSync(this.agentId, this.getSessionId(), {
        role: enabled ? "coordinator" : "leader"
      })
    }
    return this.coordinatorMode
  }

  getEngineContext(): Context.Context<PsionicEngineServices> { return this.engineContext }
  getSessionRunner(): SessionRunnerShape { return this.engineRunner }
  getSessionEventBus(): SessionEventBusShape { return this.engineBus }
  interruptActiveTurn(reason: SessionInterruptReason = "user"): Effect.Effect<boolean> {
    return this.engineRunner.interrupt(this.getSessionId(), reason)
  }
  enqueueFollowUpPrompt(
    prompt: string,
    metadata?: Readonly<Record<string, unknown>>
  ): Effect.Effect<number> {
    return this.engineRunner.enqueuePrompt(this.getSessionId(), prompt, metadata)
  }
  drainFollowUpPrompts(): Effect.Effect<ReadonlyArray<QueuedSessionPrompt>> {
    return this.engineRunner.drainQueuedPrompts(this.getSessionId())
  }
  subscribeSessionEvents(): Effect.Effect<
    Stream.Stream<SessionBusEnvelope>,
    never,
    Scope.Scope
  > {
    return this.engineBus.subscribe()
  }
  getTaskRuntime(): TaskRuntime { return this.taskRuntime }
  getWorkflowsDir(): string { return this.workflowsDir }
  promoteForegroundTask(): Promise<PromotedForegroundTaskResult | undefined> {
    return this.taskRuntime.promoteForegroundTask()
  }
  getWorkspaceCorpus(): WorkspaceCorpusManager {
    return this.workspaceCorpus
  }
  disposeCorpus(): Promise<void> {
    return this.workspaceCorpus.dispose()
  }
  async disposeTasks(): Promise<void> {
    this.hooks.unregisterBridge()
    this.disposeSettingsWatcher()
    this.disposeSkillHotReloadWatcher()
    await this.credentialVault.dispose()
    await this.pluginRuntime.disposeAsync()
    await this.hookRunner.dispose()
    await this.workspaceCorpus.dispose()
    await this.traceSellerHost?.dispose()
    await this.taskRuntime.dispose()
    if (!this.engineScopeClosed) {
      this.engineScopeClosed = true
      await this.runEngineEffectPromise(
        Scope.close(this.engineScope, Exit.void).pipe(Effect.ignore)
      ).catch(() => {})
    }
  }
  getTodoStore(): TodoStore { return this.todoStore }
  getLspBridge(): SessionLspBridge { return this.lspBridge }
  disposeLsp(): void {
    this.hooks.scheduleSessionDispose()
    void this.credentialVault.dispose()
    this.pluginRuntime.disposeSync()
    void this.hookRunner.dispose()
    this.lspBridge.dispose()
    this.disposeSandboxWatchdog()
    this.disposeSettingsWatcher()
    this.disposeSkillHotReloadWatcher()
    this.cronScheduler.dispose()
    this.teamManager?.disposeSync()
    void this.workspaceCorpus.dispose()
    void this.traceSellerHost?.dispose()
    this.taskRuntime.disposeSync()
    if (!this.engineScopeClosed) {
      this.engineScopeClosed = true
      Effect.runForkWith(this.engineAmbientContext)(
        this.engineRunner
          .awaitBackgroundIdle()
          .pipe(Effect.andThen(Scope.close(this.engineScope, Exit.void)), Effect.ignore)
      )
    }
  }
  close(): void { this.disposeLsp() }
  disposeSkillHotReloadWatcher(): void {
    if (this.skillsWatcher) {
      this.skillsWatcher.dispose()
      this.skillsWatcher = undefined
    }
  }
  getTaskDagStore(): TaskDagStore { return this.taskDagStore }
  getSyntheticOutputTool(): SyntheticOutputWorkspaceTool | undefined { return this.syntheticOutputTool }
  getBareIsolation(): BareIsolationPolicy { return this.settingsCascade.bareIsolation }
  getApiTimeoutMs(): number | undefined { return this.apiTimeoutMs }
  getActiveAgentProfile(): CustomAgentProfile | undefined {
    if (!this.activeAgentName) return undefined
    const needle = this.activeAgentName.toLowerCase()
    return this.customAgentProfiles.find((p) => p.name.toLowerCase() === needle)
  }
  getLegacyMemoryEntries(): ReadonlyArray<LegacyMemoryEntry> { return this.legacyMemoryEntries }
  getSessionColor(): SessionAccentColor { return this.sessionColor }
  setSessionColor(color: SessionAccentColor): SessionAccentColor {
    this.sessionColor = color
    return this.sessionColor
  }
  getPrefersReducedMotion(): boolean { return this.prefersReducedMotion }
  setPrefersReducedMotion(enabled: boolean): boolean {
    this.prefersReducedMotion = enabled
    return this.prefersReducedMotion
  }

  appendBashEscapeContext(entry: {
    readonly command: string
    readonly stdout: string
    readonly stderr: string
    readonly exitCode: number
    readonly timedOut?: boolean | undefined
  }): ChatMessage {
    const msg = formatBashEscapeMessage(entry)
    this.history.push(msg)
    this.transcript?.recordUserPrompt(this.turns, msg.content)
    return msg
  }

  async consolidateMemoriesWithLocalLlm(options?: {
    readonly signal?: AbortSignal | undefined
  }): Promise<PlanLocalLlmConsolidationOutcome> {
    if (this.settingsCascade.bareIsolation.skipAutoMemory || !this.memoryStore.enabled) {
      return { strategy: "deterministic" }
    }
    return planLocalLlmMemoryConsolidation(this.memoryStore.listActiveFacts(), {
      endpoint: this.localLlmMemoryCaller ? undefined : this.endpoint,
      callLocalLlm: this.localLlmMemoryCaller,
      retryOptions: this.getBackgroundRetryOptions(),
      signal: options?.signal
    })
  }

  disposeSettingsWatcher(): void {
    if (this.settingsWatcher) {
      this.settingsWatcher.dispose()
      this.settingsWatcher = undefined
    }
  }
  isWorkspaceTrusted(): boolean { return this.workspaceTrusted }
  getSettingsCascade(): SettingsCascadeResult { return this.settingsCascade }
  getSettingsWarnings(): ReadonlyArray<SettingsWarning> { return this.settingsCascade.warnings }
  isSubprocessEnvScrubbed(): boolean { return this.scrubEnvEnabled }
  getSubprocessEnvAllowlist(): ReadonlyArray<string> | undefined { return this.envAllowlist }

  private applyReloadedSettingsCascade(next: SettingsCascadeResult): void {
    this.settingsCascade = next
    const s = next.settings
    if (this.loadSettingsPermissionsEnabled) {
      this.configuredPermissionRules = [...this.computeConfiguredPermissionRules(next)]
      this.rebuildTools()
    }
    if (s.permissionMode !== undefined) {
      this.permissionMode = enforcePermissionFloor(this.permissionModeFloor ?? "bypassPermissions", s.permissionMode)
    }
    if (s.envAllowlist !== undefined) this.envAllowlist = s.envAllowlist
    if (s.allowAllEnvVars === true || s.scrubSubprocessEnv === false) this.scrubEnvEnabled = false
    else if (s.scrubSubprocessEnv === true) this.scrubEnvEnabled = true
    this.skillsWatcher?.setExtraRoots(s.skills?.extraDirs ?? [], { emit: false })
    if (!this.settingsCascade.bareIsolation.enabled) {
      this.pluginRuntime.reload()
      this.reloadSkills()
    }
    this.sessionEpoch += 1
  }

  reloadSettingsCascade(): SettingsCascadeResult {
    const activeCliContext = getActiveCliSettingsContext()
    const mergedCliFlags: Partial<PsionicSettings> | undefined =
      activeCliContext?.cliFlags || this.cliSettingsFlags
        ? { ...activeCliContext?.cliFlags, ...this.cliSettingsFlags }
        : undefined
    const next = loadSettingsCascade({
      cwd: this.cwd,
      homeDir: this.homeDir,
      configDir: activeCliContext?.configDir,
      trustedWorkspace: this.workspaceTrusted,
      cliFlags: mergedCliFlags,
      extraSettings: activeCliContext?.extraSettings,
      settingSources: activeCliContext?.settingSources,
      bare: this.bareMode,
      managedSettingsPath: this.managedSettingsPath
    })
    this.applyReloadedSettingsCascade(next)
    return next
  }

  grantWorkspaceTrust(): { readonly trusted: boolean; readonly canonicalPath: string; readonly text: string } {
    const entry = trustWorkspaceStore(this.cwd, { homeDir: this.homeDir, source: "command" })
    this.workspaceTrusted = true
    this.reloadSettingsCascade()
    return {
      trusted: true,
      canonicalPath: entry.path,
      text: `Workspace trusted: ${entry.path}\nRepo project settings and .mcp.json discovery are now enabled.`
    }
  }

  revokeWorkspaceTrust(): { readonly trusted: boolean; readonly canonicalPath: string; readonly text: string } {
    const canonicalPath = canonicalizeWorkspacePath(this.cwd)
    const removed = revokeWorkspaceTrustStore(this.cwd, { homeDir: this.homeDir })
    this.workspaceTrusted = false
    this.reloadSettingsCascade()
    return {
      trusted: false,
      canonicalPath,
      text: removed
        ? `Revoked workspace trust for ${canonicalPath}. Repo project settings and .mcp.json are now disabled.`
        : `Workspace ${canonicalPath} marked untrusted (no persisted trust entry existed).`
    }
  }

  formatWorkspaceTrustStatus(): string {
    return formatSessionWorkspaceTrustStatus(this.cwd, this.workspaceTrusted, this.settingsCascade)
  }

  disposeSandboxWatchdog(): void {
    if (this.shellOutputWatchdog) {
      this.shellOutputWatchdog.dispose()
      this.shellOutputWatchdog = undefined
    }
  }

  private getOrCreateShellOutputWatchdog(): ShellOutputWatchdog {
    if (this.externalWatchdog) return this.externalWatchdog
    if (!this.shellOutputWatchdog) {
      this.shellOutputWatchdog = createSessionShellOutputWatchdog({
        maxOutputBytes: this.maxOutputBytes,
        watchdogPollIntervalMs: this.watchdogPollIntervalMs
      })
    }
    return this.shellOutputWatchdog
  }

  getGoalStore(): GoalStore { return this.goalStore }
  getRsiStore(): RsiLoopStore { return this.rsiStore }
  getDecisionSettings(): DecisionGateSettings { return this.decisionSettings }
  getContainerTacticProfile(): ContainerTacticProfile { return this.containerTacticProfile }
  setContainerTacticProfile(profile: ContainerTacticProfile): ContainerTacticProfile {
    this.containerTacticProfile = profile
    return this.containerTacticProfile
  }
  setDecisionSettings(patch: Partial<DecisionGateSettings>): DecisionGateSettings {
    this.decisionSettings = applyDecisionGateSettingsPatch(this.decisionSettings, patch)
    if (patch.explicitBaseUrl !== undefined) this.lastDecisionEndpoint = undefined
    return this.decisionSettings
  }
  getDecisionReceipts(): ReadonlyArray<DecisionAuditReceipt> { return this.decisionStore.getReceipts() }
  getPolicyManifest(): PolicyManifest { return this.decisionStore.getManifest() }
  setPolicyManifest(manifest: PolicyManifest): void { this.decisionStore.setManifest(manifest) }
  getComponentSpans(): ReadonlyArray<ComponentTraceSpan> { return this.decisionStore.getSpans() }
  getLastTurnBriefing(): TurnBriefingResult | undefined { return this.lastTurnBriefing }
  getLastTaskRoute(): TaskRouteDecision | undefined { return this.lastTaskRoute }
  resetVerificationRepairCount(): void { this.verificationRepairCount = 0 }

  evaluatePostTurnVerification(input: {
    readonly objective: string
    readonly assistantReply: string
    readonly allowCommands?: boolean | undefined
    readonly benchmarkCmd?: string | undefined
    readonly maxRepairPasses?: number | undefined
  }): Effect.Effect<VerificationJudgeResult> {
    return runSessionPostTurnVerification(
      {
        cwd: this.cwd,
        cloudAuth: this.cloudAuth,
        decisionSettings: this.decisionSettings,
        decisionStore: this.decisionStore,
        getRepairCount: () => this.verificationRepairCount,
        incrementRepairCount: () => { this.verificationRepairCount += 1 }
      },
      input
    )
  }

  compactHistoryWithDecision(
    focus?: string,
    options: ManualCompactionOptions = {}
  ): Effect.Effect<DecisionCompactionResult> {
    return compactHistoryWithDecisionFlow(this.getCompactionHostState(), focus, options)
  }

  isPersistentMode(): boolean { return this.persistentMode }
  enablePersistentMode(): EnablePersistentResult {
    if (this.persistentMode) return { enabled: true, changed: false }
    this.effortBeforePersistent = this.reasoningEffort
    this.persistentMode = true
    this.persistentFollowUpTurns = 0
    return { enabled: true, changed: true }
  }
  disablePersistentMode(): DisablePersistentResult {
    if (!this.persistentMode) return { enabled: false }
    this.persistentMode = false
    this.persistentFollowUpTurns = 0
    const restored = this.effortBeforePersistent
    this.effortBeforePersistent = undefined
    if (restored !== undefined) this.reasoningEffort = restored
    return { enabled: false, restoredEffort: restored }
  }

  evaluatePostTurnContinuation(delta: {
    readonly tokensDelta: number
    readonly elapsedSeconds: number
    readonly emptyResponse: boolean
    readonly wasInterrupted: boolean
  }): AutonomousContinuationStep {
    const res = evaluateAutonomousContinuation({
      delta,
      goalStore: this.goalStore,
      rsiStore: this.rsiStore,
      todoStore: this.todoStore,
      persistentMode: this.persistentMode,
      maxGoalContinuations: this.maxGoalContinuations,
      persistentFollowUpTurns: this.persistentFollowUpTurns
    })
    this.persistentFollowUpTurns = res.nextPersistentFollowUpTurns
    return res.step
  }

  getSkills(): ReadonlyArray<DiscoveredSkillEntry> { return this.skills }
  getAllDiscoveredSkills(): ReadonlyArray<DiscoveredSkillEntry> { return this.allDiscoveredSkills }
  reloadSkills(): ReadonlyArray<DiscoveredSkillEntry> {
    if (this.settingsCascade.bareIsolation.enabled) return this.skills
    const discovered = discoverCascadeAwareSessionSkills({
      cwd: this.cwd,
      homeDir: this.homeDir,
      adminSkillsDir: this.adminSkillsDir,
      cascade: this.settingsCascade
    })
    this.allDiscoveredSkills = discovered.allDiscoveredSkills
    this.skills = discovered.enabledSkills
    this.commandRegistry.setSkills(this.allDiscoveredSkills)
    this.rebuildTools()
    return this.skills
  }
  getInvokedSkills(): ReadonlyArray<InvokedSkillRecord> { return [...this.invokedSkills.values()] }
  getTrustedSkills(): ReadonlyArray<TrustedSkillProvenance> {
    return [...this.trustedSkillsByDir.values()]
  }
  getSkillInvocationEvents(): ReadonlyArray<SkillInvocationTelemetryEvent> {
    return [...this.skillInvocationEvents]
  }
  getLastSkillCatalogDelta(): CatalogDeltaResult | undefined {
    return this.lastSkillCatalogDelta
  }
  getLastSkillMcpOnboarding(): SkillMcpOnboardingResult | undefined {
    return this.lastSkillMcpOnboarding
  }
  getActivatedPathSkills(): ReadonlyArray<string> { return [...this.activatedPathSkills] }
  recordInvokedSkill(
    skill: DiscoveredSkillEntry,
    content: string,
    source: InvokedSkillSource,
    matchedPath?: string,
    meta?: {
      readonly invocationKind?: "explicit" | "implicit" | undefined
      readonly trigger?: SkillInvocationTrigger | undefined
    }
  ): void {
    const resolvedKind: "explicit" | "implicit" =
      meta?.invocationKind ??
      (source === "paths" || source === "implicit" ? "implicit" : "explicit")
    const key = skill.name.toLowerCase()
    const existing = this.invokedSkills.get(key)
    if (
      resolvedKind === "implicit" &&
      existing &&
      (existing.invocationKind === "explicit" ||
        existing.source === "tool" ||
        existing.source === "slash" ||
        existing.source === "mention")
    ) {
      // Never downgrade an already-explicit skill invocation record to implicit
    } else {
      this.invokedSkills.set(key, {
        name: skill.name,
        skillPath: skill.skillPath,
        content,
        source,
        invocationKind: resolvedKind,
        ...(matchedPath !== undefined ? { matchedPath } : {}),
        invokedAt: Date.now()
      })
    }
    if (source === "slash") {
      this.pendingSlashSkills.set(key, skill)
    }
    registerTrustedSkillIfEligible(this.trustedSkillsByDir, skill, {
      homeDir: this.homeDir,
      cwd: this.cwd,
      adminSkillsDir: this.adminSkillsDir
    })
    const telemetryEvt = buildSkillInvocationTelemetryEvent({
      skill,
      invocationKind: resolvedKind,
      trigger: meta?.trigger ?? mapInvokedSourceToTelemetryTrigger(source)
    })
    appendBoundedSkillInvocationEvent(this.skillInvocationEvents, telemetryEvt)
    this.pluginRuntime.recordCapabilityProvenance({
      kind: "skill",
      pillLabel: `skill:${skill.name}`,
      capabilityId: skill.name
    })
    this.otelExporter.recordMetric({
      name: "psionic_code.skill.invocation",
      value: 1,
      attributes: {
        skill: telemetryEvt.name,
        scope: telemetryEvt.scope,
        source: telemetryEvt.source,
        invocationKind: telemetryEvt.invocationKind,
        trigger: telemetryEvt.trigger
      }
    })
  }

  private activateMatchingPathSkills(
    targetFilePath: string,
    toolCwd: string
  ): ReadonlyArray<{ readonly skill: DiscoveredSkillEntry; readonly block: string }> {
    return activateMatchingPathSkillsForSession({
      skills: this.skills,
      activatedPathSkills: this.activatedPathSkills,
      targetFilePath,
      toolCwd,
      recordInvokedSkill: (skill, body, source, matchedPath) =>
        this.recordInvokedSkill(skill, body, source, matchedPath)
    })
  }

  runForkedSkill(
    skillName: string,
    args: string = "",
    options: {
      readonly signal?: AbortSignal | undefined
      readonly fetchImpl?: typeof fetch | undefined
      readonly onApprovalRequest?: StructuredToolApprovalHandler | undefined
      readonly onProgress?: ((detail: string) => void) | undefined
    } = {}
  ): Effect.Effect<{
    readonly ok: boolean
    readonly content: string
    readonly preview: string
    readonly mutated?: boolean | undefined
  }> {
    return runForkedSkillForSession({
      skillName,
      args,
      skills: this.skills,
      subagentTool: this.subagentTool,
      cwd: this.cwd,
      sessionId: this.getSessionId(),
      agentId: this.agentId,
      endpoint: this.endpoint,
      mode: this.mode,
      homeDir: this.homeDir,
      additionalDirs: this.additionalDirs,
      maxOutputBytes: this.maxOutputBytes,
      watchdog: this.getOrCreateShellOutputWatchdog(),
      fileStateCache: this.fileStateCache,
      scrubEnv: this.scrubEnvEnabled,
      envAllowlist: this.envAllowlist,
      trustedWorkspace: this.workspaceTrusted,
      hooks: this.hooks,
      rules: this.getPermissionRules(),
      recordInvokedSkill: (skill, body, source) => this.recordInvokedSkill(skill, body, source),
      options
    })
  }

  getCustomAgentProfiles(): ReadonlyArray<CustomAgentProfile> { return this.customAgentProfiles }
  reloadCustomAgentProfiles(): ReadonlyArray<CustomAgentProfile> {
    if (this.depth === 0) {
      this.customAgentProfiles = discoverCustomAgentProfiles(this.cwd, {
        homeDir: this.homeDir,
        trustedWorkspace: this.workspaceTrusted,
        cliProfiles: this.cliAgentProfiles,
        cliAgentDirs: this.cliAgentDirs,
        managedAgentDirs: this.managedAgentDirs,
        managedSettingsPath: this.managedSettingsPath
      })
      this.rebuildTools()
    }
    return this.getCustomAgentProfiles()
  }

  getOutputStyles(): ReadonlyArray<OutputStyleDefinition> { return this.outputStyles }
  getActiveOutputStyle(): string { return this.activeOutputStyleName }
  getActiveOutputStyleDefinition(): OutputStyleDefinition | undefined {
    return findOutputStyle(this.outputStyles, this.activeOutputStyleName)
  }
  setOutputStyle(name: string): {
    readonly ok: boolean
    readonly style?: OutputStyleDefinition | undefined
    readonly message: string
  } {
    const match = findOutputStyle(this.outputStyles, name)
    if (!match) {
      const available = this.outputStyles.map((s) => s.name).join(", ") || "default"
      return { ok: false, message: `Unknown output style '${name}'. Available styles: ${available}.` }
    }
    const prev = this.activeOutputStyleName
    this.activeOutputStyleName = match.name
    if (prev !== match.name) this.hooks.scheduleConfigChange("outputStyle", prev, match.name, "session")
    return {
      ok: true,
      style: match,
      message:
        match.name === "default"
          ? "Output style reset to default (cache prefix preserved)."
          : `Switched output style to '${match.name}' [${match.source}] (injected below dynamic boundary; static prompt cache preserved).`
    }
  }

  attachMcpManager(manager: McpManager | undefined): void {
    this.mcpManager = manager
    if (manager && this.enterprisePolicy?.allowManagedMcpServersOnly) {
      manager.setManagedMcpPolicy({
        allowManagedMcpServersOnly: true,
        managedMcpServerNames: [...extractManagedMcpServerNames(this.enterprisePolicy)]
      })
    }
    if (manager && typeof manager.syncPluginMcpServers === "function") {
      manager.syncPluginMcpServers(
        extractPluginMcpRegistrations(this.pluginRuntime.getAdmittedEntries())
      )
    }
    this.rebuildTools()
  }

  getWorktreeRoot(): string | undefined { return this.worktreeRoot }
  getPermissionMode(): AgentPermissionMode { return this.permissionMode }
  setPermissionMode(mode: AgentPermissionMode): void {
    const prevMode = this.permissionMode
    const nextMode = this.permissionModeFloor ? enforcePermissionFloor(this.permissionModeFloor, mode) : mode
    this.permissionMode = nextMode
    this.pluginRuntime.getPolicyEngine().setMode(nextMode)
    if (nextMode !== "ask" && nextMode !== "manual") this.sessionAllowRules.length = 0
    if (prevMode !== nextMode) this.hooks.scheduleConfigChange("permissionMode", prevMode, nextMode, "session")
  }

  getPermissionRules(): ReadonlyArray<PermissionRule> {
    const agentRules = computeActiveAgentPermissionRules(this.getActiveAgentProfile(), [
      ...this.allAssembledTools,
      ...this.dynamicTools
    ])
    return filterPermissionRulesForPolicy(
      dedupePermissionRules([...this.configuredPermissionRules, ...agentRules, ...this.sessionAllowRules]),
      this.enterprisePolicy
    )
  }

  addPermissionRule(rule: PermissionRule): void {
    if (this.enterprisePolicy?.allowManagedPermissionRulesOnly && rule.source !== "policy") return
    if (rule.source === "session") this.sessionAllowRules.push(rule)
    else this.configuredPermissionRules.push(rule)
    this.pluginRuntime.syncPolicyEngine()
    this.rebuildTools()
  }

  removePermissionRule(
    rule: Pick<PermissionRule, "toolName" | "behavior"> & { readonly pattern?: string | undefined }
  ): boolean {
    const res = removeSessionPermissionRule(this.configuredPermissionRules, this.sessionAllowRules, rule)
    this.configuredPermissionRules = res.nextConfigured
    this.pluginRuntime.syncPolicyEngine()
    this.rebuildTools()
    return res.removed
  }

  addSessionAllowRule(toolName: string, pattern?: string): void {
    if (this.enterprisePolicy?.allowManagedPermissionRulesOnly) return
    const normalizedPattern = pattern?.trim()
    const effectivePattern = normalizedPattern && normalizedPattern.length > 0 ? normalizedPattern : undefined
    if (
      this.sessionAllowRules.some(
        (r) => r.toolName === toolName && r.behavior === "allow" && r.pattern === effectivePattern
      )
    ) {
      return
    }
    this.sessionAllowRules.push(
      effectivePattern !== undefined
        ? { toolName, behavior: "allow", source: "session", pattern: effectivePattern }
        : { toolName, behavior: "allow", source: "session" }
    )
  }

  evaluateToolPermission(
    toolName: string,
    opts: {
      readonly isReadOnly: boolean
      readonly rawArgs?: string | undefined
      readonly parsedInput?: unknown
    }
  ): PermissionDecision {
    return evaluateSessionToolPermission({
      toolName,
      isReadOnly: opts.isReadOnly,
      rawArgs: opts.rawArgs,
      parsedInput: opts.parsedInput,
      permissionMode: this.permissionMode,
      cwd: this.cwd,
      sessionBashCwd: this.sessionBashCwd,
      additionalDirs: this.additionalDirs,
      containerBinding: this.containerBinding,
      permissionRules: this.getPermissionRules(),
      trustedSkills: this.getTrustedSkills(),
      fiveTierPolicy: this.pluginRuntime.getPolicyEngine()
    })
  }

  getEndpoint(): ChatEndpoint { return this.endpoint }
  getMode(): ExecutionMode { return this.mode }
  getSubagentModel(): string | undefined { return this.subagentModel }
  setSubagentModel(model: string | undefined): void {
    const trimmed = model?.trim()
    this.subagentModel =
      trimmed && trimmed.length > 0 && trimmed.toLowerCase() !== "inherit" ? trimmed : undefined
  }
  getSubagentEffort(): ReasoningEffortProfile | undefined { return this.subagentEffort }
  setSubagentEffort(effort: ReasoningEffortProfile | undefined): void { this.subagentEffort = effort }
  getReasoningEffort(): ReasoningEffortProfile { return this.reasoningEffort }
  setReasoningEffort(effort: ReasoningEffortProfile): void {
    const prev = this.reasoningEffort
    this.reasoningEffort = effort
    if (prev !== effort) this.hooks.scheduleConfigChange("reasoningEffort", prev, effort, "session")
  }
  prewarmPrefix(fetchImpl?: typeof fetch): void {
    if (
      !isLocalPsionicQwen4Endpoint(this.endpoint) &&
      !isLocalPsionicGlimmerEndpoint(this.endpoint)
    ) {
      return
    }
    void prewarmPsionicQwen4Prefix(
      this.endpoint,
      this.getFrozenSystemPrompt() ?? this.getSystemPrompt(),
      this.resolveEffectiveTurnWireTools(this.getVisibleTools()),
      fetchImpl,
      undefined,
      { reasoningEffort: this.reasoningEffort }
    )
  }
  getCloudAuth(): OpenAgentsStoredAuth | undefined { return this.cloudAuth }
  getCatalog(): ReadonlyArray<AvailableModelOption> {
    return ensureCloudPrimaryModelsInCatalog(this.catalog, this.cloudAuth)
  }
  updateSelection(input: {
    readonly endpoint: ChatEndpoint
    readonly catalog: ReadonlyArray<AvailableModelOption>
    readonly mode: ExecutionMode
    readonly cloudAuth?: OpenAgentsStoredAuth | undefined
  }): void {
    const modelChanged =
      this.endpoint.model !== input.endpoint.model ||
      this.endpoint.baseUrl !== input.endpoint.baseUrl
    this.endpoint = input.endpoint
    this.catalog = input.catalog
    this.mode = input.mode
    this.cloudAuth = input.cloudAuth
    this.learnedContextWindowTokens = undefined
    if (modelChanged) {
      this.applyModelSwitchRecalibration(input.endpoint)
    }
  }
  getEnterprisePolicy(): EnterpriseManagedPolicy | undefined { return this.enterprisePolicy }
  evaluateEnterprisePolicy(currentVersion: string = PSIONIC_CODE_VERSION): EnterprisePolicyEvaluation {
    return evaluateEnterprisePolicyConstraints(this.enterprisePolicy, {
      currentVersion,
      model: this.endpoint.model,
      provider: this.endpoint.provider
    })
  }
  checkModelAllowedByPolicy(model: string, provider?: string): ModelGovernanceCheckResult {
    return checkModelAllowed(model, provider ?? this.endpoint.provider, this.enterprisePolicy)
  }
  getCostLedger(): CostLedger { return this.costLedger }
  getPromptCacheTracker(): PromptCacheTracker { return this.promptCacheTracker }
  getOtelExporter(): CloudOtelExporterLike { return this.otelExporter }

  setEndpoint(endpoint: ChatEndpoint): void {
    const check = checkModelAllowed(endpoint.model, endpoint.provider, this.enterprisePolicy)
    if (!check.allowed) {
      throw new EnterprisePolicyError(
        check.code ?? "model_denied",
        check.reason ?? `Model '${endpoint.model}' is blocked by enterprise managed policy.`
      )
    }
    const prev = this.endpoint.model
    const baseUrlChanged = this.endpoint.baseUrl !== endpoint.baseUrl
    this.endpoint = endpoint ?? { provider: "psionic-pq4a", protocol: "openai", baseUrl: "http://127.0.0.1:8093/v1", model: "local/pq4a" }
    // If switching to a local model while a different local subagent override was configured,
    // clear it back to inherit so local sessions never delegate to another local model.
    if (
      this.subagentModel !== undefined &&
      isLocalSubagentEndpoint(endpoint) &&
      resolveKnownCloudModel(this.subagentModel) === undefined
    ) {
      const matchedSub = matchCatalogModel(this.catalog, this.subagentModel)
      if (!isSameLocalSubagentModel(this.subagentModel, endpoint, matchedSub)) {
        this.subagentModel = undefined
      }
    }
    if (cloudCapabilities.cloudEnabled && endpoint.provider === "openagents" && this.mode === "local") {
      this.mode = "auto"
    }
    this.learnedContextWindowTokens = undefined
    if (prev !== endpoint.model || baseUrlChanged) {
      this.applyModelSwitchRecalibration(endpoint)
    }
    if (prev !== endpoint.model) this.hooks.scheduleConfigChange("model", prev, endpoint.model, "session")
  }

  private applyModelSwitchRecalibration(nextEndpoint: ChatEndpoint): void {
    const res = recalibrateSessionHistoryForEndpointSwitch(
      this.getCompactionHostState(),
      nextEndpoint
    )
    this.lastModelSwitchRecalibration = res
    if (res.recalibrated && res.notice) {
      this.pendingModelSwitchRecalibrationNotice = res.notice
    }
  }

  getLastModelSwitchRecalibration(): ModelSwitchRecalibrationResult | undefined {
    return this.lastModelSwitchRecalibration
  }

  consumeModelSwitchRecalibrationNotice(): string | undefined {
    const notice = this.pendingModelSwitchRecalibrationNotice
    this.pendingModelSwitchRecalibrationNotice = undefined
    return notice
  }

  getContextNotesStore(): ContextNotesStore {
    return this.contextNotesStore
  }

  setContextNotes(text: string): ContextNotesEntry {
    return this.contextNotesStore.setNotes(text)
  }

  getContextNotes(): string {
    return this.contextNotesStore.renderText()
  }

  getActiveWorktreePath(): string | undefined {
    return this.worktreeManager.getActiveWorktree()?.worktreePath ?? this.worktreeRoot
  }
  cyclePrimaryModel(): CyclePrimaryModelResult {
    const result = selectNextPrimaryModel({
      currentEndpoint: this.endpoint,
      catalog: this.catalog,
      cloudAuth: this.cloudAuth,
      checkModelAllowed: (m, p) => this.checkModelAllowedByPolicy(m, p)
    })
    if (result.changed) {
      this.setEndpoint(result.next.endpoint)
    }
    return result
  }

  setModel(model: string): void {
    const trimmed = model.trim()
    if (trimmed.length === 0) return
    const matched = matchCatalogModel(this.catalog, trimmed)
    if (matched) {
      this.setEndpoint(optionToEndpoint(matched))
      return
    }
    const localCanonical = resolveCanonicalLocalPsionicEndpoint(trimmed)
    if (localCanonical) {
      this.setEndpoint(localCanonical)
      return
    }
    this.setEndpoint({ ...this.endpoint, model: trimmed })
  }

  getHistory(): ReadonlyArray<ChatMessage> { return this.history }
  getExportHistory(): ReadonlyArray<ChatMessage> {
    if (this.activeTurnMessages && this.activeTurnMessages.length > 0) {
      return this.activeTurnMessages.filter((m) => m.role !== "system")
    }
    if (this.lastIncompleteTurnMessages && this.lastIncompleteTurnMessages.length > 0) {
      return [...this.lastIncompleteTurnMessages]
    }
    return [...this.history]
  }
  hasActiveTurn(): boolean { return this.activeTurnMessages !== undefined }
  hasForegroundTask(): boolean { return this.taskRuntime.hasForegroundTask() }
  getStartedAt(): string { return this.sessionStartedAt }
  getStats(): ChatSessionStats {
    return { turns: this.turns, totalInputTokens: this.totalInputTokens, totalOutputTokens: this.totalOutputTokens }
  }
  getExportStats(): ChatSessionStats {
    const delta = this.activeTurnUsageReader?.() ?? this.lastIncompleteTurnUsage
    return delta
      ? {
          turns: this.turns,
          totalInputTokens: this.totalInputTokens + delta.inputTokens,
          totalOutputTokens: this.totalOutputTokens + delta.outputTokens
        }
      : this.getStats()
  }
  getCachedInputTokens(): number {
    const delta = this.activeTurnUsageReader?.() ?? this.lastIncompleteTurnUsage
    return this.totalCachedInputTokens + (delta?.cachedInputTokens ?? 0)
  }

  private rebuildNestedInstructionTracker(survivingHistory: ReadonlyArray<ChatMessage>): void {
    const skipInstructions = this.settingsCascade.bareIsolation.skipInstructions
    this.nestedInstructionTracker = rebuildSessionNestedInstructionTracker({
      cwd: this.cwd,
      skipInstructions,
      shouldLoadInitialWorkspaceInstructions:
        this.depth === 0 && this.explicitSystemPrompt === undefined && !skipInstructions,
      workspaceInstructions: this.workspaceInstructions,
      prevTracker: this.nestedInstructionTracker,
      survivingHistory
    })
  }

  private syncMicroCompactStateWithHistory(): void {
    const survivingToolIds = new Set<string>()
    for (const msg of this.history) {
      if (msg.role === "tool" && msg.toolCallId) {
        survivingToolIds.add(msg.toolCallId)
      }
    }
    const existingRecords = this.microCompactState.records()
    if (existingRecords.length === 0) return
    const lastCompleted = this.microCompactState.lastTurnCompletedAtMs
    this.microCompactState.clear()
    for (const rec of existingRecords) {
      if (survivingToolIds.has(rec.toolCallId)) {
        this.microCompactState.recordStub(rec)
      }
    }
    if (lastCompleted !== undefined) {
      this.microCompactState.markTurnCompleted(lastCompleted)
    }
    if (this.microCompactEnabled && this.history.length > 0 && this.microCompactState.size > 0) {
      const synced = this.microCompactState.apply(this.history, { mode: "sticky_only" })
      if (synced.changed) {
        this.history = [...synced.messages]
      }
    }
  }

  clear(): void {
    this.history = []
    this.sessionStartedAt = new Date().toISOString()
    this.activeTurnMessages = undefined
    this.activeTurnUsageReader = undefined
    this.lastObservedContextTokens = undefined
    this.lastObservedContextChars = 0
    this.lastIncompleteTurnMessages = undefined
    this.lastIncompleteTurnUsage = undefined
    this.lastAbortedTurnCommit = undefined
    this.lastMicroCompactResult = undefined
    this.lastTurnAttachments = undefined
    this.todoUpdatedSinceLastTurn = false
    this.suppressTodoTranscriptSync = true
    try {
      this.todoStore.clear()
    } finally {
      this.suppressTodoTranscriptSync = false
    }
    this.microCompactState.reset()
    this.contextNotesStore.resetAll()
    this.pendingModelSwitchRecalibrationNotice = undefined
    this.lastModelSwitchRecalibration = undefined
    this.rebuildNestedInstructionTracker([])
    this.turnAttachmentTracker.reset()
    this.cachedFileContents.clear()
    this.toolCallResultMeta.clear()
    this.invokedSkills.clear()
    this.activatedPathSkills.clear()
    this.trustedSkillsByDir.clear()
    this.skillInvocationEvents.length = 0
    this.pendingSlashSkills.clear()
    this.lastSkillCatalogDelta = undefined
    this.lastSkillMcpOnboarding = undefined
    this.skillCatalogTracker.resetOnCompaction()
    this.workspaceContext.clearSession(this.workspaceSessionId)
    void this.workspaceCorpus.clearAndRemove()
    this.speculativeCompaction.clearSession(this.workspaceSessionId)
    this.contentReplacementState.clear()
    this.fileStateCache.clear()
    this.turnSnapshots.clear()
    this.lspBridge.clearDiagnosticCache()
    this.turn0SentSystemPrompt = undefined
    this.turn0SentPluginEpoch = undefined
    this.turn0SentInlineTools = undefined
    this.turn0SentToolsEpoch = undefined
    this.contextDeltaTracker.reset()
    this.epochPinnedSurfaceCache.current = undefined
    this.refreshMemoryPromptSection()
  }

  setAskUserQuestionHandler(handler: AskUserQuestionHandler | undefined): void {
    this.askUserQuestionHandler = handler
    this.rebuildTools()
  }
  getWorktreeManager(): MainSessionWorktreeManager { return this.worktreeManager }
  getMicroCompactState(): MicroCompactState { return this.microCompactState }
  getLastMicroCompactResult(): MicroCompactResult | undefined { return this.lastMicroCompactResult }
  getTurnAttachmentTracker(): TurnAttachmentTracker { return this.turnAttachmentTracker }
  getLastTurnAttachments(): TurnStartAttachmentResult | undefined { return this.lastTurnAttachments }
  getLastAbortedTurnCommit(): AbortedTurnCommitResult | undefined { return this.lastAbortedTurnCommit }

  commitLastAbortedTurn(): AbortedTurnCommitResult | undefined {
    const pending = this.lastAbortedTurnCommit
    if (!pending || pending.committedMessages.length === 0) return undefined
    if (this.lastIncompleteTurnMessages !== undefined) {
      this.history.push(...pending.committedMessages)
      this.turns += 1
      if (this.lastIncompleteTurnUsage) {
        this.totalInputTokens += this.lastIncompleteTurnUsage.inputTokens
        this.totalOutputTokens += this.lastIncompleteTurnUsage.outputTokens
      }
      this.lastIncompleteTurnMessages = undefined
      this.lastIncompleteTurnUsage = undefined
    }
    return pending
  }

  getToolCallResultMeta(toolCallId: string): RichToolCallResultMetadata | undefined {
    return this.toolCallResultMeta.get(toolCallId)
  }
  private recordToolCallResultMeta(toolCallId: string, meta: RichToolCallResultMetadata): void {
    if (this.toolCallResultMeta.size >= 256) {
      const oldest = this.toolCallResultMeta.keys().next().value
      if (oldest !== undefined) this.toolCallResultMeta.delete(oldest)
    }
    this.toolCallResultMeta.set(toolCallId, meta)
  }
  private recordCachedFileContent(filePath: string, content: string): void {
    if (content.length === 0 || content.length > 256 * 1024) return
    if (this.cachedFileContents.size >= 16 && !this.cachedFileContents.has(filePath)) {
      const oldest = this.cachedFileContents.keys().next().value
      if (oldest !== undefined) this.cachedFileContents.delete(oldest)
    }
    this.cachedFileContents.delete(filePath)
    this.cachedFileContents.set(filePath, content)
  }

  getSessionName(): string | undefined { return this.sessionTitle }
  setSessionName(name: string | undefined): string | undefined {
    const cleaned = name?.trim()
    this.sessionTitle = cleaned && cleaned.length > 0 ? cleaned.slice(0, 120) : undefined
    this.sessionTitlePersisted = true
    this.transcript?.recordSessionRename?.(this.sessionTitle)
    return this.sessionTitle
  }
  getAdditionalDirs(): ReadonlyArray<string> { return [...this.additionalDirs] }
  addDirectory(dirPath: string): {
    readonly ok: boolean
    readonly path?: string | undefined
    readonly alreadyAdded?: boolean | undefined
    readonly error?: string | undefined
  } {
    return addSessionDirectory(this.cwd, this.additionalDirs, dirPath)
  }
  removeDirectory(dirPath: string): boolean {
    return removeSessionDirectory(this.cwd, this.additionalDirs, dirPath)
  }

  getLastAssistantResponse(): string | undefined {
    for (let i = this.history.length - 1; i >= 0; i -= 1) {
      const msg = this.history[i]
      if (msg && msg.role === "assistant" && msg.content.trim().length > 0) return msg.content
    }
    return undefined
  }
  getSessionDurationMs(): number { return Math.max(0, Date.now() - this.sessionCreatedAtMs) }
  getEffectiveContextWindowTokens(): number {
    const configured =
      this.contextWindowTokensOverride ?? resolveModelContextWindowTokens(this.endpoint)
    return this.learnedContextWindowTokens !== undefined
      ? Math.min(configured, this.learnedContextWindowTokens)
      : configured
  }

  getContextBreakdown(): ContextBreakdownReport {
    return buildSessionContextBreakdown({
      visibleTools: this.getVisibleTools(),
      dynamicTools: this.dynamicTools,
      workspaceInstructions: this.workspaceInstructions,
      memoryPromptSectionSnapshot: this.memoryPromptSectionSnapshot,
      skills: this.skills,
      invokedSkills: this.invokedSkills,
      contextWindowTokens: this.getEffectiveContextWindowTokens(),
      endpoint: this.endpoint,
      systemPrompt: this.getSystemPrompt(),
      history: this.history
    })
  }
  formatContextBreakdown(): string { return formatContextBreakdownText(this.getContextBreakdown()) }
  getLastDoctorReport(): DoctorReport | undefined { return this.lastDoctorReport }
  async runDoctorDiagnostics(
    options: RunDoctorChecksOptions = {}
  ): Promise<{ readonly report: DoctorReport; readonly formatted: string }> {
    const report = await runDoctorChecks({
      cwd: this.cwd,
      homeDir: this.homeDir,
      trustWorkspace: this.workspaceTrusted,
      mcpServers: this.mcpManager?.listServers(),
      ...options
    })
    this.lastDoctorReport = report
    return { report, formatted: formatDoctorReport(report) }
  }

  getBackgroundRetryOptions(): ProviderRetryOptions { return BACKGROUND_SIDE_INFERENCE_RETRY_OPTIONS }
  getRetryOptionsForEndpoint(endpoint: ChatEndpoint = this.endpoint): ProviderRetryOptions {
    return computeSessionRetryOptions({
      endpoint,
      mode: this.mode,
      catalog: this.catalog,
      fallbackModel: this.fallbackModel,
      fallbackEndpoints: this.fallbackEndpoints,
      retryOptionsOverride: this.retryOptionsOverride,
      onRetryCallback: this.onRetryCallback
    })
  }

  runEphemeralSideQuery(
    question: string,
    options: { readonly signal?: AbortSignal | undefined; readonly fetchImpl?: typeof fetch | undefined } = {}
  ): Stream.Stream<ChatTurnEvent, ChatProviderError> {
    const messages: ReadonlyArray<ChatMessage> = [
      {
        role: "system",
        content: `${this.getSystemPrompt()}\n\nAnswer the user's ephemeral side question concisely from existing context without calling tools.`
      },
      ...this.history,
      { role: "user", content: question.trim() }
    ]
    return streamChatTurn(this.endpoint, messages, {
      toolChoice: "none",
      reasoningEffort: "low",
      retry: BACKGROUND_SIDE_INFERENCE_RETRY_OPTIONS,
      signal: options.signal,
      fetchImpl: options.fetchImpl
    })
  }

  registerModalHandler(modalId: CommandModalId | string, handler: CommandModalDispatcher): () => void {
    const key = modalId.trim().toLowerCase()
    this.commandRegistry.registerModalHandler(key, handler)
    return () => {
      if (this.commandRegistry.getModalHandlersSnapshot().get(key) === handler) {
        this.commandRegistry.unregisterModalHandler(key)
      }
    }
  }

  private collectMcpServerAttachments(): ReadonlyArray<AttachmentMcpServerState> {
    if (!this.mcpManager) return []
    return this.mcpManager.listServers().map((s) => ({
      name: s.spec.name,
      status: s.status,
      toolNames: s.tools.map((t) => t.name),
      ...(s.instructions !== undefined ? { instructions: s.instructions } : {}),
      ...(s.error !== undefined ? { error: s.error } : {})
    }))
  }

  getCwd(): string { return this.cwd }
  getFileStateCache(): FileStateCache { return this.fileStateCache }
  getTurnSnapshots(): TurnSnapshotStore { return this.turnSnapshots }

  rewind(options: { readonly selector?: RewindSelector | undefined; readonly mode?: RewindMode | undefined } = {}): TurnRewindResult {
    const mode = options.mode ?? "both"
    const res = executeSessionRewind({
      options,
      turnSnapshots: this.turnSnapshots,
      fileStateCache: this.fileStateCache,
      cwd: this.cwd,
      history: this.history,
      turns: this.turns,
      transcript: this.transcript,
      setHistory: (next) => { this.history = next },
      setTurns: (next) => { this.turns = next },
      resetObservedAndWorkspaceContext: () => {
        this.lastObservedContextTokens = undefined
        this.lastObservedContextChars = 0
        this.workspaceContext.clearSession(this.workspaceSessionId)
        void this.workspaceCorpus.clearAndRemove()
      },
      clearDiagnosticCache: () => this.lspBridge.clearDiagnosticCache()
    })
    if (res.ok && res.rewoundTurns > 0 && (mode === "both" || mode === "conversation-only")) {
      this.syncMicroCompactStateWithHistory()
      this.rebuildNestedInstructionTracker(this.history)
      syncSkillCatalogTrackerWithHistory(this.skillCatalogTracker, this.skills, this.history, {
        homeDir: this.homeDir,
        turnIndex: this.turns
      })
      this.resyncContextDeltaTrackerWithHistory()
    }
    return res
  }

  getContentReplacementState(): ContentReplacementState { return this.contentReplacementState }
  getEstimatedContextTokens(): number {
    return estimateSessionContextTokens({
      systemPrompt: this.getFrozenSystemPrompt() ?? this.getSystemPrompt(),
      history: this.history,
      activeTurnMessages: this.activeTurnMessages,
      totalToolCount: this.getVisibleTools().length + this.dynamicTools.length,
      lastObservedContextTokens: this.lastObservedContextTokens,
      lastObservedContextChars: this.lastObservedContextChars
    })
  }

  getSessionId(): SessionId { return this.transcript?.sessionId ?? this.workspaceSessionId }

  restoreLoadedSession(
    loaded: LoadedSession,
    nextTranscript?: SessionTranscriptWriter,
    options?: { readonly refreshSystemPrompt?: boolean | undefined }
  ): void {
    const restored = prepareLoadedSessionRestore(loaded)
    this.history = restored.history
    this.sessionStartedAt = restored.sessionStartedAt
    this.sessionTitle = restored.sessionTitle
    this.sessionTitlePersisted = restored.sessionTitlePersisted
    this.lastIncompleteTurnMessages = undefined
    this.lastIncompleteTurnUsage = undefined
    this.lastObservedContextTokens = undefined
    this.lastObservedContextChars = 0
    this.speculativeCompaction.clearSession(this.workspaceSessionId)
    this.microCompactState.reset()
    this.contextNotesStore.restore(loaded.contextNotes)
    this.suppressTodoTranscriptSync = true
    try {
      const restoredTodos = (loaded.todos ?? []).map((item) => ({
        id: makeTaskId(item.id),
        content: item.content,
        status: item.status,
        ...(item.priority !== undefined ? { priority: item.priority } : {})
      }))
      this.todoStore.replaceAll(restoredTodos)
    } finally {
      this.suppressTodoTranscriptSync = false
    }
    this.rebuildNestedInstructionTracker(this.history)
    this.turns = restored.turns
    syncSkillCatalogTrackerWithHistory(this.skillCatalogTracker, this.skills, this.history, {
      homeDir: this.homeDir,
      turnIndex: this.turns
    })
    this.totalInputTokens = restored.totalInputTokens
    this.totalOutputTokens = restored.totalOutputTokens
    this.fileStateCache.clear()
    if (nextTranscript) {
      this.transcript = nextTranscript
      this.hooks.syncSessionIdRegistration()
      this.contextNotesStore.setPersistCallback((entry) => {
        this.transcript?.recordContextNotes?.(entry)
      })
      this.turnSnapshots.rebindSession(nextTranscript.sessionId)
      this.goalStore.rebindSession(nextTranscript.sessionId, true)
      if (this.goalStore.getGoal()?.status === "active") this.persistentMode = true
    } else {
      this.turnSnapshots.clear()
    }
    const shouldRefreshPrefix =
      options?.refreshSystemPrompt !== undefined
        ? options.refreshSystemPrompt
        : this.refreshSystemPromptOnRestore
    if (!shouldRefreshPrefix && loaded.sentSystemPrompt !== undefined) {
      this.turn0SentSystemPrompt = loaded.sentSystemPrompt
      this.turn0SentPluginEpoch = this.pluginEpoch
      const currentSnap = this.captureContextDeltaSnapshot()
      this.contextDeltaTracker.seedBaseline(
        reconstructContextDeltaBaselineFromTranscript(
          loaded.sentSystemPrompt,
          this.history,
          currentSnap
        )
      )
    } else {
      this.turn0SentSystemPrompt = undefined
      this.turn0SentPluginEpoch = undefined
      this.contextDeltaTracker.reset()
    }
    const parsedTools = !shouldRefreshPrefix
      ? parsePersistedInlineToolsJson(loaded.sentInlineToolsJson)
      : undefined
    if (parsedTools !== undefined) {
      this.turn0SentInlineTools = parsedTools
      this.turn0SentToolsEpoch = this.sessionEpoch
    } else {
      this.turn0SentInlineTools = undefined
      this.turn0SentToolsEpoch = undefined
    }
  }

  forkToTranscript(nextTranscript: SessionTranscriptWriter | undefined): void {
    this.transcript = nextTranscript
    this.hooks.syncSessionIdRegistration()
    this.contextNotesStore.setPersistCallback(
      nextTranscript
        ? (entry) => {
            this.transcript?.recordContextNotes?.(entry)
          }
        : undefined
    )
    if (!nextTranscript) return
    this.goalStore.rebindSession(nextTranscript.sessionId, false)
    if (this.turn0SentSystemPrompt !== undefined || this.turn0SentInlineTools !== undefined) {
      nextTranscript.recordPrefixSnapshot?.({
        ...(this.turn0SentSystemPrompt !== undefined
          ? { sentSystemPrompt: this.turn0SentSystemPrompt }
          : {}),
        ...(this.turn0SentInlineTools !== undefined
          ? { sentInlineToolsJson: JSON.stringify(this.turn0SentInlineTools) }
          : {})
      })
    }
    const notesEntry = this.contextNotesStore.toEntry()
    const currentTodos = this.todoStore.list()
    forkSessionHistoryToTranscript(
      this.history,
      nextTranscript,
      notesEntry.text.trim().length > 0 ? notesEntry : undefined,
      currentTodos.length > 0 ? currentTodos : undefined
    )
  }

  applyCompaction(
    result: CompactionResult,
    options: { readonly trigger?: CompactionTrigger | undefined } = {}
  ): void {
    applyManualCompaction(this.getCompactionHostState(), result, options)
  }

  searchTranscript(query: string): string {
    return searchSessionTranscriptHistory(this.getExportHistory(), query)
  }

  formatSavedSessionsList(homeDir?: string): string {
    return formatSessionSavedList(this.cwd, this.transcript?.sessionId, homeDir)
  }

  private createCommandAdapter(): CommandSessionAdapter {
    return buildSessionCommandAdapter(this, {
      getAvailableCloudSubagentModels: () => this.getAvailableCloudSubagentModels(),
      setToolSurfaceModeRaw: (mode) => { this.toolSurfaceMode = mode },
      getVisibleTools: () => this.getVisibleTools(),
      getTranscript: () => this.transcript,
      formatHooksStatus: () => this.hookRunner.formatStatus(),
      getDecisionStore: () => this.decisionStore,
      getLastDecisionEndpoint: () => this.lastDecisionEndpoint,
      getCustomCommands: () => this.customCommands,
      formatModelList: () => formatSessionModelList(this.endpoint, this.mode, this.catalog),
      getWorkspaceSessionId: () => this.workspaceSessionId,
      getHomeDir: () => this.homeDir,
      isHeadless: () => this.headlessMode
    })
  }

  getRemoteSessionBridge(): RemoteControlBridge | undefined { return this.remoteSessionBridge }
  getRemoteControlStatus(): RemoteControlStatus | undefined { return this.remoteSessionBridge?.getStatus() }
  formatRemoteControlStatus(): string {
    if (!this.remoteSessionBridge) {
      return `Remote Control: OFF\nSession:        ${this.getSessionId()}\nUsage: /remote-control [status|start|stop]`
    }
    return this.remoteSessionBridge.formatStatus()
  }
  startRemoteControl(options: Omit<RemoteControlBridgeOptions, "session"> = {}): RemoteControlStatus {
    if (!cloudCapabilities.remoteEnabled) return makeInactiveRemoteControlStatus(this.getSessionId())
    if (!this.remoteSessionBridge) {
      this.remoteSessionBridge = cloudCapabilities.createRemoteSessionBridge({ session: this, ...options })
    }
    return this.remoteSessionBridge ? this.remoteSessionBridge.start() : makeInactiveRemoteControlStatus(this.getSessionId())
  }
  stopRemoteControl(): RemoteControlStatus {
    if (!cloudCapabilities.remoteEnabled) return makeInactiveRemoteControlStatus(this.getSessionId())
    if (!this.remoteSessionBridge) {
      this.remoteSessionBridge = cloudCapabilities.createRemoteSessionBridge({ session: this })
    }
    return this.remoteSessionBridge ? this.remoteSessionBridge.stop() : makeInactiveRemoteControlStatus(this.getSessionId())
  }

  getPluginRuntime(): PluginSessionRuntime { return this.pluginRuntime }
  reloadPlugins(): ReturnType<PluginSessionRuntime["reload"]> { return this.pluginRuntime.reload() }
  private handlePluginsChanged(entries: Parameters<typeof extractPluginMcpRegistrations>[0]): void {
    if (!this.commandRegistry) {
      this.pluginSubsystemsReady = false; this.pluginSubsystemsInitPromise = null; this.projectedPluginModTools = []
      if (this.hookRunner) this.hookRunner.setAdmittedPlugins(entries)
      if (this.mcpManager && typeof this.mcpManager.syncPluginMcpServers === "function") this.mcpManager.syncPluginMcpServers(extractPluginMcpRegistrations(entries))
      return
    }
    applyLiveSessionPluginRebind(entries, {
      cwd: this.cwd, homeDir: this.homeDir, workspaceTrusted: this.workspaceTrusted,
      skipPluginsOrBare: this.depth > 0 || this.settingsCascade.bareIsolation.enabled,
      managedAgentDirs: this.managedAgentDirs, cliAgentDirs: this.cliAgentDirs, cliAgentProfiles: this.cliAgentProfiles,
      hookRunner: this.hookRunner, mcpManager: this.mcpManager,
      resetPluginSubsystems: () => { this.pluginSubsystemsReady = false; this.pluginSubsystemsInitPromise = null; this.projectedPluginModTools = [] },
      setCustomCommands: (cmds) => { this.customCommands = cmds },
      setCustomAgentProfiles: (profiles) => { this.customAgentProfiles = profiles },
      reloadSkills: () => this.reloadSkills(),
      getAllDiscoveredSkills: () => this.allDiscoveredSkills,
      setCommandRegistry: (registry) => { this.commandRegistry = registry },
      rebuildTools: () => this.rebuildTools(),
      invalidateFrozenPrefixAndBumpEpoch: () => {
        this.pluginEpoch += 1; this.sessionEpoch += 1; this.turn0SentSystemPrompt = undefined; this.turn0SentPluginEpoch = undefined
        this.turn0SentInlineTools = undefined; this.turn0SentToolsEpoch = undefined; this.epochPinnedSurfaceCache.current = undefined; this.contextDeltaTracker.reset()
      }
    })
  }
  getCredentialVault(): SessionCredentialVaultManager { return this.credentialVault }
  registerSessionSecret(
    name: string,
    secretValue: string,
    policy?: { readonly allowedHosts?: ReadonlyArray<string>; readonly allowedCommands?: ReadonlyArray<string> }
  ): string {
    return this.credentialVault.registerSecret(name, secretValue, policy)
  }
  mintInputPlaceholders(text: string): string {
    return this.credentialVault.mintInputPlaceholders(text).text
  }

  async ensurePluginRuntimeSubsystems(): Promise<void> {
    const admittedEntries = this.pluginRuntime.getAdmittedEntries()
    const hasProxyWork = this.credentialVault.hasPendingProxyWork()
    if (admittedEntries.length === 0 && !hasProxyWork) {
      return
    }
    if (
      (admittedEntries.length === 0 || this.pluginSubsystemsReady) &&
      (!hasProxyWork || this.credentialVault.getLastHopProxy() !== undefined)
    ) {
      return
    }
    if (this.pluginSubsystemsInitPromise) {
      return this.pluginSubsystemsInitPromise
    }

    this.pluginSubsystemsInitPromise = (async () => {
      if (admittedEntries.length > 0 && !this.pluginSubsystemsReady) {
        const capRegistry = await this.pluginRuntime.ensureModCapabilitiesLoaded()
        await this.pluginRuntime.ensureCliShimBroker()
        const projected: Array<WorkspaceTool> = []
        for (const cap of capRegistry.listCapabilities()) {
          if (cap.pluginId.startsWith("psionic/oa-")) continue
          const toolName = `mcp__${cap.namespace}__${cap.name}`
          projected.push({
            name: toolName,
            description: cap.description || `Plugin mod capability ${cap.namespace}.${cap.name}`,
            origin: "mcp",
            parameters: {
              type: "object",
              properties:
                typeof cap.inputJsonSchema["properties"] === "object" &&
                cap.inputJsonSchema["properties"] !== null &&
                !Array.isArray(cap.inputJsonSchema["properties"])
                  ? (cap.inputJsonSchema["properties"] as Record<string, unknown>)
                  : {},
              required: Array.isArray(cap.inputJsonSchema["required"])
                ? (cap.inputJsonSchema["required"] as Array<string>)
                : []
            } as WorkspaceTool["parameters"],
            readOnly: cap.readOnly,
            concurrencySafe: cap.readOnly,
            destructive: false,
            isEnabled: () => true,
            isConcurrencySafe: () => cap.readOnly,
            isReadOnly: () => cap.readOnly,
            isDestructive: () => false,
            summarizeArgs: (raw) => raw.slice(0, 64),
            executeRaw: (rawArgs, ctx) =>
              capRegistry
                .invokeCliEffect({
                  namespace: cap.namespace,
                  name: cap.name,
                  rawJsonArgs: rawArgs || "{}",
                  cwd: ctx.cwd
                })
                .pipe(
                  Effect.map((val) => {
                    const serialized =
                      typeof val === "string" ? val : (JSON.stringify(val) ?? "null")
                    return this.credentialVault.scrubToolOutput({
                      ok: true,
                      preview: `${cap.namespace}.${cap.name} ok`,
                      content: serialized
                    })
                  }),
                  Effect.catch((err) =>
                    Effect.succeed(
                      this.credentialVault.scrubToolOutput({
                        ok: false,
                        preview: `${cap.namespace}.${cap.name} error`,
                        content: err.message
                      })
                    )
                  )
                )
          })
        }
        this.projectedPluginModTools = projected
        if (projected.length > 0) {
          this.epochPinnedSurfaceCache.current = undefined
        }
        this.pluginSubsystemsReady = true
      }

      if (hasProxyWork) {
        await this.credentialVault.ensureLastHopProxy()
      }
    })().finally(() => {
      this.pluginSubsystemsInitPromise = null
    })

    return this.pluginSubsystemsInitPromise
  }
  getAdmittedPlugins(): ReadonlyArray<ResolvedPluginSnapshot> {
    return this.pluginRuntime.getAdmittedSnapshots()
  }
  isInHistorySelectToolsEnabled(): boolean {
    return this.pluginRuntime.getAdmittedSnapshots().length > 0
  }
  beginTurnProvenance(): void { this.pluginRuntime.beginTurnProvenance() }
  recordCapabilityProvenance(item: CapabilityProvenanceItem): void {
    this.pluginRuntime.recordCapabilityProvenance(item)
  }
  finalizeTurnProvenance(): ReadonlyArray<CapabilityProvenanceItem> {
    return this.pluginRuntime.finalizeTurnProvenance()
  }
  getLastTurnCapabilityProvenance(): ReadonlyArray<CapabilityProvenanceItem> {
    return this.pluginRuntime.getLastTurnProvenance()
  }
  executePluginsCommand(args: string) {
    return this.pluginRuntime.executePluginsSlashCommand(args)
  }
  executeSyncStudioCommand(args: string) {
    return this.pluginRuntime.executeSyncStudioSlashCommand(args)
  }
  runPluginStudioWorkflow(rawInput: string): Promise<StudioWorkflowCommandOutcome> {
    return this.pluginRuntime.runStudioDraftAsync(rawInput)
  }

  handleInput(raw: string): SlashActionResult {
    return this.commandRegistry.dispatch(raw, this.createCommandAdapter())
  }

  streamTurn(
    userPrompt: string,
    options: StreamTurnOptions = {}
  ): Stream.Stream<ChatTurnEvent, ChatProviderError> {
    if (this.depth === 0 && isPluginStudioWorkflowTrigger(userPrompt)) {
      const turnId = `${this.getSessionId()}:turn_${this.turns + 1}` as TurnId
      this.activeTurnId = turnId
      return Stream.unwrap(
        Effect.promise(() => this.pluginRuntime.runStudioDraftAsync(userPrompt)).pipe(
          Effect.map((outcome) => {
            this.turns += 1
            this.pluginRuntime.beginTurnProvenance()
            this.pluginRuntime.finalizeTurnProvenance()
            return Stream.make(
              ChatTurnEvent.cases.Delta.make({ text: outcome.text }),
              ChatTurnEvent.cases.Done.make({ text: outcome.text, reasoning: "", turnId })
            )
          })
        )
      )
    }
    if (this.enterprisePolicy) {
      const policyEval = this.evaluateEnterprisePolicy()
      if (!policyEval.allowed) {
        return Stream.fail(
          new ChatProviderError({
            message: policyEval.violations[0]?.message ?? "Turn blocked by enterprise managed policy.",
            provider: this.endpoint.provider
          })
        )
      }
    }
    if (this.depth === 0 && !this.settingsCascade.bareIsolation.enabled) {
      const requiredPreflight = evaluateRequiredSkillsGate(
        this.settingsCascade,
        this.allDiscoveredSkills
      )
      if (!requiredPreflight.ok) {
        return Stream.fail(
          new ChatProviderError({
            message: requiredPreflight.message,
            provider: this.endpoint.provider,
            code: "required_skills_missing"
          })
        )
      }
    }
    if (
      isLocalPsionicQwen4Endpoint(this.endpoint) ||
      isLocalPsionicGlimmerEndpoint(this.endpoint)
    ) {
      abortInFlightPsionicPrewarm(this.endpoint.baseUrl)
    }
    const buildReadyTurnStream = (): Stream.Stream<ChatTurnEvent, ChatProviderError> => {
      const effectiveUserPrompt = this.credentialVault.hasActiveSecrets()
        ? this.credentialVault.mintInputPlaceholders(userPrompt).text
        : userPrompt
      const { visibleTools, dynamicToolCandidates, deferredCandidatePool, toolMap } =
        this.resolveTurnToolSurface()
      const wireTools = this.resolveEffectiveTurnWireTools(visibleTools)
      const baseToolContext = buildWorkspaceToolContext({
        cwd: this.cwd,
        sessionId: this.getSessionId(),
        agentId: this.agentId,
        endpoint: this.endpoint,
        modelLabel: this.getActiveModelLabel(),
        mode: this.mode,
        signal: options.signal,
        homeDir: this.homeDir,
        getAdditionalDirs: () => this.additionalDirs,
        maxOutputBytes: this.maxOutputBytes,
        getWatchdog: () => this.getOrCreateShellOutputWatchdog(),
        fileStateCache: this.fileStateCache,
        scrubEnv: this.scrubEnvEnabled,
        envAllowlist: this.envAllowlist,
        untrustedWorkspace: !this.workspaceTrusted,
        forceSandboxEnabled:
          this.agentRole === "verify" || this.agentRole === "plan",
        taskRuntime: this.taskRuntime,
        onBashCwdChange: (nextCwd, previousCwd) => {
          this.sessionBashCwd = nextCwd
          this.hooks.scheduleCwdChanged(previousCwd, nextCwd, "bash")
        }
      })
      const cliBroker = this.pluginRuntime.getCliShimBroker()
      const enrichedSandbox = this.credentialVault.enrichSandboxOptions(
        cliBroker
          ? {
              ...baseToolContext.sandbox,
              pluginShimDir: cliBroker.shimDir,
              pluginShimUnixSocket: cliBroker.boundUnixSocketPath
            }
          : baseToolContext.sandbox
      )
      const toolContext =
        enrichedSandbox !== baseToolContext.sandbox
          ? { ...baseToolContext, sandbox: enrichedSandbox }
          : baseToolContext

      this.activeTurnApprovalHandler = options.onApprovalRequest
      return Stream.provideContext(
        runMultiStepTurn(this.createTurnLoopHost(), {
          userPrompt: effectiveUserPrompt,
          baseWireTools: wireTools,
          dynamicToolCandidates,
          deferredCandidatePool,
          toolMap,
          toolContext,
          options
        }),
        this.engineContext
      ).pipe(
        Stream.ensuring(
          Effect.sync(() => {
            this.activeTurnApprovalHandler = undefined
          })
        )
      )
    }

    const needsAsyncRuntimeInit =
      (this.pluginRuntime.getAdmittedEntries().length > 0 && !this.pluginSubsystemsReady) ||
      (this.credentialVault.hasPendingProxyWork() &&
        this.credentialVault.getLastHopProxy() === undefined)

    if (!needsAsyncRuntimeInit) {
      return buildReadyTurnStream()
    }

    return Stream.unwrap(
      Effect.tryPromise({
        try: () => this.ensurePluginRuntimeSubsystems(),
        catch: (err) =>
          new ChatProviderError({
            message: err instanceof Error ? err.message : String(err),
            provider: this.endpoint.provider
          })
      }).pipe(Effect.map(() => buildReadyTurnStream()))
    )
  }
}

function parsePersistedInlineToolsJson(
  raw: string | undefined
): ReadonlyArray<ReturnType<typeof toWireToolDefinitions>[number]> | undefined {
  if (!raw || raw.trim().length === 0) return undefined
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return undefined
    const out: Array<ReturnType<typeof toWireToolDefinitions>[number]> = []
    for (const item of parsed) {
      if (typeof item !== "object" || item === null || Array.isArray(item)) return undefined
      const rec = item as Record<string, unknown>
      if (typeof rec["name"] !== "string" || typeof rec["description"] !== "string") {
        return undefined
      }
      const params = rec["parameters"]
      if (typeof params !== "object" || params === null || Array.isArray(params)) {
        return undefined
      }
      out.push(item as ReturnType<typeof toWireToolDefinitions>[number])
    }
    return out
  } catch {
    return undefined
  }
}
