/**
 * `PsionicEngine` Effect v4 `Context.Service` + `LayerNode` core (`#14899`).
 *
 * Pure local core (`0` hosted auth, third-party provider, or external telemetry imports).
 * Optional hosted/telemetry/remote capabilities plug in via `LayerNode.replace(...)` on
 * `InferenceProviderRegistryNode`, `TelemetrySinkNode`, `RemoteBridgeSinkNode`,
 * `HookRunnerNode`, and `PermissionServiceNode`.
 */
import { LayerNode, makeLocationNode } from "@openagentsinc/shared/effect"
import * as Layer from "effect/Layer"
import {
  makeSkillsRegistryLayer,
  SkillsRegistryService,
  type SkillsRegistryServiceShape
} from "../skills/watcher.ts"
import {
  CompactionDefaultLayer,
  CompactionService,
  CompactionServiceNode,
  DEFAULT_MICROCOMPACT_ELIGIBLE_TOOLS,
  DEFAULT_MICROCOMPACT_EXCLUDED_TOOLS,
  DEFAULT_MICROCOMPACT_IDLE_TTL_MS,
  DEFAULT_MICROCOMPACT_KEEP_RECENT_ROUNDS,
  DEFAULT_MICROCOMPACT_KEEP_RECENT_TOOLS,
  DEFAULT_MICROCOMPACT_MIN_CHARS,
  DEFAULT_MICROCOMPACT_MIN_SAVED_TOKENS,
  DEFAULT_MICROCOMPACT_PRESSURE_RATIO,
  MICROCOMPACT_OPEN_TAG,
  SHRINK_STEPS,
  MicroCompactState,
  buildMicroCompactStub,
  decideMicroCompactMode,
  engineMessagesToCompactable,
  isToolEligibleForMicroCompact,
  makeCompactionService,
  microCompactMessages,
  type CompactionServiceOptions,
  type CompactionServiceShape,
  type FullCompactionResult,
  type FullCompactionInput,
  type MicroCompactEntryRecord,
  type MicroCompactMode,
  type MicroCompactOptions,
  type MicroCompactResult,
  type MicroCompactTriggerDecision,
  type MicroCompactTriggerInput,
  type SpeculativeStepDecision,
  type SpeculativeStepInput
} from "./CompactionService.ts"
import {
  DEFAULT_MAX_GOAL_CONTINUATIONS,
  DEFAULT_MAX_UNCHANGED_GOAL_SNAPSHOTS,
  EngineGoal,
  GOAL_USAGE,
  GoalLifecycleStatus,
  GoalService,
  GoalServiceDefaultLayer,
  GoalServiceNode,
  GoalStore,
  GoalTransitionDeniedError,
  GoalVerificationGap,
  GoalVerificationGapCode,
  GoalVerificationGateCache,
  HardBlockerCategory,
  HardBlockerReceipt,
  HardBlockerReceiptObject,
  MIN_CONSECUTIVE_BLOCKER_TURNS,
  ThreadGoal,
  ThreadGoalStatus,
  buildActiveGoalSystemContext,
  buildGoalBudgetLimitPrompt,
  buildGoalContinuationPrompt,
  buildGoalObjectiveUpdatedPrompt,
  buildGoalVerificationPrompt,
  buildPersistentFollowUpPrompt,
  buildPersistentModeInstructions,
  buildSubagentVerifyRunner,
  computeFenceDelimiterRuns,
  computeGitWorktreeSnapshot,
  countOutstandingGoalTasks,
  createGoalTools,
  deleteThreadGoalFile,
  fenceQuotedText,
  fenceUntrustedBlock,
  fenceUntrustedText,
  formatGoalElapsedSeconds,
  formatGoalFooterBadge,
  formatGoalRuntimeStateHeader,
  formatGoalStatusLabel,
  formatGoalSummary,
  formatTokensCompact,
  hasPendingAskUserQuestion,
  loadThreadGoal,
  makeGoalService,
  makeGoalServiceLayer,
  makeGoalServiceShapeFromStore,
  normalizeHardBlockerReceipt,
  parseGoalBudget,
  resolveGoalFilePath,
  resolveGoalsDir,
  saveThreadGoal,
  stripAnsiAndControlChars,
  type ComputeGitWorktreeSnapshotOptions,
  type CreateGoalOptions,
  type CreateGoalToolsOptions,
  type FencedUntrustedBlock,
  type FenceUntrustedOptions,
  type GitCommandResult,
  type GitExecImpl,
  type GitWorktreeSnapshot,
  type GoalGateCommandOutput,
  type GoalGateEvaluationRecord,
  type GoalHistoryMessageLike,
  type GoalRuntimeState,
  type GoalServiceOptions,
  type GoalServiceShape,
  type GoalStoreOptions,
  type GoalTurnAccountingResult,
  type GoalTurnUsageDelta,
  type GoalVerificationPromptOptions,
  type UpdateGoalInput,
  type UpdateGoalResult,
  type VerifyInferenceTarget,
  type VerifySubagentOutcome,
  type VerifySubagentRequest
} from "./GoalService.ts"
import {
  ENGINE_HOOK_PHASES,
  HookRunnerDefaultLayer,
  HookRunnerNode,
  HookRunnerService,
  classifyEngineInterruptSource,
  makeHookRunnerService,
  type EngineHookInterceptor,
  type EngineHookPhase,
  type EngineInterruptSource,
  type HookRunnerServiceShape,
  type InterruptHookPayload,
  type InterruptHookResult,
  type PostToolUseHookPayload,
  type PostToolUseHookResult,
  type PreSkillShellCommandHookPayload,
  type PreSkillShellCommandHookResult,
  type PreToolUseHookPayload,
  type PreToolUseHookResult,
  type StopHookPayload,
  type StopHookResult,
  type UserPromptHookPayload,
  type UserPromptHookResult
} from "./HookRunnerService.ts"
import {
  addToolInputExamplesMiddleware,
  defaultSettingsMiddleware,
  extractThinkTagReasoningMiddleware,
  layerWithInferenceMiddlewares,
  makeSimulatedInferenceProvider,
  makeSimulatedInferenceProviderLayer,
  makeStreamingThinkTagSplitter,
  provideInferenceMiddlewares,
  splitThinkTagText,
  wrapInferenceProvider,
  type AddToolInputExamplesOptions,
  type DefaultInferenceSettingsOptions,
  type ExtractThinkTagReasoningOptions,
  type InferenceMiddleware,
  type InferenceMiddlewareStreamContext,
  type SimulatedInferenceProviderScript,
  type SimulatedInferenceRound,
  type StreamingThinkTagSplitter
} from "./InferenceMiddleware.ts"
import {
  deriveDurableSpanId,
  deriveDurableTraceId,
  redactToolDefinitionsForTelemetry
} from "./DurableTelemetry.ts"
import {
  EnginePermissionBehavior,
  EnginePermissionMode,
  EnginePermissionRuleSource,
  HostSandboxPolicy,
  PermissionService,
  PermissionServiceDefaultLayer,
  PermissionServiceNode,
  SandboxNetworkPolicy,
  enforceEnginePermissionFloor,
  enginePermissionModeRank,
  isEnginePathWithinRoots,
  isProtectedEngineWritePath,
  layerWithShadowPermissionPolicy,
  makePermissionService,
  makeShadowPermissionNode,
  parseEnginePermissionMode,
  wrapPermissionServiceWithShadowPolicy,
  type AuthorizeEngineToolInput,
  type AuthorizeEngineToolResult,
  type EngineApprovalDecision,
  type EngineApprovalRequest,
  type EnginePermissionRule,
  type EnginePermissionVerdict,
  type EngineShadowPolicyEvent,
  type EvaluateEngineToolInput,
  type PermissionServiceOptions,
  type PermissionServiceShape,
  type ShadowPermissionPolicyOptions
} from "./PermissionService.ts"
import {
  LocalPsionicProviderLayer,
  makeLocalPsionicProviderLayer,
  makeLocalPsionicProviderRegistry,
  makeLocalThinkTagSplitter,
  serializeLocalChatMessages,
  serializeLocalOpenAiWireTools,
  serializeLocalResponsesPayload,
  type LocalPsionicProviderOptions
} from "./providers/LocalPsionicProviderLayer.ts"
import {
  LOCAL_ONLY_PROVIDER_RUNTIME_ADAPTER,
  ProviderRuntimeDefaultLayer,
  ProviderRuntimeService,
  ProviderRuntimeServiceNode,
  type ProviderRuntimeAdapter
} from "./providers/providerRuntimeService.ts"
import {
  makeSessionEventBusConfigLayer,
  SessionEventBus,
  SessionEventBusConfig,
  SessionEventBusConfigNode,
  SessionEventBusNode,
  type PublishSessionEventInput,
  type SessionBusEnvelope,
  type SessionBusEventKind,
  type SessionEventBusConfigShape,
  type SessionEventBusShape,
  type SessionRuntimeState,
  type SessionRuntimeStatus
} from "./SessionEventBus.ts"
import {
  InferenceProviderRegistry,
  InferenceProviderRegistryNode,
  InferenceProviderRegistryNoopLayer,
  makeCancel,
  RemoteBridgeSink,
  RemoteBridgeSinkNode,
  RemoteBridgeSinkNoopLayer,
  SessionRunner,
  SessionRunnerLayer,
  SessionRunnerNode,
  TelemetrySink,
  TelemetrySinkNode,
  TelemetrySinkNoopLayer,
  type ActiveSessionTurnSlot,
  type CooperativeCancel,
  type EngineInferenceStreamRequest,
  type EnginePrefixPrewarmRequest,
  type EngineRoundUsageTelemetry,
  type EngineTelemetryMetric,
  type InferenceProviderRegistryShape,
  type PendingSessionSteer,
  type QueuePromptOptions,
  type QueuedSessionPrompt,
  type RemoteBridgeSinkShape,
  type SessionInterruptReason,
  type SessionRunnerShape,
  type SteerPromptOptions,
  type SteeringReceipt,
  type TelemetrySinkShape
} from "./SessionRunner.ts"
import {
  DEFAULT_MAX_TOOL_CONCURRENCY,
  StreamingToolExecutor,
  StreamingToolExecutorLayer,
  StreamingToolExecutorNode,
  StreamingToolExecutorService,
  makeStreamingToolExecutorService,
  type FinishedToolEntry,
  type StreamingToolExecutionInput,
  type StreamingToolExecutionOutcome,
  type StreamingToolExecutorOptions,
  type StreamingToolExecutorServiceShape,
  type StreamingToolMetadata,
  type StreamingToolProgressPayload,
  type StreamingToolStatus,
  type SupervisedEffectPromiseRunner
} from "./StreamingToolExecutor.ts"
import {
  SubagentService,
  SubagentServiceLayer,
  SubagentServiceNode,
  VERIFY_SUBAGENT_ALLOWED_TOOLS,
  buildSubagentSystemPrompt,
  createVerifySubagentTools,
  isAuthoritativeVerificationCheckCommand,
  isVerifyReadOnlyBashCheckCommand,
  makeSubagentService,
  parseVerifySubagentVerdict,
  wrapToolsForVerifyArchetype,
  type ActiveSubagentSummary,
  type RunSubagentInput,
  type SubagentArchetype,
  type SubagentRunResult,
  type SubagentServiceShape,
  type VerifySubagentToolHooks,
  type VerifySubagentTraceStats
} from "./SubagentService.ts"
import {
  DEFAULT_INTERACTIVE_PROMPT_STALL_MS,
  TaskRuntime,
  TaskRuntimeDefaultLayer,
  TaskRuntimeNode,
  TaskRuntimeService,
  formatTaskNotification,
  formatTaskNotificationsBlock,
  applyParallelWorkerCapToEnv,
  getGlobalTaskParallelWorkerCap,
  isProcessAlive,
  isProcessGroupAlive,
  isProcessOrGroupAlive,
  isVerifiedProcessOrGroupAlive,
  looksLikeInteractiveShellPrompt,
  makeTaskRuntimeLayer,
  resolveDefaultTasksDir,
  sendProcessGroupSignal,
  sendVerifiedProcessGroupSignal,
  setGlobalTaskParallelWorkerCapResolver,
  terminateProcessGroup,
  terminateProcessGroupEffect,
  terminateVerifiedProcessGroupEffect,
  type AttachPromotedBashInput,
  type AttachedPromotedBashHandle,
  type BackgroundTaskKind,
  type BackgroundTaskStatus,
  type ForegroundTaskHandle,
  type LaunchLocalBashInput,
  type LocalAgentTaskState,
  type LocalBashTaskState,
  type LocalWorkflowTaskState,
  type McpTaskState,
  type ProcessIdentity,
  type ProcessIdentityProbeDeps,
  type PromotedForegroundTaskResult,
  type StopTaskResult,
  type SystemOneReviewTaskState,
  type TaskNotification,
  type TaskNotificationStatus,
  type TaskOutputDelta,
  type TaskRuntimeOptions,
  type TaskState
} from "./TaskRuntimeService.ts"
import {
  ToolPipeline,
  ToolPipelineLayer,
  ToolPipelineNode,
  detectHighPrivilegeEscalationSink,
  evaluateProvenanceTaintGate,
  extractPatchOperations,
  verifyFilePreconditionAndSnapshot,
  type EvaluateProvenanceTaintGateInput,
  type ExtractedPatchOperation,
  type NormalizedUnifiedToolOutcome,
  type NormalizeUnifiedToolOutcomeInput,
  type PreparedToolCallRepair,
  type ProvenanceEscalationSink,
  type ProvenanceEscalationSinkMatch,
  type ProvenanceTaintGateVerdict,
  type RepairableEngineToolDescriptor,
  type RunToolPipelineStagesInput,
  type SpillStageInput,
  type ToolPipelineShape,
  type VerifyFilePreconditionAndSnapshotInput,
  type VerifyFilePreconditionAndSnapshotResult
} from "./ToolPipeline.ts"
import {
  ENGINE_CALL_DYNAMIC_TOOL_NAME,
  ENGINE_GET_DYNAMIC_TOOLS_NAME,
  ENGINE_PROVENANCE_TAINT_RANK,
  LOCAL_PQ4A_STATIC_CORE_TOOL_NAMES,
  classifyMessageProvenance,
  classifyToolOutputProvenance,
  computeTurnProvenanceWindow,
  joinEngineProvenance,
  sortToolsDeterministicallyByName,
  tagEngineMessagesWithProvenance,
  TurnContextBuilder,
  TurnContextBuilderLayer,
  TurnContextBuilderNode,
  unwrapEffectiveToolTarget,
  type ClassifyToolProvenanceOptions,
  type EngineSummarizableTool,
  type EngineToolCallLike,
  type PrepareTurnContextInput,
  type ProvenanceTaggedMessageLike,
  type ResolvedEffectiveToolTarget,
  type TurnContextBuilderShape,
  type TurnProvenanceWindow
} from "./TurnContextBuilder.ts"
import {
  DEFAULT_ENGINE_SPILL_CHAR_LIMIT,
  DEFAULT_MAX_ENGINE_ROUNDS,
  TurnLoopService,
  TurnLoopServiceLayer,
  TurnLoopServiceNode,
  makeTurnLoopService,
  normalizeConstantRoundEffort,
  type EngineDrivenRoundStepResult,
  type EngineRoundSynthesisMode,
  type EngineSessionTurnDriver,
  type EngineSessionTurnDriverExitInfo,
  type EngineSessionTurnDriverServices,
  type EngineSteerItem,
  type EngineTurnError,
  type EngineTurnExecutionInput,
  type EngineTurnExecutionResult,
  type PreparedEngineSessionTurn,
  type TurnLoopStreamInput,
  type TurnLoopServiceShape
} from "./TurnLoopService.ts"
import {
  DEFAULT_MAX_SNAPSHOT_BLOB_BYTES,
  DEFAULT_MAX_SNAPSHOT_STORE_BYTES,
  DEFAULT_MAX_TURN_SNAPSHOTS,
  DirtyCheckoutConflictError,
  PSIONIC_TURN_SNAPSHOTS_SCHEMA,
  REWIND_USAGE,
  TurnSnapshotStore,
  TurnSnapshotsDefaultLayer,
  TurnSnapshotsNode,
  TurnSnapshotsService,
  checkDirtyCheckoutConflictsEffect,
  collectInProcessSiblingDescriptors,
  evaluateDirtyCheckoutConflicts,
  formatTurnDiffStatsSummary,
  listRegisteredCheckoutSessions,
  makeTurnSnapshotsLayer,
  normalizeCheckoutRealpath,
  normalizeProtocolRewindMode,
  parseRewindArgs,
  registerActiveCheckoutSession,
  resolveDefaultSessionsDir,
  resolveTurnSnapshotsDir,
  type CheckDirtyCheckoutConflictsEffectInput,
  type EvaluateDirtyCheckoutConflictsInput,
  type FileDiffStat,
  type FileDiffStatStatus,
  type FilePreEditSnapshot,
  type ParsedRewindCommand,
  type PendingPreEditSnapshot,
  type RegisteredCheckoutSession,
  type RewindMode,
  type RewindSelector,
  type SiblingCheckoutSessionDescriptor,
  type SnapshotFileEntryLike,
  type SnapshotTurnSummaryLike,
  type TurnDiffStats,
  type TurnRewindResult,
  type TurnSnapshotStoreOptions,
  type TurnSnapshotSummary
} from "./TurnSnapshotsService.ts"
import {
  makeDeadlineTracker,
  makeTimeoutError,
  resolveConfiguredToolBudgetMs,
  resolveEffectiveToolTimeout,
  resolveOptionalDurationMs,
  withProviderRoundTimeouts,
  type DeadlineTracker,
  type ResolvedToolTimeoutCeiling,
  type TurnTimeoutPolicy,
  type WithProviderRoundTimeoutsOptions
} from "../providers/streamTimeout.ts"
import {
  COOPERATIVE_STOP_TIMEOUT,
  TurnStepExecutor,
  TurnStepExecutorLayer,
  TurnStepExecutorNode,
  type DrainRoundToolsInput,
  type RoundExecutorLike,
  type RunSerializedTurnStreamInput,
  type SupervisedRoundToolRunner,
  type TurnStepExecutorShape
} from "./TurnStepExecutor.ts"

export * from "./contracts.ts"
export * from "./errors.ts"
export {
  COOPERATIVE_STOP_TIMEOUT,
  CompactionDefaultLayer,
  CompactionService,
  CompactionServiceNode,
  DEFAULT_ENGINE_SPILL_CHAR_LIMIT,
  DEFAULT_INTERACTIVE_PROMPT_STALL_MS,
  DEFAULT_MAX_ENGINE_ROUNDS,
  DEFAULT_MAX_GOAL_CONTINUATIONS,
  DEFAULT_MAX_SNAPSHOT_BLOB_BYTES,
  DEFAULT_MAX_SNAPSHOT_STORE_BYTES,
  DEFAULT_MAX_TOOL_CONCURRENCY,
  DEFAULT_MAX_TURN_SNAPSHOTS,
  DEFAULT_MAX_UNCHANGED_GOAL_SNAPSHOTS,
  DEFAULT_MICROCOMPACT_ELIGIBLE_TOOLS,
  DEFAULT_MICROCOMPACT_EXCLUDED_TOOLS,
  DEFAULT_MICROCOMPACT_IDLE_TTL_MS,
  DEFAULT_MICROCOMPACT_KEEP_RECENT_ROUNDS,
  DEFAULT_MICROCOMPACT_KEEP_RECENT_TOOLS,
  DEFAULT_MICROCOMPACT_MIN_CHARS,
  DEFAULT_MICROCOMPACT_MIN_SAVED_TOKENS,
  DEFAULT_MICROCOMPACT_PRESSURE_RATIO,
  DirtyCheckoutConflictError,
  ENGINE_CALL_DYNAMIC_TOOL_NAME,
  ENGINE_GET_DYNAMIC_TOOLS_NAME,
  ENGINE_HOOK_PHASES,
  ENGINE_PROVENANCE_TAINT_RANK,
  EngineGoal,
  EnginePermissionBehavior,
  EnginePermissionMode,
  EnginePermissionRuleSource,
  GOAL_USAGE,
  GoalLifecycleStatus,
  GoalService,
  GoalServiceDefaultLayer,
  GoalServiceNode,
  GoalStore,
  GoalTransitionDeniedError,
  GoalVerificationGap,
  GoalVerificationGapCode,
  GoalVerificationGateCache,
  HardBlockerCategory,
  HardBlockerReceipt,
  HardBlockerReceiptObject,
  HookRunnerDefaultLayer,
  HookRunnerNode,
  HookRunnerService,
  HostSandboxPolicy,
  InferenceProviderRegistry,
  InferenceProviderRegistryNode,
  InferenceProviderRegistryNoopLayer,
  LOCAL_PQ4A_STATIC_CORE_TOOL_NAMES,
  LocalPsionicProviderLayer,
  MICROCOMPACT_OPEN_TAG,
  MIN_CONSECUTIVE_BLOCKER_TURNS,
  MicroCompactState,
  PSIONIC_TURN_SNAPSHOTS_SCHEMA,
  PermissionService,
  PermissionServiceDefaultLayer,
  PermissionServiceNode,
  REWIND_USAGE,
  RemoteBridgeSink,
  RemoteBridgeSinkNode,
  RemoteBridgeSinkNoopLayer,
  SHRINK_STEPS,
  SandboxNetworkPolicy,
  SessionEventBus,
  SessionEventBusConfig,
  SessionEventBusConfigNode,
  SessionEventBusNode,
  SessionRunner,
  SessionRunnerLayer,
  SessionRunnerNode,
  StreamingToolExecutor,
  StreamingToolExecutorLayer,
  StreamingToolExecutorNode,
  StreamingToolExecutorService,
  SubagentService,
  SubagentServiceLayer,
  SubagentServiceNode,
  TaskRuntime,
  TaskRuntimeDefaultLayer,
  TaskRuntimeNode,
  TaskRuntimeService,
  TelemetrySink,
  TelemetrySinkNode,
  TelemetrySinkNoopLayer,
  ThreadGoal,
  ThreadGoalStatus,
  ToolPipeline,
  ToolPipelineLayer,
  ToolPipelineNode,
  TurnContextBuilder,
  TurnContextBuilderLayer,
  TurnContextBuilderNode,
  TurnLoopService,
  TurnLoopServiceLayer,
  TurnLoopServiceNode,
  TurnSnapshotStore,
  TurnSnapshotsDefaultLayer,
  TurnSnapshotsNode,
  TurnSnapshotsService,
  TurnStepExecutor,
  TurnStepExecutorLayer,
  TurnStepExecutorNode,
  VERIFY_SUBAGENT_ALLOWED_TOOLS,
  applyParallelWorkerCapToEnv,
  buildActiveGoalSystemContext,
  buildGoalBudgetLimitPrompt,
  buildGoalContinuationPrompt,
  buildGoalObjectiveUpdatedPrompt,
  buildGoalVerificationPrompt,
  buildMicroCompactStub,
  buildPersistentFollowUpPrompt,
  buildPersistentModeInstructions,
  buildSubagentSystemPrompt,
  buildSubagentVerifyRunner,
  checkDirtyCheckoutConflictsEffect,
  classifyEngineInterruptSource,
  classifyMessageProvenance,
  classifyToolOutputProvenance,
  collectInProcessSiblingDescriptors,
  computeFenceDelimiterRuns,
  computeGitWorktreeSnapshot,
  computeTurnProvenanceWindow,
  countOutstandingGoalTasks,
  createGoalTools,
  createVerifySubagentTools,
  decideMicroCompactMode,
  deleteThreadGoalFile,
  detectHighPrivilegeEscalationSink,
  enforceEnginePermissionFloor,
  engineMessagesToCompactable,
  enginePermissionModeRank,
  evaluateDirtyCheckoutConflicts,
  evaluateProvenanceTaintGate,
  extractPatchOperations,
  fenceQuotedText,
  fenceUntrustedBlock,
  fenceUntrustedText,
  formatGoalElapsedSeconds,
  formatGoalFooterBadge,
  formatGoalRuntimeStateHeader,
  formatGoalStatusLabel,
  formatGoalSummary,
  formatTaskNotification,
  formatTaskNotificationsBlock,
  formatTokensCompact,
  formatTurnDiffStatsSummary,
  hasPendingAskUserQuestion,
  getGlobalTaskParallelWorkerCap,
  isAuthoritativeVerificationCheckCommand,
  isEnginePathWithinRoots,
  isProcessAlive,
  isProcessGroupAlive,
  isProcessOrGroupAlive,
  isVerifiedProcessOrGroupAlive,
  isProtectedEngineWritePath,
  isToolEligibleForMicroCompact,
  isVerifyReadOnlyBashCheckCommand,
  joinEngineProvenance,
  listRegisteredCheckoutSessions,
  loadThreadGoal,
  looksLikeInteractiveShellPrompt,
  makeCancel,
  makeCompactionService,
  makeGoalService,
  makeGoalServiceLayer,
  makeGoalServiceShapeFromStore,
  makeHookRunnerService,
  makeLocalPsionicProviderLayer,
  makeLocalPsionicProviderRegistry,
  makeLocalThinkTagSplitter,
  makePermissionService,
  makeSessionEventBusConfigLayer,
  makeStreamingToolExecutorService,
  makeSubagentService,
  makeTaskRuntimeLayer,
  makeTurnLoopService,
  makeTurnSnapshotsLayer,
  microCompactMessages,
  normalizeCheckoutRealpath,
  normalizeConstantRoundEffort,
  normalizeHardBlockerReceipt,
  normalizeProtocolRewindMode,
  parseEnginePermissionMode,
  parseGoalBudget,
  parseRewindArgs,
  parseVerifySubagentVerdict,
  registerActiveCheckoutSession,
  resolveDefaultSessionsDir,
  resolveDefaultTasksDir,
  resolveGoalFilePath,
  resolveGoalsDir,
  resolveTurnSnapshotsDir,
  saveThreadGoal,
  sendProcessGroupSignal,
  sendVerifiedProcessGroupSignal,
  setGlobalTaskParallelWorkerCapResolver,
  serializeLocalChatMessages,
  serializeLocalOpenAiWireTools,
  serializeLocalResponsesPayload,
  sortToolsDeterministicallyByName,
  stripAnsiAndControlChars,
  tagEngineMessagesWithProvenance,
  terminateProcessGroup,
  terminateProcessGroupEffect,
  terminateVerifiedProcessGroupEffect,
  unwrapEffectiveToolTarget,
  verifyFilePreconditionAndSnapshot,
  wrapToolsForVerifyArchetype,
  type ActiveSessionTurnSlot,
  type ActiveSubagentSummary,
  type AttachPromotedBashInput,
  type AttachedPromotedBashHandle,
  type AuthorizeEngineToolInput,
  type AuthorizeEngineToolResult,
  type BackgroundTaskKind,
  type BackgroundTaskStatus,
  type CheckDirtyCheckoutConflictsEffectInput,
  type ClassifyToolProvenanceOptions,
  type CompactionServiceOptions,
  type CompactionServiceShape,
  type ComputeGitWorktreeSnapshotOptions,
  type CooperativeCancel,
  type CreateGoalOptions,
  type CreateGoalToolsOptions,
  type DrainRoundToolsInput,
  type EngineApprovalDecision,
  type EngineApprovalRequest,
  type EngineHookInterceptor,
  type EngineHookPhase,
  type EngineInterruptSource,
  type EngineInferenceStreamRequest,
  type EnginePermissionRule,
  type EnginePermissionVerdict,
  type EnginePrefixPrewarmRequest,
  type EngineRoundUsageTelemetry,
  type EngineSteerItem,
  type EngineSummarizableTool,
  type EngineTelemetryMetric,
  type EngineToolCallLike,
  type EngineDrivenRoundStepResult,
  type EngineRoundSynthesisMode,
  type EngineSessionTurnDriver,
  type EngineSessionTurnDriverExitInfo,
  type EngineSessionTurnDriverServices,
  type EngineTurnError,
  type EngineTurnExecutionInput,
  type EngineTurnExecutionResult,
  type PreparedEngineSessionTurn,
  type TurnLoopStreamInput,
  type EvaluateEngineToolInput,
  type EvaluateDirtyCheckoutConflictsInput,
  type EvaluateProvenanceTaintGateInput,
  type ExtractedPatchOperation,
  type FencedUntrustedBlock,
  type FenceUntrustedOptions,
  type FileDiffStat,
  type FileDiffStatStatus,
  type FilePreEditSnapshot,
  type FinishedToolEntry,
  type ForegroundTaskHandle,
  type FullCompactionInput,
  type FullCompactionResult,
  type GitCommandResult,
  type GitExecImpl,
  type GitWorktreeSnapshot,
  type GoalGateCommandOutput,
  type GoalGateEvaluationRecord,
  type GoalHistoryMessageLike,
  type GoalRuntimeState,
  type GoalServiceOptions,
  type GoalServiceShape,
  type GoalStoreOptions,
  type GoalTurnAccountingResult,
  type GoalTurnUsageDelta,
  type GoalVerificationPromptOptions,
  type HookRunnerServiceShape,
  type InferenceProviderRegistryShape,
  type InterruptHookPayload,
  type InterruptHookResult,
  type LaunchLocalBashInput,
  type LocalAgentTaskState,
  type LocalBashTaskState,
  type LocalPsionicProviderOptions,
  type LocalWorkflowTaskState,
  type McpTaskState,
  type MicroCompactEntryRecord,
  type MicroCompactMode,
  type MicroCompactOptions,
  type MicroCompactResult,
  type MicroCompactTriggerDecision,
  type MicroCompactTriggerInput,
  type ParsedRewindCommand,
  type PendingPreEditSnapshot,
  type PermissionServiceOptions,
  type PermissionServiceShape,
  type PostToolUseHookPayload,
  type PostToolUseHookResult,
  type PreSkillShellCommandHookPayload,
  type PreSkillShellCommandHookResult,
  type PreToolUseHookPayload,
  type PreToolUseHookResult,
  type PreparedToolCallRepair,
  type PrepareTurnContextInput,
  type PromotedForegroundTaskResult,
  type ProvenanceEscalationSink,
  type ProvenanceEscalationSinkMatch,
  type ProvenanceTaggedMessageLike,
  type ProvenanceTaintGateVerdict,
  type PublishSessionEventInput,
  type QueuedSessionPrompt,
  type RegisteredCheckoutSession,
  type RemoteBridgeSinkShape,
  type RepairableEngineToolDescriptor,
  type ResolvedEffectiveToolTarget,
  type RewindMode,
  type RewindSelector,
  type SiblingCheckoutSessionDescriptor,
  type SnapshotFileEntryLike,
  type SnapshotTurnSummaryLike,
  type RoundExecutorLike,
  type RunSerializedTurnStreamInput,
  type RunSubagentInput,
  type RunToolPipelineStagesInput,
  type SessionBusEnvelope,
  type SessionBusEventKind,
  type SessionEventBusConfigShape,
  type SessionEventBusShape,
  type SessionInterruptReason,
  type SessionRunnerShape,
  type SessionRuntimeState,
  type SessionRuntimeStatus,
  type PendingSessionSteer,
  type QueuePromptOptions,
  type SteerPromptOptions,
  type SteeringReceipt,
  type SpeculativeStepDecision,
  type SpeculativeStepInput,
  type SpillStageInput,
  type NormalizedUnifiedToolOutcome,
  type NormalizeUnifiedToolOutcomeInput,
  type StopHookPayload,
  type StopHookResult,
  type StopTaskResult,
  type StreamingToolExecutionInput,
  type StreamingToolExecutionOutcome,
  type StreamingToolExecutorOptions,
  type StreamingToolExecutorServiceShape,
  type StreamingToolMetadata,
  type StreamingToolProgressPayload,
  type StreamingToolStatus,
  type SubagentArchetype,
  type SubagentRunResult,
  type SubagentServiceShape,
  type SupervisedEffectPromiseRunner,
  type SupervisedRoundToolRunner,
  type SystemOneReviewTaskState,
  type TaskNotification,
  type TaskNotificationStatus,
  type TaskOutputDelta,
  type TaskRuntimeOptions,
  type TaskState,
  type ProcessIdentity,
  type ProcessIdentityProbeDeps,
  type TelemetrySinkShape,
  type ToolPipelineShape,
  type TurnContextBuilderShape,
  type TurnDiffStats,
  type TurnLoopServiceShape,
  type TurnProvenanceWindow,
  type TurnRewindResult,
  type TurnSnapshotStoreOptions,
  type TurnSnapshotSummary,
  type TurnStepExecutorShape,
  type VerifyFilePreconditionAndSnapshotInput,
  type VerifyFilePreconditionAndSnapshotResult,
  makeDeadlineTracker,
  makeTimeoutError,
  resolveConfiguredToolBudgetMs,
  resolveEffectiveToolTimeout,
  resolveOptionalDurationMs,
  withProviderRoundTimeouts,
  type DeadlineTracker,
  type ResolvedToolTimeoutCeiling,
  type TurnTimeoutPolicy,
  type WithProviderRoundTimeoutsOptions,
  addToolInputExamplesMiddleware,
  defaultSettingsMiddleware,
  extractThinkTagReasoningMiddleware,
  layerWithInferenceMiddlewares,
  makeSimulatedInferenceProvider,
  makeSimulatedInferenceProviderLayer,
  makeStreamingThinkTagSplitter,
  provideInferenceMiddlewares,
  splitThinkTagText,
  wrapInferenceProvider,
  type AddToolInputExamplesOptions,
  type DefaultInferenceSettingsOptions,
  type ExtractThinkTagReasoningOptions,
  type InferenceMiddleware,
  type InferenceMiddlewareStreamContext,
  type SimulatedInferenceProviderScript,
  type SimulatedInferenceRound,
  type StreamingThinkTagSplitter,
  deriveDurableSpanId,
  deriveDurableTraceId,
  redactToolDefinitionsForTelemetry,
  layerWithShadowPermissionPolicy,
  makeShadowPermissionNode,
  wrapPermissionServiceWithShadowPolicy,
  type EngineShadowPolicyEvent,
  type ShadowPermissionPolicyOptions,
  type UpdateGoalInput,
  type UpdateGoalResult,
  type UserPromptHookPayload,
  type UserPromptHookResult,
  type VerifyInferenceTarget,
  type VerifySubagentOutcome,
  type VerifySubagentRequest,
  type VerifySubagentToolHooks,
  type VerifySubagentTraceStats
}

export {
  TurnExecutionStrategy,
  isZeratulStrategyModelId,
  resolveTurnExecutionStrategy
} from "./contracts.ts"

export * from "./zeratul/index.ts"

export const SkillsRegistryNode = makeLocationNode({
  service: SkillsRegistryService,
  layer: makeSkillsRegistryLayer({ autoWatchOnList: false }),
  deps: []
})

export {
  makeSkillsRegistryLayer,
  SkillsRegistryService,
  type SkillsRegistryServiceShape,
  LOCAL_ONLY_PROVIDER_RUNTIME_ADAPTER,
  ProviderRuntimeDefaultLayer,
  ProviderRuntimeService,
  ProviderRuntimeServiceNode,
  type ProviderRuntimeAdapter
}

/**
 * Full `LayerNode` graph exposing all core `PsionicEngine` services, `SkillsRegistryService`,
 * and pure DI extension sinks.
 */
export const PsionicEngineGraph = LayerNode.group([
  SessionEventBusNode,
  SessionRunnerNode,
  TurnContextBuilderNode,
  ToolPipelineNode,
  TurnStepExecutorNode,
  SkillsRegistryNode,
  StreamingToolExecutorNode,
  CompactionServiceNode,
  TurnSnapshotsNode,
  PermissionServiceNode,
  HookRunnerNode,
  TaskRuntimeNode,
  TurnLoopServiceNode,
  SubagentServiceNode,
  GoalServiceNode,
  InferenceProviderRegistryNode,
  ProviderRuntimeServiceNode,
  TelemetrySinkNode,
  RemoteBridgeSinkNode
])

export type PsionicEngineServices = LayerNode.Output<typeof PsionicEngineGraph>

export interface CompilePsionicEngineOptions {
  readonly sessionId: string
  readonly homeDir?: string | undefined
  readonly snapshotDir?: string | undefined
  readonly tasksDir?: string | undefined
  readonly interactivePromptStallMs?: number | undefined
  readonly onTaskUpdate?: ((task: TaskState) => void) | undefined
  readonly onForegroundChange?: ((hasForeground: boolean) => void) | undefined
  readonly initialPermissionMode?: EnginePermissionMode | undefined
  readonly initialPermissionRules?: ReadonlyArray<EnginePermissionRule> | undefined
  readonly shadowPermissionPolicy?: ShadowPermissionPolicyOptions | undefined
  readonly goalOptions?: GoalServiceOptions | undefined
  readonly inferenceProvider?: InferenceProviderRegistryShape | undefined
  readonly inferenceMiddlewares?: ReadonlyArray<InferenceMiddleware> | undefined
  readonly localProviderOptions?: LocalPsionicProviderOptions | undefined
  readonly telemetrySink?: TelemetrySinkShape | undefined
  readonly remoteBridgeSink?: RemoteBridgeSinkShape | undefined
  readonly skillsRegistry?: SkillsRegistryServiceShape | undefined
  readonly providerRuntime?: ProviderRuntimeAdapter | undefined
  readonly replacements?: LayerNode.Replacements | undefined
}

/**
 * Compile a per-session `PsionicEngine` `Layer` via `LayerNode.compile(...)`.
 * Defaults `InferenceProviderRegistry` to `LocalPsionicProviderLayer` (0 cloud bytes)
 * unless overridden via `options.inferenceProvider` or `options.replacements`.
 */
export function compilePsionicEngineLayer(
  options: CompilePsionicEngineOptions
): Layer.Layer<PsionicEngineServices> {
  const replacements: Array<LayerNode.Replacement> = [
    SessionEventBusConfigNode.replace(makeSessionEventBusConfigLayer(options.sessionId))
  ]

  const baseInferenceLayer = options.inferenceProvider
    ? Layer.succeed(
        InferenceProviderRegistry,
        InferenceProviderRegistry.of(options.inferenceProvider)
      )
    : makeLocalPsionicProviderLayer(options.localProviderOptions)

  replacements.push(
    InferenceProviderRegistryNode.replace(
      options.inferenceMiddlewares && options.inferenceMiddlewares.length > 0
        ? provideInferenceMiddlewares(baseInferenceLayer, options.inferenceMiddlewares)
        : baseInferenceLayer
    )
  )

  if (options.homeDir || options.snapshotDir) {
    replacements.push(
      TurnSnapshotsNode.replace(
        makeTurnSnapshotsLayer({
          sessionId: options.sessionId,
          homeDir: options.homeDir,
          snapshotDir: options.snapshotDir
        })
      )
    )
  }

  if (
    options.homeDir ||
    options.tasksDir ||
    options.interactivePromptStallMs !== undefined ||
    options.onTaskUpdate ||
    options.onForegroundChange
  ) {
    replacements.push(
      TaskRuntimeNode.replace(
        makeTaskRuntimeLayer({
          sessionId: options.sessionId,
          homeDir: options.homeDir,
          tasksDir: options.tasksDir,
          interactivePromptStallMs: options.interactivePromptStallMs,
          onTaskUpdate: options.onTaskUpdate,
          onForegroundChange: options.onForegroundChange
        })
      )
    )
  }

  if (options.shadowPermissionPolicy) {
    replacements.push(
      PermissionServiceNode.replace(
        makeShadowPermissionNode({
          baseOptions: {
            initialMode: options.initialPermissionMode,
            initialRules: options.initialPermissionRules
          },
          shadow: options.shadowPermissionPolicy
        })
      )
    )
  } else if (options.initialPermissionMode || options.initialPermissionRules) {
    replacements.push(
      PermissionServiceNode.replace(
        makeLocationNode({
          service: PermissionService,
          layer: Layer.effect(
            PermissionService,
            makePermissionService({
              initialMode: options.initialPermissionMode,
              initialRules: options.initialPermissionRules
            })
          ),
          deps: [SessionEventBusNode]
        })
      )
    )
  }

  if (options.homeDir || options.goalOptions) {
    replacements.push(
      GoalServiceNode.replace(
        makeLocationNode({
          service: GoalService,
          layer: makeGoalServiceLayer({
            sessionId: options.sessionId,
            homeDir: options.homeDir,
            ...options.goalOptions
          }),
          deps: [
            SessionEventBusConfigNode,
            SessionEventBusNode,
            TaskRuntimeNode,
            SubagentServiceNode
          ]
        })
      )
    )
  }

  if (options.telemetrySink) {
    replacements.push(
      TelemetrySinkNode.replace(
        Layer.succeed(TelemetrySink, TelemetrySink.of(options.telemetrySink))
      )
    )
  }
  if (options.remoteBridgeSink) {
    replacements.push(
      RemoteBridgeSinkNode.replace(
        Layer.succeed(RemoteBridgeSink, RemoteBridgeSink.of(options.remoteBridgeSink))
      )
    )
  }
  if (options.skillsRegistry) {
    replacements.push(
      SkillsRegistryNode.replace(
        Layer.succeed(SkillsRegistryService, SkillsRegistryService.of(options.skillsRegistry))
      )
    )
  }
  if (options.providerRuntime) {
    replacements.push(
      ProviderRuntimeServiceNode.replace(
        Layer.succeed(ProviderRuntimeService, options.providerRuntime)
      )
    )
  }
  // Caller replacements are appended last so explicit node overrides win deterministically
  if (options.replacements && options.replacements.length > 0) {
    replacements.push(...options.replacements)
  }
  return Layer.fresh(LayerNode.compile(PsionicEngineGraph, { replacements }))
}
