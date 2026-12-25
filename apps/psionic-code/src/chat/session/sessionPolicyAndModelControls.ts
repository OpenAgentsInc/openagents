/**
 * Intermediate `ChatSessionControlsBase` layer (`ChatSessionBase -> ChatSessionControlsBase -> ChatSession`)
 * owning policy/trust/settings, output-style/MCP, model/prefix/effort, context-breakdown/doctor,
 * skill/memory/task, and plugin-provenance controls (`TC-03` / `#14956`).
 */
import type { PsionicEngineServices, QueuedSessionPrompt, SessionBusEnvelope, SessionEventBusShape, SessionInterruptReason, SessionRunnerShape } from "@openagentsinc/agent/psionic-engine/index.ts"
import type { SessionContainerBinding } from "@openagentsinc/agent/sandbox/containerToolRouter.ts"
import type { ShellOutputWatchdog } from "@openagentsinc/agent/sandbox/shellOutputWatchdog.ts"
import * as Context from "effect/Context"
import type * as Effect from "effect/Effect"
import type * as Scope from "effect/Scope"
import type * as Stream from "effect/Stream"
import { cloudCapabilities } from "#capabilities/cloud"
import { tbenchCapabilities } from "#capabilities/tbench"
import { discoverCustomAgentProfiles, type CustomAgentProfile } from "../../agents/customProfiles.ts"
import type { ImplicitTeamManager } from "../../agents/team.ts"
import type { OpenAgentsStoredAuth } from "../../auth/openagentsAuth.ts"
import type { CloudOtelExporterLike } from "../../capabilities/cloud.types.ts"
import type { SessionDelegationHost } from "../../capabilities/delegates.types.ts"
import type { SessionTraceSellerHost } from "../../capabilities/traceSeller.types.ts"
import type { CommandModalId } from "../../contracts/command.ts"
import type { AgentId, SessionId, TurnId } from "../../contracts/ids.ts"
import { assembleToolPool } from "../../contracts/tool.ts"
import type { HookDefinition, HookDispatchResult, HookReloadResult, HookRunner } from "../../hooks/index.ts"
import type { McpManager } from "../../mcp/client.ts"
import { planLocalLlmMemoryConsolidation, type LegacyMemoryEntry, type MemoryConsolidator, type PlanLocalLlmConsolidationOutcome } from "../../memory/index.ts"
import { formatDoctorReport, runDoctorChecks, type DoctorReport, type RunDoctorChecksOptions } from "../../modes/doctorCli.ts"
import { findOutputStyle, type OutputStyleDefinition } from "../../outputStyles/loader.ts"
import { extractPluginMcpRegistrations } from "../../plugins/mcpLoader.ts"
import { EnterprisePolicyError, checkModelAllowed, evaluateEnterprisePolicyConstraints, extractManagedMcpServerNames, type EnterpriseManagedPolicy, type EnterprisePolicyEvaluation, type ModelGovernanceCheckResult } from "../../policy/managedPolicy.ts"
import type { CronScheduler } from "../../runtime/scheduler.ts"
import { getActiveCliSettingsContext, loadSettingsCascade, type BareIsolationPolicy, type PsionicSettings, type SettingsCascadeResult, type SettingsWarning } from "../../runtime/settingsCascade.ts"
import type { SleepWakeupBus } from "../../runtime/sleepWakeupBus.ts"
import type { PromotedForegroundTaskResult, TaskRuntime } from "../../runtime/taskRuntime.ts"
import { canonicalizeWorkspacePath, revokeWorkspaceTrust as revokeWorkspaceTrustStore, trustWorkspace as trustWorkspaceStore } from "../../runtime/trust.ts"
import { buildDynamicSlashDescriptors, type DiscoveredSkillEntry, type InvokedSkillRecord } from "../../skills/discovery.ts"
import type { ContainerTacticProfile } from "../../systemone/containerTactics.ts"
import type { ComponentTraceSpan, PolicyManifest } from "../../systemone/manifest.ts"
import type { TaskRouteDecision } from "../../systemone/router.ts"
import type { DiscoveredGotchaFile, ToolSurfaceMode } from "../../systemone/toolSurface.ts"
import type { TurnBriefingResult } from "../../systemone/turnBriefing.ts"
import type { VerificationJudgeResult } from "../../systemone/verification.ts"
import type { PromptCacheTracker } from "../../telemetry/cacheForensics.ts"
import type { CostLedger } from "../../telemetry/costLedger.ts"
import type { AskUserQuestionHandler } from "../../tools/askUserQuestionTool.ts"
import type { SessionAccentColor } from "../../tools/configTool.ts"
import type { TodoStore } from "../../tools/extraTools.ts"
import type { SessionLspBridge } from "../../tools/lspTools.ts"
import type { SyntheticOutputWorkspaceTool, TaskDagStore } from "../../tools/taskDagTools.ts"
import {
  toWireToolDefinitions,
  type FileStateCache,
  type WorkspaceTool
} from "../../tools/workspaceTools.ts"
import type { MainSessionWorktreeManager } from "../../tools/worktreeTools.ts"
import { PSIONIC_CODE_VERSION } from "../../version.ts"
import type {
  AttachmentMcpServerState,
  TurnAttachmentTracker,
  TurnStartAttachmentResult
} from "../attachments.ts"
import type { CommandModalDispatcher, CommandRegistry } from "../commandRegistry.ts"
import {
  buildSessionCompactionHost,
  compactHistoryWithDecision as compactHistoryWithDecisionFlow,
  estimateSessionContextTokens,
  formatBashEscapeMessage,
  psionicCodeCompactionBindings,
  recalibrateSessionHistoryForEndpointSwitch,
  resolveModelContextWindowTokens,
  type DecisionCompactionResult,
  type ManualCompactionOptions,
  type MicroCompactResult,
  type MicroCompactState,
  type ModelSwitchRecalibrationResult
} from "../compaction.ts"
import { formatContextBreakdownText, type ContextBreakdownReport } from "../contextBreakdown.ts"
import type { ContextNotesEntry, ContextNotesStore } from "../contextNotes.ts"
import {
  applyDecisionGateSettingsPatch,
  type DecisionAuditReceipt,
  type DecisionGateSettings
} from "../decisionGate.ts"
import type { GoalStore } from "../goalMode.ts"
import type { DiscoveredInstructionFile, NestedInstructionTracker } from "../instructions.ts"
import type { PsionicMemoryStore } from "../memoryStore.ts"
import {
  enforcePermissionFloor,
  type AgentPermissionMode,
  type PermissionRule,
  type StructuredToolApprovalHandler
} from "../permissions.ts"
import { ensureZeratulStackReady } from "../localPsionic.ts"
import {
  ensureCloudPrimaryModelsInCatalog,
  selectNextPrimaryModel,
  type CyclePrimaryModelResult
} from "../primaryModelCycle.ts"
import {
  BACKGROUND_SIDE_INFERENCE_RETRY_OPTIONS,
  isCloudPq4aModelId,
  isLocalPsionicGlimmerEndpoint,
  isLocalPsionicQwen4Endpoint,
  isSupportedLocalZeratulModel,
  matchCatalogModel,
  optionToEndpoint,
  prewarmPsionicQwen4Prefix,
  resolveCanonicalLocalPsionicEndpoint,
  resolveKnownCloudModel,
  streamChatTurn,
  type AbortedTurnCommitResult,
  type AvailableModelOption,
  type ChatEndpoint,
  type ChatMessage,
  type ChatProviderError,
  type ChatTurnEvent,
  type ExecutionMode,
  type ProviderRetryOptions,
  type ReasoningEffortProfile
} from "../provider.ts"
import type { RsiLoopStore } from "../rsiMode.ts"
import { rebuildSessionNestedInstructionTracker } from "../sessionPluginRebind.ts"
import {
  buildSessionContextBreakdown,
  captureSessionContextDeltaSnapshot,
  computeSessionRetryOptions,
  evaluateAutonomousContinuation,
  formatSessionWorkspaceTrustStatus,
  reconstructContextDeltaBaselineFromTranscript,
  type SessionContextDeltaSnapshot
} from "../sessionSubsystems.ts"
import type {
  AutonomousContinuationStep,
  ChatSessionStats,
  DisablePersistentResult,
  EnablePersistentResult,
  RichToolCallResultMetadata
} from "../sessionTypes.ts"
import type {
  PsionicSpeculativeCompactionController,
  SpeculativeCompactionSnapshot
} from "../speculativeCompaction.ts"
import {
  isLocalSubagentEndpoint,
  isSameLocalSubagentModel,
  type SubagentRegistry
} from "../subagent.ts"
import type { ContentReplacementState } from "../toolOutputSpill.ts"
import {
  activateMatchingPathSkillsForSession,
  addSessionDirectory,
  createSessionShellOutputWatchdog,
  removeSessionDirectory,
  removeSessionPermissionRule,
  runForkedSkillForSession
} from "../toolSurfaceAssembler.ts"
import type {
  CatalogDeltaResult,
  SkillInvocationTelemetryEvent,
  SkillMcpOnboardingResult
} from "../turnSkillsPipeline.ts"
import type { TurnSnapshotStore } from "../turnSnapshots.ts"
import { runSessionPostTurnVerification } from "../turnSystemOne.ts"
import type { WorkspaceCorpusManager } from "../workspaceCorpusManager.ts"
import { ChatSessionBase } from "./sessionBase.ts"
import { syncChatSessionMicroCompactWithHistory } from "./sessionPersistenceAndRewind.ts"

export class ChatSessionControlsBase extends ChatSessionBase {
  protected getCompactionHostState() {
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
      setLearnedContextWindowTokens: (value) => {
        this.learnedContextWindowTokens = value
      },
      getConsecutiveCompactionFailures: () => this.consecutiveCompactionFailures,
      setConsecutiveCompactionFailures: (value) => {
        this.consecutiveCompactionFailures = value
      },
      getRapidCompactionCount: () => this.rapidCompactionCount,
      setRapidCompactionCount: (value) => {
        this.rapidCompactionCount = value
      },
      getLastCompactedAtTurn: () => this.lastCompactedAtTurn,
      setLastCompactedAtTurn: (value) => {
        this.lastCompactedAtTurn = value
      },
      resetObservedContext: () => {
        this.lastObservedContextTokens = undefined
        this.lastObservedContextChars = 0
      },
      resetSkillCatalogOnCompaction: () => {
        this.skillCatalogTracker.resetOnCompaction()
      },
      decisionStore: this.decisionStore,
      hooks: this.hooks,
      bindings: psionicCodeCompactionBindings,
      forkBackgroundEffect: (label, effect) => {
        this.engineRunner.forkBackgroundSync(label, effect)
      }
    })
  }

  protected captureContextDeltaSnapshot(): SessionContextDeltaSnapshot {
    return captureSessionContextDeltaSnapshot(this.buildCommonPromptDeps())
  }
  getFrozenSystemPrompt(): string | undefined {
    if (
      this.turn0SentSystemPrompt === undefined ||
      this.turn0SentPluginEpoch !== this.pluginEpoch
    ) {
      return undefined
    }
    return this.turn0SentSystemPrompt
  }
  getFrozenInlineTools():
    | ReadonlyArray<ReturnType<typeof toWireToolDefinitions>[number]>
    | undefined {
    if (this.turn0SentInlineTools === undefined || this.turn0SentToolsEpoch !== this.sessionEpoch) {
      return undefined
    }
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
  protected resyncContextDeltaTrackerWithHistory(): void {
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
  getWorkspaceInstructionFiles(): ReadonlyArray<DiscoveredInstructionFile> {
    return this.workspaceInstructions
  }
  getWorkspaceInstructionWarnings(): ReadonlyArray<string> {
    const warnings: Array<string> = []
    for (const file of this.workspaceInstructions) {
      if (file.advisoryWarning) warnings.push(file.advisoryWarning)
    }
    warnings.push(...this.nestedInstructionTracker.getWarnings())
    return warnings
  }
  getNestedInstructionTracker(): NestedInstructionTracker {
    return this.nestedInstructionTracker
  }
  getTranscriptPath(): string | undefined {
    return this.transcript?.filePath
  }
  getTranscriptSessionId(): SessionId | undefined {
    return this.transcript?.sessionId
  }
  getAgentId(): AgentId {
    return this.agentId
  }
  getActiveTurnId(): TurnId | undefined {
    return this.activeTurnId
  }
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
  getContainerBinding(): SessionContainerBinding | null {
    return this.containerBinding
  }
  getResolvedSystemPrompt(): string {
    return this.getSystemPrompt()
  }
  getMemoryStore(): PsionicMemoryStore {
    return this.memoryStore
  }
  getDelegationHost(): SessionDelegationHost | undefined {
    return this.delegationHost
  }
  getTraceSellerHost(): SessionTraceSellerHost | undefined {
    return this.traceSellerHost
  }
  refreshMemoryPromptSection(): void {
    this.memoryPromptSectionSnapshot = this.memoryStore.formatPromptSection()
  }
  getMemoryConsolidator(): MemoryConsolidator {
    return this.memoryConsolidator
  }
  getCronScheduler(): CronScheduler {
    return this.cronScheduler
  }
  getSleepWakeupBus(): SleepWakeupBus {
    return this.sleepWakeupBus
  }
  notifyUserInputWakeup(preview?: string): void {
    this.sleepWakeupBus.notifyUserInput(preview)
  }
  isCodeModeEnabled(): boolean {
    return this.codeModeEnabled
  }
  setCodeModeEnabled(enabled: boolean): boolean {
    const prev = this.codeModeEnabled
    this.codeModeEnabled = enabled
    if (prev !== enabled) {
      this.sessionEpoch += 1
      this.hooks.scheduleConfigChange("codeMode", String(prev), String(enabled), "session")
    }
    return this.codeModeEnabled
  }
  async flushPendingHooks(): Promise<void> {
    await this.hooks.flushPending()
  }
  getHookRunner(): HookRunner {
    return this.hookRunner
  }
  getHookSnapshot(): ReadonlyArray<HookDefinition> {
    return this.hooks.getSnapshot()
  }
  reloadHooks(): HookReloadResult {
    return this.hooks.reload()
  }
  endSession(
    reason?: string,
    options: {
      readonly fetchImpl?: typeof fetch | undefined
      readonly signal?: AbortSignal | undefined
    } = {}
  ): Effect.Effect<HookDispatchResult> {
    return this.hooks.endSession(reason, options)
  }
  getSpeculativeCompactionController(): PsionicSpeculativeCompactionController {
    return this.speculativeCompaction
  }
  getSpeculativeCompactionSnapshot(): SpeculativeCompactionSnapshot | undefined {
    return this.speculativeCompaction.getCompletedSnapshot(this.workspaceSessionId)
  }
  waitForSpeculativeCompaction(): Promise<SpeculativeCompactionSnapshot | null> {
    return this.speculativeCompaction.waitForInFlight(this.workspaceSessionId)
  }
  protected resolveEffectiveTurnWireTools(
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
  protected getVisibleTools(): ReadonlyArray<WorkspaceTool> {
    return this.resolveTurnToolSurface().visibleTools
  }
  getToolSurfaceMode(): ToolSurfaceMode {
    return this.toolSurfaceMode
  }
  setToolSurfaceMode(mode: ToolSurfaceMode): ToolSurfaceMode {
    const prev = this.toolSurfaceMode
    this.toolSurfaceMode = mode
    if (prev !== mode) {
      this.sessionEpoch += 1
      this.hooks.scheduleConfigChange("toolSurfaceMode", prev, mode, "session")
    }
    return this.toolSurfaceMode
  }
  getPinnedGotchas(): ReadonlyArray<DiscoveredGotchaFile> {
    return this.pinnedGotchas
  }
  setDynamicTools(tools: ReadonlyArray<WorkspaceTool>): void {
    this.dynamicTools = assembleToolPool(tools)
  }
  refreshRegisteredTools(): ReadonlyArray<WorkspaceTool> {
    const prevNames = this.allAssembledTools.map((t) => t.name).join("\0")
    this.rebuildTools()
    const nextNames = this.allAssembledTools.map((t) => t.name).join("\0")
    if (prevNames !== nextNames) {
      this.sessionEpoch += 1
      this.epochPinnedSurfaceCache.current = undefined
    }
    return this.allAssembledTools
  }
  getCommandRegistry(): CommandRegistry {
    return this.commandRegistry
  }
  getSlashCommandDescriptors() {
    return this.commandRegistry.toAutocompleteDescriptors()
  }
  getDynamicSlashCommands() {
    return buildDynamicSlashDescriptors(this.skills, this.customCommands)
  }
  getSubagentRegistry(): SubagentRegistry {
    return this.subagents
  }
  getTeamManager(): ImplicitTeamManager | undefined {
    return this.teamManager
  }
  isCoordinatorMode(): boolean {
    return this.coordinatorMode
  }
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
  getEngineContext(): Context.Context<PsionicEngineServices> {
    return this.engineBridge.getResolvedContextSync() ?? (Context.empty() as never)
  }
  getEngineContextEffect(): Effect.Effect<Context.Context<PsionicEngineServices>> {
    return this.ensureEngineContextEffect()
  }
  getSessionRunner(): SessionRunnerShape {
    return this.engineRunner
  }
  getSessionEventBus(): SessionEventBusShape {
    return this.engineBus
  }
  interruptActiveTurn(reason: SessionInterruptReason = "user"): Effect.Effect<boolean> {
    return this.engineRunner.interrupt(this.getSessionId(), reason)
  }
  steerActiveForegroundSubagents(prompt: string): number {
    return this.subagents.steerActiveForeground(prompt)
  }
  runEffectInSessionScope<A, E>(eff: Effect.Effect<A, E>): Promise<A> {
    return this.runEngineEffectPromise(eff)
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
  subscribeSessionEvents(): Effect.Effect<Stream.Stream<SessionBusEnvelope>, never, Scope.Scope> {
    return this.engineBus.subscribe()
  }
  getTaskRuntime(): TaskRuntime {
    return this.taskRuntime
  }
  getWorkflowsDir(): string {
    return this.workflowsDir
  }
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
    this.disposeLifecycleRegistrations?.()
    this.disposeLifecycleRegistrations = undefined
    this.hooks.unregisterBridge()
    this.disposeSettingsWatcher()
    this.disposeSkillHotReloadWatcher()
    await this.credentialVault.dispose()
    await this.pluginRuntime.disposeAsync()
    await this.hookRunner.dispose()
    await this.workspaceCorpus.dispose()
    await this.traceSellerHost?.dispose()
    await this.taskRuntime.dispose()
    await this.engineBridge.disposeScopeAsync()
  }
  getTodoStore(): TodoStore {
    return this.todoStore
  }
  getLspBridge(): SessionLspBridge {
    return this.lspBridge
  }
  disposeLsp(): void {
    this.disposeLifecycleRegistrations?.()
    this.disposeLifecycleRegistrations = undefined
    this.hooks.scheduleSessionDispose()
    void this.credentialVault.dispose()
    this.pluginRuntime.disposeSync()
    void this.hookRunner.dispose()
    this.mcpManager?.disconnectAll()
    this.lspBridge.dispose()
    this.disposeSandboxWatchdog()
    this.disposeSettingsWatcher()
    this.disposeSkillHotReloadWatcher()
    this.cronScheduler.dispose()
    this.teamManager?.disposeSync()
    void this.workspaceCorpus.dispose()
    void this.traceSellerHost?.dispose()
    this.taskRuntime.disposeSync()
    this.engineBridge.disposeScopeSync()
  }
  close(): void {
    this.disposeLsp()
  }
  disposeSkillHotReloadWatcher(): void {
    if (this.skillsWatcher) {
      this.skillsWatcher.dispose()
      this.skillsWatcher = undefined
    }
  }
  getTaskDagStore(): TaskDagStore {
    return this.taskDagStore
  }
  getSyntheticOutputTool(): SyntheticOutputWorkspaceTool | undefined {
    return this.syntheticOutputTool
  }
  getBareIsolation(): BareIsolationPolicy {
    return this.settingsCascade.bareIsolation
  }
  getApiTimeoutMs(): number | undefined {
    return this.apiTimeoutMs
  }
  getLegacyMemoryEntries(): ReadonlyArray<LegacyMemoryEntry> {
    return this.legacyMemoryEntries
  }
  getSessionColor(): SessionAccentColor {
    return this.sessionColor
  }
  setSessionColor(color: SessionAccentColor): SessionAccentColor {
    this.sessionColor = color
    return this.sessionColor
  }
  getPrefersReducedMotion(): boolean {
    return this.prefersReducedMotion
  }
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
  isWorkspaceTrusted(): boolean {
    return this.workspaceTrusted
  }
  getSettingsCascade(): SettingsCascadeResult {
    return this.settingsCascade
  }
  getSettingsWarnings(): ReadonlyArray<SettingsWarning> {
    return this.settingsCascade.warnings
  }
  isSubprocessEnvScrubbed(): boolean {
    return this.scrubEnvEnabled
  }
  getSubprocessEnvAllowlist(): ReadonlyArray<string> | undefined {
    return this.envAllowlist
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
  grantWorkspaceTrust(): {
    readonly trusted: boolean
    readonly canonicalPath: string
    readonly text: string
  } {
    const entry = trustWorkspaceStore(this.cwd, { homeDir: this.homeDir, source: "command" })
    this.workspaceTrusted = true
    this.reloadSettingsCascade()
    return {
      trusted: true,
      canonicalPath: entry.path,
      text: `Workspace trusted: ${entry.path}\nRepo project settings and .mcp.json discovery are now enabled.`
    }
  }
  revokeWorkspaceTrust(): {
    readonly trusted: boolean
    readonly canonicalPath: string
    readonly text: string
  } {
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
  protected getOrCreateShellOutputWatchdog(): ShellOutputWatchdog {
    if (this.externalWatchdog) return this.externalWatchdog
    if (!this.shellOutputWatchdog) {
      this.shellOutputWatchdog = createSessionShellOutputWatchdog({
        maxOutputBytes: this.maxOutputBytes,
        watchdogPollIntervalMs: this.watchdogPollIntervalMs
      })
    }
    return this.shellOutputWatchdog
  }
  getGoalStore(): GoalStore {
    return this.goalStore
  }
  getRsiStore(): RsiLoopStore {
    return this.rsiStore
  }
  getDecisionSettings(): DecisionGateSettings {
    return this.decisionSettings
  }
  getContainerTacticProfile(): ContainerTacticProfile {
    return this.containerTacticProfile
  }
  setContainerTacticProfile(profile: ContainerTacticProfile): ContainerTacticProfile {
    this.containerTacticProfile = profile
    return this.containerTacticProfile
  }
  setDecisionSettings(patch: Partial<DecisionGateSettings>): DecisionGateSettings {
    this.decisionSettings = applyDecisionGateSettingsPatch(this.decisionSettings, patch)
    if (patch.explicitBaseUrl !== undefined) this.lastDecisionEndpoint = undefined
    return this.decisionSettings
  }
  getDecisionReceipts(): ReadonlyArray<DecisionAuditReceipt> {
    return this.decisionStore.getReceipts()
  }
  getPolicyManifest(): PolicyManifest {
    return this.decisionStore.getManifest()
  }
  setPolicyManifest(manifest: PolicyManifest): void {
    this.decisionStore.setManifest(manifest)
  }
  getComponentSpans(): ReadonlyArray<ComponentTraceSpan> {
    return this.decisionStore.getSpans()
  }
  getLastTurnBriefing(): TurnBriefingResult | undefined {
    return this.lastTurnBriefing
  }
  getLastTaskRoute(): TaskRouteDecision | undefined {
    return this.lastTaskRoute
  }
  resetVerificationRepairCount(): void {
    this.verificationRepairCount = 0
  }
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
        incrementRepairCount: () => {
          this.verificationRepairCount += 1
        }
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
  isPersistentMode(): boolean {
    return this.persistentMode
  }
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
  getSkills(): ReadonlyArray<DiscoveredSkillEntry> {
    return this.skills
  }
  getAllDiscoveredSkills(): ReadonlyArray<DiscoveredSkillEntry> {
    return this.allDiscoveredSkills
  }
  getInvokedSkills(): ReadonlyArray<InvokedSkillRecord> {
    return [...this.invokedSkills.values()]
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
  getActivatedPathSkills(): ReadonlyArray<string> {
    return [...this.activatedPathSkills]
  }
  protected activateMatchingPathSkills(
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
  getCustomAgentProfiles(): ReadonlyArray<CustomAgentProfile> {
    return this.customAgentProfiles
  }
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
  getOutputStyles(): ReadonlyArray<OutputStyleDefinition> {
    return this.outputStyles
  }
  getActiveOutputStyle(): string {
    return this.activeOutputStyleName
  }
  setOutputStyle(name: string): {
    readonly ok: boolean
    readonly style?: OutputStyleDefinition | undefined
    readonly message: string
  } {
    const match = findOutputStyle(this.outputStyles, name)
    if (!match) {
      const available = this.outputStyles.map((s) => s.name).join(", ") || "default"
      return {
        ok: false,
        message: `Unknown output style '${name}'. Available styles: ${available}.`
      }
    }
    const prev = this.activeOutputStyleName
    this.activeOutputStyleName = match.name
    if (prev !== match.name) {
      this.hooks.scheduleConfigChange("outputStyle", prev, match.name, "session")
    }
    return {
      ok: true,
      style: match,
      message:
        match.name === "default"
          ? "Output style reset to default (cache prefix preserved)."
          : `Switched output style to '${match.name}' [${match.source}] (injected below dynamic boundary; static prompt cache preserved).`
    }
  }
  getMcpManager(): McpManager | undefined {
    return this.mcpManager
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
  getWorktreeRoot(): string | undefined {
    return this.worktreeRoot
  }
  getPermissionMode(): AgentPermissionMode {
    return this.permissionMode
  }
  setPermissionMode(mode: AgentPermissionMode): void {
    const prevMode = this.permissionMode
    const nextMode = this.permissionModeFloor
      ? enforcePermissionFloor(this.permissionModeFloor, mode)
      : mode
    this.permissionMode = nextMode
    this.pluginRuntime.getPolicyEngine().setMode(nextMode === "plan" ? "dontAsk" : nextMode)
    if (nextMode !== "ask" && nextMode !== "manual") this.sessionAllowRules.length = 0
    if (prevMode !== nextMode) {
      this.hooks.scheduleConfigChange("permissionMode", prevMode, nextMode, "session")
    }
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
    const res = removeSessionPermissionRule(
      this.configuredPermissionRules,
      this.sessionAllowRules,
      rule
    )
    this.configuredPermissionRules = res.nextConfigured
    this.pluginRuntime.syncPolicyEngine()
    this.rebuildTools()
    return res.removed
  }
  getEndpoint(): ChatEndpoint {
    return this.endpoint
  }
  getMode(): ExecutionMode {
    return this.mode
  }
  getSubagentModel(): string | undefined {
    return this.subagentModel
  }
  setSubagentModel(model: string | undefined): void {
    const trimmed = model?.trim()
    this.subagentModel =
      trimmed && trimmed.length > 0 && trimmed.toLowerCase() !== "inherit" ? trimmed : undefined
  }
  getSubagentEffort(): ReasoningEffortProfile | undefined {
    return this.subagentEffort
  }
  setSubagentEffort(effort: ReasoningEffortProfile | undefined): void {
    this.subagentEffort = effort
  }
  getReasoningEffort(): ReasoningEffortProfile {
    return this.reasoningEffort
  }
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
      if (fetchImpl === undefined) {
        warmCloudHttpsConnectionBestEffort(this.endpoint)
      }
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
  /**
   * Estimates the input token footprint for the next turn before dispatching to the model,
   * accounting for active system prompt, serialized wire tools (including `--json-schema` full
   * tool surface), prior conversation history, and the new user prompt (#14993).
   */
  estimateNextTurnPreflightInputTokens(nextUserPrompt: string): number {
    const sysPrompt = this.getFrozenSystemPrompt() ?? this.getSystemPrompt()
    const wireTools = this.resolveEffectiveTurnWireTools(this.getVisibleTools())
    let totalChars = sysPrompt.length + nextUserPrompt.length
    if (wireTools.length > 0) {
      totalChars += JSON.stringify(wireTools).length
    }
    for (const msg of this.history) {
      totalChars += msg.content.length + 16
      if (msg.reasoningContent) totalChars += msg.reasoningContent.length
      if (msg.toolCalls) {
        for (const tc of msg.toolCalls) {
          totalChars += tc.name.length + tc.arguments.length + 24
        }
      }
    }
    return Math.max(1, Math.ceil(totalChars / 3.8))
  }
  getCloudAuth(): OpenAgentsStoredAuth | undefined {
    return this.cloudAuth
  }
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
  getEnterprisePolicy(): EnterpriseManagedPolicy | undefined {
    return this.enterprisePolicy
  }
  evaluateEnterprisePolicy(
    currentVersion: string = PSIONIC_CODE_VERSION
  ): EnterprisePolicyEvaluation {
    return evaluateEnterprisePolicyConstraints(this.enterprisePolicy, {
      currentVersion,
      model: this.endpoint.model,
      provider: this.endpoint.provider
    })
  }
  checkModelAllowedByPolicy(model: string, provider?: string): ModelGovernanceCheckResult {
    return checkModelAllowed(model, provider ?? this.endpoint.provider, this.enterprisePolicy)
  }
  getCostLedger(): CostLedger {
    return this.costLedger
  }
  getPromptCacheTracker(): PromptCacheTracker {
    return this.promptCacheTracker
  }
  getOtelExporter(): CloudOtelExporterLike {
    return this.otelExporter
  }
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
    this.endpoint = endpoint ?? {
      provider: "psionic-pq4a",
      protocol: "openai",
      baseUrl: "http://127.0.0.1:8093/v1",
      model: "local/pq4a"
    }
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
    if (
      cloudCapabilities.cloudEnabled &&
      endpoint.provider === "openagents" &&
      this.mode === "local"
    ) {
      this.mode = "auto"
    }
    this.learnedContextWindowTokens = undefined
    if (prev !== endpoint.model || baseUrlChanged) {
      this.applyModelSwitchRecalibration(endpoint)
    }
    if (prev !== endpoint.model) {
      this.hooks.scheduleConfigChange("model", prev, endpoint.model, "session")
    }
    if (isSupportedLocalZeratulModel(endpoint.model) && !this.bareMode) {
      void ensureZeratulStackReady({ homeDir: this.homeDir }).catch(() => undefined)
    }
  }
  protected applyModelSwitchRecalibration(nextEndpoint: ChatEndpoint): void {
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
    if (cloudCapabilities.cloudEnabled && this.cloudAuth) {
      const knownCloud = resolveKnownCloudModel(trimmed)
      if (knownCloud) {
        this.setEndpoint(
          cloudCapabilities.buildOpenAgentsCloudEndpoint(this.cloudAuth, knownCloud.id)
        )
        return
      }
    }
    this.setEndpoint({ ...this.endpoint, model: trimmed })
  }
  getHistory(): ReadonlyArray<ChatMessage> {
    return this.history
  }
  getExportHistory(): ReadonlyArray<ChatMessage> {
    if (this.activeTurnMessages && this.activeTurnMessages.length > 0) {
      return this.activeTurnMessages.filter((m) => m.role !== "system")
    }
    if (this.lastIncompleteTurnMessages && this.lastIncompleteTurnMessages.length > 0) {
      return [...this.lastIncompleteTurnMessages]
    }
    return [...this.history]
  }
  hasActiveTurn(): boolean {
    return this.activeTurnMessages !== undefined
  }
  hasForegroundTask(): boolean {
    return this.taskRuntime.hasForegroundTask()
  }
  getStartedAt(): string {
    return this.sessionStartedAt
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
  protected rebuildNestedInstructionTracker(survivingHistory: ReadonlyArray<ChatMessage>): void {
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
  protected syncMicroCompactStateWithHistory(): void {
    syncChatSessionMicroCompactWithHistory({
      history: this.history,
      microCompactState: this.microCompactState,
      microCompactEnabled: this.microCompactEnabled,
      setHistory: (next) => {
        this.history = next
      }
    })
  }
  setAskUserQuestionHandler(handler: AskUserQuestionHandler | undefined): void {
    this.askUserQuestionHandler = handler
    this.rebuildTools()
  }
  getWorktreeManager(): MainSessionWorktreeManager {
    return this.worktreeManager
  }
  getMicroCompactState(): MicroCompactState {
    return this.microCompactState
  }
  getLastMicroCompactResult(): MicroCompactResult | undefined {
    return this.lastMicroCompactResult
  }
  getTurnAttachmentTracker(): TurnAttachmentTracker {
    return this.turnAttachmentTracker
  }
  getLastTurnAttachments(): TurnStartAttachmentResult | undefined {
    return this.lastTurnAttachments
  }
  getLastAbortedTurnCommit(): AbortedTurnCommitResult | undefined {
    return this.lastAbortedTurnCommit
  }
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
  protected recordToolCallResultMeta(toolCallId: string, meta: RichToolCallResultMetadata): void {
    if (this.toolCallResultMeta.size >= 256) {
      const oldest = this.toolCallResultMeta.keys().next().value
      if (oldest !== undefined) this.toolCallResultMeta.delete(oldest)
    }
    this.toolCallResultMeta.set(toolCallId, meta)
  }
  protected recordCachedFileContent(filePath: string, content: string): void {
    if (content.length === 0 || content.length > 256 * 1024) return
    if (this.cachedFileContents.size >= 16 && !this.cachedFileContents.has(filePath)) {
      const oldest = this.cachedFileContents.keys().next().value
      if (oldest !== undefined) this.cachedFileContents.delete(oldest)
    }
    this.cachedFileContents.delete(filePath)
    this.cachedFileContents.set(filePath, content)
  }
  getSessionName(): string | undefined {
    return this.sessionTitle
  }
  setSessionName(name: string | undefined): string | undefined {
    const cleaned = name?.trim()
    this.sessionTitle = cleaned && cleaned.length > 0 ? cleaned.slice(0, 120) : undefined
    this.sessionTitlePersisted = true
    this.transcript?.recordSessionRename?.(this.sessionTitle)
    return this.sessionTitle
  }
  getAdditionalDirs(): ReadonlyArray<string> {
    return [...this.additionalDirs]
  }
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
  getSessionDurationMs(): number {
    return Math.max(0, Date.now() - this.sessionCreatedAtMs)
  }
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
  formatContextBreakdown(): string {
    return formatContextBreakdownText(this.getContextBreakdown())
  }
  getLastDoctorReport(): DoctorReport | undefined {
    return this.lastDoctorReport
  }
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
  getBackgroundRetryOptions(): ProviderRetryOptions {
    return BACKGROUND_SIDE_INFERENCE_RETRY_OPTIONS
  }
  getRetryOptionsForEndpoint(endpoint: ChatEndpoint = this.endpoint): ProviderRetryOptions {
    return computeSessionRetryOptions({
      endpoint,
      mode: this.mode,
      catalog: this.catalog,
      fallbackModel: this.fallbackModel,
      fallbackEndpoints: this.fallbackEndpoints,
      retryOptionsOverride: this.retryOptionsOverride,
      apiTimeoutMs: this.apiTimeoutMs,
      onRetryCallback: this.onRetryCallback
    })
  }
  runEphemeralSideQuery(
    question: string,
    options: {
      readonly signal?: AbortSignal | undefined
      readonly fetchImpl?: typeof fetch | undefined
    } = {}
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
  registerModalHandler(
    modalId: CommandModalId | string,
    handler: CommandModalDispatcher
  ): () => void {
    const key = modalId.trim().toLowerCase()
    this.commandRegistry.registerModalHandler(key, handler)
    return () => {
      if (this.commandRegistry.getModalHandlersSnapshot().get(key) === handler) {
        this.commandRegistry.unregisterModalHandler(key)
      }
    }
  }
  protected collectMcpServerAttachments(): ReadonlyArray<AttachmentMcpServerState> {
    if (!this.mcpManager) return []
    return this.mcpManager.listServers().map((s) => ({
      name: s.spec.name,
      status: s.status,
      toolNames: s.tools.map((t) => t.name),
      ...(s.instructions !== undefined ? { instructions: s.instructions } : {}),
      ...(s.error !== undefined ? { error: s.error } : {})
    }))
  }
  getCwd(): string {
    return this.cwd
  }
  getFileStateCache(): FileStateCache {
    return this.fileStateCache
  }
  getTurnSnapshots(): TurnSnapshotStore {
    return this.turnSnapshots
  }
  getContentReplacementState(): ContentReplacementState {
    return this.contentReplacementState
  }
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
}

const cloudConnectionWarmTimestamps = new Map<string, number>()

function warmCloudHttpsConnectionBestEffort(endpoint: {
  readonly baseUrl: string
  readonly model: string
  readonly apiKey?: string | undefined
}): void {
  try {
    const parsed = new URL(endpoint.baseUrl)
    const host = parsed.hostname.toLowerCase()
    if (host !== "openagents.com" && !host.endsWith(".openagents.com")) return
    const isPq4a = isCloudPq4aModelId(endpoint.model)
    const key = `${parsed.origin}|${isPq4a ? endpoint.model : "models"}`
    const now = Date.now()
    const prev = cloudConnectionWarmTimestamps.get(key)
    if (prev !== undefined && now - prev < 45_000) return
    cloudConnectionWarmTimestamps.set(key, now)
    const base = endpoint.baseUrl.replace(/\/+$/, "")
    if (isPq4a && endpoint.apiKey) {
      void fetch(`${base}/chat/completions`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "text/event-stream",
          authorization: `Bearer ${endpoint.apiKey}`
        },
        body: JSON.stringify({
          model: endpoint.model,
          max_tokens: 1,
          stream: true,
          reasoning_effort: "off",
          messages: [{ role: "user", content: "." }]
        }),
        signal: AbortSignal.timeout(5_000)
      })
        .then((res) => res.text().catch(() => undefined))
        .catch(() => undefined)
      return
    }
    void fetch(`${base}/models`, {
      method: "GET",
      ...(endpoint.apiKey ? { headers: { authorization: `Bearer ${endpoint.apiKey}` } } : {}),
      signal: AbortSignal.timeout(3_500)
    })
      .then((res) => res.arrayBuffer().catch(() => undefined))
      .catch(() => undefined)
  } catch {
    // Best-effort connection pool warm-up.
  }
}
