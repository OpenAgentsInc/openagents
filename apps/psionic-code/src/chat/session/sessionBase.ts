import { agentEnvRuntime } from "@openagentsinc/agent/agentEnvConfig.ts"
import { compilePsionicEngineLayer, PsionicProviderStreamError, SessionEventBus, SessionRunner, type PsionicEngineServices, type SessionEventBusShape, type SessionRunnerShape } from "@openagentsinc/agent/psionic-engine/index.ts"
import type { DecisionEndpoint } from "@openagentsinc/agent/providers/systemOneDecision.ts"
import { createQwen4WorkspaceContextTracker } from "@openagentsinc/agent/providers/qwen4WorkspaceContext.ts"
import { WorkspaceCorpusManager } from "../workspaceCorpusManager.ts"
import type { SessionContainerBinding } from "@openagentsinc/agent/sandbox/containerToolRouter.ts"
import type { ShellOutputWatchdog } from "@openagentsinc/agent/sandbox/shellOutputWatchdog.ts"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Scheduler from "effect/Scheduler"
import * as Scope from "effect/Scope"
import * as Stream from "effect/Stream"
import { cloudCapabilities } from "#capabilities/cloud"
import { delegatesCapabilities } from "#capabilities/delegates"
import { tbenchCapabilities } from "#capabilities/tbench"
import { traceSellerCapabilities } from "#capabilities/trace-seller"
import type { SessionDelegationHost } from "../../capabilities/delegates.types.ts"
import type { SessionTraceSellerHost } from "../../capabilities/traceSeller.types.ts"
import { type CustomAgentProfile } from "../../agents/customProfiles.ts"
import type { ImplicitTeamManager } from "../../agents/team.ts"
import type { OpenAgentsStoredAuth } from "../../auth/openagentsAuth.ts"
import type { CloudOtelExporterLike } from "../../capabilities/cloud.types.ts"
import { type AgentId, type SessionId, type TurnId } from "../../contracts/ids.ts"
import { assembleToolPool } from "../../contracts/tool.ts"
import { HookRunner, type HookDispatchResult } from "../../hooks/index.ts"
import type { McpManager } from "../../mcp/client.ts"
import { type LegacyMemoryEntry, type LocalLlmMemoryCaller, type MemoryConsolidator } from "../../memory/index.ts"
import { type DoctorReport } from "../../modes/doctorCli.ts"
import { findOutputStyle, type OutputStyleDefinition } from "../../outputStyles/loader.ts"
import { extractManagedHooks, extractManagedMcpServerNames, filterPermissionRulesForPolicy, type EnterpriseManagedPolicy } from "../../policy/managedPolicy.ts"
import type { RemoteControlBridge } from "../../remote/remoteControl.ts"
import type { CronScheduler } from "../../runtime/scheduler.ts"
import { watchSettingsCascade, type PsionicSettings, type SettingsCascadeResult, type SettingsCascadeWatcherHandle } from "../../runtime/settingsCascade.ts"
import type { TaskRuntime } from "../../runtime/taskRuntime.ts"
import type { SkillsWatcher } from "@openagentsinc/agent/skills/index.ts"
import { type DiscoveredCustomCommand, type DiscoveredSkillEntry, type InvokedSkillRecord, type InvokedSkillSource } from "../../skills/discovery.ts"
import { appendBoundedSkillInvocationEvent, buildSkillInvocationTelemetryEvent, createSkillCatalogSessionTracker, discoverCascadeAwareSessionSkills, mapInvokedSourceToTelemetryTrigger, registerTrustedSkillIfEligible, syncSkillCatalogTrackerWithHistory, type CatalogDeltaResult, type SkillCatalogSessionTracker, type SkillInvocationTelemetryEvent, type SkillInvocationTrigger, type SkillMcpOnboardingResult, type TrustedSkillProvenance } from "../turnSkillsPipeline.ts"
import type { ContainerTacticProfile } from "../../systemone/containerTactics.ts"
import type { TaskRouteDecision } from "../../systemone/router.ts"
import type { DiscoveredGotchaFile, ToolSurfaceMode } from "../../systemone/toolSurface.ts"
import type { TurnBriefingResult } from "../../systemone/turnBriefing.ts"
import type { PromptCacheTracker } from "../../telemetry/cacheForensics.ts"
import type { CostLedger } from "../../telemetry/costLedger.ts"
import type { AskUserQuestionHandler } from "../../tools/askUserQuestionTool.ts"
import type { SessionAccentColor } from "../../tools/configTool.ts"
import { isCodeModeEnvEnabled, type ExecuteBatchWorkspaceTool } from "../../tools/executeBatchTool.ts"
import type { TodoStore, WebFetchDnsLookup } from "../../tools/extraTools.ts"
import { LSP_TOOL_NAME, SessionLspBridge } from "../../tools/lspTools.ts"
import type { CreateReadPdfToolOptions } from "@openagentsinc/agent/tools/readPdf.ts"
import type { SleepWakeupBus } from "../../runtime/sleepWakeupBus.ts"
import type { SyntheticOutputWorkspaceTool, TaskDagStore } from "../../tools/taskDagTools.ts"
import type { CreateWebSearchToolOptions } from "../../tools/webSearchTool.ts"
import { createDefaultWorkspaceTools, toWireToolDefinitions, type FileStateCache, type WorkspaceTool } from "../../tools/workspaceTools.ts"
import type { MainSessionWorktreeManager } from "../../tools/worktreeTools.ts"
import { SessionCredentialVaultManager, type SessionCredentialVaultOptions } from "../../plugins/sessionCredentialVault.ts"
import { TurnAttachmentTracker, type TurnStartAttachmentResult } from "../attachments.ts"
import { CommandRegistry } from "../commandRegistry.ts"
import { MicroCompactState, type MicroCompactResult, type MidTurnCompactionOptions, type ModelSwitchRecalibrationResult } from "../compaction.ts"
import { ContextNotesStore } from "../contextNotes.ts"
import { type DecisionAuditStore, type DecisionGateSettings } from "../decisionGate.ts"
import type { GoalStore } from "../goalMode.ts"
import { NestedInstructionTracker, type DiscoveredInstructionFile } from "../instructions.ts"
import type { PsionicMemoryStore } from "../memoryStore.ts"
import {
  enforcePermissionFloor, extractBlanketDeniedToolNames, type AgentPermissionMode, type PermissionDecision, type PermissionRule,
  type StructuredToolApprovalHandler
} from "../permissions.ts"
import { DEFAULT_REASONING_EFFORT, abortInFlightPsionicPrewarm, prewarmPsionicQwen4Prefix, streamChatTurn, type AbortedTurnCommitResult, type AvailableModelOption, type ChatEndpoint, type ChatMessage, type ExecutionMode, type ProviderRetryNotice, type ProviderRetryOptions, type ReasoningEffortProfile } from "../provider.ts"
import type { RsiLoopStore } from "../rsiMode.ts"
import { SessionHooksBridge, evaluateSessionToolPermission, type MailboxApprovalConfig } from "../sessionHooksBridge.ts"
import { SessionContextDeltaTracker, buildSessionSystemPrompt, computeConfiguredSessionPermissionRules, createSessionTeamAndSubagentSubsystems, discoverSessionStartupArtifacts, resolveActiveModelLabel, resolveAvailableCloudSubagentModels } from "../sessionSubsystems.ts"
import { initSessionCoreStores, type ChatSessionOptions, type ChatSessionStats, type RichToolCallResultMetadata } from "../sessionTypes.ts"
import type { PsionicSpeculativeCompactionController } from "../speculativeCompaction.ts"
import { SubagentRegistry, type SubagentSessionFactoryInput, type SubagentSessionLike, type SubagentWorkspaceTool } from "../subagent.ts"
import { PluginSessionRuntime } from "../../plugins/sessionRuntime.ts"
import { computeSessionActivePluginSnapshot, filterWorkspaceToolsByPluginSnapshot, type SessionActivePluginSnapshot } from "../../plugins/corePluginContributors.ts"
import { applyLiveSessionPluginRebind, computePluginExcludedBuiltins, rebuildSessionToolsWithPlugins } from "../sessionPluginRebind.ts"
import { extractPluginMcpRegistrations } from "../../plugins/mcpLoader.ts"
import type { ContentReplacementState } from "../toolOutputSpill.ts"
import { applySessionConfigSetting, buildManagedChildSessionOptions, canonicalizeDirForSession, combineSessionDynamicAndPluginTools, computeActiveAgentPermissionRules, createSessionWorktreeManager, createStaticExtraBuiltins, dedupePermissionRules, getActiveContainerExtraTools, parseInlineAgentProfiles, resolveTurnToolSurface, shouldAllowAutoSkillTool, type ContainerExtraToolSlots, type EpochPinnedSurfaceCache, type TurnToolSurface } from "../toolSurfaceAssembler.ts"
import type { SessionTranscriptWriter } from "../transcript.ts"
import type { TurnSnapshotStore } from "../turnSnapshots.ts"
export class ChatSessionBase {
  protected endpoint: ChatEndpoint
  protected readonly explicitSystemPrompt: string | undefined
  protected catalog: ReadonlyArray<AvailableModelOption>
  protected mode: ExecutionMode
  protected reasoningEffort: ReasoningEffortProfile
  protected effortBeforePersistent: ReasoningEffortProfile | undefined
  protected persistentMode: boolean
  protected readonly maxGoalContinuations: number
  protected persistentFollowUpTurns = 0
  protected subagentModel: string | undefined
  protected subagentEffort: ReasoningEffortProfile | undefined
  protected cloudAuth: OpenAgentsStoredAuth | undefined
  protected containerBinding: SessionContainerBinding | null = null
  protected readonly containerExtraSlots: ContainerExtraToolSlots
  protected readonly baseTools: ReadonlyArray<WorkspaceTool>
  protected readonly staticExtraBuiltins: ReadonlyArray<WorkspaceTool>
  protected allAssembledTools: ReadonlyArray<WorkspaceTool> = []
  protected tools: ReadonlyArray<WorkspaceTool>
  protected subagentTool: SubagentWorkspaceTool | undefined
  protected readonly allowAutoSkillTool: boolean
  protected readonly allowAutoLspTool: boolean
  protected readonly executeBatchTool: ExecuteBatchWorkspaceTool | undefined
  protected codeModeEnabled: boolean
  protected dynamicTools: ReadonlyArray<WorkspaceTool> = []
  protected cwd: string
  protected sessionBashCwd: string
  protected readonly additionalDirs: Array<string> = []
  protected sessionTitle: string | undefined
  protected sessionTitlePersisted = false
  protected askUserQuestionHandler: AskUserQuestionHandler | undefined
  protected readonly worktreeManager: MainSessionWorktreeManager
  protected readonly microCompactState = new MicroCompactState()
  protected readonly microCompactEnabled: boolean
  protected lastMicroCompactResult: MicroCompactResult | undefined
  protected readonly contextNotesStore: ContextNotesStore
  protected pendingModelSwitchRecalibrationNotice: string | undefined
  protected lastModelSwitchRecalibration: ModelSwitchRecalibrationResult | undefined
  protected readonly turnAttachmentTracker = new TurnAttachmentTracker()
  protected readonly turnAttachmentsEnabled: boolean
  protected lastTurnAttachments: TurnStartAttachmentResult | undefined
  protected todoUpdatedSinceLastTurn = false
  protected suppressTodoTranscriptSync = false
  protected readonly cachedFileContents = new Map<string, string>()
  protected readonly fallbackModel: string | undefined
  protected readonly fallbackEndpoints: ReadonlyArray<ChatEndpoint> | undefined
  protected readonly retryOptionsOverride: ProviderRetryOptions | undefined
  protected readonly onRetryCallback: ((info: ProviderRetryNotice) => void) | undefined
  protected readonly appendSystemPromptText: string | undefined
  protected readonly apiTimeoutMs: number | undefined
  protected readonly toolsFilter: ReadonlyArray<string> | undefined
  protected readonly activeAgentName: string | undefined
  protected readonly explicitModelOverride: boolean
  protected readonly bareMode: boolean
  protected activeTurnFetchImpl: typeof fetch | undefined
  protected activeTurnApprovalHandler: StructuredToolApprovalHandler | undefined
  protected readonly delegationHost: SessionDelegationHost | undefined
  protected readonly traceSellerHost: SessionTraceSellerHost | undefined
  protected readonly taskDagStore: TaskDagStore
  protected readonly syntheticOutputTool: SyntheticOutputWorkspaceTool | undefined
  protected skillsWatcher: SkillsWatcher | undefined
  protected readonly adminSkillsDir: string | null | undefined
  protected readonly enableLocalLlmMemory: boolean
  protected readonly localLlmMemoryCaller: LocalLlmMemoryCaller | undefined
  protected readonly enableEditAutoRepair: boolean | undefined
  protected readonly editAutoRepairCaller: import("../editAutoRepair.ts").EditAutoRepairCaller | undefined
  protected readonly stallWatchdogOptions: import("../stallWatchdog.ts").StallWatchdogOptions | undefined
  protected readonly ttsrOptions: import("../ttsrRules.ts").TtsrCoordinatorOptions | undefined
  protected legacyMemoryEntries: ReadonlyArray<LegacyMemoryEntry> = []
  protected sessionColor: SessionAccentColor = "default"
  protected prefersReducedMotion: boolean = false
  protected readonly commitAbortedTurns: boolean
  protected lastAbortedTurnCommit: AbortedTurnCommitResult | undefined
  protected lastDoctorReport: DoctorReport | undefined
  protected readonly toolCallResultMeta = new Map<string, RichToolCallResultMetadata>()
  protected readonly sessionCreatedAtMs = Date.now()
  protected transcript: SessionTranscriptWriter | undefined
  protected readonly depth: number
  protected readonly maxToolRounds: number
  protected readonly subagents: SubagentRegistry
  protected readonly teamManager: ImplicitTeamManager | undefined
  protected coordinatorMode: boolean
  protected readonly mailboxApprovalConfig: MailboxApprovalConfig | undefined
  protected readonly taskRuntime: TaskRuntime
  protected readonly cronScheduler: CronScheduler
  protected readonly sleepWakeupBus: SleepWakeupBus
  protected readonly workflowsDir: string
  protected readonly enableBackgroundReviews: boolean | undefined
  protected readonly todoStore: TodoStore
  protected lspBridge: SessionLspBridge
  protected readonly memoryStore: PsionicMemoryStore
  protected memoryPromptSectionSnapshot: string
  protected readonly memoryConsolidator: MemoryConsolidator
  protected readonly enableMemoryExtraction: boolean
  protected readonly enableMemoryConsolidation: boolean
  protected recordedMemorySessionActivity = false
  protected nestedInstructionTracker: NestedInstructionTracker
  protected readonly speculativeCompaction: PsionicSpeculativeCompactionController
  protected readonly midTurnCompactionOptions: MidTurnCompactionOptions
  protected readonly goalStore: GoalStore
  protected readonly rsiStore: RsiLoopStore
  protected readonly decisionStore: DecisionAuditStore
  protected decisionSettings: DecisionGateSettings
  protected containerTacticProfile: ContainerTacticProfile
  protected readonly turnBudgetMs: number | undefined
  protected lastDecisionEndpoint: DecisionEndpoint | undefined
  protected lastTurnBriefing: TurnBriefingResult | undefined
  protected lastTaskRoute: TaskRouteDecision | undefined
  protected verificationRepairCount = 0
  protected toolSurfaceMode: ToolSurfaceMode = "lean"
  protected readonly headlessMode: boolean
  protected pinnedGotchas: ReadonlyArray<DiscoveredGotchaFile> = []
  protected permissionMode: AgentPermissionMode = "bypassPermissions"
  protected readonly permissionModeFloor: AgentPermissionMode | undefined
  protected readonly explicitPermissionRules: ReadonlyArray<PermissionRule>
  protected readonly loadSettingsPermissionsEnabled: boolean
  protected readonly cliSettingsFlags: Partial<PsionicSettings> | undefined
  protected readonly managedSettingsPath: string | undefined
  protected workspaceTrusted: boolean
  protected settingsCascade: SettingsCascadeResult
  protected settingsWatcher: SettingsCascadeWatcherHandle | undefined
  protected scrubEnvEnabled: boolean
  protected envAllowlist: ReadonlyArray<string> | undefined
  protected configuredPermissionRules: Array<PermissionRule>
  protected readonly sessionAllowRules: Array<PermissionRule> = []
  protected readonly worktreeRoot: string | undefined
  protected readonly homeDir: string | undefined
  protected readonly maxOutputBytes: number | undefined
  protected readonly watchdogPollIntervalMs: number | undefined
  protected readonly externalWatchdog: ShellOutputWatchdog | undefined
  protected shellOutputWatchdog: ShellOutputWatchdog | undefined
  protected readonly workspaceInstructions: ReadonlyArray<DiscoveredInstructionFile>
  protected readonly managedAgentDirs: ReadonlyArray<string> | undefined
  protected readonly cliAgentDirs: ReadonlyArray<string> | undefined
  protected readonly cliAgentProfiles: ReadonlyArray<CustomAgentProfile> | undefined
  protected readonly enterprisePolicy: EnterpriseManagedPolicy | undefined
  protected readonly costLedger: CostLedger
  protected readonly promptCacheTracker: PromptCacheTracker
  protected readonly otelExporter: CloudOtelExporterLike
  protected mcpManager: McpManager | undefined
  protected customAgentProfiles: ReadonlyArray<CustomAgentProfile>
  protected outputStyles: ReadonlyArray<OutputStyleDefinition>
  protected activeOutputStyleName: string
  protected skills: ReadonlyArray<DiscoveredSkillEntry>
  protected allDiscoveredSkills: ReadonlyArray<DiscoveredSkillEntry>
  protected readonly skillCatalogTracker: SkillCatalogSessionTracker
  protected lastSkillCatalogDelta: CatalogDeltaResult | undefined
  protected readonly trustedSkillsByDir = new Map<string, TrustedSkillProvenance>()
  protected readonly skillInvocationEvents: Array<SkillInvocationTelemetryEvent> = []
  protected readonly pendingSlashSkills = new Map<string, DiscoveredSkillEntry>()
  protected lastSkillMcpOnboarding: SkillMcpOnboardingResult | undefined
  protected customCommands: ReadonlyArray<DiscoveredCustomCommand>
  protected commandRegistry: CommandRegistry
  protected readonly invokedSkills = new Map<string, InvokedSkillRecord>()
  protected readonly activatedPathSkills = new Set<string>()
  protected readonly workspaceContext = createQwen4WorkspaceContextTracker()
  protected readonly workspaceCorpus: WorkspaceCorpusManager
  protected readonly workspaceSessionId: SessionId
  protected readonly spillSessionId: SessionId
  protected readonly agentId: AgentId
  protected activeTurnId: TurnId | undefined
  protected readonly spillBaseTmpDir: string | undefined
  protected readonly contentReplacementState: ContentReplacementState
  protected readonly fileStateCache: FileStateCache
  protected readonly turnSnapshots: TurnSnapshotStore
  protected readonly hookRunner: HookRunner
  protected readonly hooks: SessionHooksBridge
  protected readonly pluginRuntime: PluginSessionRuntime
  protected readonly bareModelOption: boolean
  protected readonly inheritedActivePluginIds: ReadonlySet<string> | undefined
  protected readonly explicitCallerToolNames: ReadonlySet<string> | undefined
  protected readonly credentialVault: SessionCredentialVaultManager
  protected projectedPluginModTools: ReadonlyArray<WorkspaceTool> = []
  protected readonly getFirstPartyPluginTools: () => ReadonlyArray<WorkspaceTool>
  protected pluginSubsystemsReady = false
  protected pluginSubsystemsInitPromise: Promise<void> | null = null
  protected sessionEpoch = 0
  protected pluginEpoch = 0
  protected readonly epochPinnedSurfaceCache: { current?: EpochPinnedSurfaceCache | undefined } = {}
  protected turn0SentSystemPrompt: string | undefined = undefined
  protected turn0SentPluginEpoch: number | undefined = undefined
  protected turn0SentInlineTools:
    | ReadonlyArray<ReturnType<typeof toWireToolDefinitions>[number]>
    | undefined = undefined
  protected turn0SentToolsEpoch: number | undefined = undefined
  protected readonly contextDeltaTracker = new SessionContextDeltaTracker()
  protected readonly refreshSystemPromptOnRestore: boolean
  protected readonly hookFetchImpl: typeof fetch | undefined
  protected readonly hookLookupImpl: WebFetchDnsLookup | undefined
  protected history: Array<ChatMessage> = []
  protected sessionStartedAt: string = new Date().toISOString()
  protected activeTurnMessages: ReadonlyArray<ChatMessage> | undefined = undefined
  protected activeTurnUsageReader:
    | (() => { readonly inputTokens: number; readonly outputTokens: number; readonly cachedInputTokens?: number | undefined })
    | undefined = undefined
  protected lastIncompleteTurnMessages: ReadonlyArray<ChatMessage> | undefined = undefined
  protected lastIncompleteTurnUsage:
    | { readonly inputTokens: number; readonly outputTokens: number; readonly cachedInputTokens?: number | undefined }
    | undefined = undefined
  protected turns = 0
  protected totalInputTokens = 0
  protected totalOutputTokens = 0
  protected totalCachedInputTokens = 0
  protected readonly contextWindowTokensOverride: number | undefined
  protected learnedContextWindowTokens: number | undefined
  protected lastObservedContextTokens: number | undefined = undefined
  protected lastObservedContextChars = 0
  protected consecutiveCompactionFailures = 0
  protected rapidCompactionCount = 0
  protected lastCompactedAtTurn = -10
  protected remoteSessionBridge: RemoteControlBridge | undefined
  protected readonly engineAmbientContext: Context.Context<never>
  protected readonly engineScope: Scope.Closeable
  protected readonly engineContext: Context.Context<PsionicEngineServices>
  protected readonly engineRunner: SessionRunnerShape
  protected readonly engineBus: SessionEventBusShape
  protected readonly runEngineEffectPromise: <A, E>(eff: Effect.Effect<A, E>) => Promise<A>
  protected engineScopeClosed = false
  protected readonly agentRole: string | undefined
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
      readonly refreshSystemPrompt?: boolean | undefined;
      readonly credentialVault?: | SessionCredentialVaultManager | SessionCredentialVaultOptions | undefined;
    }
  ) {
    this.endpoint = endpoint ?? { provider: "psionic-pq4a", protocol: "openai", baseUrl: "http://127.0.0.1:8093/v1", model: "local/pq4a" }
    this.cwd = cwd; this.sessionBashCwd = cwd; this.refreshSystemPromptOnRestore = sessionOptions?.refreshSystemPrompt === true
    this.sessionTitle = sessionOptions?.sessionName?.trim() || undefined
    for (const rawDir of sessionOptions?.additionalDirs ?? []) {
      const canonical = canonicalizeDirForSession(this.cwd, rawDir)
      if (canonical && !this.additionalDirs.includes(canonical)) this.additionalDirs.push(canonical)
    }
    this.explicitCallerToolNames = tools !== undefined ? new Set(tools.map((t) => t.name)) : undefined
    const resolvedTools: ReadonlyArray<WorkspaceTool> =
      tools ?? createDefaultWorkspaceTools({ allowedRoots: () => this.additionalDirs })
    this.fallbackEndpoints = sessionOptions?.fallbackEndpoints; this.retryOptionsOverride = sessionOptions?.retryOptions
    this.onRetryCallback = sessionOptions?.onRetry; this.localLlmMemoryCaller = sessionOptions?.localLlmMemoryCaller
    this.enableEditAutoRepair = sessionOptions?.enableEditAutoRepair; this.editAutoRepairCaller = sessionOptions?.editAutoRepairCaller
    this.ttsrOptions = sessionOptions?.ttsr; this.sessionColor = sessionOptions?.sessionColor ?? "default"
    this.prefersReducedMotion =
      sessionOptions?.prefersReducedMotion ??
      (process.env["PSIONIC_REDUCED_MOTION"] === "1" || process.env["REDUCE_MOTION"] === "1")
    this.commitAbortedTurns = sessionOptions?.commitAbortedTurns ?? true
    this.microCompactEnabled = sessionOptions?.microCompactEnabled !== false; this.explicitSystemPrompt = systemPrompt
    this.catalog = catalog; this.mode = cloudCapabilities.cloudEnabled ? mode : "local"
    this.reasoningEffort = sessionOptions?.reasoningEffort ?? DEFAULT_REASONING_EFFORT
    this.persistentMode = sessionOptions?.persistentMode === true; const normalizedSubagent = sessionOptions?.subagentModel?.trim()
    this.subagentModel =
      normalizedSubagent && normalizedSubagent.length > 0 && normalizedSubagent.toLowerCase() !== "inherit"
        ? normalizedSubagent
        : undefined
    this.subagentEffort = sessionOptions?.subagentEffort; this.cloudAuth = cloudCapabilities.cloudEnabled ? cloudAuth : undefined
    this.baseTools = tbenchCapabilities.wrapWorkspaceToolsForContainer(resolvedTools, () => this.containerBinding)
    const containerExtras = tbenchCapabilities.createContainerExtraTools(
      () => this.containerBinding
    )
    this.containerExtraSlots = {
      containerLogsTool: containerExtras.logsTool, containerReadImageTool: containerExtras.readImageTool,
      containerVncScreenshotTool: containerExtras.vncScreenshotTool, containerVncActionTool: containerExtras.vncActionTool
    }
    this.transcript = transcript
    const stores = initSessionCoreStores({
      cwd: this.cwd, transcript, sessionOptions, onTaskCreated: (task) => this.hooks.scheduleTaskCreated(task),
      onTaskCompleted: (task) => this.hooks.scheduleTaskCompleted(task)
    })
    this.depth = stores.depth; this.homeDir = stores.homeDir; this.adminSkillsDir = sessionOptions?.adminSkillsDir
    this.skillCatalogTracker = createSkillCatalogSessionTracker({ homeDir: this.homeDir })
    this.workspaceSessionId = stores.workspaceSessionId; this.spillSessionId = stores.spillSessionId; this.agentId = stores.agentId
    this.agentRole = sessionOptions?.agentRole?.trim() || undefined; this.spillBaseTmpDir = sessionOptions?.spillBaseTmpDir
    this.contentReplacementState = stores.contentReplacementState; this.fileStateCache = stores.fileStateCache
    this.turnSnapshots = stores.turnSnapshots; this.maxToolRounds = stores.maxToolRounds
    this.maxGoalContinuations = stores.maxGoalContinuations; this.stallWatchdogOptions = stores.stallWatchdogOptions
    this.contextWindowTokensOverride = sessionOptions?.contextWindowTokens; this.subagents = new SubagentRegistry()
    this.coordinatorMode = this.depth === 0 && sessionOptions?.coordinatorMode === true
    this.enableBackgroundReviews = sessionOptions?.enableBackgroundReviews; this.maxOutputBytes = sessionOptions?.maxOutputBytes
    this.watchdogPollIntervalMs = sessionOptions?.watchdogPollIntervalMs; this.externalWatchdog = sessionOptions?.watchdog
    this.taskRuntime = stores.taskRuntime; this.workflowsDir = stores.workflowsDir; this.todoStore = stores.todoStore
    this.todoStore.subscribe(() => {
      if (!this.suppressTodoTranscriptSync) { this.transcript?.recordTodoSnapshot?.(this.todoStore.list()) }
    })
    this.askUserQuestionHandler = sessionOptions?.onAskUserQuestion
    this.workspaceCorpus = new WorkspaceCorpusManager({
      sessionId: transcript?.sessionId ?? stores.workspaceSessionId, worktreePath: sessionOptions?.worktreeRoot ?? this.cwd,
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
          void this.workspaceCorpus.switchWorktree(next); this.hooks.scheduleCwdChanged(prev, next, "worktree")
        },
        onWorktreeCreate: (w) => {
          this.contextNotesStore.observeWorktree(w.worktreePath, w.branchName); this.hooks.scheduleWorktreeCreate(w)
        },
        onWorktreeRemove: (info) => {
          this.contextNotesStore.observeWorktree(undefined, undefined); this.hooks.scheduleWorktreeRemove(info)
        }
      })
    this.contextNotesStore = new ContextNotesStore({ onPersist: (entry) => { this.transcript?.recordContextNotes?.(entry) } })
    if (sessionOptions?.worktreeRoot) { this.contextNotesStore.observeWorktree(sessionOptions.worktreeRoot) }
    this.turnAttachmentsEnabled =
      this.depth === 0 && sessionOptions?.enableTurnAttachments !== false
    this.memoryStore = stores.memoryStore; this.memoryPromptSectionSnapshot = this.memoryStore.formatPromptSection()
    this.enableMemoryExtraction =
      this.depth === 0 && this.memoryStore.enabled && sessionOptions?.enableMemoryExtraction !== false
    this.enableMemoryConsolidation =
      this.depth === 0 && this.memoryStore.enabled && sessionOptions?.enableMemoryConsolidation !== false
    this.memoryConsolidator = stores.memoryConsolidator; this.cronScheduler = stores.cronScheduler
    this.sleepWakeupBus = stores.sleepWakeupBus; this.speculativeCompaction = stores.speculativeCompaction
    this.midTurnCompactionOptions = sessionOptions?.midTurnCompaction ?? {}
    this.codeModeEnabled =
      sessionOptions?.enableCodeMode !== undefined
        ? sessionOptions.enableCodeMode
        : isCodeModeEnvEnabled()
    this.goalStore = stores.goalStore; this.rsiStore = stores.rsiStore; this.decisionStore = stores.decisionStore
    this.decisionSettings = stores.decisionSettings; this.containerTacticProfile = stores.containerTacticProfile
    this.turnBudgetMs = stores.turnBudgetMs; this.toolSurfaceMode = sessionOptions?.toolSurfaceMode ?? "lean"
    this.headlessMode = sessionOptions?.headless === true; this.worktreeRoot = sessionOptions?.worktreeRoot
    this.cliSettingsFlags = sessionOptions?.cliSettingsFlags; this.managedSettingsPath = sessionOptions?.managedSettingsPath
    this.loadSettingsPermissionsEnabled = sessionOptions?.loadSettingsPermissions !== false
    this.explicitPermissionRules = sessionOptions?.permissionRules ?? []; this.workspaceTrusted = stores.workspaceTrusted
    this.settingsCascade = stores.settingsCascade; const bareIsolation = this.settingsCascade.bareIsolation
    const cascadedSettings = this.settingsCascade.settings; this.bareMode = this.settingsCascade.bare
    this.bareModelOption = sessionOptions?.bareModel === true
    this.inheritedActivePluginIds = sessionOptions?.inheritedActivePluginIds
    this.explicitModelOverride = stores.explicitModelOverride; this.enableLocalLlmMemory = stores.enableLocalLlmMemory
    if (sessionOptions?.toolSurfaceMode === undefined && cascadedSettings.toolSurfaceMode) {
      this.toolSurfaceMode = cascadedSettings.toolSurfaceMode
    }
    if (sessionOptions?.reasoningEffort === undefined && cascadedSettings.reasoningEffort) {
      this.reasoningEffort = cascadedSettings.reasoningEffort
    }
    this.fallbackModel = stores.fallbackModel; this.appendSystemPromptText = stores.appendSystemPromptText
    this.apiTimeoutMs = stores.apiTimeoutMs; this.toolsFilter = stores.toolsFilter; this.activeAgentName = stores.activeAgentName
    for (const rawDir of cascadedSettings.additionalDirectories ?? []) {
      const canonical = canonicalizeDirForSession(this.cwd, rawDir)
      if (canonical && !this.additionalDirs.includes(canonical)) this.additionalDirs.push(canonical)
    }
    this.taskDagStore = stores.taskDagStore; this.syntheticOutputTool = stores.syntheticOutputTool
    this.scrubEnvEnabled = stores.scrubEnvEnabled; this.envAllowlist = stores.envAllowlist
    this.permissionModeFloor = stores.permissionModeFloor; this.permissionMode = stores.permissionMode
    this.enterprisePolicy = stores.enterprisePolicy
    this.configuredPermissionRules = [...this.computeConfiguredPermissionRules(this.settingsCascade)]
    this.costLedger = stores.costLedger; this.promptCacheTracker = stores.promptCacheTracker; this.otelExporter = stores.otelExporter
    this.hookFetchImpl = sessionOptions?.hookFetchImpl; this.hookLookupImpl = sessionOptions?.hookLookupImpl
    this.managedAgentDirs = sessionOptions?.managedAgentDirs; this.cliAgentDirs = sessionOptions?.cliAgentDirs
    const combinedCliProfiles = [
      ...(sessionOptions?.cliAgentProfiles ?? []), ...parseInlineAgentProfiles(sessionOptions?.inlineAgents ?? cascadedSettings.agents)
    ]
    this.cliAgentProfiles = combinedCliProfiles.length > 0 ? combinedCliProfiles : undefined; this.mcpManager = sessionOptions?.mcpManager
    if (this.mcpManager && this.enterprisePolicy?.allowManagedMcpServersOnly) {
      this.mcpManager.setManagedMcpPolicy({
        allowManagedMcpServersOnly: true, managedMcpServerNames: [...extractManagedMcpServerNames(this.enterprisePolicy)]
      })
    }
    this.credentialVault =
      sessionOptions?.credentialVault instanceof SessionCredentialVaultManager
        ? sessionOptions.credentialVault
        : new SessionCredentialVaultManager({ sessionId: stores.workspaceSessionId, ...sessionOptions?.credentialVault })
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
      onPluginsChanged: (entries) => { this.handlePluginsChanged(entries) }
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
        await this.ensurePluginRuntimeSubsystems(); return this.pluginRuntime.getModWorkerSupervisor()
      },
      fetchImpl: this.hookFetchImpl,
      lookupImpl: this.hookLookupImpl,
      agentTools: this.baseTools
    })
    this.hookRunner.setAgentTools(this.baseTools); this.engineAmbientContext = sessionOptions?.engineAmbientContext ?? Context.empty()
    this.engineScope = sessionOptions?.engineParentScope
      ? agentEnvRuntime.runSync(
          Effect.provideContext(
            Effect.provideService(Scope.fork(sessionOptions.engineParentScope, "sequential"), Scheduler.PreventSchedulerYield, true),
            this.engineAmbientContext
          )
        )
      : Scope.makeUnsafe("sequential")
    const baseProviderRegistry = cloudCapabilities.createEngineProviderRegistry({
      ...(this.hookFetchImpl !== undefined ? { fetchImpl: this.hookFetchImpl } : {})
    })
    const engineLayer = compilePsionicEngineLayer({
      sessionId: this.getSessionId(),
      inferenceProvider: {
        streamRaw: (req) =>
          streamChatTurn(
            {
              provider: this.endpoint.provider, protocol: this.endpoint.protocol, baseUrl: req.baseUrl, model: req.model,
              ...(this.endpoint.apiKey !== undefined ? { apiKey: this.endpoint.apiKey } : {})
            },
            req.messages as ReadonlyArray<ChatMessage>,
            { sessionId: req.sessionId, ...(req.signal !== undefined ? { signal: req.signal } : {}) }
          ).pipe(
            Stream.mapError(
              (err) =>
                new PsionicProviderStreamError({
                  provider: err.provider ?? this.endpoint.provider, ...(err.status !== undefined ? { status: err.status } : {}),
                  retryable: err.status === 429 || err.status === 529 || (err.status ?? 0) >= 500, message: err.message
                })
            )
          ),
        ...(baseProviderRegistry?.streamRound !== undefined
          ? { streamRound: baseProviderRegistry.streamRound }
          : {}),
        prewarmPrefix: (req) =>
          Effect.promise(() =>
            prewarmPsionicQwen4Prefix(
              { provider: this.endpoint.provider, protocol: this.endpoint.protocol, baseUrl: req.baseUrl, model: req.model },
              req.systemPrompt, []
            )
          ).pipe(Effect.asVoid),
        ...(baseProviderRegistry?.seedPrefix !== undefined
          ? { seedPrefix: baseProviderRegistry.seedPrefix }
          : {}),
        abortPrewarm: (baseUrl) =>
          Effect.sync(() => { abortInFlightPsionicPrewarm(baseUrl) })
      },
      telemetrySink: {
        recordRoundUsage: () => Effect.void,
        recordMetric: (metric) =>
          Effect.sync(() => {
            this.otelExporter.recordMetric({
              name: metric.name, value: metric.value, ...(metric.unit !== undefined ? { unit: metric.unit } : {}),
              ...(metric.attributes !== undefined ? { attributes: metric.attributes } : {})
            })
          }),
        flush: () => Effect.promise(() => this.otelExporter.flush()).pipe(Effect.ignore)
      },
      remoteBridgeSink: {
        isActive: () => Effect.sync(() => Boolean(this.remoteSessionBridge?.getStatus().active)), publishTurnEvent: () => Effect.void
      }
    })
    this.engineContext = agentEnvRuntime.runSync(
      Effect.provideContext(
        Effect.provideService(Layer.buildWithScope(engineLayer, this.engineScope), Scheduler.PreventSchedulerYield, true),
        this.engineAmbientContext
      )
    )
    this.engineRunner = Context.get(this.engineContext, SessionRunner); this.engineBus = Context.get(this.engineContext, SessionEventBus)
    const runEnginePromise = <A, E>(eff: Effect.Effect<A, E>): Promise<A> =>
      agentEnvRuntime.runPromise(
        Effect.provideContext(eff, this.engineAmbientContext) as Effect.Effect<A, E, never>
      )
    this.runEngineEffectPromise = runEnginePromise
    this.hooks = new SessionHooksBridge({
      hookRunner: this.hookRunner, hookFetchImpl: this.hookFetchImpl, hookLookupImpl: this.hookLookupImpl, agentId: this.agentId,
      getSessionId: () => this.getSessionId(), getCwd: () => this.cwd, getActiveTurnId: () => this.activeTurnId,
      getEndpoint: () => this.endpoint, getStats: () => this.getStats(),
      forkBackgroundEffect: (label, effect) => { this.engineRunner.forkBackgroundSync(label, effect) },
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
            this.notifyConfigChange({ setting: changedFiles.join(", ") || "settings.json", source: "settings_watcher" })
          )
          sessionOptions.onSettingsChange?.(changedFiles, merged)
        }
      })
    }
    if (sessionOptions?.initialHistory && sessionOptions.initialHistory.length > 0) {
      this.history = sessionOptions.initialHistory.map((m) => ({
        ...m, ...(m.toolCalls ? { toolCalls: m.toolCalls.map((tc) => ({ ...tc })) } : {})
      }))
      const priorUserTurns = this.history.filter((m) => m.role === "user").length; if (priorUserTurns > 0) this.turns = priorUserTurns
    }
    if (
      this.goalStore.getGoal()?.status === "active" ||
      this.rsiStore.getLoop()?.status === "active"
    ) { this.persistentMode = true }
    const startupArtifacts = discoverSessionStartupArtifacts({
      depth: this.depth, cwd: this.cwd, homeDir: this.homeDir, systemPrompt, workspaceTrusted: this.workspaceTrusted, bareIsolation,
      cascade: this.settingsCascade, cascadedSettings, sessionOptions, memoryStore: this.memoryStore,
      initialMemoryPromptSection: this.memoryPromptSectionSnapshot, cliAgentProfiles: this.cliAgentProfiles,
      cliAgentDirs: this.cliAgentDirs, managedAgentDirs: this.managedAgentDirs, managedSettingsPath: this.managedSettingsPath,
      activeAgentName: this.activeAgentName, explicitModelOverride: this.explicitModelOverride, catalog: this.catalog, mode: this.mode,
      cloudAuth: this.cloudAuth, endpoint: this.endpoint, enterprisePolicy: this.enterprisePolicy,
      permissionModeFloor: this.permissionModeFloor, hooks: this.hooks, onSkillsWatcherChanged: () => { this.reloadSkills() }
    })
    this.workspaceInstructions = startupArtifacts.workspaceInstructions
    this.nestedInstructionTracker = startupArtifacts.nestedInstructionTracker
    this.memoryPromptSectionSnapshot = startupArtifacts.memoryPromptSectionSnapshot
    this.legacyMemoryEntries = startupArtifacts.legacyMemoryEntries; this.skills = startupArtifacts.skills
    this.allDiscoveredSkills = startupArtifacts.allDiscoveredSkills; this.skillsWatcher = startupArtifacts.skillsWatcher
    this.customCommands = startupArtifacts.customCommands; this.customAgentProfiles = startupArtifacts.customAgentProfiles
    this.outputStyles = startupArtifacts.outputStyles; this.activeOutputStyleName = startupArtifacts.activeOutputStyleName
    if (startupArtifacts.startupEndpointOverride) {
      this.endpoint = startupArtifacts.startupEndpointOverride; this.learnedContextWindowTokens = undefined
    }
    if (startupArtifacts.startupReasoningEffortOverride) { this.reasoningEffort = startupArtifacts.startupReasoningEffortOverride }
    if (startupArtifacts.startupPermissionModeOverride) { this.permissionMode = startupArtifacts.startupPermissionModeOverride }
    this.commandRegistry = new CommandRegistry({
      excludedBuiltins: computePluginExcludedBuiltins(this.homeDir, this.depth > 0 || bareIsolation.enabled),
      activePluginSnapshot: this.getActivePluginSnapshot(),
      customCommands: this.customCommands, skills: this.allDiscoveredSkills
    })
    if (this.history.length > 0) {
      syncSkillCatalogTrackerWithHistory(this.skillCatalogTracker, this.skills, this.history, {
        homeDir: this.homeDir, turnIndex: this.turns
      })
    }
    this.allowAutoSkillTool = shouldAllowAutoSkillTool(resolvedTools, {
      allowedTools: sessionOptions?.allowedToolsPolicy, disallowedTools: sessionOptions?.disallowedToolsPolicy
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
      getActiveTurnApprovalHandler: () => this.activeTurnApprovalHandler,
      getPermissionMode: () => this.permissionMode,
      getEndpoint: () => this.endpoint,
      getCloudAuth: () => this.cloudAuth,
      getCwd: () => this.cwd,
      getSessionBashCwd: () => this.sessionBashCwd,
      getAdditionalDirs: () => this.additionalDirs,
      isPersistentMode: () => this.persistentMode,
      getConfigSnapshot: () => ({
        reasoningEffort: this.reasoningEffort, outputStyle: this.activeOutputStyleName, color: this.sessionColor,
        prefersReducedMotion: this.prefersReducedMotion, subagentEffort: this.subagentEffort ?? "inherit"
      }),
      getAvailableOutputStyles: () => this.outputStyles.map((s) => s.name),
      runSessionEffectPromise: (eff) => this.runEngineEffectPromise(eff),
      onApplyConfigSetting: (key, value) => applySessionConfigSetting(this as any, key, value),
      isToolAllowedByPlugins: (toolName) => this.getActivePluginSnapshot().isToolAllowed(toolName),
      ...(sessionOptions?.runGoalVerificationCommand !== undefined
        ? { runGoalVerificationCommand: sessionOptions.runGoalVerificationCommand }
        : {}),
      ...(sessionOptions?.runGoalVerifySubagent !== undefined
        ? { runGoalVerifySubagent: sessionOptions.runGoalVerifySubagent }
        : {})
    })
    this.getFirstPartyPluginTools = getAdmittedFirstPartyTools; const explicitLeaderId = sessionOptions?.leaderAgentId?.trim()
    this.mailboxApprovalConfig =
      explicitLeaderId && explicitLeaderId.length > 0
        ? {
          teamsDir: sessionOptions?.teamsDir, homeDir: this.homeDir, teamId: sessionOptions?.teamId?.trim() || this.getSessionId(),
          leaderId: explicitLeaderId, workerId: this.agentId, workerName: sessionOptions?.agentName?.trim() || this.agentId,
          timeoutMs: sessionOptions?.mailboxPermissionTimeoutMs, pollIntervalMs: sessionOptions?.mailboxPermissionPollIntervalMs
        }
        : undefined
    const createManagedChildSession = (input: SubagentSessionFactoryInput) => {
      const ChildCtor = this.constructor as new (
        ...args: Array<any>
      ) => SubagentSessionLike & { bindContainer(b: SessionContainerBinding): void }
      const child = new ChildCtor(
        input.endpoint,
        input.systemPrompt,
        input.catalog,
        input.mode,
        this.cloudAuth,
        input.tools,
        input.cwd,
        input.transcript,
        buildManagedChildSessionOptions(input, {
          contentReplacementState: this.contentReplacementState, fileStateCache: this.fileStateCache, turnSnapshots: this.turnSnapshots,
          goalStore: this.goalStore, spillBaseTmpDir: this.spillBaseTmpDir, lspBridge: this.lspBridge,
          permissionRules: this.getPermissionRules(), hookSnapshot: this.hookRunner.getSnapshot(), hookFetchImpl: this.hookFetchImpl,
          hookLookupImpl: this.hookLookupImpl, homeDir: this.homeDir, teamsDir: sessionOptions?.teamsDir,
          maxOutputBytes: this.maxOutputBytes, watchdogPollIntervalMs: this.watchdogPollIntervalMs, workspaceTrusted: this.workspaceTrusted,
          scrubEnvEnabled: this.scrubEnvEnabled, envAllowlist: this.envAllowlist, bareMode: this.bareMode,
          bareModel: this.bareModelOption, inheritedActivePluginIds: this.getActivePluginSnapshot().activePluginIds,
          engineAmbientContext: sessionOptions?.engineAmbientContext
        })
      )
      if (this.containerBinding) { child.bindContainer(this.containerBinding) } return child
    }
    this.delegationHost = delegatesCapabilities.createSessionDelegationHost({
      cwd: this.cwd, homeDir: this.homeDir, getDepth: () => this.depth, getEndpoint: () => this.endpoint, getCatalog: () => this.catalog,
      getMode: () => this.mode, getCloudAuth: () => this.cloudAuth, getPermissionMode: () => this.permissionMode,
      getParentReasoningEffort: () => this.reasoningEffort, getDefaultSubagentModel: () => this.subagentModel,
      getDefaultSubagentEffort: () => this.subagentEffort, getManagedCeiling: () => this.enterprisePolicy?.delegation,
      getActiveApprovalHandler: () => this.activeTurnApprovalHandler, getFetchImpl: () => this.activeTurnFetchImpl,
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
      depth: this.depth, agentId: this.agentId, sessionId: this.getSessionId(), homeDir: this.homeDir, workflowsDir: this.workflowsDir,
      coordinatorMode: this.coordinatorMode, resolvedTools, extraBuiltins, sessionOptions, subagents: this.subagents,
      taskRuntime: this.taskRuntime, hooks: this.hooks, decisionStore: this.decisionStore, getCwd: () => this.cwd,
      getEndpoint: () => this.endpoint, getCatalog: () => this.catalog, getMode: () => this.mode, getCloudAuth: () => this.cloudAuth,
      getDefaultSubagentModel: () => this.subagentModel, getParentReasoningEffort: () => this.reasoningEffort,
      getDefaultSubagentEffort: () => this.subagentEffort, getBaseTools: () => this.baseTools, getDynamicTools: () => this.dynamicTools,
      getSkills: () => this.skills, getCustomAgentProfiles: () => this.customAgentProfiles, getPermissionMode: () => this.permissionMode,
      getParentTranscript: () => this.transcript, getSystemPrompt: () => this.getSystemPrompt(), getHistory: () => this.history,
      getLastTurnBriefing: () => this.lastTurnBriefing, getPinnedGotchas: () => this.pinnedGotchas,
      getWorktreeRoot: () => this.worktreeRoot, getContainerBinding: () => this.containerBinding,
      getLastDecisionEndpoint: () => this.lastDecisionEndpoint, getDecisionSettings: () => this.decisionSettings,
      isCodeModeEnabled: () => this.codeModeEnabled, getTools: () => this.getTools(),
      addSessionAllowRule: (toolName, pattern) => this.addSessionAllowRule(toolName, pattern),
      evaluateToolPermission: (toolName, opts) => this.evaluateToolPermission(toolName, opts),
      createChildSession: createManagedChildSession, delegationHost: this.delegationHost, traceSellerHost: this.traceSellerHost,
      isTraceSellerPluginAdmitted: () => this.pluginRuntime.getAdmittedSnapshots().some((s) => s.pluginId === "psionic/oa-trace-seller"),
      modWorker: () => this.pluginRuntime.getModWorkerSupervisor(), ensurePluginRuntimeReady: () => this.ensurePluginRuntimeSubsystems(),
      credentialVault: this.credentialVault
    })
    this.teamManager = teamAndSubagents.teamManager; this.subagentTool = teamAndSubagents.subagentTool
    this.executeBatchTool = teamAndSubagents.executeBatchTool; this.staticExtraBuiltins = extraBuiltins; this.tools = []
    this.rebuildTools()
  }
  protected computeConfiguredPermissionRules(cascade: SettingsCascadeResult): ReadonlyArray<PermissionRule> {
    return computeConfiguredSessionPermissionRules({
      cascade, enterprisePolicy: this.enterprisePolicy, loadSettingsPermissionsEnabled: this.loadSettingsPermissionsEnabled,
      explicitPermissionRules: this.explicitPermissionRules, cwd: this.cwd, homeDir: this.homeDir, workspaceTrusted: this.workspaceTrusted,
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
  reloadPlugins(): ReturnType<PluginSessionRuntime["reload"]> { return this.pluginRuntime.reload() }
  protected handlePluginsChanged(entries: Parameters<typeof extractPluginMcpRegistrations>[0]): void {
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
      getActivePluginSnapshot: () => this.getActivePluginSnapshot(),
      getPrevModalHandlers: () => this.commandRegistry.getModalHandlersSnapshot(),
      setCommandRegistry: (registry) => { this.commandRegistry = registry },
      rebuildTools: () => this.rebuildTools(),
      invalidateFrozenPrefixAndBumpEpoch: () => {
        this.pluginEpoch += 1; this.sessionEpoch += 1; this.turn0SentSystemPrompt = undefined; this.turn0SentPluginEpoch = undefined
        this.turn0SentInlineTools = undefined; this.turn0SentToolsEpoch = undefined; this.epochPinnedSurfaceCache.current = undefined; this.contextDeltaTracker.reset()
      }
    })
  }
  protected rebuildTools(): void {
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
    this.allAssembledTools = res.allAssembledTools; this.tools = res.tools
  }
  protected getActiveModelLabel(): string | undefined { return resolveActiveModelLabel(this.endpoint, this.catalog) }
  protected getAvailableCloudSubagentModels(): ReadonlyArray<string> {
    return resolveAvailableCloudSubagentModels(this.mode, this.catalog, this.cloudAuth)
  }
  protected buildCommonPromptDeps() {
    const pluginState = this.getActivePluginSnapshot()
    return {
      cwd: this.cwd, endpoint: this.endpoint, modelLabel: this.getActiveModelLabel(),
      coordinatorMode: this.coordinatorMode, activeProfile: this.getActiveAgentProfile(),
      invokedSkills: [...this.invokedSkills.values()], activeOutputStyleDefinition: this.getActiveOutputStyleDefinition(),
      workspaceInstructions: this.workspaceInstructions, pinnedGotchas: this.pinnedGotchas,
      memoryPromptSectionSnapshot: this.memoryPromptSectionSnapshot,
      delegationPromptSection: [this.delegationHost?.formatPromptSection(), this.traceSellerHost?.formatPromptSection()].filter((s): s is string => Boolean(s && s.trim().length > 0)).join("\n\n") || undefined,
      toolSurfaceMode: this.toolSurfaceMode, depth: this.depth,
      dynamicToolCandidates: this.toolSurfaceMode === "lean" && this.depth === 0 ? this.resolveTurnToolSurface({ commitEpochPin: false }).dynamicToolCandidates : [],
      dynamicTools: this.dynamicTools, blanketDeniedDynamic: this.getBlanketDeniedToolNames(this.dynamicTools),
      persistentMode: this.persistentMode, goalStore: this.goalStore, rsiStore: this.rsiStore, containerBinding: this.containerBinding,
      pluginState
    }
  }
  protected getSystemPrompt(): string {
    return buildSessionSystemPrompt({
      explicitSystemPrompt: this.explicitSystemPrompt, mode: this.mode, reasoningEffort: this.reasoningEffort,
      subagentModel: this.subagentModel, subagentEffort: this.subagentEffort,
      availableCloudSubagentModels: this.getAvailableCloudSubagentModels(), headlessMode: this.headlessMode,
      appendSystemPromptText: this.appendSystemPromptText, ...this.buildCommonPromptDeps()
    })
  }
  protected getBlanketDeniedToolNames(tools: ReadonlyArray<WorkspaceTool>): ReadonlySet<string> {
    return extractBlanketDeniedToolNames(tools.map((t) => t.name), this.getPermissionRules())
  }
  notifyConfigChange(input: {
    readonly setting: string; readonly previousValue?: string | undefined; readonly nextValue?: string | undefined;
    readonly source?: string | undefined; readonly fetchImpl?: typeof fetch | undefined; readonly signal?: AbortSignal | undefined;
  }): Effect.Effect<HookDispatchResult> { return this.hooks.notifyConfigChange(input) }
  protected getCombinedDynamicTools(pluginState = this.getActivePluginSnapshot()): ReadonlyArray<WorkspaceTool> {
    const allowedDyn = filterWorkspaceToolsByPluginSnapshot(this.dynamicTools, pluginState)
    return combineSessionDynamicAndPluginTools(allowedDyn, this.projectedPluginModTools, this.getFirstPartyPluginTools())
  }
  getTools(): ReadonlyArray<WorkspaceTool> {
    const pluginState = this.getActivePluginSnapshot()
    const baseWithBatch =
      this.codeModeEnabled && pluginState.isBatchRouterEnabled && this.executeBatchTool ? [...this.tools, this.executeBatchTool] : this.tools
    const containerExtras = pluginState.isContainerToolsAllowed ? getActiveContainerExtraTools(this.containerBinding, this.containerExtraSlots) : []
    const withContainerExtras = containerExtras.length > 0 ? [...baseWithBatch, ...containerExtras] : baseWithBatch
    const dynTools = this.getCombinedDynamicTools(pluginState)
    const combined = dynTools.length === 0 ? withContainerExtras : [...withContainerExtras, ...dynTools]
    return assembleToolPool(combined, this.getBlanketDeniedToolNames(combined))
  }
  protected resolveTurnToolSurface(options?: { readonly commitEpochPin?: boolean | undefined }): TurnToolSurface {
    const pluginState = this.getActivePluginSnapshot()
    const enableInHistorySelectTools = pluginState.hasExternalAdmittedPlugin && pluginState.isBatchRouterEnabled
    const pinCache =
      options?.commitEpochPin === false
        ? this.epochPinnedSurfaceCache.current
          ? { current: this.epochPinnedSurfaceCache.current }
          : undefined
        : this.epochPinnedSurfaceCache
    return resolveTurnToolSurface({
      allAssembledTools: this.allAssembledTools, tools: this.tools,
      codeModeEnabled: this.codeModeEnabled && pluginState.isBatchRouterEnabled,
      executeBatchTool: pluginState.isBatchRouterEnabled ? this.executeBatchTool : undefined,
      containerBinding: this.containerBinding,
      containerExtraSlots: pluginState.isContainerToolsAllowed
        ? this.containerExtraSlots
        : { containerLogsTool: undefined, containerReadImageTool: undefined, containerVncScreenshotTool: undefined, containerVncActionTool: undefined },
      dynamicTools: this.getCombinedDynamicTools(pluginState), activeProfile: this.getActiveAgentProfile(),
      getBlanketDeniedToolNames: (tools) => this.getBlanketDeniedToolNames(tools), toolSurfaceMode: this.toolSurfaceMode,
      goalActive: this.goalStore.getGoal() !== undefined, rsiActive: this.rsiStore.getLoop() !== undefined,
      persistentActive: this.persistentMode, coordinatorMode: this.coordinatorMode, endpoint: this.endpoint, depth: this.depth,
      permissionMode: this.permissionMode, syntheticOutputTool: this.syntheticOutputTool,
      sessionEpoch: this.toolSurfaceMode === "lean" ? this.sessionEpoch : undefined, epochPinnedCache: pinCache,
      enableInHistorySelectTools, enableDeferredDynamicProxies: pluginState.isBatchRouterEnabled,
      capabilityBudget: this.pluginRuntime.capabilityBudget, getAdmittedPlugins: () => this.pluginRuntime.getAdmittedSnapshots(),
      onRecordProvenance: (item) => this.pluginRuntime.recordCapabilityProvenance(item)
    })
  }
  getActiveAgentProfile(): CustomAgentProfile | undefined {
    if (!this.activeAgentName) return undefined; const needle = this.activeAgentName.toLowerCase()
    return this.customAgentProfiles.find((p) => p.name.toLowerCase() === needle)
  }
  protected applyReloadedSettingsCascade(next: SettingsCascadeResult): void {
    this.settingsCascade = next; const s = next.settings
    if (this.loadSettingsPermissionsEnabled) {
      this.configuredPermissionRules = [...this.computeConfiguredPermissionRules(next)]; this.rebuildTools()
    }
    if (s.permissionMode !== undefined) {
      this.permissionMode = enforcePermissionFloor(this.permissionModeFloor ?? "bypassPermissions", s.permissionMode)
    }
    if (s.envAllowlist !== undefined) this.envAllowlist = s.envAllowlist
    if (s.allowAllEnvVars === true || s.scrubSubprocessEnv === false) this.scrubEnvEnabled = false
    else if (s.scrubSubprocessEnv === true) this.scrubEnvEnabled = true
    this.skillsWatcher?.setExtraRoots(s.skills?.extraDirs ?? [], { emit: false })
    if (!this.settingsCascade.bareIsolation.enabled) {
      this.pluginRuntime.reload(); this.reloadSkills()
    }
    this.sessionEpoch += 1
  }
  reloadSkills(): ReadonlyArray<DiscoveredSkillEntry> {
    if (this.settingsCascade.bareIsolation.enabled) return this.skills
    const discovered = discoverCascadeAwareSessionSkills({
      cwd: this.cwd, homeDir: this.homeDir, adminSkillsDir: this.adminSkillsDir, cascade: this.settingsCascade
    })
    this.allDiscoveredSkills = discovered.allDiscoveredSkills; this.skills = discovered.enabledSkills
    this.commandRegistry.setSkills(this.allDiscoveredSkills); this.rebuildTools(); return this.skills
  }
  getTrustedSkills(): ReadonlyArray<TrustedSkillProvenance> { return [...this.trustedSkillsByDir.values()] }
  recordInvokedSkill(
    skill: DiscoveredSkillEntry,
    content: string,
    source: InvokedSkillSource,
    matchedPath?: string,
    meta?: { readonly invocationKind?: "explicit" | "implicit" | undefined; readonly trigger?: SkillInvocationTrigger | undefined }
  ): void {
    const resolvedKind: "explicit" | "implicit" =
      meta?.invocationKind ??
      (source === "paths" || source === "implicit" ? "implicit" : "explicit")
    const key = skill.name.toLowerCase(); const existing = this.invokedSkills.get(key)
    if (
      resolvedKind === "implicit" && existing
        && (existing.invocationKind === "explicit" || existing.source === "tool" || existing.source === "slash" || existing.source === "mention")
    ) {
    } else {
      this.invokedSkills.set(key, {
        name: skill.name, skillPath: skill.skillPath, content, source, invocationKind: resolvedKind,
        ...(matchedPath !== undefined ? { matchedPath } : {}), invokedAt: Date.now()
      })
    }
    if (source === "slash") { this.pendingSlashSkills.set(key, skill) }
    registerTrustedSkillIfEligible(this.trustedSkillsByDir, skill, {
      homeDir: this.homeDir, cwd: this.cwd, adminSkillsDir: this.adminSkillsDir
    })
    const telemetryEvt = buildSkillInvocationTelemetryEvent({
      skill, invocationKind: resolvedKind, trigger: meta?.trigger ?? mapInvokedSourceToTelemetryTrigger(source)
    })
    appendBoundedSkillInvocationEvent(this.skillInvocationEvents, telemetryEvt)
    this.pluginRuntime.recordCapabilityProvenance({ kind: "skill", pillLabel: `skill:${skill.name}`, capabilityId: skill.name })
    this.otelExporter.recordMetric({
      name: "psionic_code.skill.invocation",
      value: 1,
      attributes: {
        skill: telemetryEvt.name, scope: telemetryEvt.scope, source: telemetryEvt.source, invocationKind: telemetryEvt.invocationKind,
        trigger: telemetryEvt.trigger
      }
    })
  }
  getActiveOutputStyleDefinition(): OutputStyleDefinition | undefined {
    return findOutputStyle(this.outputStyles, this.activeOutputStyleName)
  }
  getPermissionRules(): ReadonlyArray<PermissionRule> {
    const agentRules = computeActiveAgentPermissionRules(this.getActiveAgentProfile(), [...this.allAssembledTools, ...this.dynamicTools])
    return filterPermissionRulesForPolicy(
      dedupePermissionRules([...this.configuredPermissionRules, ...agentRules, ...this.sessionAllowRules]), this.enterprisePolicy
    )
  }
  addSessionAllowRule(toolName: string, pattern?: string): void {
    if (this.enterprisePolicy?.allowManagedPermissionRulesOnly) return; const normalizedPattern = pattern?.trim()
    const effectivePattern = normalizedPattern && normalizedPattern.length > 0 ? normalizedPattern : undefined
    if (
      this.sessionAllowRules.some(
        (r) => r.toolName === toolName && r.behavior === "allow" && r.pattern === effectivePattern
      )
    ) { return }
    this.sessionAllowRules.push(
      effectivePattern !== undefined
        ? { toolName, behavior: "allow", source: "session", pattern: effectivePattern }
        : { toolName, behavior: "allow", source: "session" }
    )
  }
  evaluateToolPermission(
    toolName: string,
    opts: { readonly isReadOnly: boolean; readonly rawArgs?: string | undefined; readonly parsedInput?: unknown }
  ): PermissionDecision {
    return evaluateSessionToolPermission({
      toolName, isReadOnly: opts.isReadOnly, rawArgs: opts.rawArgs, parsedInput: opts.parsedInput, permissionMode: this.permissionMode,
      cwd: this.cwd, sessionBashCwd: this.sessionBashCwd, additionalDirs: this.additionalDirs, containerBinding: this.containerBinding,
      permissionRules: this.getPermissionRules(), trustedSkills: this.getTrustedSkills(),
      fiveTierPolicy: this.pluginRuntime.getPolicyEngine()
    })
  }
  getStats(): ChatSessionStats {
    return { turns: this.turns, totalInputTokens: this.totalInputTokens, totalOutputTokens: this.totalOutputTokens }
  }
  getSessionId(): SessionId { return this.transcript?.sessionId ?? this.workspaceSessionId }
  async ensurePluginRuntimeSubsystems(): Promise<void> {
    const hasModOrShimWork = this.pluginRuntime.hasModOrCliShimEntries(); const hasProxyWork = this.credentialVault.hasPendingProxyWork()
    if (!hasModOrShimWork && !hasProxyWork) { return }
    if (
      (!hasModOrShimWork || this.pluginSubsystemsReady) &&
      (!hasProxyWork || this.credentialVault.getLastHopProxy() !== undefined)
    ) { return }
    if (this.pluginSubsystemsInitPromise) { return this.pluginSubsystemsInitPromise }
    this.pluginSubsystemsInitPromise = (async () => {
      if (hasModOrShimWork && !this.pluginSubsystemsReady) {
        const capRegistry = await this.pluginRuntime.ensureModCapabilitiesLoaded(); await this.pluginRuntime.ensureCliShimBroker()
        const projected: Array<WorkspaceTool> = []
        for (const cap of capRegistry.listCapabilities()) {
          if (cap.pluginId.startsWith("psionic/oa-")) continue; const toolName = `mcp__${cap.namespace}__${cap.name}`
          projected.push({
            name: toolName,
            description: cap.description || `Plugin mod capability ${cap.namespace}.${cap.name}`,
            origin: "mcp",
            parameters: {
              type: "object",
              properties:
                typeof cap.inputJsonSchema["properties"] === "object" && cap.inputJsonSchema["properties"] !== null
                  && !Array.isArray(cap.inputJsonSchema["properties"])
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
                .invokeCliEffect({ namespace: cap.namespace, name: cap.name, rawJsonArgs: rawArgs || "{}", cwd: ctx.cwd })
                .pipe(
                  Effect.map((val) => {
                    const serialized =
                      typeof val === "string" ? val : (JSON.stringify(val) ?? "null")
                    return this.credentialVault.scrubToolOutput({
                      ok: true, preview: `${cap.namespace}.${cap.name} ok`, content: serialized
                    })
                  }),
                  Effect.catch((err) =>
                    Effect.succeed(
                      this.credentialVault.scrubToolOutput({
                        ok: false, preview: `${cap.namespace}.${cap.name} error`, content: err.message
                      })
                    )
                  )
                )
          })
        }
        this.projectedPluginModTools = projected; if (projected.length > 0) { this.epochPinnedSurfaceCache.current = undefined }
        this.pluginSubsystemsReady = true
      }
      if (hasProxyWork) { await this.credentialVault.ensureLastHopProxy() }
    })().finally(() => { this.pluginSubsystemsInitPromise = null })
    return this.pluginSubsystemsInitPromise
  }
}
