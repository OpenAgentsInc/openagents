import { agentEnvRuntime } from "@openagentsinc/agent/agentEnvConfig.ts"
import { type PsionicEngineServices, type QueuedSessionPrompt, type SessionBusEnvelope, type SessionEventBusShape, type SessionInterruptReason, type SessionRunnerShape } from "@openagentsinc/agent/psionic-engine/index.ts"
import { CORE_PLUGIN_IDS } from "../plugins/corePluginContributors.ts"
import { rebuildSessionNestedInstructionTracker } from "./sessionPluginRebind.ts"
import { WorkspaceCorpusManager } from "./workspaceCorpusManager.ts"
import type { SessionContainerBinding } from "@openagentsinc/agent/sandbox/containerToolRouter.ts"
import type { ShellOutputWatchdog } from "@openagentsinc/agent/sandbox/shellOutputWatchdog.ts"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Scope from "effect/Scope"
import * as Stream from "effect/Stream"
import { cloudCapabilities } from "#capabilities/cloud"
import { tbenchCapabilities } from "#capabilities/tbench"
import type { SessionDelegationHost } from "../capabilities/delegates.types.ts"
import type { SessionTraceSellerHost } from "../capabilities/traceSeller.types.ts"
import { ensureCloudPrimaryModelsInCatalog, selectNextPrimaryModel, type CyclePrimaryModelResult } from "./primaryModelCycle.ts"
import { discoverCustomAgentProfiles, type CustomAgentProfile } from "../agents/customProfiles.ts"
import type { ImplicitTeamManager } from "../agents/team.ts"
import type { OpenAgentsStoredAuth } from "../auth/openagentsAuth.ts"
import type { CloudOtelExporterLike } from "../capabilities/cloud.types.ts"
import type { CommandModalId } from "../contracts/command.ts"
import { makeTaskId, type AgentId, type SessionId, type TurnId } from "../contracts/ids.ts"
import { assembleToolPool } from "../contracts/tool.ts"
import { HookRunner, type HookDefinition, type HookDispatchResult, type HookReloadResult } from "../hooks/index.ts"
import type { McpManager } from "../mcp/client.ts"
import { planLocalLlmMemoryConsolidation, type LegacyMemoryEntry, type MemoryConsolidator, type PlanLocalLlmConsolidationOutcome } from "../memory/index.ts"
import { formatDoctorReport, runDoctorChecks, type DoctorReport, type RunDoctorChecksOptions } from "../modes/doctorCli.ts"
import { findOutputStyle, type OutputStyleDefinition } from "../outputStyles/loader.ts"
import { EnterprisePolicyError, checkModelAllowed, evaluateEnterprisePolicyConstraints, extractManagedMcpServerNames, type EnterpriseManagedPolicy, type EnterprisePolicyEvaluation, type ModelGovernanceCheckResult } from "../policy/managedPolicy.ts"
import type { RemoteControlBridge, RemoteControlBridgeOptions, RemoteControlStatus } from "../remote/remoteControl.ts"
import type { CronScheduler } from "../runtime/scheduler.ts"
import { getActiveCliSettingsContext, loadSettingsCascade, type BareIsolationPolicy, type PsionicSettings, type SettingsCascadeResult, type SettingsWarning } from "../runtime/settingsCascade.ts"
import type { PromotedForegroundTaskResult, TaskRuntime } from "../runtime/taskRuntime.ts"
import { canonicalizeWorkspacePath, revokeWorkspaceTrust as revokeWorkspaceTrustStore, trustWorkspace as trustWorkspaceStore } from "../runtime/trust.ts"
import { buildDynamicSlashDescriptors, type DiscoveredSkillEntry, type InvokedSkillRecord } from "../skills/discovery.ts"
import { evaluateRequiredSkillsGate, recordImplicitToolSkillInvocations, runTurnSkillsPreFlight, syncSkillCatalogTrackerWithHistory, type CatalogDeltaResult, type SkillInvocationTelemetryEvent, type SkillMcpOnboardingResult } from "./turnSkillsPipeline.ts"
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
import type { TodoStore } from "../tools/extraTools.ts"
import { SessionLspBridge } from "../tools/lspTools.ts"
import type { SleepWakeupBus } from "../runtime/sleepWakeupBus.ts"
import type { SyntheticOutputWorkspaceTool, TaskDagStore } from "../tools/taskDagTools.ts"
import { toWireToolDefinitions, type FileStateCache, type WorkspaceTool } from "../tools/workspaceTools.ts"
import type { MainSessionWorktreeManager } from "../tools/worktreeTools.ts"
import { SessionCredentialVaultManager, type SessionCredentialVaultOptions, type SessionSecretSpec } from "../plugins/sessionCredentialVault.ts"
import { PSIONIC_CODE_VERSION } from "../version.ts"
import { TurnAttachmentTracker, type AttachmentMcpServerState, type TurnStartAttachmentResult } from "./attachments.ts"
import { CommandRegistry, type CommandModalDispatcher, type CommandSessionAdapter, type SlashActionResult } from "./commandRegistry.ts"
import { applyManualCompaction, buildSessionCompactionHost, compactHistoryWithDecision as compactHistoryWithDecisionFlow, estimateSessionContextTokens, executeSessionRewind, formatBashEscapeMessage, MicroCompactState, prepareLoadedSessionRestore, recalibrateSessionHistoryForEndpointSwitch, resolveModelContextWindowTokens, type CompactionResult, type DecisionCompactionResult, type ManualCompactionOptions, type MicroCompactResult, type ModelSwitchRecalibrationResult } from "./compaction.ts"
import { ContextNotesStore, type ContextNotesEntry } from "./contextNotes.ts"
import { formatContextBreakdownText, type ContextBreakdownReport } from "./contextBreakdown.ts"
import { applyDecisionGateSettingsPatch, type DecisionAuditReceipt, type DecisionGateSettings } from "./decisionGate.ts"
import type { GoalStore } from "./goalMode.ts"
import { NestedInstructionTracker, type DiscoveredInstructionFile } from "./instructions.ts"
import type { PsionicMemoryStore } from "./memoryStore.ts"
import { enforcePermissionFloor, type AgentPermissionMode, type PermissionRule, type StructuredToolApprovalHandler } from "./permissions.ts"
import { BACKGROUND_SIDE_INFERENCE_RETRY_OPTIONS, ChatProviderError, abortInFlightPsionicPrewarm, isLocalPsionicGlimmerEndpoint, isLocalPsionicQwen4Endpoint, matchCatalogModel, resolveKnownCloudModel, optionToEndpoint, prewarmPsionicQwen4Prefix, resolveCanonicalLocalPsionicEndpoint, streamChatTurn, ChatTurnEvent, type AbortedTurnCommitResult, type AvailableModelOption, type ChatEndpoint, type ChatMessage, type ExecutionMode, type ProviderRetryOptions, type ReasoningEffortProfile } from "./provider.ts"
import type { RsiLoopStore } from "./rsiMode.ts"
import { buildSessionContextBreakdown, captureSessionContextDeltaSnapshot, computeSessionRetryOptions, evaluateAutonomousContinuation, forkSessionHistoryToTranscript, formatSessionModelList, formatSessionSavedList, formatSessionWorkspaceTrustStatus, reconstructContextDeltaBaselineFromTranscript, searchSessionTranscriptHistory, type SessionContextDeltaSnapshot } from "./sessionSubsystems.ts"
import { buildSessionCommandAdapter, makeInactiveRemoteControlStatus, type AutonomousContinuationStep, type ChatSessionStats, type DisablePersistentResult, type EnablePersistentResult, type RichToolCallResultMetadata, type StreamTurnOptions, type TurnLoopHost } from "./sessionTypes.ts"
import type { PsionicSpeculativeCompactionController, SpeculativeCompactionSnapshot } from "./speculativeCompaction.ts"
import { SubagentRegistry, isLocalSubagentEndpoint, isSameLocalSubagentModel } from "./subagent.ts"
import { isPluginStudioWorkflowTrigger } from "../plugins/eval/studio.ts"
import { PluginSessionRuntime, type StudioWorkflowCommandOutcome } from "../plugins/sessionRuntime.ts"
import { extractPluginMcpRegistrations } from "../plugins/mcpLoader.ts"
import type { CapabilityProvenanceItem, ResolvedPluginSnapshot } from "@openagentsinc/shared/plugin-vnext.ts"
import type { ContentReplacementState } from "./toolOutputSpill.ts"
import { activateMatchingPathSkillsForSession, addSessionDirectory, buildWorkspaceToolContext, createSessionShellOutputWatchdog, removeSessionDirectory, removeSessionPermissionRule, runForkedSkillForSession } from "./toolSurfaceAssembler.ts"
import type { CompactionTrigger, LoadedSession, SessionTranscriptWriter } from "./transcript.ts"
import { runMultiStepTurn } from "./turnLoop.ts"
import { buildSessionTurnLoopHost, runSessionContainerHybridDiagnosis, runSessionPostTurnVerification } from "./turnSystemOne.ts"
import type { RewindMode, RewindSelector, TurnRewindResult, TurnSnapshotStore } from "./turnSnapshots.ts"
import { ChatSessionBase } from "./session/sessionBase.ts"
export * from "./workspaceCorpusManager.ts"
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
export { SessionCredentialVaultManager, type SessionCredentialVaultOptions, type SessionSecretSpec }
export class ChatSession extends ChatSessionBase {
  protected getCompactionHostState() {
    return buildSessionCompactionHost(this, {
      workspaceSessionId: this.workspaceSessionId,
      getHistory: () => this.history,
      setHistory: (next) => {
        this.history = next; this.resyncContextDeltaTrackerWithHistory()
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
        this.lastObservedContextTokens = undefined; this.lastObservedContextChars = 0
      },
      resetSkillCatalogOnCompaction: () => { this.skillCatalogTracker.resetOnCompaction() },
      decisionStore: this.decisionStore,
      hooks: this.hooks
    })
  }
  protected createTurnLoopHost(): TurnLoopHost {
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
        this.totalInputTokens += input; this.totalOutputTokens += output
        if (cachedInput !== undefined) this.totalCachedInputTokens += cachedInput
      },
      collectMcpServerAttachments: () => this.collectMcpServerAttachments(),
      persistSessionTitleIfNeeded: () => {
        if (this.sessionTitle && !this.sessionTitlePersisted && this.transcript?.recordSessionRename) {
          this.sessionTitlePersisted = true; this.transcript.recordSessionRename(this.sessionTitle)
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
        this.activeTurnMessages = messages; this.activeTurnUsageReader = usageReader
      },
      setIncompleteTurnSnapshot: (messages, usage) => {
        this.lastIncompleteTurnMessages = messages; this.lastIncompleteTurnUsage = usage
      },
      setLastAbortedTurnCommit: (commit) => { this.lastAbortedTurnCommit = commit },
      setObservedContext: (tokens, chars) => {
        this.lastObservedContextTokens = tokens; this.lastObservedContextChars = chars
      },
      getRecordedMemorySessionActivity: () => this.recordedMemorySessionActivity,
      setRecordedMemorySessionActivity: (value) => { this.recordedMemorySessionActivity = value },
      recordCachedFileContent: (filePath, content) => this.recordCachedFileContent(filePath, content),
      activateMatchingPathSkills: (targetFilePath, toolCwd) => this.activateMatchingPathSkills(targetFilePath, toolCwd),
      hasSkillToolSurface: () =>
        this.depth === 0 && this.explicitSystemPrompt === undefined && !this.settingsCascade.bareIsolation.enabled
          && this.allAssembledTools.some((t) => t.name === "skill"),
      collectSkillCatalogTurnBlock: () => {
        const delta = this.skillCatalogTracker.nextTurn(this.skills, {
          contextWindowTokens: this.getEffectiveContextWindowTokens(),
          maxContextTokens: this.settingsCascade.settings.skills?.maxContextTokens, homeDir: this.homeDir
        })
        this.lastSkillCatalogDelta = delta; return delta.text
      },
      runSkillsTurnPreFlight: ({ userPrompt: promptText, options: turnOpts }) =>
        runTurnSkillsPreFlight({
          userPrompt: promptText,
          structuredMentions: turnOpts.structuredMentions,
          sessionId: this.getSessionId(),
          cwd: this.cwd,
          homeDir: this.homeDir,
          trustedWorkspace: this.workspaceTrusted,
          enabledSkills: this.getActivePluginSnapshot().isPluginEnabled(CORE_PLUGIN_IDS.skills) ? this.skills : [],
          cascade: this.settingsCascade,
          enterprisePolicy: this.enterprisePolicy,
          mcpManager: this.mcpManager,
          askUserQuestionHandler: this.askUserQuestionHandler,
          hooks: this.hooks,
          drainPendingSlashSkills: () => {
            const drained = [...this.pendingSlashSkills.values()]; this.pendingSlashSkills.clear(); return drained
          },
          syncMcpWorkspaceTools: () => {
            if (this.mcpManager) { this.setDynamicTools(this.mcpManager.getWorkspaceTools()) } this.rebuildTools()
          },
          setLastSkillMcpOnboarding: (res) => { this.lastSkillMcpOnboarding = res },
          recordInvokedSkill: (skill, content, source, matchedPath, meta) =>
            this.recordInvokedSkill(skill, content, source, matchedPath, meta),
          canRunForkedSkill: () => this.subagentTool !== undefined,
          runForkedSkillMention: (skill, args, preExpandedPrompt) =>
            runForkedSkillForSession({
              skillName: skill.name, args, skills: this.skills, subagentTool: this.subagentTool, cwd: this.cwd,
              sessionId: this.getSessionId(), agentId: this.agentId, endpoint: this.endpoint, mode: this.mode, homeDir: this.homeDir,
              additionalDirs: this.additionalDirs, maxOutputBytes: this.maxOutputBytes, watchdog: this.getOrCreateShellOutputWatchdog(),
              fileStateCache: this.fileStateCache, scrubEnv: this.scrubEnvEnabled, envAllowlist: this.envAllowlist,
              trustedWorkspace: this.workspaceTrusted, preExpandedPrompt, hooks: this.hooks, rules: this.getPermissionRules(),
              invocationSource: "mention", recordInvokedSkill: (s, body, src) => this.recordInvokedSkill(s, body, src),
              options: { signal: turnOpts.signal, fetchImpl: turnOpts.fetchImpl, onApprovalRequest: turnOpts.onApprovalRequest }
            })
        }),
      recordImplicitSkillToolAccess: (accessInput) => {
        recordImplicitToolSkillInvocations({
          ...accessInput, homeDir: this.homeDir, adminSkillsDir: this.adminSkillsDir, sessionCwd: this.cwd, enabledSkills: this.skills,
          invokedSkills: this.invokedSkills, trustedSkillsByDir: this.trustedSkillsByDir, skillInvocationEvents: this.skillInvocationEvents,
          recordOtelSkillEvent: (evt) => { this.otelExporter.recordMetric({ name: "psionic_code.skill.invocation", value: 1, attributes: { skill: evt.name, scope: evt.scope, source: evt.source, invocationKind: evt.invocationKind, trigger: evt.trigger } }) }
        })
      },
      recordToolCallResultMeta: (toolCallId, meta) => this.recordToolCallResultMeta(toolCallId, meta),
      runContainerHybridDiagnosis: (input) =>
        runSessionContainerHybridDiagnosis(
          { cloudAuth: this.cloudAuth, baseTools: this.baseTools, cwd: this.cwd, createDiagSession: ({ diagEndpoint, systemPrompt, cloudAuth, readOnlyContainerTools, cwd }) => new ChatSession(diagEndpoint, systemPrompt, [], "cloud", cloudAuth, readOnlyContainerTools, cwd, undefined, { depth: 1, enableSubagents: false, reasoningEffort: "low", decisionSettings: { enabled: false }, containerTacticProfile: "off" }) },
          input
        )
    })
  }
  protected captureContextDeltaSnapshot(): SessionContextDeltaSnapshot {
    return captureSessionContextDeltaSnapshot(this.buildCommonPromptDeps())
  }
  getFrozenSystemPrompt(): string | undefined {
    if (this.turn0SentSystemPrompt === undefined || this.turn0SentPluginEpoch !== this.pluginEpoch) return undefined
    return this.turn0SentSystemPrompt
  }
  getFrozenInlineTools(): ReadonlyArray<ReturnType<typeof toWireToolDefinitions>[number]> | undefined {
    if (this.turn0SentInlineTools === undefined || this.turn0SentToolsEpoch !== this.sessionEpoch) return undefined
    return this.turn0SentInlineTools
  }
  freezeTurn0Prefix(sentSystemPrompt: string, sentInlineTools: ReadonlyArray<ReturnType<typeof toWireToolDefinitions>[number]>): void {
    this.turn0SentSystemPrompt = sentSystemPrompt; this.turn0SentPluginEpoch = this.pluginEpoch
    this.turn0SentInlineTools = [...sentInlineTools]
    this.turn0SentToolsEpoch = this.sessionEpoch; this.contextDeltaTracker.seedBaseline(this.captureContextDeltaSnapshot())
    this.transcript?.recordPrefixSnapshot?.({ sentSystemPrompt, sentInlineToolsJson: JSON.stringify(sentInlineTools) })
  }
  consumeContextDeltaBlock(): string { return this.contextDeltaTracker.consumeDelta(this.captureContextDeltaSnapshot()) }
  protected resyncContextDeltaTrackerWithHistory(): void {
    if (this.turn0SentSystemPrompt === undefined) {
      this.contextDeltaTracker.reset(); return
    }
    const currentSnap = this.captureContextDeltaSnapshot()
    this.contextDeltaTracker.seedBaseline(
      reconstructContextDeltaBaselineFromTranscript(this.turn0SentSystemPrompt, this.history, currentSnap)
    )
  }
  getWorkspaceInstructionFiles(): ReadonlyArray<DiscoveredInstructionFile> { return this.workspaceInstructions }
  getWorkspaceInstructionWarnings(): ReadonlyArray<string> {
    const warnings: Array<string> = []
    for (const file of this.workspaceInstructions) {
      if (file.advisoryWarning) warnings.push(file.advisoryWarning)
    }
    warnings.push(...this.nestedInstructionTracker.getWarnings()); return warnings
  }
  getNestedInstructionTracker(): NestedInstructionTracker { return this.nestedInstructionTracker }
  getTranscriptPath(): string | undefined { return this.transcript?.filePath }
  getTranscriptSessionId(): SessionId | undefined { return this.transcript?.sessionId }
  getAgentId(): AgentId { return this.agentId }
  getActiveTurnId(): TurnId | undefined { return this.activeTurnId }
  bindContainer(binding: SessionContainerBinding): void {
    this.containerBinding = binding; this.sessionEpoch += 1
  }
  unbindContainer(): void {
    if (this.containerBinding) { tbenchCapabilities.resetContainerBashSpillCounter(this.containerBinding.containerName) }
    this.containerBinding = null; this.sessionEpoch += 1
  }
  getContainerBinding(): SessionContainerBinding | null { return this.containerBinding }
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
    const prev = this.codeModeEnabled; this.codeModeEnabled = enabled
    if (prev !== enabled) {
      this.sessionEpoch += 1; this.hooks.scheduleConfigChange("codeMode", String(prev), String(enabled), "session")
    }
    return this.codeModeEnabled
  }
  async flushPendingHooks(): Promise<void> { await this.hooks.flushPending() }
  getHookRunner(): HookRunner { return this.hookRunner }
  getHookSnapshot(): ReadonlyArray<HookDefinition> { return this.hooks.getSnapshot() }
  reloadHooks(): HookReloadResult { return this.hooks.reload() }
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
  protected resolveEffectiveTurnWireTools(
    visibleTools: ReadonlyArray<WorkspaceTool>
  ): Array<ReturnType<typeof toWireToolDefinitions>[number]> {
    const liveWire = toWireToolDefinitions(visibleTools); const frozen = this.getFrozenInlineTools(); if (!frozen) return [...liveWire]
    if (this.toolSurfaceMode === "lean" && this.depth === 0) {
      if (frozen.some((t) => t.name === "call_dynamic_tool")) { return [...frozen] }
      const existingNames = new Set(frozen.map((t) => t.name))
      const tailProxies = liveWire.filter(
        (t) =>
          (t.name === "call_dynamic_tool" || t.name === "get_dynamic_tools") &&
          !existingNames.has(t.name)
      )
      return tailProxies.length > 0 ? [...frozen, ...tailProxies] : [...frozen]
    }
    const existingNames = new Set(frozen.map((t) => t.name)); const appended = liveWire.filter((t) => !existingNames.has(t.name))
    return appended.length > 0 ? [...frozen, ...appended] : [...frozen]
  }
  protected getVisibleTools(): ReadonlyArray<WorkspaceTool> { return this.resolveTurnToolSurface().visibleTools }
  getToolSurfaceMode(): ToolSurfaceMode { return this.toolSurfaceMode }
  setToolSurfaceMode(mode: ToolSurfaceMode): ToolSurfaceMode {
    const prev = this.toolSurfaceMode; this.toolSurfaceMode = mode
    if (prev !== mode) {
      this.sessionEpoch += 1; this.hooks.scheduleConfigChange("toolSurfaceMode", prev, mode, "session")
    }
    return this.toolSurfaceMode
  }
  getPinnedGotchas(): ReadonlyArray<DiscoveredGotchaFile> { return this.pinnedGotchas }
  setDynamicTools(tools: ReadonlyArray<WorkspaceTool>): void { this.dynamicTools = assembleToolPool(tools) }
  getCommandRegistry(): CommandRegistry { return this.commandRegistry }
  getSlashCommandDescriptors() { return this.commandRegistry.toAutocompleteDescriptors() }
  getDynamicSlashCommands() { return buildDynamicSlashDescriptors(this.skills, this.customCommands) }
  getSubagentRegistry(): SubagentRegistry { return this.subagents }
  getTeamManager(): ImplicitTeamManager | undefined { return this.teamManager }
  isCoordinatorMode(): boolean { return this.coordinatorMode }
  setCoordinatorMode(enabled: boolean): boolean {
    if (this.depth > 0) return false; const prev = this.coordinatorMode; this.coordinatorMode = enabled
    if (prev !== enabled) {
      this.sessionEpoch += 1; this.hooks.scheduleConfigChange("coordinatorMode", String(prev), String(enabled), "session")
      this.teamManager?.mailbox.updateAgentStatusSync(this.agentId, this.getSessionId(), { role: enabled ? "coordinator" : "leader" })
    }
    return this.coordinatorMode
  }
  getEngineContext(): Context.Context<PsionicEngineServices> { return this.engineContext }
  getSessionRunner(): SessionRunnerShape { return this.engineRunner }
  getSessionEventBus(): SessionEventBusShape { return this.engineBus }
  interruptActiveTurn(reason: SessionInterruptReason = "user"): Effect.Effect<boolean> {
    return this.engineRunner.interrupt(this.getSessionId(), reason)
  }
  enqueueFollowUpPrompt(prompt: string, metadata?: Readonly<Record<string, unknown>>): Effect.Effect<number> { return this.engineRunner.enqueuePrompt(this.getSessionId(), prompt, metadata) }
  drainFollowUpPrompts(): Effect.Effect<ReadonlyArray<QueuedSessionPrompt>> {
    return this.engineRunner.drainQueuedPrompts(this.getSessionId())
  }
  subscribeSessionEvents(): Effect.Effect<Stream.Stream<SessionBusEnvelope>, never, Scope.Scope > { return this.engineBus.subscribe() }
  getTaskRuntime(): TaskRuntime { return this.taskRuntime }
  getWorkflowsDir(): string { return this.workflowsDir }
  promoteForegroundTask(): Promise<PromotedForegroundTaskResult | undefined> { return this.taskRuntime.promoteForegroundTask() }
  getWorkspaceCorpus(): WorkspaceCorpusManager { return this.workspaceCorpus }
  disposeCorpus(): Promise<void> { return this.workspaceCorpus.dispose() }
  async disposeTasks(): Promise<void> {
    this.hooks.unregisterBridge(); this.disposeSettingsWatcher(); this.disposeSkillHotReloadWatcher(); await this.credentialVault.dispose()
    await this.pluginRuntime.disposeAsync(); await this.hookRunner.dispose(); await this.workspaceCorpus.dispose()
    await this.traceSellerHost?.dispose(); await this.taskRuntime.dispose()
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
    this.hooks.scheduleSessionDispose(); void this.credentialVault.dispose(); this.pluginRuntime.disposeSync()
    void this.hookRunner.dispose(); this.lspBridge.dispose(); this.disposeSandboxWatchdog(); this.disposeSettingsWatcher()
    this.disposeSkillHotReloadWatcher(); this.cronScheduler.dispose(); this.teamManager?.disposeSync(); void this.workspaceCorpus.dispose()
    void this.traceSellerHost?.dispose(); this.taskRuntime.disposeSync()
    if (!this.engineScopeClosed) {
      this.engineScopeClosed = true
      agentEnvRuntime.runFork(
        Effect.provideContext(
          this.engineRunner
            .awaitBackgroundIdle()
            .pipe(Effect.andThen(Scope.close(this.engineScope, Exit.void)), Effect.ignore),
          this.engineAmbientContext
        )
      )
    }
  }
  close(): void { this.disposeLsp() }
  disposeSkillHotReloadWatcher(): void {
    if (this.skillsWatcher) {
      this.skillsWatcher.dispose(); this.skillsWatcher = undefined
    }
  }
  getTaskDagStore(): TaskDagStore { return this.taskDagStore }
  getSyntheticOutputTool(): SyntheticOutputWorkspaceTool | undefined { return this.syntheticOutputTool }
  getBareIsolation(): BareIsolationPolicy { return this.settingsCascade.bareIsolation }
  getApiTimeoutMs(): number | undefined { return this.apiTimeoutMs }
  getLegacyMemoryEntries(): ReadonlyArray<LegacyMemoryEntry> { return this.legacyMemoryEntries }
  getSessionColor(): SessionAccentColor { return this.sessionColor }
  setSessionColor(color: SessionAccentColor): SessionAccentColor {
    this.sessionColor = color; return this.sessionColor
  }
  getPrefersReducedMotion(): boolean { return this.prefersReducedMotion }
  setPrefersReducedMotion(enabled: boolean): boolean {
    this.prefersReducedMotion = enabled; return this.prefersReducedMotion
  }
  appendBashEscapeContext(entry: {
    readonly command: string; readonly stdout: string; readonly stderr: string; readonly exitCode: number;
    readonly timedOut?: boolean | undefined;
  }): ChatMessage {
    const msg = formatBashEscapeMessage(entry); this.history.push(msg); this.transcript?.recordUserPrompt(this.turns, msg.content)
    return msg
  }
  async consolidateMemoriesWithLocalLlm(options?: { readonly signal?: AbortSignal | undefined }): Promise<PlanLocalLlmConsolidationOutcome> {
    if (this.settingsCascade.bareIsolation.skipAutoMemory || !this.memoryStore.enabled) { return { strategy: "deterministic" } }
    return planLocalLlmMemoryConsolidation(this.memoryStore.listActiveFacts(), {
      endpoint: this.localLlmMemoryCaller ? undefined : this.endpoint, callLocalLlm: this.localLlmMemoryCaller,
      retryOptions: this.getBackgroundRetryOptions(), signal: options?.signal
    })
  }
  disposeSettingsWatcher(): void {
    if (this.settingsWatcher) {
      this.settingsWatcher.dispose(); this.settingsWatcher = undefined
    }
  }
  isWorkspaceTrusted(): boolean { return this.workspaceTrusted }
  getSettingsCascade(): SettingsCascadeResult { return this.settingsCascade }
  getSettingsWarnings(): ReadonlyArray<SettingsWarning> { return this.settingsCascade.warnings }
  isSubprocessEnvScrubbed(): boolean { return this.scrubEnvEnabled }
  getSubprocessEnvAllowlist(): ReadonlyArray<string> | undefined { return this.envAllowlist }
  reloadSettingsCascade(): SettingsCascadeResult {
    const activeCliContext = getActiveCliSettingsContext()
    const mergedCliFlags: Partial<PsionicSettings> | undefined =
      activeCliContext?.cliFlags || this.cliSettingsFlags
        ? { ...activeCliContext?.cliFlags, ...this.cliSettingsFlags }
        : undefined
    const next = loadSettingsCascade({
      cwd: this.cwd, homeDir: this.homeDir, configDir: activeCliContext?.configDir, trustedWorkspace: this.workspaceTrusted,
      cliFlags: mergedCliFlags, extraSettings: activeCliContext?.extraSettings, settingSources: activeCliContext?.settingSources,
      bare: this.bareMode, managedSettingsPath: this.managedSettingsPath
    })
    this.applyReloadedSettingsCascade(next); return next
  }
  grantWorkspaceTrust(): { readonly trusted: boolean; readonly canonicalPath: string; readonly text: string } {
    const entry = trustWorkspaceStore(this.cwd, { homeDir: this.homeDir, source: "command" }); this.workspaceTrusted = true
    this.reloadSettingsCascade()
    return {
      trusted: true, canonicalPath: entry.path,
      text: `Workspace trusted: ${entry.path}\nRepo project settings and .mcp.json discovery are now enabled.`
    }
  }
  revokeWorkspaceTrust(): { readonly trusted: boolean; readonly canonicalPath: string; readonly text: string } {
    const canonicalPath = canonicalizeWorkspacePath(this.cwd)
    const removed = revokeWorkspaceTrustStore(this.cwd, { homeDir: this.homeDir }); this.workspaceTrusted = false
    this.reloadSettingsCascade()
    return {
      trusted: false,
      canonicalPath,
      text: removed
        ? `Revoked workspace trust for ${canonicalPath}. Repo project settings and .mcp.json are now disabled.`
        : `Workspace ${canonicalPath} marked untrusted (no persisted trust entry existed).`
    }
  }
  formatWorkspaceTrustStatus(): string { return formatSessionWorkspaceTrustStatus(this.cwd, this.workspaceTrusted, this.settingsCascade) }
  disposeSandboxWatchdog(): void {
    if (this.shellOutputWatchdog) {
      this.shellOutputWatchdog.dispose(); this.shellOutputWatchdog = undefined
    }
  }
  protected getOrCreateShellOutputWatchdog(): ShellOutputWatchdog {
    if (this.externalWatchdog) return this.externalWatchdog
    if (!this.shellOutputWatchdog) {
      this.shellOutputWatchdog = createSessionShellOutputWatchdog({
        maxOutputBytes: this.maxOutputBytes, watchdogPollIntervalMs: this.watchdogPollIntervalMs
      })
    }
    return this.shellOutputWatchdog
  }
  getGoalStore(): GoalStore { return this.goalStore }
  getRsiStore(): RsiLoopStore { return this.rsiStore }
  getDecisionSettings(): DecisionGateSettings { return this.decisionSettings }
  getContainerTacticProfile(): ContainerTacticProfile { return this.containerTacticProfile }
  setContainerTacticProfile(profile: ContainerTacticProfile): ContainerTacticProfile {
    this.containerTacticProfile = profile; return this.containerTacticProfile
  }
  setDecisionSettings(patch: Partial<DecisionGateSettings>): DecisionGateSettings {
    this.decisionSettings = applyDecisionGateSettingsPatch(this.decisionSettings, patch)
    if (patch.explicitBaseUrl !== undefined) this.lastDecisionEndpoint = undefined; return this.decisionSettings
  }
  getDecisionReceipts(): ReadonlyArray<DecisionAuditReceipt> { return this.decisionStore.getReceipts() }
  getPolicyManifest(): PolicyManifest { return this.decisionStore.getManifest() }
  setPolicyManifest(manifest: PolicyManifest): void { this.decisionStore.setManifest(manifest) }
  getComponentSpans(): ReadonlyArray<ComponentTraceSpan> { return this.decisionStore.getSpans() }
  getLastTurnBriefing(): TurnBriefingResult | undefined { return this.lastTurnBriefing }
  getLastTaskRoute(): TaskRouteDecision | undefined { return this.lastTaskRoute }
  resetVerificationRepairCount(): void { this.verificationRepairCount = 0 }
  evaluatePostTurnVerification(input: {
    readonly objective: string; readonly assistantReply: string; readonly allowCommands?: boolean | undefined;
    readonly benchmarkCmd?: string | undefined; readonly maxRepairPasses?: number | undefined;
  }): Effect.Effect<VerificationJudgeResult> {
    return runSessionPostTurnVerification(
      { cwd: this.cwd, cloudAuth: this.cloudAuth, decisionSettings: this.decisionSettings, decisionStore: this.decisionStore, getRepairCount: () => this.verificationRepairCount, incrementRepairCount: () => { this.verificationRepairCount += 1 } },
      input
    )
  }
  compactHistoryWithDecision(focus?: string, options: ManualCompactionOptions = {}): Effect.Effect<DecisionCompactionResult> { return compactHistoryWithDecisionFlow(this.getCompactionHostState(), focus, options) }
  isPersistentMode(): boolean { return this.persistentMode }
  enablePersistentMode(): EnablePersistentResult {
    if (this.persistentMode) return { enabled: true, changed: false }
    this.effortBeforePersistent = this.reasoningEffort
    this.persistentMode = true; this.persistentFollowUpTurns = 0; return { enabled: true, changed: true }
  }
  disablePersistentMode(): DisablePersistentResult {
    if (!this.persistentMode) return { enabled: false }
    this.persistentMode = false
    this.persistentFollowUpTurns = 0
    const restored = this.effortBeforePersistent; this.effortBeforePersistent = undefined
    if (restored !== undefined) this.reasoningEffort = restored; return { enabled: false, restoredEffort: restored }
  }
  evaluatePostTurnContinuation(delta: {
    readonly tokensDelta: number; readonly elapsedSeconds: number; readonly emptyResponse: boolean; readonly wasInterrupted: boolean;
  }): AutonomousContinuationStep {
    const res = evaluateAutonomousContinuation({
      delta, goalStore: this.goalStore, rsiStore: this.rsiStore, todoStore: this.todoStore, persistentMode: this.persistentMode,
      maxGoalContinuations: this.maxGoalContinuations, persistentFollowUpTurns: this.persistentFollowUpTurns
    })
    this.persistentFollowUpTurns = res.nextPersistentFollowUpTurns; return res.step
  }
  getSkills(): ReadonlyArray<DiscoveredSkillEntry> { return this.skills }
  getAllDiscoveredSkills(): ReadonlyArray<DiscoveredSkillEntry> { return this.allDiscoveredSkills }
  getInvokedSkills(): ReadonlyArray<InvokedSkillRecord> { return [...this.invokedSkills.values()] }
  getSkillInvocationEvents(): ReadonlyArray<SkillInvocationTelemetryEvent> { return [...this.skillInvocationEvents] }
  getLastSkillCatalogDelta(): CatalogDeltaResult | undefined { return this.lastSkillCatalogDelta }
  getLastSkillMcpOnboarding(): SkillMcpOnboardingResult | undefined { return this.lastSkillMcpOnboarding }
  getActivatedPathSkills(): ReadonlyArray<string> { return [...this.activatedPathSkills] }
  protected activateMatchingPathSkills(
    targetFilePath: string,
    toolCwd: string
  ): ReadonlyArray<{ readonly skill: DiscoveredSkillEntry; readonly block: string }> {
    return activateMatchingPathSkillsForSession({
      skills: this.skills, activatedPathSkills: this.activatedPathSkills, targetFilePath, toolCwd,
      recordInvokedSkill: (skill, body, source, matchedPath) => this.recordInvokedSkill(skill, body, source, matchedPath)
    })
  }
  runForkedSkill(
    skillName: string,
    args: string = "",
    options: {
      readonly signal?: AbortSignal | undefined; readonly fetchImpl?: typeof fetch | undefined;
      readonly onApprovalRequest?: StructuredToolApprovalHandler | undefined; readonly onProgress?: ((detail: string) => void) | undefined;
    } = {}
  ): Effect.Effect<{ readonly ok: boolean; readonly content: string; readonly preview: string; readonly mutated?: boolean | undefined }> {
    return runForkedSkillForSession({
      skillName, args, skills: this.skills, subagentTool: this.subagentTool, cwd: this.cwd, sessionId: this.getSessionId(),
      agentId: this.agentId, endpoint: this.endpoint, mode: this.mode, homeDir: this.homeDir, additionalDirs: this.additionalDirs,
      maxOutputBytes: this.maxOutputBytes, watchdog: this.getOrCreateShellOutputWatchdog(), fileStateCache: this.fileStateCache,
      scrubEnv: this.scrubEnvEnabled, envAllowlist: this.envAllowlist, trustedWorkspace: this.workspaceTrusted, hooks: this.hooks,
      rules: this.getPermissionRules(), recordInvokedSkill: (skill, body, source) => this.recordInvokedSkill(skill, body, source), options
    })
  }
  getCustomAgentProfiles(): ReadonlyArray<CustomAgentProfile> { return this.customAgentProfiles }
  reloadCustomAgentProfiles(): ReadonlyArray<CustomAgentProfile> {
    if (this.depth === 0) {
      this.customAgentProfiles = discoverCustomAgentProfiles(this.cwd, {
        homeDir: this.homeDir, trustedWorkspace: this.workspaceTrusted, cliProfiles: this.cliAgentProfiles, cliAgentDirs: this.cliAgentDirs,
        managedAgentDirs: this.managedAgentDirs, managedSettingsPath: this.managedSettingsPath
      })
      this.rebuildTools()
    }
    return this.getCustomAgentProfiles()
  }
  getOutputStyles(): ReadonlyArray<OutputStyleDefinition> { return this.outputStyles }
  getActiveOutputStyle(): string { return this.activeOutputStyleName }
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
    const prev = this.activeOutputStyleName; this.activeOutputStyleName = match.name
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
        allowManagedMcpServersOnly: true, managedMcpServerNames: [...extractManagedMcpServerNames(this.enterprisePolicy)]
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
    this.permissionMode = nextMode; this.pluginRuntime.getPolicyEngine().setMode(nextMode)
    if (nextMode !== "ask" && nextMode !== "manual") this.sessionAllowRules.length = 0
    if (prevMode !== nextMode) this.hooks.scheduleConfigChange("permissionMode", prevMode, nextMode, "session")
  }
  addPermissionRule(rule: PermissionRule): void {
    if (this.enterprisePolicy?.allowManagedPermissionRulesOnly && rule.source !== "policy") return
    if (rule.source === "session") this.sessionAllowRules.push(rule)
    else this.configuredPermissionRules.push(rule)
    this.pluginRuntime.syncPolicyEngine(); this.rebuildTools()
  }
  removePermissionRule(rule: Pick<PermissionRule, "toolName" | "behavior"> & { readonly pattern?: string | undefined }): boolean {
    const res = removeSessionPermissionRule(this.configuredPermissionRules, this.sessionAllowRules, rule)
    this.configuredPermissionRules = res.nextConfigured; this.pluginRuntime.syncPolicyEngine(); this.rebuildTools(); return res.removed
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
    const prev = this.reasoningEffort; this.reasoningEffort = effort
    if (prev !== effort) this.hooks.scheduleConfigChange("reasoningEffort", prev, effort, "session")
  }
  prewarmPrefix(fetchImpl?: typeof fetch): void {
    if (
      !isLocalPsionicQwen4Endpoint(this.endpoint) &&
      !isLocalPsionicGlimmerEndpoint(this.endpoint)
    ) { return }
    void prewarmPsionicQwen4Prefix(
      this.endpoint, this.getFrozenSystemPrompt() ?? this.getSystemPrompt(), this.resolveEffectiveTurnWireTools(this.getVisibleTools()),
      fetchImpl, undefined, { reasoningEffort: this.reasoningEffort }
    )
  }
  getCloudAuth(): OpenAgentsStoredAuth | undefined { return this.cloudAuth }
  getCatalog(): ReadonlyArray<AvailableModelOption> { return ensureCloudPrimaryModelsInCatalog(this.catalog, this.cloudAuth) }
  updateSelection(input: {
    readonly endpoint: ChatEndpoint; readonly catalog: ReadonlyArray<AvailableModelOption>; readonly mode: ExecutionMode;
    readonly cloudAuth?: OpenAgentsStoredAuth | undefined;
  }): void {
    const modelChanged =
      this.endpoint.model !== input.endpoint.model ||
      this.endpoint.baseUrl !== input.endpoint.baseUrl
    this.endpoint = input.endpoint; this.catalog = input.catalog; this.mode = input.mode; this.cloudAuth = input.cloudAuth
    this.learnedContextWindowTokens = undefined; if (modelChanged) { this.applyModelSwitchRecalibration(input.endpoint) }
  }
  getEnterprisePolicy(): EnterpriseManagedPolicy | undefined { return this.enterprisePolicy }
  evaluateEnterprisePolicy(currentVersion: string = PSIONIC_CODE_VERSION): EnterprisePolicyEvaluation {
    return evaluateEnterprisePolicyConstraints(
      this.enterprisePolicy, { currentVersion, model: this.endpoint.model, provider: this.endpoint.provider }
    )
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
        check.code ?? "model_denied", check.reason ?? `Model '${endpoint.model}' is blocked by enterprise managed policy.`
      )
    }
    const prev = this.endpoint.model; const baseUrlChanged = this.endpoint.baseUrl !== endpoint.baseUrl
    this.endpoint = endpoint ?? { provider: "psionic-pq4a", protocol: "openai", baseUrl: "http://127.0.0.1:8093/v1", model: "local/pq4a" }
    if (
      this.subagentModel !== undefined && isLocalSubagentEndpoint(endpoint) && resolveKnownCloudModel(this.subagentModel) === undefined
    ) {
      const matchedSub = matchCatalogModel(this.catalog, this.subagentModel)
      if (!isSameLocalSubagentModel(this.subagentModel, endpoint, matchedSub)) { this.subagentModel = undefined }
    }
    if (cloudCapabilities.cloudEnabled && endpoint.provider === "openagents" && this.mode === "local") { this.mode = "auto" }
    this.learnedContextWindowTokens = undefined
    if (prev !== endpoint.model || baseUrlChanged) { this.applyModelSwitchRecalibration(endpoint) }
    if (prev !== endpoint.model) this.hooks.scheduleConfigChange("model", prev, endpoint.model, "session")
  }
  protected applyModelSwitchRecalibration(nextEndpoint: ChatEndpoint): void {
    const res = recalibrateSessionHistoryForEndpointSwitch(this.getCompactionHostState(), nextEndpoint)
    this.lastModelSwitchRecalibration = res; if (res.recalibrated && res.notice) { this.pendingModelSwitchRecalibrationNotice = res.notice }
  }
  getLastModelSwitchRecalibration(): ModelSwitchRecalibrationResult | undefined { return this.lastModelSwitchRecalibration }
  consumeModelSwitchRecalibrationNotice(): string | undefined {
    const notice = this.pendingModelSwitchRecalibrationNotice; this.pendingModelSwitchRecalibrationNotice = undefined; return notice
  }
  getContextNotesStore(): ContextNotesStore { return this.contextNotesStore }
  setContextNotes(text: string): ContextNotesEntry { return this.contextNotesStore.setNotes(text) }
  getContextNotes(): string { return this.contextNotesStore.renderText() }
  getActiveWorktreePath(): string | undefined { return this.worktreeManager.getActiveWorktree()?.worktreePath ?? this.worktreeRoot }
  cyclePrimaryModel(): CyclePrimaryModelResult {
    const result = selectNextPrimaryModel({
      currentEndpoint: this.endpoint, catalog: this.catalog, cloudAuth: this.cloudAuth,
      checkModelAllowed: (m, p) => this.checkModelAllowedByPolicy(m, p)
    })
    if (result.changed) { this.setEndpoint(result.next.endpoint) } return result
  }
  setModel(model: string): void {
    const trimmed = model.trim(); if (trimmed.length === 0) return; const matched = matchCatalogModel(this.catalog, trimmed)
    if (matched) {
      this.setEndpoint(optionToEndpoint(matched)); return
    }
    const localCanonical = resolveCanonicalLocalPsionicEndpoint(trimmed)
    if (localCanonical) {
      this.setEndpoint(localCanonical); return
    }
    this.setEndpoint({ ...this.endpoint, model: trimmed })
  }
  getHistory(): ReadonlyArray<ChatMessage> { return this.history }
  getExportHistory(): ReadonlyArray<ChatMessage> {
    if (this.activeTurnMessages && this.activeTurnMessages.length > 0) { return this.activeTurnMessages.filter((m) => m.role !== "system") }
    if (this.lastIncompleteTurnMessages && this.lastIncompleteTurnMessages.length > 0) { return [...this.lastIncompleteTurnMessages] }
    return [...this.history]
  }
  hasActiveTurn(): boolean { return this.activeTurnMessages !== undefined }
  hasForegroundTask(): boolean { return this.taskRuntime.hasForegroundTask() }
  getStartedAt(): string { return this.sessionStartedAt }
  getExportStats(): ChatSessionStats {
    const delta = this.activeTurnUsageReader?.() ?? this.lastIncompleteTurnUsage
    return delta
      ? {
        turns: this.turns, totalInputTokens: this.totalInputTokens + delta.inputTokens,
        totalOutputTokens: this.totalOutputTokens + delta.outputTokens
      }
      : this.getStats()
  }
  getCachedInputTokens(): number {
    const delta = this.activeTurnUsageReader?.() ?? this.lastIncompleteTurnUsage
    return this.totalCachedInputTokens + (delta?.cachedInputTokens ?? 0)
  }
  protected rebuildNestedInstructionTracker(survivingHistory: ReadonlyArray<ChatMessage>): void {
    const skipInstructions = this.settingsCascade.bareIsolation.skipInstructions
    this.nestedInstructionTracker = rebuildSessionNestedInstructionTracker({
      cwd: this.cwd, skipInstructions,
      shouldLoadInitialWorkspaceInstructions: this.depth === 0 && this.explicitSystemPrompt === undefined && !skipInstructions,
      workspaceInstructions: this.workspaceInstructions, prevTracker: this.nestedInstructionTracker, survivingHistory
    })
  }
  protected syncMicroCompactStateWithHistory(): void {
    const survivingToolIds = new Set<string>()
    for (const msg of this.history) {
      if (msg.role === "tool" && msg.toolCallId) { survivingToolIds.add(msg.toolCallId) }
    }
    const existingRecords = this.microCompactState.records(); if (existingRecords.length === 0) return
    const lastCompleted = this.microCompactState.lastTurnCompletedAtMs; this.microCompactState.clear()
    for (const rec of existingRecords) {
      if (survivingToolIds.has(rec.toolCallId)) { this.microCompactState.recordStub(rec) }
    }
    if (lastCompleted !== undefined) { this.microCompactState.markTurnCompleted(lastCompleted) }
    if (this.microCompactEnabled && this.history.length > 0 && this.microCompactState.size > 0) {
      const synced = this.microCompactState.apply(this.history, { mode: "sticky_only" })
      if (synced.changed) { this.history = [...synced.messages] }
    }
  }
  clear(): void {
    this.history = []; this.sessionStartedAt = new Date().toISOString(); this.activeTurnMessages = undefined
    this.activeTurnUsageReader = undefined; this.lastObservedContextTokens = undefined; this.lastObservedContextChars = 0
    this.lastIncompleteTurnMessages = undefined; this.lastIncompleteTurnUsage = undefined; this.lastAbortedTurnCommit = undefined
    this.lastMicroCompactResult = undefined; this.lastTurnAttachments = undefined; this.todoUpdatedSinceLastTurn = false
    this.suppressTodoTranscriptSync = true
    try { this.todoStore.clear() } finally { this.suppressTodoTranscriptSync = false }
    this.microCompactState.reset(); this.contextNotesStore.resetAll(); this.pendingModelSwitchRecalibrationNotice = undefined
    this.lastModelSwitchRecalibration = undefined; this.rebuildNestedInstructionTracker([]); this.turnAttachmentTracker.reset()
    this.cachedFileContents.clear(); this.toolCallResultMeta.clear(); this.invokedSkills.clear(); this.activatedPathSkills.clear()
    this.trustedSkillsByDir.clear(); this.skillInvocationEvents.length = 0; this.pendingSlashSkills.clear()
    this.lastSkillCatalogDelta = undefined; this.lastSkillMcpOnboarding = undefined; this.skillCatalogTracker.resetOnCompaction()
    this.workspaceContext.clearSession(this.workspaceSessionId); void this.workspaceCorpus.clearAndRemove()
    this.speculativeCompaction.clearSession(this.workspaceSessionId); this.contentReplacementState.clear(); this.fileStateCache.clear()
    this.turnSnapshots.clear(); this.lspBridge.clearDiagnosticCache(); this.turn0SentSystemPrompt = undefined
    this.turn0SentPluginEpoch = undefined; this.turn0SentInlineTools = undefined; this.turn0SentToolsEpoch = undefined
    this.contextDeltaTracker.reset()
    this.epochPinnedSurfaceCache.current = undefined; this.refreshMemoryPromptSection()
  }
  setAskUserQuestionHandler(handler: AskUserQuestionHandler | undefined): void {
    this.askUserQuestionHandler = handler; this.rebuildTools()
  }
  getWorktreeManager(): MainSessionWorktreeManager { return this.worktreeManager }
  getMicroCompactState(): MicroCompactState { return this.microCompactState }
  getLastMicroCompactResult(): MicroCompactResult | undefined { return this.lastMicroCompactResult }
  getTurnAttachmentTracker(): TurnAttachmentTracker { return this.turnAttachmentTracker }
  getLastTurnAttachments(): TurnStartAttachmentResult | undefined { return this.lastTurnAttachments }
  getLastAbortedTurnCommit(): AbortedTurnCommitResult | undefined { return this.lastAbortedTurnCommit }
  commitLastAbortedTurn(): AbortedTurnCommitResult | undefined {
    const pending = this.lastAbortedTurnCommit; if (!pending || pending.committedMessages.length === 0) return undefined
    if (this.lastIncompleteTurnMessages !== undefined) {
      this.history.push(...pending.committedMessages); this.turns += 1
      if (this.lastIncompleteTurnUsage) {
        this.totalInputTokens += this.lastIncompleteTurnUsage.inputTokens
        this.totalOutputTokens += this.lastIncompleteTurnUsage.outputTokens
      }
      this.lastIncompleteTurnMessages = undefined; this.lastIncompleteTurnUsage = undefined
    }
    return pending
  }
  getToolCallResultMeta(toolCallId: string): RichToolCallResultMetadata | undefined { return this.toolCallResultMeta.get(toolCallId) }
  protected recordToolCallResultMeta(toolCallId: string, meta: RichToolCallResultMetadata): void {
    if (this.toolCallResultMeta.size >= 256) {
      const oldest = this.toolCallResultMeta.keys().next().value; if (oldest !== undefined) this.toolCallResultMeta.delete(oldest)
    }
    this.toolCallResultMeta.set(toolCallId, meta)
  }
  protected recordCachedFileContent(filePath: string, content: string): void {
    if (content.length === 0 || content.length > 256 * 1024) return
    if (this.cachedFileContents.size >= 16 && !this.cachedFileContents.has(filePath)) {
      const oldest = this.cachedFileContents.keys().next().value; if (oldest !== undefined) this.cachedFileContents.delete(oldest)
    }
    this.cachedFileContents.delete(filePath); this.cachedFileContents.set(filePath, content)
  }
  getSessionName(): string | undefined { return this.sessionTitle }
  setSessionName(name: string | undefined): string | undefined {
    const cleaned = name?.trim(); this.sessionTitle = cleaned && cleaned.length > 0 ? cleaned.slice(0, 120) : undefined
    this.sessionTitlePersisted = true; this.transcript?.recordSessionRename?.(this.sessionTitle); return this.sessionTitle
  }
  getAdditionalDirs(): ReadonlyArray<string> { return [...this.additionalDirs] }
  addDirectory(dirPath: string): {
    readonly ok: boolean; readonly path?: string | undefined; readonly alreadyAdded?: boolean | undefined;
    readonly error?: string | undefined;
  } { return addSessionDirectory(this.cwd, this.additionalDirs, dirPath) }
  removeDirectory(dirPath: string): boolean { return removeSessionDirectory(this.cwd, this.additionalDirs, dirPath) }
  getLastAssistantResponse(): string | undefined {
    for (let i = this.history.length - 1; i >= 0; i -= 1) {
      const msg = this.history[i]; if (msg && msg.role === "assistant" && msg.content.trim().length > 0) return msg.content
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
      visibleTools: this.getVisibleTools(), dynamicTools: this.dynamicTools, workspaceInstructions: this.workspaceInstructions,
      memoryPromptSectionSnapshot: this.memoryPromptSectionSnapshot, skills: this.skills, invokedSkills: this.invokedSkills,
      contextWindowTokens: this.getEffectiveContextWindowTokens(), endpoint: this.endpoint, systemPrompt: this.getSystemPrompt(),
      history: this.history
    })
  }
  formatContextBreakdown(): string { return formatContextBreakdownText(this.getContextBreakdown()) }
  getLastDoctorReport(): DoctorReport | undefined { return this.lastDoctorReport }
  async runDoctorDiagnostics(options: RunDoctorChecksOptions = {}): Promise<{ readonly report: DoctorReport; readonly formatted: string }> {
    const report = await runDoctorChecks({
      cwd: this.cwd, homeDir: this.homeDir, trustWorkspace: this.workspaceTrusted, mcpServers: this.mcpManager?.listServers(), ...options
    })
    this.lastDoctorReport = report; return { report, formatted: formatDoctorReport(report) }
  }
  getBackgroundRetryOptions(): ProviderRetryOptions { return BACKGROUND_SIDE_INFERENCE_RETRY_OPTIONS }
  getRetryOptionsForEndpoint(endpoint: ChatEndpoint = this.endpoint): ProviderRetryOptions {
    return computeSessionRetryOptions({
      endpoint, mode: this.mode, catalog: this.catalog, fallbackModel: this.fallbackModel, fallbackEndpoints: this.fallbackEndpoints,
      retryOptionsOverride: this.retryOptionsOverride, onRetryCallback: this.onRetryCallback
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
      toolChoice: "none", reasoningEffort: "low", retry: BACKGROUND_SIDE_INFERENCE_RETRY_OPTIONS, signal: options.signal,
      fetchImpl: options.fetchImpl
    })
  }
  registerModalHandler(modalId: CommandModalId | string, handler: CommandModalDispatcher): () => void {
    const key = modalId.trim().toLowerCase(); this.commandRegistry.registerModalHandler(key, handler)
    return () => {
      if (this.commandRegistry.getModalHandlersSnapshot().get(key) === handler) { this.commandRegistry.unregisterModalHandler(key) }
    }
  }
  protected collectMcpServerAttachments(): ReadonlyArray<AttachmentMcpServerState> {
    if (!this.mcpManager) return []
    return this.mcpManager.listServers().map((s) => ({
      name: s.spec.name, status: s.status, toolNames: s.tools.map((t) => t.name),
      ...(s.instructions !== undefined ? { instructions: s.instructions } : {}), ...(s.error !== undefined ? { error: s.error } : {})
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
        this.lastObservedContextTokens = undefined; this.lastObservedContextChars = 0
        this.workspaceContext.clearSession(this.workspaceSessionId); void this.workspaceCorpus.clearAndRemove()
      },
      clearDiagnosticCache: () => this.lspBridge.clearDiagnosticCache()
    })
    if (res.ok && res.rewoundTurns > 0 && (mode === "both" || mode === "conversation-only")) {
      this.syncMicroCompactStateWithHistory(); this.rebuildNestedInstructionTracker(this.history)
      syncSkillCatalogTrackerWithHistory(this.skillCatalogTracker, this.skills, this.history, {
        homeDir: this.homeDir, turnIndex: this.turns
      })
      this.resyncContextDeltaTrackerWithHistory()
    }
    return res
  }
  getContentReplacementState(): ContentReplacementState { return this.contentReplacementState }
  getEstimatedContextTokens(): number {
    return estimateSessionContextTokens({
      systemPrompt: this.getFrozenSystemPrompt() ?? this.getSystemPrompt(), history: this.history,
      activeTurnMessages: this.activeTurnMessages, totalToolCount: this.getVisibleTools().length + this.dynamicTools.length,
      lastObservedContextTokens: this.lastObservedContextTokens, lastObservedContextChars: this.lastObservedContextChars
    })
  }
  restoreLoadedSession(
    loaded: LoadedSession,
    nextTranscript?: SessionTranscriptWriter,
    options?: { readonly refreshSystemPrompt?: boolean | undefined }
  ): void {
    const restored = prepareLoadedSessionRestore(loaded); this.history = restored.history; this.sessionStartedAt = restored.sessionStartedAt
    this.sessionTitle = restored.sessionTitle; this.sessionTitlePersisted = restored.sessionTitlePersisted
    this.lastIncompleteTurnMessages = undefined; this.lastIncompleteTurnUsage = undefined; this.lastObservedContextTokens = undefined
    this.lastObservedContextChars = 0; this.speculativeCompaction.clearSession(this.workspaceSessionId); this.microCompactState.reset()
    this.contextNotesStore.restore(loaded.contextNotes); this.suppressTodoTranscriptSync = true
    try {
      const restoredTodos = (loaded.todos ?? []).map((item) => ({
        id: makeTaskId(item.id), content: item.content, status: item.status,
        ...(item.priority !== undefined ? { priority: item.priority } : {})
      }))
      this.todoStore.replaceAll(restoredTodos)
    } finally { this.suppressTodoTranscriptSync = false }
    this.rebuildNestedInstructionTracker(this.history); this.turns = restored.turns
    syncSkillCatalogTrackerWithHistory(this.skillCatalogTracker, this.skills, this.history, { homeDir: this.homeDir, turnIndex: this.turns })
    this.totalInputTokens = restored.totalInputTokens; this.totalOutputTokens = restored.totalOutputTokens; this.fileStateCache.clear()
    if (nextTranscript) {
      this.transcript = nextTranscript; this.hooks.syncSessionIdRegistration()
      this.contextNotesStore.setPersistCallback((entry) => { this.transcript?.recordContextNotes?.(entry) })
      this.turnSnapshots.rebindSession(nextTranscript.sessionId); this.goalStore.rebindSession(nextTranscript.sessionId, true)
      if (this.goalStore.getGoal()?.status === "active") this.persistentMode = true
    } else { this.turnSnapshots.clear() }
    const shouldRefreshPrefix =
      options?.refreshSystemPrompt !== undefined
        ? options.refreshSystemPrompt
        : this.refreshSystemPromptOnRestore
    if (!shouldRefreshPrefix && loaded.sentSystemPrompt !== undefined) {
      this.turn0SentSystemPrompt = loaded.sentSystemPrompt; this.turn0SentPluginEpoch = this.pluginEpoch
      const currentSnap = this.captureContextDeltaSnapshot()
      this.contextDeltaTracker.seedBaseline(
        reconstructContextDeltaBaselineFromTranscript(loaded.sentSystemPrompt, this.history, currentSnap)
      )
    } else {
      this.turn0SentSystemPrompt = undefined; this.turn0SentPluginEpoch = undefined; this.contextDeltaTracker.reset()
    }
    const parsedTools = !shouldRefreshPrefix
      ? parsePersistedInlineToolsJson(loaded.sentInlineToolsJson)
      : undefined
    if (parsedTools !== undefined) {
      this.turn0SentInlineTools = parsedTools; this.turn0SentToolsEpoch = this.sessionEpoch
    } else {
      this.turn0SentInlineTools = undefined; this.turn0SentToolsEpoch = undefined
    }
  }
  forkToTranscript(nextTranscript: SessionTranscriptWriter | undefined): void {
    this.transcript = nextTranscript; this.hooks.syncSessionIdRegistration()
    this.contextNotesStore.setPersistCallback(
      nextTranscript
        ? (entry) => { this.transcript?.recordContextNotes?.(entry) }
        : undefined
    )
    if (!nextTranscript) return; this.goalStore.rebindSession(nextTranscript.sessionId, false)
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
    const notesEntry = this.contextNotesStore.toEntry(); const currentTodos = this.todoStore.list()
    forkSessionHistoryToTranscript(
      this.history, nextTranscript, notesEntry.text.trim().length > 0 ? notesEntry : undefined,
      currentTodos.length > 0 ? currentTodos : undefined
    )
  }
  applyCompaction(result: CompactionResult, options: { readonly trigger?: CompactionTrigger | undefined } = {}): void { applyManualCompaction(this.getCompactionHostState(), result, options) }
  searchTranscript(query: string): string { return searchSessionTranscriptHistory(this.getExportHistory(), query) }
  formatSavedSessionsList(homeDir?: string): string { return formatSessionSavedList(this.cwd, this.transcript?.sessionId, homeDir) }
  protected createCommandAdapter(): CommandSessionAdapter {
    return buildSessionCommandAdapter(
      this,
      { getAvailableCloudSubagentModels: () => this.getAvailableCloudSubagentModels(), setToolSurfaceModeRaw: (mode) => { this.toolSurfaceMode = mode }, getVisibleTools: () => this.getVisibleTools(), getTranscript: () => this.transcript, formatHooksStatus: () => this.hookRunner.formatStatus(), getDecisionStore: () => this.decisionStore, getLastDecisionEndpoint: () => this.lastDecisionEndpoint, getCustomCommands: () => this.customCommands, formatModelList: () => formatSessionModelList(this.endpoint, this.mode, this.catalog), getWorkspaceSessionId: () => this.workspaceSessionId, getHomeDir: () => this.homeDir, isHeadless: () => this.headlessMode }
    )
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
    if (!this.remoteSessionBridge) { this.remoteSessionBridge = cloudCapabilities.createRemoteSessionBridge({ session: this, ...options }) }
    return this.remoteSessionBridge ? this.remoteSessionBridge.start() : makeInactiveRemoteControlStatus(this.getSessionId())
  }
  stopRemoteControl(): RemoteControlStatus {
    if (!cloudCapabilities.remoteEnabled) return makeInactiveRemoteControlStatus(this.getSessionId())
    if (!this.remoteSessionBridge) { this.remoteSessionBridge = cloudCapabilities.createRemoteSessionBridge({ session: this }) }
    return this.remoteSessionBridge ? this.remoteSessionBridge.stop() : makeInactiveRemoteControlStatus(this.getSessionId())
  }
  getPluginRuntime(): PluginSessionRuntime { return this.pluginRuntime }
  getCredentialVault(): SessionCredentialVaultManager { return this.credentialVault }
  registerSessionSecret(
    name: string,
    secretValue: string,
    policy?: { readonly allowedHosts?: ReadonlyArray<string>; readonly allowedCommands?: ReadonlyArray<string> }
  ): string { return this.credentialVault.registerSecret(name, secretValue, policy) }
  mintInputPlaceholders(text: string): string { return this.credentialVault.mintInputPlaceholders(text).text }
  getAdmittedPlugins(): ReadonlyArray<ResolvedPluginSnapshot> { return this.pluginRuntime.getAdmittedSnapshots() }
  isInHistorySelectToolsEnabled(): boolean {
    const pluginState = this.getActivePluginSnapshot()
    return pluginState.hasExternalAdmittedPlugin && pluginState.isBatchRouterEnabled
  }
  beginTurnProvenance(): void { this.pluginRuntime.beginTurnProvenance() }
  recordCapabilityProvenance(item: CapabilityProvenanceItem): void { this.pluginRuntime.recordCapabilityProvenance(item) }
  finalizeTurnProvenance(): ReadonlyArray<CapabilityProvenanceItem> { return this.pluginRuntime.finalizeTurnProvenance() }
  getLastTurnCapabilityProvenance(): ReadonlyArray<CapabilityProvenanceItem> { return this.pluginRuntime.getLastTurnProvenance() }
  executePluginsCommand(args: string) { return this.pluginRuntime.executePluginsSlashCommand(args) }
  executeSyncStudioCommand(args: string) { return this.pluginRuntime.executeSyncStudioSlashCommand(args) }
  runPluginStudioWorkflow(rawInput: string): Promise<StudioWorkflowCommandOutcome> {
    return this.pluginRuntime.runStudioDraftAsync(rawInput)
  }
  handleInput(raw: string): SlashActionResult { return this.commandRegistry.dispatch(raw, this.createCommandAdapter()) }
  streamTurn(userPrompt: string, options: StreamTurnOptions = {}): Stream.Stream<ChatTurnEvent, ChatProviderError> {
    if (this.depth === 0 && isPluginStudioWorkflowTrigger(userPrompt)) {
      const turnId = `${this.getSessionId()}:turn_${this.turns + 1}` as TurnId; this.activeTurnId = turnId
      return Stream.unwrap(
        Effect.promise(() => this.pluginRuntime.runStudioDraftAsync(userPrompt)).pipe(
          Effect.map((outcome) => {
            this.turns += 1; this.pluginRuntime.beginTurnProvenance(); this.pluginRuntime.finalizeTurnProvenance()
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
            message: policyEval.violations[0]?.message ?? "Turn blocked by enterprise managed policy.", provider: this.endpoint.provider
          })
        )
      }
    }
    if (this.depth === 0 && !this.settingsCascade.bareIsolation.enabled) {
      const requiredPreflight = evaluateRequiredSkillsGate(this.settingsCascade, this.allDiscoveredSkills)
      if (!requiredPreflight.ok) {
        return Stream.fail(
          new ChatProviderError({ message: requiredPreflight.message, provider: this.endpoint.provider, code: "required_skills_missing" })
        )
      }
    }
    if (
      isLocalPsionicQwen4Endpoint(this.endpoint) ||
      isLocalPsionicGlimmerEndpoint(this.endpoint)
    ) { abortInFlightPsionicPrewarm(this.endpoint.baseUrl) }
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
          this.sessionBashCwd = nextCwd; this.hooks.scheduleCwdChanged(previousCwd, nextCwd, "bash")
        }
      })
      const cliBroker = this.pluginRuntime.getCliShimBroker()
      const enrichedSandbox = this.credentialVault.enrichSandboxOptions(
        cliBroker
          ? { ...baseToolContext.sandbox, pluginShimDir: cliBroker.shimDir, pluginShimUnixSocket: cliBroker.boundUnixSocketPath }
          : baseToolContext.sandbox
      )
      const toolContext =
        enrichedSandbox !== baseToolContext.sandbox
          ? { ...baseToolContext, sandbox: enrichedSandbox }
          : baseToolContext
      this.activeTurnApprovalHandler = options.onApprovalRequest
      return Stream.provideContext(
        runMultiStepTurn(this.createTurnLoopHost(), {
          userPrompt: effectiveUserPrompt, baseWireTools: wireTools, dynamicToolCandidates, deferredCandidatePool, toolMap, toolContext,
          options
        }),
        this.engineContext
      ).pipe(
        Stream.ensuring(
          Effect.sync(() => { this.activeTurnApprovalHandler = undefined })
        )
      )
    }
    const needsAsyncRuntimeInit =
      (this.pluginRuntime.hasModOrCliShimEntries() && !this.pluginSubsystemsReady) ||
      (this.credentialVault.hasPendingProxyWork() &&
        this.credentialVault.getLastHopProxy() === undefined)
    if (!needsAsyncRuntimeInit) { return buildReadyTurnStream() }
    return Stream.unwrap(
      Effect.tryPromise({
        try: () => this.ensurePluginRuntimeSubsystems(),
        catch: (err) =>
          new ChatProviderError({ message: err instanceof Error ? err.message : String(err), provider: this.endpoint.provider })
      }).pipe(Effect.map(() => buildReadyTurnStream()))
    )
  }
}
export function parsePersistedInlineToolsJson(
  raw: string | undefined
): ReadonlyArray<ReturnType<typeof toWireToolDefinitions>[number]> | undefined {
  if (!raw || raw.trim().length === 0) return undefined
  try {
    const parsed: unknown = JSON.parse(raw); if (!Array.isArray(parsed)) return undefined
    const out: Array<ReturnType<typeof toWireToolDefinitions>[number]> = []
    for (const item of parsed) {
      if (typeof item !== "object" || item === null || Array.isArray(item)) return undefined; const rec = item as Record<string, unknown>
      if (typeof rec["name"] !== "string" || typeof rec["description"] !== "string") { return undefined } const params = rec["parameters"]
      if (typeof params !== "object" || params === null || Array.isArray(params)) { return undefined }
      out.push(item as ReturnType<typeof toWireToolDefinitions>[number])
    }
    return out
  } catch { return undefined }
}
