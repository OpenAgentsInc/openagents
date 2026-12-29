/**
 * `ChatSession` top-level session class (`ChatSessionBase -> ChatSessionControlsBase -> ChatSession`)
 * routing every `streamTurn` through `PsionicEngine`'s `TurnLoopService` (`TC-03` / `#14956`).
 */
import type {
  CapabilityProvenanceItem,
  ResolvedPluginSnapshot
} from "@openagentsinc/shared/plugin-vnext.ts"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import { cloudCapabilities } from "#capabilities/cloud"
import type { TurnId } from "../contracts/ids.ts"
import { CORE_PLUGIN_IDS } from "../plugins/corePluginContributors.ts"
import { isPluginStudioWorkflowTrigger } from "../plugins/eval/studio.ts"
import {
  createOnDemandPluginManagementTool,
  ON_DEMAND_PLUGIN_TOOL_NAME,
  shouldExposeOnDemandPluginTool
} from "../plugins/onDemandPluginTool.ts"
import { toWireToolDefinitions } from "../tools/workspaceTools.ts"
import {
  SessionCredentialVaultManager,
  type SessionCredentialVaultOptions,
  type SessionSecretSpec
} from "../plugins/sessionCredentialVault.ts"
import type {
  PluginSessionRuntime,
  StudioWorkflowCommandOutcome
} from "../plugins/sessionRuntime.ts"
import type {
  RemoteControlBridge,
  RemoteControlBridgeOptions,
  RemoteControlStatus
} from "../remote/remoteControl.ts"
import type { CommandSessionAdapter, SlashActionResult } from "./commandRegistry.ts"
import { applyManualCompaction, type CompactionResult } from "./compaction.ts"
import {
  ChatProviderError,
  ChatTurnEvent,
  abortInFlightPsionicPrewarm,
  isLocalPsionicGlimmerEndpoint,
  isLocalPsionicQwen4Endpoint
} from "./provider.ts"
import {
  executeChatSessionForkToTranscript,
  executeChatSessionRestore,
  executeChatSessionRewind,
  executeChatSessionRewindEffect,
  parsePersistedInlineToolsJson
} from "./session/sessionPersistenceAndRewind.ts"
import { ChatSessionControlsBase } from "./session/sessionPolicyAndModelControls.ts"
import {
  formatSessionModelList,
  formatSessionSavedList,
  searchSessionTranscriptHistory
} from "./sessionSubsystems.ts"
import {
  buildSessionCommandAdapter,
  makeInactiveRemoteControlStatus,
  type StreamTurnOptions,
  type TurnLoopHost
} from "./sessionTypes.ts"
import { buildWorkspaceToolContext, runForkedSkillForSession } from "./toolSurfaceAssembler.ts"
import type { CompactionTrigger, LoadedSession, SessionTranscriptWriter } from "./transcript.ts"
import {
  clearSessionZeratulMemory,
  getLatestSessionZeratulStatusSummary,
  getLatestSessionZeratulTelemetry,
  type ZeratulTelemetryFrame
} from "@openagentsinc/agent/psionic-engine/index.ts"
import { runMultiStepTurn } from "./turnLoop.ts"
import {
  evaluateRequiredSkillsGate,
  recordImplicitToolSkillInvocations,
  runTurnSkillsPreFlight
} from "./turnSkillsPipeline.ts"
import type { SessionCatalogServiceShape } from "@openagentsinc/agent/psionic-engine/sqlite/sessionCatalogCodec.ts"
import type {
  DirtyCheckoutConflictError,
  RewindMode,
  RewindSelector,
  SiblingCheckoutSessionDescriptor,
  TurnRewindResult
} from "./turnSnapshots.ts"
import { buildSessionTurnLoopHost, runSessionContainerHybridDiagnosis } from "./turnSystemOne.ts"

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
export {
  SessionCredentialVaultManager,
  parsePersistedInlineToolsJson,
  type SessionCredentialVaultOptions,
  type SessionSecretSpec
}

export class ChatSession extends ChatSessionControlsBase {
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
      setReasoningEffortRaw: (effort) => {
        this.reasoningEffort = effort
      },
      getLastDecisionEndpoint: () => this.lastDecisionEndpoint,
      setLastDecisionEndpoint: (ep) => {
        this.lastDecisionEndpoint = ep
      },
      setLastTurnBriefing: (briefing) => {
        this.lastTurnBriefing = briefing
      },
      setLastTaskRoute: (route) => {
        this.lastTaskRoute = route
      },
      setPinnedGotchas: (gotchas) => {
        this.pinnedGotchas = gotchas
      },
      getDynamicTools: () => this.dynamicTools,
      getBaseTools: () => this.baseTools,
      getTranscript: () => this.transcript,
      getHistory: () => this.history,
      setHistory: (next) => {
        this.history = next
      },
      getTurns: () => this.turns,
      incrementTurns: () => {
        this.turns += 1
      },
      incrementModelRounds: (count = 1) => {
        this.executedModelRounds += Math.max(1, Math.floor(count))
      },
      getGoalBudgetLiveTokens: () => {
        const stats = this.getExportStats()
        return stats.totalInputTokens + stats.totalOutputTokens
      },
      getActiveGoal: () => this.goalStore.getGoal(),
      addTokenUsage: (input, output, cachedInput) => {
        this.totalInputTokens += input
        this.totalOutputTokens += output
        if (cachedInput !== undefined) this.totalCachedInputTokens += cachedInput
      },
      noteMidTurnCompacted: () => {
        this.totalMidTurnCompacts += 1
      },
      collectMcpServerAttachments: () => this.collectMcpServerAttachments(),
      persistSessionTitleIfNeeded: () => {
        if (
          this.sessionTitle &&
          !this.sessionTitlePersisted &&
          this.transcript?.recordSessionRename
        ) {
          this.sessionTitlePersisted = true
          this.transcript.recordSessionRename(this.sessionTitle)
        }
      },
      setActiveTurnId: (id) => {
        this.activeTurnId = id
      },
      setActiveTurnFetchImpl: (fetchImpl) => {
        this.activeTurnFetchImpl = fetchImpl
      },
      getTodoUpdatedSinceLastTurn: () => this.todoUpdatedSinceLastTurn,
      setTodoUpdatedSinceLastTurn: (value) => {
        this.todoUpdatedSinceLastTurn = value
      },
      setLastTurnAttachments: (res) => {
        this.lastTurnAttachments = res
      },
      setLastMicroCompactResult: (res) => {
        this.lastMicroCompactResult = res
      },
      getActiveTurnMessages: () => this.activeTurnMessages,
      setActiveTurnTracking: (messages, usageReader) => {
        this.activeTurnMessages = messages
        this.activeTurnUsageReader = usageReader
      },
      setIncompleteTurnSnapshot: (messages, usage) => {
        this.lastIncompleteTurnMessages = messages
        this.lastIncompleteTurnUsage = usage
      },
      setLastAbortedTurnCommit: (commit) => {
        this.lastAbortedTurnCommit = commit
      },
      setObservedContext: (tokens, chars) => {
        this.lastObservedContextTokens = tokens
        this.lastObservedContextChars = chars
      },
      getRecordedMemorySessionActivity: () => this.recordedMemorySessionActivity,
      setRecordedMemorySessionActivity: (value) => {
        this.recordedMemorySessionActivity = value
      },
      recordCachedFileContent: (filePath, content) =>
        this.recordCachedFileContent(filePath, content),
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
          enabledSkills: this.getActivePluginSnapshot().isPluginEnabled(CORE_PLUGIN_IDS.skills)
            ? this.skills
            : [],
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
      recordToolCallResultMeta: (toolCallId, meta) =>
        this.recordToolCallResultMeta(toolCallId, meta),
      runContainerHybridDiagnosis: (input) =>
        runSessionContainerHybridDiagnosis(
          {
            cloudAuth: this.cloudAuth,
            baseTools: this.baseTools,
            cwd: this.cwd,
            createDiagSession: ({
              diagEndpoint,
              systemPrompt,
              cloudAuth,
              readOnlyContainerTools,
              cwd
            }) =>
              new ChatSession(
                diagEndpoint,
                systemPrompt,
                [],
                "cloud",
                cloudAuth,
                readOnlyContainerTools,
                cwd,
                undefined,
                {
                  depth: 1,
                  enableSubagents: false,
                  reasoningEffort: "low",
                  decisionSettings: { enabled: false },
                  containerTacticProfile: "off"
                }
              )
          },
          input
        )
    })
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
    clearSessionZeratulMemory(this.getSessionId())
    this.refreshMemoryPromptSection()
  }

  getLatestZeratulTelemetry(): ZeratulTelemetryFrame | undefined {
    return getLatestSessionZeratulTelemetry(this.getSessionId())
  }

  getLatestZeratulStatusSummary(): string | undefined {
    return getLatestSessionZeratulStatusSummary(this.getSessionId())
  }

  rewind(
    options: {
      readonly selector?: RewindSelector | undefined
      readonly mode?: RewindMode | undefined
      readonly force?: boolean | undefined
    } = {}
  ): TurnRewindResult {
    const dismissSubagents = (options.mode ?? "both") !== "code-only"
    return executeChatSessionRewind({
      options,
      turnSnapshots: this.turnSnapshots,
      fileStateCache: this.fileStateCache,
      cwd: this.cwd,
      homeDir: this.homeDir,
      history: this.history,
      turns: this.turns,
      transcript: this.transcript,
      skills: this.skills,
      skillCatalogTracker: this.skillCatalogTracker,
      setHistory: (next) => {
        this.history = next
      },
      getHistory: () => this.history,
      setTurns: (next) => {
        this.turns = next
      },
      getTurns: () => this.turns,
      resetObservedAndWorkspaceContext: () => {
        this.lastObservedContextTokens = undefined
        this.lastObservedContextChars = 0
        this.workspaceContext.clearSession(this.workspaceSessionId)
        void this.workspaceCorpus.clearAndRemove()
      },
      clearDiagnosticCache: () => this.lspBridge.clearDiagnosticCache(),
      syncMicroCompact: () => this.syncMicroCompactStateWithHistory(),
      rebuildNestedInstructionTracker: (surviving) =>
        this.rebuildNestedInstructionTracker(surviving),
      resyncContextDeltaTrackerWithHistory: () => this.resyncContextDeltaTrackerWithHistory(),
      beforeFileRestoreSync: (targetTurn) => {
        this.taskRuntime.retireTasksAfterTurnSync(targetTurn)
        this.subagents.retireAfterTurnSync(targetTurn, { dismiss: dismissSubagents })
      }
    })
  }

  rewindEffect(
    options: {
      readonly selector?: RewindSelector | undefined
      readonly mode?: RewindMode | undefined
      readonly force?: boolean | undefined
      readonly extraSiblingSessions?: ReadonlyArray<SiblingCheckoutSessionDescriptor> | undefined
      readonly catalog?: SessionCatalogServiceShape | undefined
      readonly sessionsDir?: string | undefined
    } = {}
  ): Effect.Effect<TurnRewindResult, DirtyCheckoutConflictError> {
    const self = this
    const dismissSubagents = (options.mode ?? "both") !== "code-only"
    return executeChatSessionRewindEffect({
      options,
      turnSnapshots: self.turnSnapshots,
      fileStateCache: self.fileStateCache,
      cwd: self.cwd,
      homeDir: self.homeDir,
      history: self.history,
      turns: self.turns,
      transcript: self.transcript,
      skills: self.skills,
      skillCatalogTracker: self.skillCatalogTracker,
      setHistory: (next) => {
        self.history = next
      },
      getHistory: () => self.history,
      setTurns: (next) => {
        self.turns = next
      },
      getTurns: () => self.turns,
      resetObservedAndWorkspaceContext: () => {
        self.lastObservedContextTokens = undefined
        self.lastObservedContextChars = 0
        self.workspaceContext.clearSession(self.workspaceSessionId)
        void self.workspaceCorpus.clearAndRemove()
      },
      clearDiagnosticCache: () => self.lspBridge.clearDiagnosticCache(),
      syncMicroCompact: () => self.syncMicroCompactStateWithHistory(),
      rebuildNestedInstructionTracker: (surviving) =>
        self.rebuildNestedInstructionTracker(surviving),
      resyncContextDeltaTrackerWithHistory: () => self.resyncContextDeltaTrackerWithHistory(),
      drainAfterTurn: (targetTurn) =>
        Effect.gen(function* () {
          yield* self.taskRuntime.retireTasksAfterTurnEffect(targetTurn)
          yield* self.subagents.retireAfterTurnEffect(targetTurn, { dismiss: dismissSubagents })
          if (self.engineBridge.getResolvedContextSync() !== undefined) {
            yield* self.engineBridge
              .getSubagentServiceEffect()
              .pipe(
                Effect.flatMap((svc) =>
                  svc.retireAfterTurn
                    ? svc.retireAfterTurn(self.getSessionId(), targetTurn)
                    : Effect.void
                ),
                Effect.ignore
              )
          }
        })
    })
  }

  restoreLoadedSession(
    loaded: LoadedSession,
    nextTranscript?: SessionTranscriptWriter,
    options?: { readonly refreshSystemPrompt?: boolean | undefined }
  ): void {
    executeChatSessionRestore({
      loaded,
      nextTranscript,
      refreshSystemPromptOption: options?.refreshSystemPrompt,
      refreshSystemPromptDefault: this.refreshSystemPromptOnRestore,
      workspaceSessionId: this.workspaceSessionId,
      homeDir: this.homeDir,
      skills: this.skills,
      pluginEpoch: this.pluginEpoch,
      sessionEpoch: this.sessionEpoch,
      speculativeCompaction: this.speculativeCompaction,
      microCompactState: this.microCompactState,
      contextNotesStore: this.contextNotesStore,
      todoStore: this.todoStore,
      skillCatalogTracker: this.skillCatalogTracker,
      fileStateCache: this.fileStateCache,
      turnSnapshots: this.turnSnapshots,
      goalStore: this.goalStore,
      hooks: this.hooks,
      contextDeltaTracker: this.contextDeltaTracker,
      captureContextDeltaSnapshot: () => this.captureContextDeltaSnapshot(),
      setSuppressTodoTranscriptSync: (suppress) => {
        this.suppressTodoTranscriptSync = suppress
      },
      rebuildNestedInstructionTracker: (surviving) =>
        this.rebuildNestedInstructionTracker(surviving),
      applyRestoredState: (state) => {
        this.history = state.history
        this.sessionStartedAt = state.sessionStartedAt
        this.sessionTitle = state.sessionTitle
        this.sessionTitlePersisted = state.sessionTitlePersisted
        this.lastIncompleteTurnMessages = undefined
        this.lastIncompleteTurnUsage = undefined
        this.lastObservedContextTokens = undefined
        this.lastObservedContextChars = 0
        this.turns = state.turns
        this.totalInputTokens = state.totalInputTokens
        this.totalOutputTokens = state.totalOutputTokens
        if (state.transcript) {
          this.transcript = state.transcript
          this.contextNotesStore.setPersistCallback((entry) => {
            this.transcript?.recordContextNotes?.(entry)
          })
        }
        if (state.enablePersistentMode) {
          this.persistentMode = true
        }
        this.turn0SentSystemPrompt = state.turn0SentSystemPrompt
        this.turn0SentPluginEpoch = state.turn0SentPluginEpoch
        this.turn0SentInlineTools = state.turn0SentInlineTools
        this.turn0SentToolsEpoch = state.turn0SentToolsEpoch
        this.refreshCheckoutSessionRegistration()
      }
    })
  }

  forkToTranscript(nextTranscript: SessionTranscriptWriter | undefined): void {
    executeChatSessionForkToTranscript({
      nextTranscript,
      history: this.history,
      turn0SentSystemPrompt: this.turn0SentSystemPrompt,
      turn0SentInlineTools: this.turn0SentInlineTools,
      contextNotesStore: this.contextNotesStore,
      todoStore: this.todoStore,
      goalStore: this.goalStore,
      hooks: this.hooks,
      setTranscript: (next) => {
        this.transcript = next
      },
      getTranscript: () => this.transcript
    })
    this.refreshCheckoutSessionRegistration()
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
  getPluginRuntime(): PluginSessionRuntime {
    return this.pluginRuntime
  }
  getCredentialVault(): SessionCredentialVaultManager {
    return this.credentialVault
  }
  registerSessionSecret(
    name: string,
    secretValue: string,
    policy?: {
      readonly allowedHosts?: ReadonlyArray<string>
      readonly allowedCommands?: ReadonlyArray<string>
    }
  ): string {
    return this.credentialVault.registerSecret(name, secretValue, policy)
  }
  mintInputPlaceholders(text: string): string {
    return this.credentialVault.mintInputPlaceholders(text).text
  }
  getAdmittedPlugins(): ReadonlyArray<ResolvedPluginSnapshot> {
    return this.pluginRuntime.getAdmittedSnapshots()
  }
  isInHistorySelectToolsEnabled(): boolean {
    const pluginState = this.getActivePluginSnapshot()
    return pluginState.hasExternalAdmittedPlugin && pluginState.isBatchRouterEnabled
  }
  beginTurnProvenance(): void {
    this.pluginRuntime.beginTurnProvenance()
  }
  recordCapabilityProvenance(item: CapabilityProvenanceItem): void {
    this.pluginRuntime.recordCapabilityProvenance(item)
  }
  finalizeTurnProvenance(): ReadonlyArray<CapabilityProvenanceItem> {
    return this.pluginRuntime.finalizeTurnProvenance()
  }
  applyTurnCapabilityProvenance(
    items: ReadonlyArray<CapabilityProvenanceItem>
  ): ReadonlyArray<CapabilityProvenanceItem> {
    this.pluginRuntime.beginTurnProvenance()
    for (const item of items) {
      if (item.kind !== "weights-only") {
        this.pluginRuntime.recordCapabilityProvenance(item)
      }
    }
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

  protected createCommandAdapter(): CommandSessionAdapter {
    return buildSessionCommandAdapter(this, {
      getAvailableCloudSubagentModels: () => this.getAvailableCloudSubagentModels(),
      setToolSurfaceModeRaw: (mode) => {
        this.toolSurfaceMode = mode
      },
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

  getRemoteSessionBridge(): RemoteControlBridge | undefined {
    return this.remoteSessionBridge
  }
  getRemoteControlStatus(): RemoteControlStatus | undefined {
    return this.remoteSessionBridge?.getStatus()
  }
  formatRemoteControlStatus(): string {
    if (!this.remoteSessionBridge) {
      return `Remote Control: OFF\nSession:        ${this.getSessionId()}\nUsage: /remote-control [status|start|stop]`
    }
    return this.remoteSessionBridge.formatStatus()
  }
  startRemoteControl(
    options: Omit<RemoteControlBridgeOptions, "session"> = {}
  ): RemoteControlStatus {
    if (!cloudCapabilities.remoteEnabled) {
      return makeInactiveRemoteControlStatus(this.getSessionId())
    }
    if (!this.remoteSessionBridge) {
      this.remoteSessionBridge = cloudCapabilities.createRemoteSessionBridge({
        session: this,
        ...options
      })
    }
    return this.remoteSessionBridge
      ? this.remoteSessionBridge.start()
      : makeInactiveRemoteControlStatus(this.getSessionId())
  }
  stopRemoteControl(): RemoteControlStatus {
    if (!cloudCapabilities.remoteEnabled) {
      return makeInactiveRemoteControlStatus(this.getSessionId())
    }
    if (!this.remoteSessionBridge) {
      this.remoteSessionBridge = cloudCapabilities.createRemoteSessionBridge({ session: this })
    }
    return this.remoteSessionBridge
      ? this.remoteSessionBridge.stop()
      : makeInactiveRemoteControlStatus(this.getSessionId())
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
            message:
              policyEval.violations[0]?.message ?? "Turn blocked by enterprise managed policy.",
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
      const baseWireTools = this.resolveEffectiveTurnWireTools(visibleTools)
      const exposeOnDemandPluginTool =
        this.depth === 0 && shouldExposeOnDemandPluginTool(effectiveUserPrompt)
      let wireTools = baseWireTools
      let effectiveToolMap: ReadonlyMap<string, import("../tools/workspaceTools.ts").WorkspaceTool> =
        toolMap
      let pluginSurfaceDirty = false
      let onDemandPluginTool: import("../tools/workspaceTools.ts").WorkspaceTool | undefined
      if (exposeOnDemandPluginTool) {
        const pluginTool = createOnDemandPluginManagementTool({
          homeDir: this.homeDir,
          onPluginsMutated: () => {
            this.reloadPlugins()
            pluginSurfaceDirty = true
          }
        })
        onDemandPluginTool = pluginTool
        const nextMap = new Map(toolMap)
        nextMap.set(ON_DEMAND_PLUGIN_TOOL_NAME, pluginTool)
        effectiveToolMap = nextMap
        if (!baseWireTools.some((t) => t.name === ON_DEMAND_PLUGIN_TOOL_NAME)) {
          wireTools = [...baseWireTools, ...toWireToolDefinitions([pluginTool])]
        }
      }
      const refreshTurnToolSurfaceIfMutated = onDemandPluginTool
        ? () => {
            if (!pluginSurfaceDirty) return undefined
            pluginSurfaceDirty = false
            const refreshed = this.resolveTurnToolSurface()
            const nextBaseWire = this.resolveEffectiveTurnWireTools(refreshed.visibleTools)
            const nextMap = new Map(refreshed.toolMap)
            nextMap.set(ON_DEMAND_PLUGIN_TOOL_NAME, onDemandPluginTool)
            const nextWire = nextBaseWire.some((t) => t.name === ON_DEMAND_PLUGIN_TOOL_NAME)
              ? nextBaseWire
              : [...nextBaseWire, ...toWireToolDefinitions([onDemandPluginTool])]
            return {
              wireTools: nextWire,
              toolMap: nextMap
            }
          }
        : undefined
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
        forceSandboxEnabled: this.agentRole === "verify" || this.agentRole === "plan",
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
      const effectiveApprovalHandler: StreamTurnOptions["onApprovalRequest"] =
        options.onApprovalRequest ??
        (options.onApprovalRequestEffect
          ? (req) => this.runEngineEffectPromise(options.onApprovalRequestEffect!(req))
          : undefined)
      const effectiveTurnOptions: StreamTurnOptions =
        effectiveApprovalHandler && !options.onApprovalRequest
          ? { ...options, onApprovalRequest: effectiveApprovalHandler }
          : options
      this.activeTurnApprovalHandler = effectiveApprovalHandler
      const selfEnsureEngineCtx = () => this.ensureEngineContextEffect()
      const selfHost = this.createTurnLoopHost()
      return Stream.unwrap(
        Effect.gen(function* () {
          const callerCtx = yield* Effect.context<never>()
          const engineCtx = yield* selfEnsureEngineCtx()
          return Stream.provideContext(
            runMultiStepTurn(selfHost, {
              userPrompt: effectiveUserPrompt,
              baseWireTools: wireTools,
              dynamicToolCandidates,
              deferredCandidatePool,
              toolMap: effectiveToolMap,
              toolContext,
              options: effectiveTurnOptions,
              refreshTurnToolSurfaceIfMutated
            }),
            Context.merge(callerCtx, engineCtx)
          )
        })
      ).pipe(
        Stream.ensuring(
          Effect.sync(() => {
            this.activeTurnApprovalHandler = undefined
          })
        )
      )
    }
    const needsAsyncRuntimeInit =
      (this.pluginRuntime.hasModOrCliShimEntries() && !this.pluginSubsystemsReady) ||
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
