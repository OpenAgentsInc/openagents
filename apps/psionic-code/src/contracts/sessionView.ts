/**
 * Layer 1 — Pure client/TUI view contracts & `TuiSessionController` interface.
 *
 * Isolates all interactive TUI components (`src/tui/**`) from engine runtime internals
 * (`src/chat/{session,turnLoop,compaction,subagent,turnSnapshots}.ts`, `src/runtime/taskRuntime.ts`,
 * `@openagentsinc/agent/psionic-engine`).
 */
import type * as Effect from "effect/Effect"
import type * as Stream from "effect/Stream"
import * as Schema from "effect/Schema"
import type { CapabilityProvenanceItem } from "@openagentsinc/shared/plugin-vnext.ts"
import type { TuiAnalysisReport, TuiDayToDayState } from "../tui/daemonZeratulClient.ts"
import type { OpenAgentsStoredAuth } from "../auth/openagentsAuth.ts"
import type { CustomAgentProfile } from "../agents/customProfiles.ts"
import type { ImplicitTeamManager } from "../agents/team.ts"
import type { SlashActionResult } from "../chat/commandRegistry.ts"
import type { ContextBreakdownReport } from "../chat/contextBreakdown.ts"
import type { DecisionAuditReceipt } from "../chat/decisionGate.ts"
import type { GoalLifecycleStatus, ThreadGoal, ThreadGoalStatus } from "../chat/goalMode.ts"
import type { DiscoveredInstructionFile } from "../chat/instructions.ts"
import type {
  AgentPermissionMode,
  PermissionRule,
  StructuredToolApprovalHandler
} from "../chat/permissions.ts"
import type { CyclePrimaryModelResult } from "../chat/primaryModelCycle.ts"
import type { ReasoningEffortProfile } from "../chat/preferences.ts"
import type {
  AvailableModelOption,
  ChatEndpoint,
  ChatImageAttachment,
  ChatMessage,
  ChatProviderError,
  ChatTurnEvent,
  ExecutionMode
} from "../chat/provider.ts"
import type { RsiSessionLoop } from "../chat/rsiMode.ts"
import type { LoadedSession, SessionTranscriptWriter } from "../chat/transcript.ts"
import type { HookDefinition } from "../hooks/schema.ts"
import type { DoctorReport } from "../modes/doctorCli.ts"
import type { OutputStyleDefinition } from "../outputStyles/loader.ts"
import type { SettingsCascadeResult, SettingsWarning } from "../runtime/settingsCascade.ts"
import type { DiscoveredSkillEntry } from "../skills/discovery.ts"
import type { ComponentTraceSpan, PolicyManifest } from "../systemone/manifest.ts"
import type { AskUserQuestionRequest, AskUserQuestionResponse } from "../tools/askUserQuestionTool.ts"
import type { SessionAccentColor } from "../tools/configTool.ts"
import type { TaskDagStore } from "../tools/taskDagTools.ts"
import type { TodoStore } from "../tools/extraTools.ts"
import type { WorkspaceTool } from "../tools/workspaceTools.ts"
import type { CommandDescriptor } from "./command.ts"
import type { SlashCommandDescriptor } from "../tui/autocomplete.ts"
import type { AgentId, SessionId, TaskId, ToolCallId } from "./ids.ts"

// ---------------------------------------------------------------------------
// Pure Model Context Window Lookup
// ---------------------------------------------------------------------------

export function resolveModelContextWindowTokens(endpoint: {
  readonly model: string
  readonly provider: string
  readonly contextLimit?: number | undefined
}): number {
  if (
    endpoint.contextLimit !== undefined &&
    Number.isFinite(endpoint.contextLimit) &&
    endpoint.contextLimit >= 2_048
  ) {
    return endpoint.contextLimit
  }
  const low = `${endpoint.provider} ${endpoint.model}`.toLowerCase()
  if (low.includes("deepseek-v4")) return 1_000_000
  if (low.includes("gemini")) return 200_000
  if (low.includes("claude") || low.includes("anthropic")) return 200_000
  if (low.includes("gpt-5") || low.includes("gpt-4")) return 128_000
  if (low.includes("pq4a") || low.includes("qwen")) return 65_536
  return 128_000
}

// ---------------------------------------------------------------------------
// Subagent View Types
// ---------------------------------------------------------------------------

export const BUILTIN_SUBAGENT_TYPES = [
  "general",
  "explore",
  "plan",
  "fork",
  "verify",
  "past_chat"
] as const

export const BuiltInSubagentType = Schema.Literals(BUILTIN_SUBAGENT_TYPES)
export type BuiltInSubagentType = typeof BuiltInSubagentType.Type

const BUILTIN_SUBAGENT_TYPE_SET = new Set<string>(BUILTIN_SUBAGENT_TYPES)

export function isBuiltInSubagentType(value: string): value is BuiltInSubagentType {
  return BUILTIN_SUBAGENT_TYPE_SET.has(value)
}

export const SubagentType = Schema.NonEmptyString
export type SubagentType = BuiltInSubagentType | (string & {})

export type ForkContextMode = "same_model_cache_exact" | "cross_model_relay"
export type SubagentStatus = "running" | "completed" | "failed" | "stopped"

export type SubagentTranscriptEntry =
  | { readonly kind: "prompt"; readonly text: string }
  | {
      readonly kind: "thinking"
      text: string
      startedAt: number
      elapsedMs?: number | undefined
      finalized: boolean
    }
  | {
      readonly kind: "tool"
      readonly id: ToolCallId | string
      readonly name: string
      readonly summary: string
      status: "running" | "ok" | "error"
      preview: string
      durationMs?: number | undefined
    }
  | { readonly kind: "reply"; text: string; streaming: boolean }
  | { readonly kind: "error"; readonly text: string }

export interface SubagentRecordView {
  readonly id: AgentId
  taskId?: TaskId | undefined
  readonly subagentType: SubagentType
  readonly description: string
  purposeSummary?: string | undefined
  activitySummary?: string | undefined
  readonly prompt: string
  readonly model: string
  readonly harness?: string | undefined
  readonly billingSource?: string | undefined
  estimatedUsd?: number | undefined
  externalSessionId?: string | undefined
  quotaNotice?: string | undefined
  readonly reasoningEffort?: ReasoningEffortProfile | undefined
  readonly permissionMode?: AgentPermissionMode | undefined
  readonly forkMode?: ForkContextMode | undefined
  readonly startTime: number
  lastActivityAt?: number | undefined
  readonly dispatchSequence?: number | undefined
  endTime?: number | undefined
  status: SubagentStatus
  progressSummary: string
  toolCount: number
  tokenCount: number
  dismissed: boolean
  readonly entries: Array<SubagentTranscriptEntry>
  droppedEntriesCount?: number | undefined
  sidechainTranscriptPath?: string | undefined
  sidechainMetaPath?: string | undefined
  worktreePath?: string | undefined
  worktreeRemoved?: boolean | undefined
}

export interface SubagentRegistryView {
  get(id: AgentId | string): SubagentRecordView | undefined
  listVisible(): ReadonlyArray<SubagentRecordView>
  listAll(): ReadonlyArray<SubagentRecordView>
  hasRunning(): boolean
  stopOrDismiss(id: AgentId | string): "stopped" | "dismissed" | "missing" | "none"
  clearAll(): void
  subscribe(listener: () => void): () => void
}

// ---------------------------------------------------------------------------
// Background Task View Types (`/tasks` & `Ctrl+B`) — structurally matches `TaskRuntimeService`
// ---------------------------------------------------------------------------

export type BackgroundTaskKind =
  | "local_bash"
  | "local_agent"
  | "mcp_task"
  | "systemone_review"
  | "local_workflow"

export type BackgroundTaskStatus = "running" | "completed" | "failed" | "stopped"

interface TaskStateBaseView {
  readonly id: TaskId
  readonly kind: BackgroundTaskKind
  readonly status: BackgroundTaskStatus
  readonly label: string
  readonly ownerAgentId: AgentId
  readonly outputFile: string
  readonly outputOffset: number
  readonly startedAt: number
  readonly finishedAt?: number | undefined
  readonly exitCode?: number | null | undefined
  readonly error?: string | undefined
  readonly notified: boolean
  readonly pid?: number | undefined
}

export interface LocalBashTaskStateView extends TaskStateBaseView {
  readonly kind: "local_bash"
  readonly command?: string | undefined
  readonly cwd?: string | undefined
}

export interface LocalAgentTaskStateView extends TaskStateBaseView {
  readonly kind: "local_agent"
  readonly subagentId?: AgentId | undefined
}

export interface McpTaskStateView extends TaskStateBaseView {
  readonly kind: "mcp_task"
  readonly serverName?: string | undefined
  readonly toolName?: string | undefined
}

export interface SystemOneReviewTaskStateView extends TaskStateBaseView {
  readonly kind: "systemone_review"
}

export interface LocalWorkflowTaskStateView extends TaskStateBaseView {
  readonly kind: "local_workflow"
}

export type TaskState =
  | LocalBashTaskStateView
  | LocalAgentTaskStateView
  | McpTaskStateView
  | SystemOneReviewTaskStateView
  | LocalWorkflowTaskStateView

export interface PromotedForegroundTaskResult {
  readonly taskId: TaskId
  readonly kind: "local_bash" | "local_agent"
  readonly label: string
  readonly outputFile: string
  readonly status: "running"
  readonly pid?: number | undefined
}

export interface TaskRuntimeView {
  listTasks(filter?: {
    readonly status?: BackgroundTaskStatus | undefined
    readonly kind?: BackgroundTaskKind | undefined
  }): ReadonlyArray<TaskState>
  getTask(taskId: string): TaskState | undefined
  stopTask(taskId: string): Effect.Effect<{
    readonly ok: boolean
    readonly task?: TaskState | undefined
    readonly error?: string | undefined
  }>
  hasForegroundTask(): boolean
  getRunningBackgroundBashCount(): number
  subscribe(listener: () => void): () => void
}

// ---------------------------------------------------------------------------
// Turn Snapshots & Rewind View Types (`Esc+Esc` / `/rewind`) — structurally matches `TurnSnapshotsService`
// ---------------------------------------------------------------------------

export type RewindMode = "both" | "code-only" | "conversation-only"

export interface FilePreEditSnapshotView {
  readonly filePath: string
  readonly existed: boolean
  readonly contentHash?: string | undefined
  readonly mode?: number | undefined
  readonly size?: number | undefined
  readonly capturedAt: string
}

export interface TurnSnapshotSummary {
  readonly id: string
  readonly turn: number
  readonly transcriptHeadUuid: string | null
  readonly userPromptUuid?: string | undefined
  readonly historyLengthBefore: number
  readonly turnsBefore: number
  readonly promptPreview: string
  readonly startedAt: string
  readonly committed: boolean
  readonly files: Readonly<Record<string, FilePreEditSnapshotView>>
}

export type RewindSelector =
  | { readonly kind: "steps"; readonly steps: number }
  | { readonly kind: "turn-id"; readonly id: string; readonly turn: number }
  | { readonly kind: "to-turn"; readonly turn: number }

export type FileDiffStatStatus = "modified" | "created" | "deleted" | "unchanged" | "binary"

export interface FileDiffStat {
  readonly filePath: string
  readonly displayPath: string
  readonly status: FileDiffStatStatus
  readonly addedLines: number
  readonly removedLines: number
}

export interface TurnDiffStats {
  readonly targetTurn: number
  readonly turnsCount: number
  readonly filesChanged: number
  readonly addedLines: number
  readonly removedLines: number
  readonly files: ReadonlyArray<FileDiffStat>
  readonly summary: string
}

export interface TurnRewindResult {
  readonly ok: boolean
  readonly mode: RewindMode
  readonly message: string
  readonly targetTurn?: number | undefined
  readonly targetTranscriptHeadUuid?: string | null | undefined
  readonly targetHistoryLength?: number | undefined
  readonly targetTurnsCount?: number | undefined
  readonly rewoundTurns: number
  readonly restoredFiles: ReadonlyArray<string>
  readonly removedFiles: ReadonlyArray<string>
  readonly warnings: ReadonlyArray<string>
}

export interface TurnSnapshotStoreView {
  listTurns(): ReadonlyArray<TurnSnapshotSummary>
  getDiffStatsSinceTurn(
    turn: number,
    options?: { readonly cwd?: string | undefined; readonly inclusive?: boolean | undefined }
  ): TurnDiffStats
}

// ---------------------------------------------------------------------------
// Autonomous Continuation & Stats View Types
// ---------------------------------------------------------------------------

export interface ChatSessionStatsView {
  readonly turns: number
  readonly totalInputTokens: number
  readonly totalOutputTokens: number
}

export type { GoalLifecycleStatus, ThreadGoal, ThreadGoalStatus }

export function formatGoalActivityVerb(goal: Pick<ThreadGoal, "status"> | undefined): string | undefined {
  if (!goal) return undefined
  if (goal.status === "pending_verification") {
    return "Verifying goal…"
  }
  if (goal.status === "active") {
    return "Pursuing goal…"
  }
  return undefined
}

export type AutonomousContinuationStepView =
  | { readonly kind: "stop"; readonly reason: string }
  | { readonly kind: "goal-continuation"; readonly prompt: string; readonly goal: ThreadGoal }
  | { readonly kind: "goal-budget-wrapup"; readonly prompt: string; readonly goal: ThreadGoal }
  | { readonly kind: "rsi-continuation"; readonly prompt: string; readonly loop: RsiSessionLoop }
  | { readonly kind: "rsi-budget-wrapup"; readonly prompt: string; readonly loop: RsiSessionLoop }
  | { readonly kind: "persistent-followup"; readonly prompt: string }

// ---------------------------------------------------------------------------
// Client-Facing `TuiSessionController`
// ---------------------------------------------------------------------------

export interface TuiSessionController {
  getSessionId(): SessionId
  getTranscriptSessionId(): string | undefined
  getTranscriptPath(): string | undefined
  getSessionName(): string | undefined
  getAgentId(): AgentId
  getStartedAt(): string
  getSessionDurationMs(): number
  getCwd(): string
  getWorktreeRoot(): string | undefined
  getEndpoint(): ChatEndpoint
  setEndpoint(endpoint: ChatEndpoint): void
  getCatalog(): ReadonlyArray<AvailableModelOption>
  getMode(): ExecutionMode
  getCloudAuth(): OpenAgentsStoredAuth | undefined
  updateSelection(input: {
    readonly endpoint: ChatEndpoint
    readonly catalog: ReadonlyArray<AvailableModelOption>
    readonly mode: ExecutionMode
    readonly cloudAuth?: OpenAgentsStoredAuth | undefined
  }): void
  cyclePrimaryModel(): CyclePrimaryModelResult
  getPermissionMode(): AgentPermissionMode
  setPermissionMode(mode: AgentPermissionMode): void
  getPermissionRules(): ReadonlyArray<PermissionRule>
  addPermissionRule(rule: PermissionRule): void
  addSessionAllowRule(toolName: string, pattern?: string): void
  getAdditionalDirs(): ReadonlyArray<string>
  addDirectory(dirPath: string): void
  getReasoningEffort(): ReasoningEffortProfile
  setReasoningEffort(effort: ReasoningEffortProfile): void
  getSubagentModel(): string | undefined
  setSubagentModel(model: string | undefined): void
  getPrefersReducedMotion(): boolean
  setPrefersReducedMotion(reduced: boolean): void
  getSessionColor(): SessionAccentColor | undefined
  setSessionColor(color: SessionAccentColor | undefined): void
  getOutputStyles(): ReadonlyArray<OutputStyleDefinition>
  getActiveOutputStyle(): string
  setOutputStyle(name: string): {
    readonly ok: boolean
    readonly style?: OutputStyleDefinition | undefined
    readonly message: string
  }
  isPersistentMode(): boolean
  isCoordinatorMode(): boolean
  isWorkspaceTrusted(): boolean
  hasActiveTurn(): boolean
  hasForegroundTask(): boolean
  promoteForegroundTask(): Promise<PromotedForegroundTaskResult | undefined>
  getStats(): ChatSessionStatsView
  getExportStats(): ChatSessionStatsView
  getExportHistory(): ReadonlyArray<ChatMessage>
  getCachedInputTokens(): number
  getEstimatedContextTokens(): number
  getEffectiveContextWindowTokens(): number
  getSubagentRegistry(): SubagentRegistryView
  getTaskRuntime(): TaskRuntimeView
  getTurnSnapshots(): TurnSnapshotStoreView
  getFileStateCache(): { clear(): void }
  getGoalStore(): {
    getGoal(): ThreadGoal | undefined
    setStatus(status: ThreadGoalStatus): void
  }
  getRsiStore(): {
    getLoop(): RsiSessionLoop | undefined
  }
  getTodoStore(): TodoStore
  getTaskDagStore(): TaskDagStore
  getTeamManager?(): ImplicitTeamManager | undefined
  getCommandRegistry(): {
    listDescriptors(): ReadonlyArray<CommandDescriptor>
    setSkills(skills: ReadonlyArray<DiscoveredSkillEntry>): void
  }
  getSlashCommandDescriptors(): ReadonlyArray<SlashCommandDescriptor>
  getSkills(): ReadonlyArray<DiscoveredSkillEntry>
  getSettingsCascade(): SettingsCascadeResult
  getSettingsWarnings(): ReadonlyArray<SettingsWarning>
  reloadSettingsCascade(): void
  reloadPlugins?(): unknown
  isPluginEnabled?(pluginId: string): boolean
  isBareModelMode?(): boolean
  getTools?(): ReadonlyArray<{ readonly name: string }>
  reloadHooks(): void
  getHookRunner?(): { getSnapshot(): ReadonlyArray<HookDefinition> } | undefined
  getCustomAgentProfiles(): ReadonlyArray<CustomAgentProfile>
  getWorkspaceInstructionFiles(): ReadonlyArray<DiscoveredInstructionFile>
  getContextBreakdown(): ContextBreakdownReport
  getLastDoctorReport(): DoctorReport | undefined
  runDoctorDiagnostics(): Promise<{ readonly report: DoctorReport }>
  getDecisionReceipts(): ReadonlyArray<DecisionAuditReceipt>
  getPolicyManifest(): PolicyManifest
  getComponentSpans(): ReadonlyArray<ComponentTraceSpan>
  handleInput(raw: string): SlashActionResult
  streamTurn(
    prompt: string,
    options?: {
      readonly signal?: AbortSignal | undefined
      readonly onApprovalRequest?: StructuredToolApprovalHandler | undefined
      readonly images?: ReadonlyArray<ChatImageAttachment> | undefined
    }
  ): Stream.Stream<ChatTurnEvent, ChatProviderError>
  evaluatePostTurnContinuation(delta: {
    readonly tokensDelta: number
    readonly elapsedSeconds: number
    readonly emptyResponse: boolean
    readonly wasInterrupted: boolean
  }): AutonomousContinuationStepView
  rewind(options?: {
    readonly selector?: RewindSelector | undefined
    readonly mode?: RewindMode | undefined
    readonly force?: boolean | undefined
  }): TurnRewindResult
  compactHistoryWithDecision(
    focus?: string,
    options?: {
      readonly driver?: "auto" | "shake" | "smolscan" | undefined
      readonly signal?: AbortSignal | undefined
    }
  ): Effect.Effect<{
    readonly beforeMessages: number
    readonly afterMessages: number
    readonly beforeTokens: number
    readonly afterTokens: number
    readonly summary: string
    readonly usedModel: boolean
  }>
  runForkedSkill(
    skillName: string,
    args?: string,
    options?: {
      readonly signal?: AbortSignal | undefined
      readonly onProgress?: ((detail: string) => void) | undefined
    }
  ): Effect.Effect<{
    readonly ok: boolean
    readonly content: string
    readonly preview: string
  }>
  runEphemeralSideQuery(
    question: string,
    options?: { readonly signal?: AbortSignal | undefined }
  ): Stream.Stream<ChatTurnEvent, ChatProviderError>
  sendSubagentFollowUp?:
    | ((
        subagentId: string,
        prompt: string,
        options?: {
          readonly signal?: AbortSignal | undefined
          readonly onProgress?: ((detail: string) => void) | undefined
        }
      ) => Effect.Effect<void, ChatProviderError>)
    | undefined
  bootLocalPsionicModel?:
    | ((
        spec: {
          readonly id: string
          readonly label: string
          readonly port: number
          readonly kind: string
        },
        options?: { readonly onProgress?: ((msg: string) => void) | undefined }
      ) => Promise<{
        readonly provider: string
        readonly baseUrl: string
        readonly model: string
        readonly contextWindowTokens?: number | undefined
      }>)
    | undefined
  ensureLocalPsionicPort?:
    | ((
        port: number,
        options?: { readonly onProgress?: ((msg: string) => void) | undefined }
      ) => Promise<
        | {
            readonly id: string
            readonly label: string
            readonly baseUrl: string
            readonly contextWindowTokens?: number | undefined
          }
        | undefined
      >)
    | undefined
  restoreLoadedSession(loaded: LoadedSession, writer?: SessionTranscriptWriter): void
  forkToTranscript(writer?: SessionTranscriptWriter): void
  setDynamicTools(tools: ReadonlyArray<WorkspaceTool>): void
  bindContainer(binding: unknown): void
  unbindContainer(): void
  prewarmPrefix(): void
  setAskUserQuestionHandler?(
    handler: ((req: AskUserQuestionRequest) => Promise<AskUserQuestionResponse>) | undefined
  ): void
  steerActiveForegroundSubagents?(prompt: string): number | Promise<number>
  appendBashEscapeContext?(entry: {
    readonly command: string
    readonly stdout: string
    readonly stderr: string
    readonly exitCode: number
  }): void
  disposeLsp(): void
  disposeTasks(): Promise<void>
  getLastTurnCapabilityProvenance?(): ReadonlyArray<CapabilityProvenanceItem>
  getDaemonSessionId?(): string
  getLatestAnalysisReport?(): TuiAnalysisReport | undefined
  subscribeAnalysis?(listener: (report: TuiAnalysisReport) => void): () => void
  getDayToDayState?(): TuiDayToDayState | undefined
  subscribeDayToDay?(listener: (state: TuiDayToDayState) => void): () => void
  getSessionGaCostUsd?(): number
  recordSessionGaCostUsd?(usd: number): void
  runPluginStudioWorkflow?(rawInput: string): Promise<{
    readonly kind: "drafted" | "confirmed" | "discarded" | "status" | "error"
    readonly text: string
    readonly actionCardTuiNode?: unknown | undefined
  }>
}

const PURPOSE_TRAILING_GLUE_WORDS = new Set([
  "a", "an", "and", "as", "at", "by", "for", "from", "in", "into", "of", "on", "or", "the", "to", "with"
])

function cleanPurposeSingleLine(raw: string): string {
  return raw
    .replace(/<think>[\s\S]*?<\/think>/gi, " ")
    .replace(/<think>[\s\S]*$/gi, " ")
    .trim()
    .replace(/\r?\n+/g, " ")
    .replace(/^[-*•\d.)\s]+/, "")
    .replace(/^(?:summary|activity|now|status|purpose|task|goal)\s*:\s*/i, "")
    .replace(/^["'`“”]+|["'`“”]+$/g, "")
    .replace(/\s+/g, " ")
    .replace(/[.!?:;,\s]+$/, "")
    .trim()
}

export function condensePurposeSummary(
  description: string,
  prompt?: string,
  maxWords: number = 5
): string {
  const primary = cleanPurposeSingleLine(description)
    .replace(/^(?:please\s+|can you\s+)/i, "")
    .trim()
  const source =
    primary.length > 0
      ? primary
      : cleanPurposeSingleLine((prompt ?? "").split(/[.!?\n]/)[0] ?? "")
          .replace(/^(?:please\s+|can you\s+)/i, "")
          .trim()
  if (source.length === 0) return "Delegated subtask"
  const words = source.split(/\s+/).filter((w) => w.length > 0)
  if (words.length <= maxWords) return words.join(" ")
  const sliced = words.slice(0, maxWords)
  while (sliced.length > 3) {
    const tail = sliced[sliced.length - 1]?.toLowerCase().replace(/[^a-z]/g, "") ?? ""
    if (!PURPOSE_TRAILING_GLUE_WORDS.has(tail)) break
    sliced.pop()
  }
  return sliced.join(" ").replace(/[,;:\-]+$/, "").trim()
}
