/**
 * Layer 2 — In-memory chat session state and Cloud + Local slash-command controller.
 */
import crypto from "node:crypto"
import { canonicalizeToolCallInput } from "@openagentsinc/agent/harness/loopBreaker.ts"
import {
  createQwen4WorkspaceContextTracker,
  forwardPsionicQwen4WorkspaceContext
} from "@openagentsinc/agent/providers/qwen4WorkspaceContext.ts"
import * as Effect from "effect/Effect"
import * as Match from "effect/Match"
import * as Option from "effect/Option"
import * as Queue from "effect/Queue"
import * as Schema from "effect/Schema"
import * as Stream from "effect/Stream"
import type { OpenAgentsStoredAuth } from "../auth/openagentsAuth.ts"
import { parseSlashCommand } from "../contracts/command.ts"
import { assembleToolPool, type ToolExecutionContext } from "../contracts/tool.ts"
import {
  buildDynamicSlashDescriptors,
  createSkillTool,
  discoverAllSkills,
  discoverCustomSlashCommands,
  expandCustomCommandPrompt,
  expandSkillPrompt,
  formatSkillsAndCommandsList,
  type DiscoveredCustomCommand,
  type DiscoveredSkillEntry
} from "../skills/discovery.ts"
import type { SessionContainerBinding } from "@openagentsinc/agent/sandbox/containerToolRouter.ts"
import { wrapWorkspaceToolsForContainer } from "../tools/containerTools.ts"
import { TodoStore, createTodoTools, createWebFetchTool } from "../tools/extraTools.ts"
import {
  LSP_TOOL_NAME,
  SessionLspBridge,
  createLspTool,
  extractMutatedFilePath
} from "../tools/lspTools.ts"
import {
  createDefaultWorkspaceTools,
  toWireToolDefinitions,
  type WorkspaceTool
} from "../tools/workspaceTools.ts"
import { parseExportArgs, type ExportFormat } from "./atif.ts"
import {
  AUTO_COMPACT_MAX_CONSECUTIVE_FAILURES,
  AUTO_COMPACT_RAPID_REFILL_LIMIT,
  AUTO_COMPACT_THRESHOLD_RATIO,
  compactConversationHistory,
  compactConversationWithDecision,
  compactForOverflowRecovery,
  estimateHistoryTokens,
  isContextOverflowError,
  repairToolPairInvariants,
  resolveModelContextWindowTokens,
  type CompactionResult,
  type DecisionCompactionResult
} from "./compaction.ts"
import {
  DECISION_USAGE,
  DEFAULT_DECISION_GATE_SETTINGS,
  DecisionAuditStore,
  evaluateEscalationDecision,
  evaluateToolSafetyDecision,
  formatDecisionStatus,
  resolveActiveDecisionEndpoint,
  type DecisionAuditReceipt,
  type DecisionGateSettings
} from "./decisionGate.ts"
import type { DecisionEndpoint } from "@openagentsinc/agent/providers/systemOneDecision.ts"
import {
  formatPolicyManifestSummary,
  formatPolicyTraceTable,
  type ComponentTraceSpan,
  type PolicyManifest
} from "../systemone/manifest.ts"
import {
  DEFAULT_CONTAINER_TACTIC_PROFILE,
  collectContainerVerificationEvidence,
  evaluateContainerPhaseTactic,
  judgeContainerRequirementsDecision,
  parseContainerTacticProfile,
  tacticEnablesHybridDelegate,
  tacticEnablesPhaseEffort,
  tacticEnablesVerifyRepair,
  type ContainerTacticProfile
} from "../systemone/containerTactics.ts"
import { attachConcurrentTurnMonitor } from "../systemone/monitor.ts"
import { routeTaskExecution, type TaskRouteDecision } from "../systemone/router.ts"
import {
  DEFAULT_MAX_REPAIR_PASSES,
  judgeRequirementsDecision,
  type VerificationJudgeResult
} from "../systemone/verification.ts"
import {
  CALL_DYNAMIC_TOOL_NAME,
  DEFERRED_TOOL_DIRECT_ATTACH_LIMIT,
  buildHeadlessSystemPrompt,
  createDeferredDynamicTools,
  discoverSubdirectoryGotchas,
  formatCompactionImmuneGotchasBlock,
  formatDynamicToolCatalogBlock,
  parseDeferredToolInvocation,
  partitionToolSurface,
  selectDynamicToolsDecision,
  selectRelevantGotchasDecision,
  type DiscoveredGotchaFile,
  type ToolSurfaceMode
} from "../systemone/toolSurface.ts"
import { buildTurnBriefing, type TurnBriefingResult } from "../systemone/turnBriefing.ts"
import {
  buildActiveGoalSystemContext,
  buildGoalBudgetLimitPrompt,
  buildGoalContinuationPrompt,
  buildGoalObjectiveUpdatedPrompt,
  buildPersistentFollowUpPrompt,
  buildPersistentModeInstructions,
  createGoalTools,
  DEFAULT_MAX_GOAL_CONTINUATIONS,
  formatGoalStatusLabel,
  formatGoalSummary,
  GOAL_USAGE,
  GoalStore,
  parseGoalBudget,
  type ThreadGoal
} from "./goalMode.ts"
import {
  buildActiveRsiSystemContext,
  buildRsiBudgetLimitPrompt,
  buildRsiContinuationPrompt,
  buildRsiMinePrompt,
  buildRsiSingleShiftPrompt,
  buildRsiStartPrompt,
  createRsiTools,
  formatRsiScorecard,
  formatRsiSummary,
  parseRsiCommand,
  RSI_USAGE,
  RsiLoopStore,
  type RsiCloudVerb,
  type RsiSessionLoop
} from "./rsiMode.ts"
import {
  discoverWorkspaceInstructions,
  expandPromptFileMentions,
  formatWorkspaceInstructionsBlock,
  type DiscoveredInstructionFile
} from "./instructions.ts"
import type { InstalledLocalPsionicModel } from "./localPsionic.ts"
import {
  AgentPermissionMode,
  enforcePermissionFloor,
  formatPermissionModeLabel,
  isMutatingToolName,
  type ToolApprovalHandler
} from "./permissions.ts"
import {
  buildDefaultSystemPrompt,
  buildOpenAgentsCloudEndpoint,
  ChatProviderError,
  ChatTurnEvent,
  DEFAULT_DECODER_HARNESS_PROFILE,
  DEFAULT_REASONING_EFFORT,
  DecoderHarnessProfile,
  isLocalPsionicQwen4Endpoint,
  matchCatalogModel,
  OPENAGENTS_CARBON_MODEL_ID,
  OPENAGENTS_NEON_MODEL_ID,
  optionToEndpoint,
  prewarmPsionicQwen4Prefix,
  PSIONIC_SYSTEM_PROMPT_DYNAMIC_BOUNDARY,
  ReasoningEffortProfile,
  resolveKnownCloudModel,
  type AvailableModelOption,
  type ChatEndpoint,
  type ChatHarnessMetrics,
  type ChatMessage,
  type ChatToolCall,
  type ChatTurnMetrics,
  type ChatUsage,
  type ExecutionMode,
  streamChatTurn
} from "./provider.ts"
import {
  AGENT_TOOL_NAME,
  SubagentRegistry,
  createSubagentTool,
  isSubagentTool,
  resolveSubagentEndpoint,
  type PsionicParentForkSnapshot
} from "./subagent.ts"
import { checkWorktreeToolConfinement } from "./worktreeIsolation.ts"
import {
  ContentReplacementState,
  DEFAULT_ROUND_AGGREGATE_OUTPUT_CHARS,
  MAX_TOOL_CONCURRENCY,
  partitionToolCalls,
  spillToolOutputIfNeeded,
  type ToolCallBatch
} from "./toolOutputSpill.ts"
import {
  listSavedSessions,
  type LoadedSession,
  type SessionTranscriptWriter
} from "./transcript.ts"

export {
  ContentReplacementState,
  MAX_TOOL_CONCURRENCY,
  partitionToolCalls,
  spillToolOutputIfNeeded,
  type ToolCallBatch
}

const DEFAULT_MAX_TOOL_ROUNDS = Number.POSITIVE_INFINITY
const ZERO_MATCH_WARN_THRESHOLD = 3
const TWO_CONSECUTIVE_TOOL_ERRORS_NOTE =
  "\nNote: Two consecutive tool calls failed. Stop retrying the same failing approach — diagnose the underlying error from the output above and try a different step."

function mergeHarnessMetrics(
  prev: ChatHarnessMetrics | undefined,
  next: ChatHarnessMetrics
): ChatHarnessMetrics {
  if (!prev) return next
  interface MutableMergedHarness {
    profile: string
    steps?: number
    loopsCaught: number
    rewinds: number
    indentMasks: number
    closeNudges: number
    minPActive?: boolean
    closePeakProb?: number
    marginEma?: number
    gdnMinRank?: number
    gdnOscMax?: number
  }
  const merged: MutableMergedHarness = {
    profile: next.profile,
    loopsCaught: prev.loopsCaught + next.loopsCaught,
    rewinds: prev.rewinds + next.rewinds,
    indentMasks: prev.indentMasks + next.indentMasks,
    closeNudges: prev.closeNudges + next.closeNudges
  }
  if (prev.steps !== undefined || next.steps !== undefined) {
    merged.steps = (prev.steps ?? 0) + (next.steps ?? 0)
  }
  const minPActive = next.minPActive ?? prev.minPActive
  if (minPActive !== undefined) merged.minPActive = minPActive
  if (prev.closePeakProb !== undefined && next.closePeakProb !== undefined) {
    merged.closePeakProb = Math.max(prev.closePeakProb, next.closePeakProb)
  } else if (next.closePeakProb !== undefined) {
    merged.closePeakProb = next.closePeakProb
  } else if (prev.closePeakProb !== undefined) {
    merged.closePeakProb = prev.closePeakProb
  }
  const marginEma = next.marginEma ?? prev.marginEma
  if (marginEma !== undefined) merged.marginEma = marginEma
  if (prev.gdnMinRank !== undefined && next.gdnMinRank !== undefined) {
    merged.gdnMinRank = Math.min(prev.gdnMinRank, next.gdnMinRank)
  } else if (next.gdnMinRank !== undefined) {
    merged.gdnMinRank = next.gdnMinRank
  } else if (prev.gdnMinRank !== undefined) {
    merged.gdnMinRank = prev.gdnMinRank
  }
  if (prev.gdnOscMax !== undefined && next.gdnOscMax !== undefined) {
    merged.gdnOscMax = Math.max(prev.gdnOscMax, next.gdnOscMax)
  } else if (next.gdnOscMax !== undefined) {
    merged.gdnOscMax = next.gdnOscMax
  } else if (prev.gdnOscMax !== undefined) {
    merged.gdnOscMax = prev.gdnOscMax
  }
  return merged
}

const GrepArgsMetaJson = Schema.fromJsonString(
  Schema.Struct({
    pattern: Schema.optionalKey(Schema.String),
    query: Schema.optionalKey(Schema.String),
    include: Schema.optionalKey(Schema.String),
    glob: Schema.optionalKey(Schema.String),
    path: Schema.optionalKey(Schema.String),
    case_sensitive: Schema.optionalKey(Schema.Boolean)
  })
)

const JsonRecordSchema = Schema.fromJsonString(Schema.Record(Schema.String, Schema.Json))

function canonicalizeToolArgs(toolName: string, raw: string): string {
  const trimmed = raw.trim()
  if (trimmed.length === 0) return "{}"
  const decoded = Schema.decodeOption(JsonRecordSchema)(trimmed)
  if (Option.isNone(decoded)) return trimmed
  return canonicalizeToolCallInput(toolName, decoded.value)
}

interface ParsedGrepMeta {
  readonly query: string
  readonly isUnfiltered: boolean
}

function parseGrepMeta(raw: string): ParsedGrepMeta | undefined {
  const decoded = Schema.decodeOption(GrepArgsMetaJson)(raw.trim() || "{}")
  if (Option.isNone(decoded)) return undefined
  const q = (decoded.value.pattern ?? decoded.value.query)?.trim().toLowerCase()
  if (!q || q.length === 0) return undefined
  const filter = decoded.value.include ?? decoded.value.glob
  const hasGlob = Boolean(filter && filter.trim().length > 0)
  const hasSubpath = Boolean(
    decoded.value.path && decoded.value.path.trim().length > 0 && decoded.value.path.trim() !== "."
  )
  return {
    query: q,
    isUnfiltered: !hasGlob && !hasSubpath && decoded.value.case_sensitive !== true
  }
}

export interface EnablePersistentResult {
  readonly enabled: boolean
  readonly changed: boolean
}

export interface DisablePersistentResult {
  readonly enabled: boolean
  readonly restoredEffort?: ReasoningEffortProfile | undefined
}

export interface ChatSessionStats {
  readonly turns: number
  readonly totalInputTokens: number
  readonly totalOutputTokens: number
}

export type SlashActionResult =
  | {
      readonly kind: "output"
      readonly text: string
      readonly switchedEndpoint?: ChatEndpoint | undefined
      readonly switchedSubagentModel?: string | undefined
      readonly switchedSubagentEffort?: string | undefined
      readonly switchedHarness?: DecoderHarnessProfile | undefined
      readonly switchedEffort?: ReasoningEffortProfile | undefined
    }
  | { readonly kind: "clear"; readonly text: string }
  | {
      readonly kind: "boot-local-psionic"
      readonly option: AvailableModelOption
      readonly spec: InstalledLocalPsionicModel
    }
  | { readonly kind: "login-browser"; readonly provider?: string | undefined }
  | { readonly kind: "login-email-start"; readonly email: string }
  | { readonly kind: "login-email-verify"; readonly email: string; readonly code: string }
  | { readonly kind: "login-api-key"; readonly apiKey: string }
  | { readonly kind: "logout" }
  | { readonly kind: "whoami" }
  | { readonly kind: "switch-mode"; readonly mode: ExecutionMode }
  | { readonly kind: "resume"; readonly selector?: string | undefined }
  | { readonly kind: "tbench"; readonly rawCommand: string }
  | { readonly kind: "compact"; readonly focus?: string | undefined }
  | { readonly kind: "diff"; readonly staged: boolean }
  | { readonly kind: "fork" }
  | {
      readonly kind: "export"
      readonly outputPath?: string | undefined
      readonly format?: ExportFormat | undefined
      readonly redact: boolean
      readonly allSubagents: boolean
      readonly force: boolean
    }
  | { readonly kind: "theme"; readonly name: "dark" | "light" | "none" }
  | {
      readonly kind: "mcp"
      readonly action: "status" | "connect" | "disconnect" | "refresh"
      readonly target?: string | undefined
    }
  | { readonly kind: "checkpoint-save"; readonly label?: string | undefined }
  | { readonly kind: "checkpoint-list" }
  | { readonly kind: "checkpoint-undo"; readonly checkpointId?: string | undefined }
  | {
      readonly kind: "permission-changed"
      readonly mode: AgentPermissionMode
      readonly text: string
    }
  | {
      readonly kind: "goal-run"
      readonly prompt: string
      readonly goal: ThreadGoal
      readonly notice: string
    }
  | {
      readonly kind: "rsi-run"
      readonly prompt: string
      readonly loop?: RsiSessionLoop | undefined
      readonly notice: string
    }
  | {
      readonly kind: "rsi-cloud-action"
      readonly verb: RsiCloudVerb
      readonly loopRef?: string | undefined
      readonly capUsdMicros?: number | undefined
      readonly capFormatted?: string | undefined
    }
  | {
      readonly kind: "persistent-changed"
      readonly enabled: boolean
      readonly text: string
    }
  | { readonly kind: "exit" }
  | { readonly kind: "prompt"; readonly prompt: string }

export type AutonomousContinuationStep =
  | { readonly kind: "stop"; readonly reason: string }
  | { readonly kind: "goal-continuation"; readonly prompt: string; readonly goal: ThreadGoal }
  | { readonly kind: "goal-budget-wrapup"; readonly prompt: string; readonly goal: ThreadGoal }
  | { readonly kind: "rsi-continuation"; readonly prompt: string; readonly loop: RsiSessionLoop }
  | { readonly kind: "rsi-budget-wrapup"; readonly prompt: string; readonly loop: RsiSessionLoop }
  | { readonly kind: "persistent-followup"; readonly prompt: string }

export interface RoundEffortState {
  readonly baseEffort: ReasoningEffortProfile
  readonly round: number
  readonly synthesisMode: "normal" | "notice" | "hard-none"
  readonly consecutiveToolErrors: number
  readonly lastRoundHadReadOrSearch: boolean
  readonly lastRoundMutated: boolean
  readonly lastRoundBashFailed: boolean
}

export function resolveRoundReasoningEffort(state: RoundEffortState): ReasoningEffortProfile {
  if (state.baseEffort !== "auto") {
    if (state.consecutiveToolErrors >= 1 && state.baseEffort === "low") {
      return "medium"
    }
    return state.baseEffort
  }
  if (state.synthesisMode !== "normal") {
    return "low"
  }
  if (state.consecutiveToolErrors >= 2) {
    return "high"
  }
  if (state.consecutiveToolErrors >= 1 || state.lastRoundBashFailed) {
    return "medium"
  }
  if (state.round === 0 || state.lastRoundMutated) {
    return "low"
  }
  if (state.lastRoundHadReadOrSearch) {
    return "medium"
  }
  return "low"
}

export interface ChatSessionOptions {
  readonly depth?: number | undefined
  readonly maxToolRounds?: number | undefined
  readonly enableSubagents?: boolean | undefined
  readonly decoderHarness?: DecoderHarnessProfile | undefined
  readonly reasoningEffort?: ReasoningEffortProfile | undefined
  readonly subagentModel?: string | undefined
  readonly subagentEffort?: ReasoningEffortProfile | undefined
  readonly persistentMode?: boolean | undefined
  readonly maxGoalContinuations?: number | undefined
  readonly homeDir?: string | undefined
  readonly persistGoal?: boolean | undefined
  readonly decisionSettings?: Partial<DecisionGateSettings> | undefined
  readonly containerTacticProfile?: ContainerTacticProfile | undefined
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
  readonly initialHistory?: ReadonlyArray<ChatMessage> | undefined
  readonly worktreeRoot?: string | undefined
}

export class ChatSession {
  private endpoint: ChatEndpoint
  private readonly explicitSystemPrompt: string | undefined
  private catalog: ReadonlyArray<AvailableModelOption>
  private mode: ExecutionMode
  private decoderHarness: DecoderHarnessProfile
  private reasoningEffort: ReasoningEffortProfile
  private effortBeforePersistent: ReasoningEffortProfile | undefined
  private persistentMode: boolean
  private readonly maxGoalContinuations: number
  private persistentFollowUpTurns = 0
  private subagentModel: string | undefined
  private subagentEffort: ReasoningEffortProfile | undefined
  private cloudAuth: OpenAgentsStoredAuth | undefined
  private containerBinding: SessionContainerBinding | null = null
  private readonly baseTools: ReadonlyArray<WorkspaceTool>
  private readonly tools: ReadonlyArray<WorkspaceTool>
  private dynamicTools: ReadonlyArray<WorkspaceTool> = []
  private readonly cwd: string
  private transcript: SessionTranscriptWriter | undefined
  private readonly depth: number
  private readonly maxToolRounds: number
  private readonly subagents: SubagentRegistry
  private readonly todoStore: TodoStore
  private readonly lspBridge: SessionLspBridge
  private readonly goalStore: GoalStore
  private readonly rsiStore: RsiLoopStore
  private readonly decisionStore: DecisionAuditStore
  private decisionSettings: DecisionGateSettings
  private containerTacticProfile: ContainerTacticProfile
  private lastDecisionEndpoint: DecisionEndpoint | undefined
  private lastTurnBriefing: TurnBriefingResult | undefined
  private lastTaskRoute: TaskRouteDecision | undefined
  private verificationRepairCount = 0
  private toolSurfaceMode: ToolSurfaceMode = "lean"
  private readonly headlessMode: boolean
  private pinnedGotchas: ReadonlyArray<DiscoveredGotchaFile> = []
  private permissionMode: AgentPermissionMode = "auto"
  private readonly permissionModeFloor: AgentPermissionMode | undefined
  private readonly worktreeRoot: string | undefined
  private readonly homeDir: string | undefined
  private readonly sessionApprovedTools = new Set<string>()
  private readonly workspaceInstructions: ReadonlyArray<DiscoveredInstructionFile>
  private readonly skills: ReadonlyArray<DiscoveredSkillEntry>
  private readonly customCommands: ReadonlyArray<DiscoveredCustomCommand>
  private readonly workspaceContext = createQwen4WorkspaceContextTracker()
  private readonly workspaceSessionId: string
  private readonly spillSessionId: string
  private readonly spillBaseTmpDir: string | undefined
  private readonly contentReplacementState: ContentReplacementState
  private history: Array<ChatMessage> = []
  private turns = 0
  private totalInputTokens = 0
  private totalOutputTokens = 0
  private readonly contextWindowTokensOverride: number | undefined
  private learnedContextWindowTokens: number | undefined
  private consecutiveCompactionFailures = 0
  private rapidCompactionCount = 0
  private lastCompactedAtTurn = -10

  constructor(
    endpoint: ChatEndpoint,
    systemPrompt?: string,
    catalog: ReadonlyArray<AvailableModelOption> = [],
    mode: ExecutionMode = "auto",
    cloudAuth?: OpenAgentsStoredAuth,
    tools: ReadonlyArray<WorkspaceTool> = createDefaultWorkspaceTools(),
    cwd: string = process.cwd(),
    transcript?: SessionTranscriptWriter,
    sessionOptionsOrHarness?: ChatSessionOptions | DecoderHarnessProfile
  ) {
    const sessionOptions: ChatSessionOptions | undefined =
      typeof sessionOptionsOrHarness === "string" ? undefined : sessionOptionsOrHarness
    const decoderHarness: DecoderHarnessProfile =
      typeof sessionOptionsOrHarness === "string"
        ? sessionOptionsOrHarness
        : (sessionOptions?.decoderHarness ?? DEFAULT_DECODER_HARNESS_PROFILE)
    const reasoningEffort: ReasoningEffortProfile =
      sessionOptions?.reasoningEffort ?? DEFAULT_REASONING_EFFORT
    this.endpoint = endpoint
    this.cwd = cwd
    this.explicitSystemPrompt = systemPrompt
    this.catalog = catalog
    this.mode = mode
    this.decoderHarness = decoderHarness
    this.reasoningEffort = reasoningEffort
    this.persistentMode = sessionOptions?.persistentMode === true
    this.maxGoalContinuations =
      sessionOptions?.maxGoalContinuations ?? DEFAULT_MAX_GOAL_CONTINUATIONS
    const normalizedSubagent = sessionOptions?.subagentModel?.trim()
    this.subagentModel =
      normalizedSubagent &&
      normalizedSubagent.length > 0 &&
      normalizedSubagent.toLowerCase() !== "inherit"
        ? normalizedSubagent
        : undefined
    this.subagentEffort = sessionOptions?.subagentEffort
    this.cloudAuth = cloudAuth
    const wrappedTools = wrapWorkspaceToolsForContainer(tools, () => this.containerBinding)
    this.baseTools = wrappedTools
    this.transcript = transcript
    this.workspaceSessionId = transcript?.sessionId ?? "psionic-session"
    this.spillSessionId = transcript?.sessionId ?? `psionic-${crypto.randomBytes(6).toString("hex")}`
    this.spillBaseTmpDir = sessionOptions?.spillBaseTmpDir
    this.contentReplacementState =
      sessionOptions?.contentReplacementState ?? new ContentReplacementState()
    this.depth = sessionOptions?.depth ?? 0
    this.maxToolRounds =
      sessionOptions?.maxToolRounds !== undefined &&
      Number.isFinite(sessionOptions.maxToolRounds) &&
      sessionOptions.maxToolRounds > 0
        ? Math.round(sessionOptions.maxToolRounds)
        : DEFAULT_MAX_TOOL_ROUNDS
    this.contextWindowTokensOverride = sessionOptions?.contextWindowTokens
    this.subagents = new SubagentRegistry()
    this.todoStore = new TodoStore()
    this.lspBridge = sessionOptions?.lspBridge ?? new SessionLspBridge(this.cwd)
    this.goalStore = new GoalStore({
      sessionId: this.workspaceSessionId,
      homeDir: sessionOptions?.homeDir,
      persist: this.depth === 0 && sessionOptions?.persistGoal !== false && transcript !== undefined
    })
    this.rsiStore = new RsiLoopStore({
      sessionId: this.workspaceSessionId,
      homeDir: sessionOptions?.homeDir,
      persist: this.depth === 0 && sessionOptions?.persistGoal !== false && transcript !== undefined
    })
    this.decisionStore = new DecisionAuditStore(128, sessionOptions?.policyManifest)
    this.decisionSettings = {
      ...DEFAULT_DECISION_GATE_SETTINGS,
      ...sessionOptions?.decisionSettings
    }
    this.containerTacticProfile =
      sessionOptions?.containerTacticProfile ??
      parseContainerTacticProfile(
        process.env["PSIONIC_TBENCH_NEMOTRON_TACTIC"],
        DEFAULT_CONTAINER_TACTIC_PROFILE
      )
    this.toolSurfaceMode = sessionOptions?.toolSurfaceMode ?? "lean"
    this.headlessMode = sessionOptions?.headless === true
    this.homeDir = sessionOptions?.homeDir
    this.worktreeRoot = sessionOptions?.worktreeRoot
    this.permissionModeFloor = sessionOptions?.permissionModeFloor
    this.permissionMode = enforcePermissionFloor(
      this.permissionModeFloor ?? "auto",
      sessionOptions?.permissionMode ?? this.permissionModeFloor ?? "auto"
    )
    if (sessionOptions?.initialHistory && sessionOptions.initialHistory.length > 0) {
      this.history = sessionOptions.initialHistory.map((m) => ({
        ...m,
        ...(m.toolCalls ? { toolCalls: m.toolCalls.map((tc) => ({ ...tc })) } : {})
      }))
    }
    if (
      this.goalStore.getGoal()?.status === "active" ||
      this.rsiStore.getLoop()?.status === "active"
    ) {
      this.persistentMode = true
    }
    this.workspaceInstructions =
      this.depth === 0 && systemPrompt === undefined ? discoverWorkspaceInstructions(this.cwd) : []
    this.skills =
      sessionOptions?.inheritedSkills !== undefined
        ? sessionOptions.inheritedSkills
        : discoverAllSkills(this.cwd, { homeDir: sessionOptions?.homeDir })
    this.customCommands = this.depth === 0 ? discoverCustomSlashCommands(this.cwd) : []

    const extraBuiltins: Array<WorkspaceTool> = []
    if (this.depth === 0) {
      if (!tools.some((t) => t.name === "todowrite")) {
        extraBuiltins.push(...createTodoTools(this.todoStore))
      }
      if (!tools.some((t) => t.name === "webfetch")) {
        extraBuiltins.push(createWebFetchTool())
      }
      if (!tools.some((t) => t.name === LSP_TOOL_NAME)) {
        extraBuiltins.push(createLspTool(this.lspBridge))
      }
      if (!tools.some((t) => t.name === "get_goal")) {
        extraBuiltins.push(...createGoalTools(this.goalStore, () => this.persistentMode))
      }
      if (!tools.some((t) => t.name === "rsi_loop_state")) {
        extraBuiltins.push(
          ...createRsiTools({
            store: this.rsiStore,
            getCloudAuth: () => this.cloudAuth,
            getCwd: () => this.cwd
          })
        )
      }
    }
    if (this.skills.length > 0 && !tools.some((t) => t.name === "skill")) {
      extraBuiltins.push(createSkillTool(this.skills))
    }

    const shouldAttachAgent =
      this.depth === 0 &&
      sessionOptions?.enableSubagents !== false &&
      !tools.some((tool) => tool.name === AGENT_TOOL_NAME)

    if (shouldAttachAgent) {
      const subagentTool = createSubagentTool({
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
        getPermissionMode: () => this.permissionMode,
        getParentTranscript: () => this.transcript,
        getHomeDir: () => this.homeDir,
        getParentForkSnapshot: () => ({
          provider: this.endpoint.provider,
          model: this.endpoint.model,
          baseUrl: this.endpoint.baseUrl,
          systemPrompt: this.getSystemPrompt(),
          messages: this.history.map((m) => ({
            ...m,
            ...(m.toolCalls ? { toolCalls: m.toolCalls.map((tc) => ({ ...tc })) } : {})
          }))
        }),
        getCwd: () => this.cwd,
        getDepth: () => this.depth,
        getEvidenceBriefing: () => {
          const parts: Array<string> = []
          if (this.lastTurnBriefing && this.lastTurnBriefing.briefingBlock.length > 0) {
            parts.push(this.lastTurnBriefing.briefingBlock)
          }
          const gotchas = formatCompactionImmuneGotchasBlock(this.pinnedGotchas)
          if (gotchas.length > 0) parts.push(gotchas)
          return parts.length > 0 ? parts.join("\n\n") : undefined
        },
        registry: this.subagents,
        createChildSession: (input) =>
          new ChatSession(
            input.endpoint,
            input.systemPrompt,
            input.catalog,
            input.mode,
            this.cloudAuth,
            input.tools,
            input.cwd,
            input.transcript,
            {
              depth: input.depth,
              maxToolRounds: input.maxToolRounds,
              enableSubagents: false,
              reasoningEffort: input.reasoningEffort,
              contentReplacementState: this.contentReplacementState.clone(),
              spillBaseTmpDir: this.spillBaseTmpDir,
              lspBridge: this.lspBridge,
              permissionMode: input.permissionMode,
              permissionModeFloor: input.permissionMode,
              inheritedSkills: input.skills,
              initialHistory: input.initialHistory,
              worktreeRoot: input.worktreeRoot,
              homeDir: this.homeDir
            }
          )
      })
      extraBuiltins.push(subagentTool)
    }

    this.tools = assembleToolPool([...wrappedTools, ...extraBuiltins])
  }

  private getActiveModelLabel(): string | undefined {
    const hit = this.catalog.find(
      (opt) => opt.id === this.endpoint.model && opt.baseUrl === this.endpoint.baseUrl
    )
    if (hit) return hit.label
    if (this.endpoint.provider === "psionic-pq4a" || this.endpoint.model === "local/pq4a") {
      return "PQ4A — Psionic Qwen 4 Abliterated (35B-A3B MoE + v24_L11_24 surgical LoRA on local Apple Silicon Metal)"
    }
    return undefined
  }

  private getAvailableCloudSubagentModels(): ReadonlyArray<string> {
    if (this.mode === "local") return []
    const cloudModels = this.catalog.filter(
      (m) => m.status === "cloud" && m.provider === "openagents"
    )
    const ids = new Set<string>()
    for (const m of cloudModels) {
      if (m.id === OPENAGENTS_NEON_MODEL_ID) {
        ids.add(`${OPENAGENTS_NEON_MODEL_ID} (alias: neon)`)
      } else if (m.id === OPENAGENTS_CARBON_MODEL_ID) {
        ids.add(`${OPENAGENTS_CARBON_MODEL_ID} (alias: carbon)`)
      }
    }
    if (ids.size === 0 && this.cloudAuth) {
      ids.add(`${OPENAGENTS_NEON_MODEL_ID} (alias: neon)`)
      ids.add(`${OPENAGENTS_CARBON_MODEL_ID} (alias: carbon)`)
    }
    return [...ids]
  }

  private getSystemPrompt(): string {
    if (this.explicitSystemPrompt !== undefined) {
      return this.explicitSystemPrompt
    }
    const identity = {
      model: this.endpoint.model,
      provider: this.endpoint.provider,
      label: this.getActiveModelLabel(),
      mode: this.mode,
      baseUrl: this.endpoint.baseUrl,
      decoderHarness: this.decoderHarness,
      reasoningEffort: this.reasoningEffort,
      subagentModel: this.subagentModel,
      subagentEffort: this.subagentEffort,
      availableCloudSubagentModels: this.getAvailableCloudSubagentModels()
    }
    const base = this.headlessMode
      ? buildHeadlessSystemPrompt(this.cwd, identity)
      : buildDefaultSystemPrompt(this.cwd, identity)
    const sections: Array<string> = [base]
    const instructionsBlock = formatWorkspaceInstructionsBlock(this.workspaceInstructions)
    if (instructionsBlock.length > 0) {
      sections.push(instructionsBlock)
    }
    const gotchasBlock = formatCompactionImmuneGotchasBlock(this.pinnedGotchas)
    if (gotchasBlock.length > 0) {
      sections.push(gotchasBlock)
    }
    const dynamicCatalogBlock = formatDynamicToolCatalogBlock(this.dynamicTools)
    if (dynamicCatalogBlock.length > 0) {
      sections.push(dynamicCatalogBlock)
    }
    if (this.persistentMode) {
      sections.push(buildPersistentModeInstructions())
    }
    const activeGoal = this.goalStore.getGoal()
    if (activeGoal && activeGoal.status !== "complete") {
      sections.push(buildActiveGoalSystemContext(activeGoal))
    }
    const activeRsi = this.rsiStore.getLoop()
    if (activeRsi && activeRsi.status !== "complete") {
      sections.push(buildActiveRsiSystemContext(activeRsi))
    }
    if (this.containerBinding) {
      sections.push(
        [
          "[Active Terminal-Bench Container]",
          `- Container: ${this.containerBinding.containerName}${this.containerBinding.taskSlug ? ` (task: ${this.containerBinding.taskSlug})` : ""}`,
          `- Workdir: ${this.containerBinding.containerWorkdir}`,
          "- All workspace tools (`bash`, `read`, `list`, `glob`, `grep`, `write`, `edit`) execute directly inside this isolated Linux container.",
          "- The official verifier tests are NOT mounted inside this container — do not search `/` for hidden test files. Move promptly from inspection to writing/editing target files, and verify with a reusable self-test script under `/tmp` (leave `/app` clean of temporary files)."
        ].join("\n")
      )
    }
    return sections.join("\n\n")
  }

  getWorkspaceInstructionFiles(): ReadonlyArray<DiscoveredInstructionFile> {
    return this.workspaceInstructions
  }

  getTranscriptPath(): string | undefined {
    return this.transcript?.filePath
  }

  getTranscriptSessionId(): string | undefined {
    return this.transcript?.sessionId
  }

  bindContainer(binding: SessionContainerBinding): void {
    this.containerBinding = binding
  }

  unbindContainer(): void {
    this.containerBinding = null
  }

  getContainerBinding(): SessionContainerBinding | null {
    return this.containerBinding
  }

  getTools(): ReadonlyArray<WorkspaceTool> {
    if (this.dynamicTools.length === 0) return this.tools
    return [...this.tools, ...this.dynamicTools]
  }

  /**
   * Tools actually sent on the wire (system prompt + tool definitions) for a turn.
   *
   * Filters out ONLY inactive goal tools (get_goal/create_goal/update_goal when
   * neither persistent mode nor an active goal) and inactive RSI tools
   * (rsi_loop_state/rsi_record_experiment/rsi_update_loop/rsi_cloud when no loop
   * is active). All core tools (read, list, glob, grep, write, edit, bash,
   * env_info, agent, todowrite, todoread, webfetch, skill) stay always visible.
   *
   * This cuts ~5,641 chars (~1,500 tokens ≈ 25% of every prompt & KV cache) on
   * sessions without an active goal/RSI loop, while `getTools()` still returns
   * ALL tools so every unit test and toolMap lookup keeps working.
   */
  private resolveTurnToolSurface(): {
    readonly visibleTools: ReadonlyArray<WorkspaceTool>
    readonly dynamicToolCandidates: ReadonlyArray<WorkspaceTool>
    readonly deferredCandidatePool: ReadonlyArray<WorkspaceTool>
    readonly toolMap: ReadonlyMap<string, WorkspaceTool>
  } {
    const allActive = this.getTools()
    const partition = partitionToolSurface(allActive, {
      surfaceMode: this.toolSurfaceMode,
      goalActive: this.goalStore.getGoal() !== undefined,
      rsiActive: this.rsiStore.getLoop() !== undefined,
      persistentActive: this.persistentMode,
      depth: this.depth
    })
    const filterForSession = (list: ReadonlyArray<WorkspaceTool>): ReadonlyArray<WorkspaceTool> => {
      let filtered =
        this.permissionMode === "plan"
          ? list.filter((t) => t.readOnly || t.name === AGENT_TOOL_NAME)
          : list
      if (this.containerBinding !== null) {
        filtered = filtered.filter((t) => t.name !== "web_fetch" && t.name !== LSP_TOOL_NAME)
      }
      return filtered
    }
    const visibleBase = filterForSession(partition.alwaysVisible)
    const deferredCandidatePool =
      this.containerBinding !== null
        ? partition.dynamicCandidates.filter((t) => t.name !== "web_fetch" && t.name !== LSP_TOOL_NAME)
        : partition.dynamicCandidates
    const dynamicToolCandidates = filterForSession(partition.dynamicCandidates)
    const toolMap = new Map<string, WorkspaceTool>(allActive.map((t) => [t.name, t]))

    let visibleTools: ReadonlyArray<WorkspaceTool> = visibleBase
    if (this.depth === 0 && this.dynamicTools.length > 0 && deferredCandidatePool.length > 0) {
      const deferredProxies = createDeferredDynamicTools(() => deferredCandidatePool)
      const existingNames = new Set(visibleBase.map((t) => t.name))
      const appended: Array<WorkspaceTool> = [...visibleBase]
      for (const proxy of deferredProxies) {
        toolMap.set(proxy.name, proxy)
        if (!existingNames.has(proxy.name)) {
          appended.push(proxy)
          existingNames.add(proxy.name)
        }
      }
      visibleTools = appended
    }

    return {
      visibleTools,
      dynamicToolCandidates,
      deferredCandidatePool,
      toolMap
    }
  }

  private getVisibleTools(): ReadonlyArray<WorkspaceTool> {
    return this.resolveTurnToolSurface().visibleTools
  }

  getToolSurfaceMode(): ToolSurfaceMode {
    return this.toolSurfaceMode
  }

  setToolSurfaceMode(mode: ToolSurfaceMode): ToolSurfaceMode {
    this.toolSurfaceMode = mode
    return this.toolSurfaceMode
  }

  getPinnedGotchas(): ReadonlyArray<DiscoveredGotchaFile> {
    return this.pinnedGotchas
  }

  setDynamicTools(tools: ReadonlyArray<WorkspaceTool>): void {
    this.dynamicTools = [...tools].sort((a, b) => a.name.localeCompare(b.name))
  }

  getDynamicSlashCommands() {
    return buildDynamicSlashDescriptors(this.skills, this.customCommands)
  }

  getSubagentRegistry(): SubagentRegistry {
    return this.subagents
  }

  getTodoStore(): TodoStore {
    return this.todoStore
  }

  getLspBridge(): SessionLspBridge {
    return this.lspBridge
  }

  disposeLsp(): void {
    this.lspBridge.dispose()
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
    this.decisionSettings = { ...this.decisionSettings, ...patch }
    if (patch.explicitBaseUrl !== undefined) {
      this.lastDecisionEndpoint = undefined
    }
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
    const self = this
    return Effect.gen(function* () {
      const endpoint = self.decisionSettings.enabled
        ? yield* resolveActiveDecisionEndpoint(self.decisionSettings, {
            cloudOrigin: self.cloudAuth?.origin,
            cloudApiKey: self.cloudAuth?.accessToken
          })
        : undefined
      const result = yield* judgeRequirementsDecision(
        endpoint,
        {
          objective: input.objective,
          cwd: self.cwd,
          assistantReply: input.assistantReply,
          allowCommands: input.allowCommands,
          benchmarkCmd: input.benchmarkCmd,
          repairAttemptsUsed: self.verificationRepairCount,
          maxRepairPasses: input.maxRepairPasses ?? DEFAULT_MAX_REPAIR_PASSES
        },
        self.decisionSettings,
        self.decisionStore
      )
      if (result.shouldRepair) {
        self.verificationRepairCount += 1
      }
      return result
    })
  }

  compactHistoryWithDecision(
    focus?: string,
    options: {
      readonly signal?: AbortSignal | undefined
      readonly fetchImpl?: typeof fetch | undefined
    } = {}
  ): Effect.Effect<DecisionCompactionResult> {
    const self = this
    return Effect.gen(function* () {
      const decisionEp = yield* resolveActiveDecisionEndpoint(self.decisionSettings, {
        cloudOrigin: self.cloudAuth?.origin,
        cloudApiKey: self.cloudAuth?.accessToken
      })
      const result = yield* compactConversationWithDecision(self.endpoint, decisionEp, self.history, {
        focus,
        decisionSettings: self.decisionSettings,
        store: self.decisionStore,
        signal: options.signal,
        fetchImpl: options.fetchImpl
      })
      if (result.beforeMessages > 0) {
        self.applyCompaction(result)
      }
      return result
    })
  }

  isPersistentMode(): boolean {
    return this.persistentMode
  }

  enablePersistentMode(): EnablePersistentResult {
    if (this.persistentMode) {
      return { enabled: true, changed: false }
    }
    this.effortBeforePersistent = this.reasoningEffort
    this.persistentMode = true
    this.persistentFollowUpTurns = 0
    return { enabled: true, changed: true }
  }

  disablePersistentMode(): DisablePersistentResult {
    if (!this.persistentMode) {
      return { enabled: false }
    }
    this.persistentMode = false
    this.persistentFollowUpTurns = 0
    const restored = this.effortBeforePersistent
    this.effortBeforePersistent = undefined
    if (restored !== undefined) {
      this.reasoningEffort = restored
    }
    return { enabled: false, restoredEffort: restored }
  }

  evaluatePostTurnContinuation(delta: {
    readonly tokensDelta: number
    readonly elapsedSeconds: number
    readonly emptyResponse: boolean
    readonly wasInterrupted: boolean
  }): AutonomousContinuationStep {
    const currentGoal = this.goalStore.getGoal()
    if (currentGoal) {
      if (delta.wasInterrupted) {
        if (currentGoal.status === "active") {
          this.goalStore.setStatus("paused")
        }
        return { kind: "stop", reason: "Goal paused by user interrupt." }
      }
      const accounted = this.goalStore.accountTurnUsage({
        tokensDelta: delta.tokensDelta,
        elapsedSeconds: delta.elapsedSeconds,
        emptyResponse: delta.emptyResponse
      })
      const updated = accounted.goal
      if (!updated) {
        return { kind: "stop", reason: "Goal cleared." }
      }
      if (accounted.transitionedToBudgetLimited) {
        return {
          kind: "goal-budget-wrapup",
          prompt: buildGoalBudgetLimitPrompt(updated),
          goal: updated
        }
      }
      if (accounted.transitionedToBlockedOnEmpty) {
        return {
          kind: "stop",
          reason: "Goal marked stalled after consecutive empty responses."
        }
      }
      if (updated.status !== "active") {
        return {
          kind: "stop",
          reason: `Goal ${formatGoalStatusLabel(updated.status)}.`
        }
      }
      if (updated.continuationTurns >= this.maxGoalContinuations) {
        this.goalStore.setStatus("paused")
        return {
          kind: "stop",
          reason: `Goal paused after reaching max continuation limit (${this.maxGoalContinuations}). Resume with /goal resume.`
        }
      }
      return {
        kind: "goal-continuation",
        prompt: buildGoalContinuationPrompt(updated),
        goal: updated
      }
    }

    const currentRsi = this.rsiStore.getLoop()
    if (currentRsi) {
      if (delta.wasInterrupted) {
        if (currentRsi.status === "active") {
          this.rsiStore.setStatus("paused")
        }
        return { kind: "stop", reason: "RSI loop paused by user interrupt." }
      }
      const accounted = this.rsiStore.accountTurn({
        tokensUsed: delta.tokensDelta,
        elapsedSeconds: delta.elapsedSeconds,
        isContinuation: currentRsi.status === "active",
        emptyResponse: delta.emptyResponse
      })
      const updated = accounted.loop
      if (!updated) {
        return { kind: "stop", reason: "RSI loop cleared." }
      }
      if (accounted.transitionedToBudgetLimited) {
        return {
          kind: "rsi-budget-wrapup",
          prompt: buildRsiBudgetLimitPrompt(updated),
          loop: updated
        }
      }
      if (accounted.transitionedToBlockedOnEmpty) {
        return {
          kind: "stop",
          reason: "RSI loop marked blocked after consecutive empty responses."
        }
      }
      if (updated.status !== "active") {
        return {
          kind: "stop",
          reason: `RSI loop ${updated.status}.`
        }
      }
      if (updated.continuationTurns >= this.maxGoalContinuations) {
        this.rsiStore.setStatus("paused")
        return {
          kind: "stop",
          reason: `RSI loop paused after reaching max shift continuation limit (${this.maxGoalContinuations}). Resume with /rsi resume.`
        }
      }
      return {
        kind: "rsi-continuation",
        prompt: buildRsiContinuationPrompt(updated),
        loop: updated
      }
    }

    if (this.persistentMode && !delta.wasInterrupted && !delta.emptyResponse) {
      const openTodos = this.todoStore
        .list()
        .filter((item) => item.status === "pending" || item.status === "in_progress")
      if (openTodos.length > 0 && this.persistentFollowUpTurns < this.maxGoalContinuations) {
        this.persistentFollowUpTurns += 1
        return {
          kind: "persistent-followup",
          prompt: buildPersistentFollowUpPrompt(openTodos.map((item) => item.content))
        }
      }
    }
    this.persistentFollowUpTurns = 0
    return { kind: "stop", reason: "Turn finished." }
  }

  getSkills(): ReadonlyArray<DiscoveredSkillEntry> {
    return this.skills
  }

  getWorktreeRoot(): string | undefined {
    return this.worktreeRoot
  }

  getPermissionMode(): AgentPermissionMode {
    return this.permissionMode
  }

  setPermissionMode(mode: AgentPermissionMode): void {
    const nextMode = this.permissionModeFloor
      ? enforcePermissionFloor(this.permissionModeFloor, mode)
      : mode
    this.permissionMode = nextMode
    if (nextMode !== "ask") {
      this.sessionApprovedTools.clear()
    }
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

  getDecoderHarness(): DecoderHarnessProfile {
    return this.decoderHarness
  }

  setDecoderHarness(profile: DecoderHarnessProfile): void {
    this.decoderHarness = profile
  }

  getReasoningEffort(): ReasoningEffortProfile {
    return this.reasoningEffort
  }

  setReasoningEffort(effort: ReasoningEffortProfile): void {
    this.reasoningEffort = effort
  }

  prewarmPrefix(fetchImpl?: typeof fetch): void {
    if (!isLocalPsionicQwen4Endpoint(this.endpoint)) return
    void prewarmPsionicQwen4Prefix(
      this.endpoint,
      this.getSystemPrompt(),
      toWireToolDefinitions(this.getVisibleTools()),
      fetchImpl
    )
  }

  getCloudAuth(): OpenAgentsStoredAuth | undefined {
    return this.cloudAuth
  }

  getCatalog(): ReadonlyArray<AvailableModelOption> {
    return this.catalog
  }

  updateSelection(input: {
    readonly endpoint: ChatEndpoint
    readonly catalog: ReadonlyArray<AvailableModelOption>
    readonly mode: ExecutionMode
    readonly cloudAuth?: OpenAgentsStoredAuth | undefined
  }): void {
    this.endpoint = input.endpoint
    this.catalog = input.catalog
    this.mode = input.mode
    this.cloudAuth = input.cloudAuth
    this.learnedContextWindowTokens = undefined
  }

  setEndpoint(endpoint: ChatEndpoint): void {
    this.endpoint = endpoint
    this.learnedContextWindowTokens = undefined
  }

  setModel(model: string): void {
    const trimmed = model.trim()
    if (trimmed.length === 0) return
    this.endpoint = { ...this.endpoint, model: trimmed }
    this.learnedContextWindowTokens = undefined
  }

  getHistory(): ReadonlyArray<ChatMessage> {
    return this.history
  }

  getStats(): ChatSessionStats {
    return {
      turns: this.turns,
      totalInputTokens: this.totalInputTokens,
      totalOutputTokens: this.totalOutputTokens
    }
  }

  clear(): void {
    this.history = []
    this.workspaceContext.clearSession(this.workspaceSessionId)
    this.contentReplacementState.clear()
    this.lspBridge.clearDiagnosticCache()
  }

  getContentReplacementState(): ContentReplacementState {
    return this.contentReplacementState
  }

  getEstimatedContextTokens(): number {
    return estimateHistoryTokens(this.history)
  }

  getSessionId(): string {
    return this.transcript?.sessionId ?? "psionic-session"
  }

  restoreLoadedSession(loaded: LoadedSession, nextTranscript?: SessionTranscriptWriter): void {
    this.history = repairToolPairInvariants(loaded.history)
    this.turns = loaded.summary.turns
    this.totalInputTokens = loaded.totalInputTokens
    this.totalOutputTokens = loaded.totalOutputTokens
    if (nextTranscript) {
      this.transcript = nextTranscript
      this.goalStore.rebindSession(nextTranscript.sessionId, true)
      if (this.goalStore.getGoal()?.status === "active") {
        this.persistentMode = true
      }
    }
  }

  forkToTranscript(nextTranscript: SessionTranscriptWriter | undefined): void {
    this.transcript = nextTranscript
    if (!nextTranscript) return
    this.goalStore.rebindSession(nextTranscript.sessionId, false)
    let turnNum = 0
    let roundNum = 0
    const pendingToolCalls = new Map<string, ChatToolCall>()
    for (const msg of this.history) {
      if (msg.role === "user") {
        turnNum += 1
        roundNum = 0
        pendingToolCalls.clear()
        nextTranscript.recordUserPrompt(turnNum, msg.content)
      } else if (msg.role === "assistant") {
        roundNum += 1
        const hasToolCalls = msg.toolCalls !== undefined && msg.toolCalls.length > 0
        pendingToolCalls.clear()
        if (hasToolCalls && msg.toolCalls) {
          for (const call of msg.toolCalls) {
            pendingToolCalls.set(call.id, call)
          }
        }
        nextTranscript.recordAssistantTurn({
          turn: Math.max(1, turnNum),
          text: msg.content,
          reasoning: msg.reasoningContent ?? "",
          rounds: roundNum,
          forcedSynthesis: false,
          ...(hasToolCalls && msg.toolCalls ? { toolCalls: msg.toolCalls } : {}),
          ...(msg.thoughtSignature ? { thoughtSignature: msg.thoughtSignature } : {}),
          ...(msg.thoughtSignatureModelId
            ? { thoughtSignatureModelId: msg.thoughtSignatureModelId }
            : {})
        })
      } else if (msg.role === "tool") {
        const call = msg.toolCallId ? pendingToolCalls.get(msg.toolCallId) : undefined
        const toolName = msg.toolName ?? call?.name ?? "tool"
        const toolId = msg.toolCallId ?? call?.id ?? `tool_${Math.max(1, turnNum)}_${Math.max(1, roundNum)}`
        const firstLine = msg.content.split("\n")[0]?.trim().slice(0, 120) ?? ""
        nextTranscript.recordToolCall({
          turn: Math.max(1, turnNum),
          round: Math.max(1, roundNum),
          id: toolId,
          name: toolName,
          arguments: call?.arguments ?? "{}",
          summary: "",
          deduped: false,
          ok: !msg.content.startsWith("Error:"),
          preview: firstLine,
          durationMs: 0,
          content: msg.content
        })
      }
    }
    nextTranscript.flushSync()
  }

  applyCompaction(result: CompactionResult): void {
    this.history = [...result.compactedMessages]
    this.transcript?.recordCompaction?.({
      beforeMessages: result.beforeMessages,
      afterMessages: result.afterMessages,
      beforeTokens: result.beforeTokens,
      afterTokens: result.afterTokens,
      summary: result.summary
    })
  }

  searchTranscript(query: string): string {
    const needle = query.trim().toLowerCase()
    if (needle.length === 0) {
      return "Usage: /find <text>"
    }
    const hits: Array<string> = []
    let turnNum = 0
    for (const msg of this.history) {
      if (msg.role === "user") turnNum += 1
      const label = `#${Math.max(1, turnNum)} [${msg.role}]`
      for (const rawLine of msg.content.split("\n")) {
        if (rawLine.toLowerCase().includes(needle)) {
          const compact = rawLine.trim().slice(0, 140)
          hits.push(`  ${label} ${compact}`)
        }
      }
    }
    if (hits.length === 0) {
      return `No matches for "${query.trim()}" in ${this.history.length} session message(s).`
    }
    const tail = hits.slice(-20)
    const header =
      hits.length > tail.length
        ? `Found ${hits.length} matches for "${query.trim()}" (showing last ${tail.length}):`
        : `Found ${hits.length} match${hits.length === 1 ? "" : "es"} for "${query.trim()}":`
    return [header, ...tail].join("\n")
  }

  formatSavedSessionsList(homeDir?: string): string {
    const sessions = listSavedSessions({ cwd: this.cwd, homeDir, limit: 12 })
    if (sessions.length === 0) {
      return `No saved sessions found for ${this.cwd}.`
    }
    const lines: Array<string> = [`Saved sessions for ${this.cwd}:`]
    for (let i = 0; i < sessions.length; i += 1) {
      const s = sessions[i]
      if (!s) continue
      const current = this.transcript?.sessionId === s.sessionId ? "*" : " "
      const shortId = s.sessionId.slice(-8)
      const tokPart = s.totalTokens > 0 ? ` · ${s.totalTokens.toLocaleString("en-US")} tok` : ""
      const promptPart = s.firstPrompt.length > 0 ? ` — "${s.firstPrompt}"` : ""
      lines.push(
        `${current} ${String(i + 1).padStart(2, " ")}. ${shortId} (${s.turns}t · ${s.model}${tokPart})${promptPart}`
      )
    }
    lines.push("")
    lines.push("Resume with: /resume <number|id|latest>   ·   CLI: psi resume [id]")
    return lines.join("\n")
  }

  private formatModelRow(opt: AvailableModelOption, index: number): string {
    const isCurrent = opt.id === this.endpoint.model && opt.baseUrl === this.endpoint.baseUrl
    const marker = isCurrent ? "*" : " "
    const tag = Match.value(opt.status).pipe(
      Match.when("local-installed", () => "[local · auto-boot]"),
      Match.when("live", () => `[${opt.provider} · live]`),
      Match.when("cloud", () => `[${opt.provider}]`),
      Match.exhaustive
    )
    const labelPart = opt.label !== opt.id ? ` — ${opt.label}` : ""
    return `${marker} ${String(index + 1).padStart(2, " ")}. ${opt.id}${labelPart} ${tag}`
  }

  private formatModelList(): string {
    const lines: Array<string> = [
      `Active: ${this.endpoint.model} (${this.endpoint.provider} · mode: ${this.mode})`
    ]

    const cloudIndices: Array<number> = []
    const localIndices: Array<number> = []
    for (let i = 0; i < this.catalog.length; i += 1) {
      const opt = this.catalog[i]
      if (!opt) continue
      if (opt.status === "cloud") {
        cloudIndices.push(i)
      } else {
        localIndices.push(i)
      }
    }

    if (this.mode !== "local") {
      lines.push("")
      lines.push("Cloud models:")
      if (cloudIndices.length > 0) {
        for (const i of cloudIndices) {
          const opt = this.catalog[i]
          if (opt) lines.push(this.formatModelRow(opt, i))
        }
      } else {
        lines.push(
          "  (not logged in — run /login or 'psi login' to unlock OpenAgents Cloud models including Neon & Carbon)"
        )
      }
    }

    if (this.mode !== "cloud") {
      lines.push("")
      lines.push("Local models:")
      if (localIndices.length > 0) {
        for (const i of localIndices) {
          const opt = this.catalog[i]
          if (opt) lines.push(this.formatModelRow(opt, i))
        }
      } else {
        lines.push("  (no local Psionic or OpenAI-compatible chat models detected)")
      }
    }

    lines.push("")
    lines.push("Switch with: /model <number|id|name>   ·   Mode: /mode <auto|cloud|local>")
    return lines.join("\n")
  }

  handleInput(raw: string): SlashActionResult {
    const parsed = parseSlashCommand(raw)
    if (!parsed) {
      return { kind: "prompt", prompt: raw.trim() }
    }

    switch (parsed.name) {
      case "exit":
      case "quit":
      case "q":
        this.disposeLsp()
        return { kind: "exit" }

      case "clear":
        this.clear()
        return { kind: "clear", text: "Cleared conversation history." }

      case "login": {
        const parts = parsed.args.split(/\s+/).filter((p) => p.length > 0)
        const sub = parts[0]?.toLowerCase()
        if (!sub) {
          return { kind: "login-browser" }
        }
        if (sub === "google" || sub === "apple" || sub === "authkit") {
          return { kind: "login-browser", provider: sub }
        }
        if (sub === "email" && parts[1]) {
          return { kind: "login-email-start", email: parts[1] }
        }
        if (sub === "code" && parts[1] && parts[2]) {
          return { kind: "login-email-verify", email: parts[1], code: parts[2] }
        }
        if ((sub === "key" || sub === "token") && parts[1]) {
          return { kind: "login-api-key", apiKey: parts[1] }
        }
        return {
          kind: "output",
          text: [
            "Login usage:",
            "  /login                          Open browser to log in to OpenAgents",
            "  /login google | apple           Open Google or Apple WorkOS login",
            "  /login email <you@domain.com>   Send a 6-digit email login code",
            "  /login code <email> <6-digits>  Verify your 6-digit email login code",
            "  /login key <oa_live_...>        Save an OpenAgents API key"
          ].join("\n")
        }
      }

      case "logout":
        return { kind: "logout" }

      case "whoami":
        return { kind: "whoami" }

      case "mode": {
        const target = parsed.args.trim().toLowerCase()
        if (target.length === 0) {
          return {
            kind: "output",
            text: `Current mode: ${this.mode}\nUsage: /mode auto | cloud | local`
          }
        }
        if (target === "auto" || target === "cloud" || target === "local") {
          return { kind: "switch-mode", mode: target }
        }
        return {
          kind: "output",
          text: `Invalid mode '${target}'. Use: /mode auto | cloud | local`
        }
      }

      case "harness": {
        const target = parsed.args.trim().toLowerCase()
        if (target.length === 0) {
          return {
            kind: "output",
            text: [
              `Decoder harness profile: ${this.decoderHarness}`,
              "Applies to local Psionic Qwen4 / PQ4A endpoints.",
              "  off       Disable in-decoder harness interventions",
              "  fast      Loop detection, auto-rewind, and close-token nudges",
              "  balanced  Fast + indentation/structure masks and adaptive min-p",
              "  peak      Full GDN rank/oscillation monitors and aggressive recovery",
              "  auto      Let psionic-qwen4-serve select the optimal profile (default)",
              "Usage: /harness <off|fast|balanced|peak|auto>"
            ].join("\n")
          }
        }
        const decoded = Schema.decodeUnknownOption(DecoderHarnessProfile)(target)
        if (Option.isSome(decoded)) {
          this.setDecoderHarness(decoded.value)
          return {
            kind: "output",
            text: `Switched decoder harness profile to ${decoded.value}.`,
            switchedHarness: decoded.value
          }
        }
        return {
          kind: "output",
          text: `Invalid harness profile '${target}'. Usage: /harness off | fast | balanced | peak | auto`
        }
      }

      case "effort": {
        const target = parsed.args.trim().toLowerCase()
        if (target.length === 0) {
          return {
            kind: "output",
            text: [
              `Reasoning effort: ${this.reasoningEffort}`,
              "Applies to local Psionic Qwen4 / PQ4A endpoints (preserves KV prefix via IR6).",
              "  off     No <think> tokens (fastest direct coding)",
              "  low     256-token concise thinking (default for fast coding)",
              "  medium  1024-token balanced thinking",
              "  high    4096-token deep reasoning",
              "  xhigh   8192-token maximum reasoning",
              "  auto    Server-routed effort (escalates on tool errors)",
              "Usage: /effort <off|low|medium|high|xhigh|auto>"
            ].join("\n")
          }
        }
        const decoded = Schema.decodeUnknownOption(ReasoningEffortProfile)(target)
        if (Option.isSome(decoded)) {
          this.setReasoningEffort(decoded.value)
          return {
            kind: "output",
            text: `Switched reasoning effort to ${decoded.value}.`,
            switchedEffort: decoded.value
          }
        }
        return {
          kind: "output",
          text: `Invalid reasoning effort '${target}'. Usage: /effort off | low | medium | high | xhigh | auto`
        }
      }

      case "model":
      case "models": {
        if (parsed.args.length === 0) {
          return { kind: "output", text: this.formatModelList() }
        }
        const matched = matchCatalogModel(this.catalog, parsed.args)
        if (matched) {
          if (matched.localPsionic && matched.status === "local-installed") {
            return {
              kind: "boot-local-psionic",
              option: matched,
              spec: matched.localPsionic
            }
          }
          const nextEndpoint = optionToEndpoint(matched)
          this.setEndpoint(nextEndpoint)
          return {
            kind: "output",
            text: `Switched to ${matched.id} (${matched.provider} · ${matched.baseUrl}).`,
            switchedEndpoint: nextEndpoint
          }
        }
        const knownCloud = resolveKnownCloudModel(parsed.args)
        if (knownCloud) {
          if (this.cloudAuth && this.mode !== "local") {
            const nextEndpoint = buildOpenAgentsCloudEndpoint(this.cloudAuth, knownCloud.id)
            this.setEndpoint(nextEndpoint)
            return {
              kind: "output",
              text: `Switched to ${knownCloud.id} (${knownCloud.label} · openagents · ${nextEndpoint.baseUrl}).`,
              switchedEndpoint: nextEndpoint
            }
          }
          return {
            kind: "output",
            text:
              this.mode === "local"
                ? `Model '${knownCloud.id}' (${knownCloud.label}) is an OpenAgents Cloud model and unavailable in local mode. Switch with /mode auto or /mode cloud first.`
                : `Model '${knownCloud.id}' (${knownCloud.label}) requires OpenAgents Cloud login. Run /login (or \`psi login\`) to use Neon or Carbon via OpenAgents Cloud.`
          }
        }
        this.setModel(parsed.args)
        return {
          kind: "output",
          text: `Switched active model to ${this.endpoint.model} (${this.endpoint.provider}).`,
          switchedEndpoint: this.endpoint
        }
      }

      case "tools": {
        const sub = parsed.args.trim().toLowerCase()
        if (sub === "lean") {
          this.toolSurfaceMode = "lean"
          return {
            kind: "output",
            text: "Tool surface set to lean (core 6: bash, read, edit, write, glob, grep + dynamic MCP/extra selection)."
          }
        }
        if (sub === "all") {
          this.toolSurfaceMode = "all"
          return {
            kind: "output",
            text: "Tool surface set to all (attaching full active tool registry on the wire)."
          }
        }
        const all = this.getTools()
        if (all.length === 0) {
          return { kind: "output", text: "No tools enabled in this session." }
        }
        const visibleSet = new Set(this.getVisibleTools().map((t) => t.name))
        const rows = all.map(
          (t) =>
            `  • ${t.name} [${visibleSet.has(t.name) ? "wire" : "dynamic"}] (${t.isReadOnly() ? "read-only" : "write/shell"}) — ${t.description}`
        )
        return {
          kind: "output",
          text: [
            `Workspace tools (${this.cwd}, surface=${this.toolSurfaceMode}; use /tools lean|all):`,
            ...rows
          ].join("\n")
        }
      }

      case "log":
      case "transcript": {
        return {
          kind: "output",
          text: this.transcript
            ? `Session transcript: ${this.transcript.filePath}`
            : "Transcript recording is not enabled for this session."
        }
      }

      case "status": {
        const accountLine = this.cloudAuth
          ? `${this.cloudAuth.email || this.cloudAuth.label} (${this.cloudAuth.origin})`
          : "not logged in (/login)"
        const activeGoal = this.goalStore.getGoal()
        const goalLine = activeGoal
          ? `${formatGoalStatusLabel(activeGoal.status)} — ${activeGoal.objective}`
          : "none (/goal <objective>)"
        const lines = [
          `Mode:       ${this.mode}`,
          `Persistent: ${this.persistentMode ? "on" : "off"} (/persistent)`,
          `Goal:       ${goalLine}`,
          `Account:    ${accountLine}`,
          `Provider:   ${this.endpoint.provider} (${this.endpoint.protocol})`,
          `Endpoint:   ${this.endpoint.baseUrl}`,
          `Model:      ${this.endpoint.model}`,
          `Subagents:  ${this.subagentModel ? `${this.subagentModel}` : `inherit (${this.endpoint.model})`}${this.subagentEffort ? ` · effort: ${this.subagentEffort}` : ""}`,
          `Harness:    ${this.decoderHarness}`,
          `Effort:     ${this.reasoningEffort}`,
          `Catalog:    ${this.catalog.length} chat model(s) (/model)`,
          `Messages:   ${this.history.length}`
        ]
        if (this.transcript) {
          lines.push(`Log:      ${this.transcript.filePath}`)
        }
        return {
          kind: "output",
          text: lines.join("\n")
        }
      }

      case "sessions":
        return { kind: "output", text: this.formatSavedSessionsList() }

      case "resume": {
        const selector = parsed.args.trim()
        return { kind: "resume", selector: selector.length > 0 ? selector : undefined }
      }

      case "bench":
      case "tbench":
      case "tb":
      case "terminal-bench":
        return { kind: "tbench", rawCommand: raw.trim() }

      case "fork":
        return { kind: "fork" }

      case "export": {
        const exportArgs = parseExportArgs(parsed.args)
        if (exportArgs.error) {
          return { kind: "output", text: exportArgs.error }
        }
        return {
          kind: "export",
          outputPath: exportArgs.outputPath,
          format: exportArgs.format,
          redact: exportArgs.redact,
          allSubagents: exportArgs.allSubagents,
          force: exportArgs.force
        }
      }

      case "compact": {
        const focus = parsed.args.trim()
        return { kind: "compact", focus: focus.length > 0 ? focus : undefined }
      }

      case "find":
        return { kind: "output", text: this.searchTranscript(parsed.args) }

      case "theme": {
        const target = parsed.args.trim().toLowerCase()
        if (target === "dark" || target === "light" || target === "none") {
          return { kind: "theme", name: target }
        }
        return {
          kind: "output",
          text: "Usage: /theme dark | light | none"
        }
      }

      case "diff": {
        const staged = parsed.args.trim() === "--staged" || parsed.args.trim() === "staged"
        return { kind: "diff", staged }
      }

      case "usage":
        return {
          kind: "output",
          text: [
            `Turns:           ${this.turns}`,
            `Messages:        ${this.history.length} (~${this.getEstimatedContextTokens().toLocaleString("en-US")} est. context tok)`,
            `Input tokens:    ${this.totalInputTokens.toLocaleString("en-US")}`,
            `Output tokens:   ${this.totalOutputTokens.toLocaleString("en-US")}`
          ].join("\n")
        }

      case "agents": {
        const parts = parsed.args
          .trim()
          .split(/\s+/)
          .filter((p) => p.length > 0)
        const sub = parts[0]?.toLowerCase()
        if (sub === "model" || sub === "models") {
          const target = parts.slice(1).join(" ").trim()
          if (target.length === 0) {
            return {
              kind: "output",
              text: [
                `Default subagent model: ${this.subagentModel ?? `inherit (${this.endpoint.model})`}`,
                "Usage: /agents model <neon | carbon | model-id | inherit>"
              ].join("\n")
            }
          }
          if (target.toLowerCase() === "inherit" || target.toLowerCase() === "default") {
            this.setSubagentModel(undefined)
            return {
              kind: "output",
              text: `Subagents now inherit the active main model (${this.endpoint.model}).`,
              switchedSubagentModel: ""
            }
          }
          const check = resolveSubagentEndpoint(target, this.endpoint, this.catalog, {
            cloudAuth: this.cloudAuth,
            mode: this.mode
          })
          if (!check.ok) {
            return { kind: "output", text: check.error }
          }
          this.setSubagentModel(check.endpoint.model)
          return {
            kind: "output",
            text: `Default subagent model set to ${check.endpoint.model} (${check.endpoint.provider} · ${check.endpoint.baseUrl}).`,
            switchedSubagentModel: check.endpoint.model
          }
        }
        if (sub === "effort" || sub === "reasoning") {
          const target = parts.slice(1).join(" ").trim().toLowerCase()
          if (target.length === 0) {
            return {
              kind: "output",
              text: [
                `Default subagent reasoning effort: ${this.subagentEffort ?? `inherit (${this.reasoningEffort})`}`,
                "Usage: /agents effort <off | low | medium | high | xhigh | auto | inherit>"
              ].join("\n")
            }
          }
          if (target === "inherit" || target === "default") {
            this.setSubagentEffort(undefined)
            return {
              kind: "output",
              text: `Subagents now inherit the active main reasoning effort (${this.reasoningEffort}).`,
              switchedSubagentEffort: ""
            }
          }
          const decoded = Schema.decodeUnknownOption(ReasoningEffortProfile)(target)
          if (Option.isSome(decoded)) {
            this.setSubagentEffort(decoded.value)
            return {
              kind: "output",
              text: `Default subagent reasoning effort set to ${decoded.value}.`,
              switchedSubagentEffort: decoded.value
            }
          }
          return {
            kind: "output",
            text: `Invalid subagent reasoning effort '${target}'. Usage: /agents effort off | low | medium | high | xhigh | auto | inherit`
          }
        }
        const cloudSubModels = this.getAvailableCloudSubagentModels()
        const cloudLine =
          cloudSubModels.length > 0
            ? `Cloud models ready for subagents: ${cloudSubModels.join(", ")}`
            : "Cloud subagent models (Neon & Carbon): run /login to unlock via OpenAgents Cloud"
        return {
          kind: "output",
          text: [
            "Built-in subagent profiles (via the `agent` tool, parallelizable, optional `isolation: \"worktree\"`):",
            "  explore    Read-only codebase researcher (`read`, `list`, `glob`, `grep`, `env_info`, read-only MCP)",
            "  plan       Read-only architecture & implementation planner",
            "  general    Autonomous worker with full read/write/shell + MCP workspace tools",
            "  fork       Cache-exact context fork inheriting parent prompt & conversation history",
            "  verify     Independent clean-room verifier (`read`, `glob`, `grep`, `bash`, MCP — no edits)",
            "  past_chat  Read-only session transcript archaeologist",
            "",
            `Default subagent model:  ${this.subagentModel ?? `inherit (${this.endpoint.model})`}`,
            `Default subagent effort: ${this.subagentEffort ?? `inherit (${this.reasoningEffort})`}`,
            cloudLine,
            "Configure with: /agents model <neon|carbon|id|inherit>  ·  /agents effort <off|low|medium|high|xhigh|auto|inherit>"
          ].join("\n")
        }
      }

      case "persistent": {
        const arg = parsed.args.trim().toLowerCase()
        if (arg === "status") {
          return {
            kind: "output",
            text: `Persistent mode is ${this.persistentMode ? "ON" : "OFF"}. Toggle with /persistent.`
          }
        }
        const shouldEnable =
          arg === "on" || arg === "enable"
            ? true
            : arg === "off" || arg === "disable"
              ? false
              : !this.persistentMode
        if (shouldEnable) {
          this.enablePersistentMode()
          return {
            kind: "persistent-changed",
            enabled: true,
            text: "Persistent mode enabled — agent will proactively close open loops, verify results, and continue across turns. Run /persistent again to disable."
          }
        }
        const res = this.disablePersistentMode()
        const restoredSuffix =
          res.restoredEffort !== undefined ? ` (restored effort: ${res.restoredEffort})` : ""
        return {
          kind: "persistent-changed",
          enabled: false,
          text: `Persistent mode disabled${restoredSuffix}.`
        }
      }

      case "rsi": {
        const cmd = parseRsiCommand(parsed.args)
        if (cmd.kind === "help") {
          return { kind: "output", text: RSI_USAGE }
        }
        if (cmd.kind === "invalid") {
          return { kind: "output", text: cmd.message }
        }
        if (cmd.kind === "clear") {
          const existed = this.rsiStore.getLoop() !== undefined
          this.rsiStore.clear()
          return {
            kind: "output",
            text: existed ? "Cleared session RSI loop." : "No active RSI loop to clear."
          }
        }
        if (cmd.kind === "status-or-onboard") {
          const existing = this.rsiStore.getLoop()
          if (existing) {
            return { kind: "output", text: formatRsiSummary(existing) }
          }
          return {
            kind: "rsi-run",
            prompt:
              "Start guided OpenAgents RSI onboarding for this workspace: inspect the repository, propose a 3-split Dev/Confirm/Vault benchmark and reproducible verification command, explain the Cloud USD credit cap ($25.00 default, $5.00 reserve floor), and ask me to confirm the objective or run `/rsi <objective>`.",
            notice: "Starting guided OpenAgents RSI onboarding…"
          }
        }
        if (cmd.kind === "status") {
          const existing = this.rsiStore.getLoop()
          const cloudRef = cmd.loopRef ?? existing?.cloudLoopId
          if (cmd.loopRef || existing?.mode === "cloud") {
            return { kind: "rsi-cloud-action", verb: "status", loopRef: cloudRef }
          }
          return { kind: "output", text: formatRsiSummary(existing) }
        }
        if (cmd.kind === "scorecard") {
          const existing = this.rsiStore.getLoop()
          const cloudRef = cmd.loopRef ?? existing?.cloudLoopId
          if (cmd.loopRef || existing?.mode === "cloud") {
            return { kind: "rsi-cloud-action", verb: "scorecard", loopRef: cloudRef }
          }
          return { kind: "output", text: formatRsiScorecard(existing) }
        }
        if (cmd.kind === "pause") {
          const existing = this.rsiStore.getLoop()
          if (cmd.loopRef || existing?.mode === "cloud") {
            if (existing) this.rsiStore.setStatus("paused")
            return {
              kind: "rsi-cloud-action",
              verb: "pause",
              loopRef: cmd.loopRef ?? existing?.cloudLoopId
            }
          }
          if (!existing) {
            return { kind: "output", text: "No active RSI loop to pause." }
          }
          this.rsiStore.setStatus("paused")
          return { kind: "output", text: `Paused RSI loop (${existing.loopId}): ${existing.objective}` }
        }
        if (cmd.kind === "resume") {
          const existing = this.rsiStore.getLoop()
          if (cmd.loopRef || existing?.mode === "cloud") {
            if (existing) this.rsiStore.setStatus("active")
            return {
              kind: "rsi-cloud-action",
              verb: "resume",
              loopRef: cmd.loopRef ?? existing?.cloudLoopId
            }
          }
          if (!existing) {
            return {
              kind: "output",
              text: "No RSI loop to resume. Start one with `/rsi <objective>`."
            }
          }
          this.enablePersistentMode()
          const resumed = this.rsiStore.setStatus("active") ?? existing
          return {
            kind: "rsi-run",
            prompt: buildRsiContinuationPrompt(resumed),
            loop: resumed,
            notice: `Resumed RSI loop (${resumed.loopId}): ${resumed.objective}`
          }
        }
        if (cmd.kind === "run-shift") {
          const existing = this.rsiStore.getLoop()
          if (cmd.loopRef || existing?.mode === "cloud") {
            return {
              kind: "rsi-cloud-action",
              verb: "run_shift",
              loopRef: cmd.loopRef ?? existing?.cloudLoopId
            }
          }
          if (!existing) {
            return {
              kind: "output",
              text: "No active RSI loop. Start one with `/rsi <objective>` or pass a Cloud loop ID (`/rsi run-shift <loop-id>`)."
            }
          }
          return {
            kind: "rsi-run",
            prompt: buildRsiSingleShiftPrompt(existing),
            loop: existing,
            notice: `Running bounded 5-stage RSI shift on ${existing.loopId}…`
          }
        }
        if (cmd.kind === "cap") {
          const existing = this.rsiStore.getLoop()
          if (existing) {
            this.rsiStore.setCapUsdMicros(cmd.capUsdMicros)
          }
          if (cmd.loopRef || existing?.cloudLoopId) {
            return {
              kind: "rsi-cloud-action",
              verb: "set_cap",
              loopRef: cmd.loopRef ?? existing?.cloudLoopId,
              capUsdMicros: cmd.capUsdMicros,
              capFormatted: cmd.capFormatted
            }
          }
          return {
            kind: "output",
            text: existing
              ? `Updated RSI loop (${existing.loopId}) USD credit cap to ${cmd.capFormatted} ($5.00 reserve floor preserved).`
              : `No active RSI loop yet. Pass a Cloud loop ref (\`/rsi cap ${cmd.capFormatted} <loop-id>\`) or start a loop with \`/rsi --cap ${cmd.capFormatted} <objective>\`.`
          }
        }
        if (cmd.kind === "mine") {
          return {
            kind: "rsi-run",
            prompt: buildRsiMinePrompt(cmd.source, cmd.sourcePath, cmd.cloud),
            notice: `Mining 3-split Dev/Confirm/Vault RSI benchmark from ${cmd.source}${cmd.cloud ? " (Cloud)" : " (local)"}…`
          }
        }
        // cmd.kind === "start-loop"
        this.enablePersistentMode()
        const created = this.rsiStore.createLoop({
          objective: cmd.objective,
          mode: cmd.cloud ? "cloud" : "local",
          benchmarkCmd: cmd.benchmarkCmd,
          direction: cmd.direction,
          capUsdMicros: cmd.capUsdMicros,
          tokenBudget: cmd.tokenBudget,
          activeLever: cmd.lever
        })
        return {
          kind: "rsi-run",
          prompt: buildRsiStartPrompt(created),
          loop: created,
          notice: `Started RSI loop (${created.loopId} · ${created.mode} · lever ${created.activeLever}): ${created.objective}`
        }
      }

      case "goal": {
        const rawArgs = parsed.args.trim()
        if (rawArgs.length === 0 || rawArgs.toLowerCase() === "status") {
          const existing = this.goalStore.getGoal()
          return {
            kind: "output",
            text: existing ? formatGoalSummary(existing) : `No active goal.\n${GOAL_USAGE}`
          }
        }
        const lower = rawArgs.toLowerCase()
        if (lower === "clear") {
          const cleared = this.goalStore.clearGoal()
          return {
            kind: "output",
            text: cleared ? "Cleared thread goal." : "No thread goal to clear."
          }
        }
        if (lower === "pause") {
          const existing = this.goalStore.getGoal()
          if (!existing) {
            return { kind: "output", text: "No active goal to pause." }
          }
          if (existing.status === "budget_limited") {
            return {
              kind: "output",
              text: "Goal is already budget_limited (takes precedence over paused)."
            }
          }
          this.goalStore.setStatus("paused")
          return { kind: "output", text: `Paused goal: ${existing.objective}` }
        }
        if (lower === "resume") {
          const existing = this.goalStore.getGoal()
          if (!existing) {
            return { kind: "output", text: "No goal to resume. Start one with /goal <objective>." }
          }
          this.enablePersistentMode()
          const resumed = this.goalStore.setStatus("active") ?? existing
          return {
            kind: "goal-run",
            prompt: buildGoalContinuationPrompt(resumed),
            goal: resumed,
            notice: `Resumed goal (${resumed.goalId}): ${resumed.objective}`
          }
        }
        if (lower === "edit" || lower.startsWith("edit ")) {
          const nextObjective = rawArgs.slice(4).trim()
          if (nextObjective.length === 0) {
            return { kind: "output", text: "Usage: /goal edit <new objective>" }
          }
          const updated = this.goalStore.editObjective(nextObjective)
          if (!updated) {
            return {
              kind: "output",
              text: "No goal exists to edit. Start one with /goal <objective>."
            }
          }
          if (updated.status === "active") {
            this.enablePersistentMode()
            return {
              kind: "goal-run",
              prompt: buildGoalObjectiveUpdatedPrompt(updated),
              goal: updated,
              notice: `Updated goal objective: ${updated.objective}`
            }
          }
          return { kind: "output", text: `Updated goal objective: ${updated.objective}` }
        }

        // Parse optional leading `--budget <tokens>` flag before objective text
        let tokenBudget: number | undefined
        let objectiveText = rawArgs
        const budgetMatch = /^--budget\s+(\S+)\s+([\s\S]+)$/.exec(rawArgs)
        if (budgetMatch) {
          const parsedBudget = parseGoalBudget(budgetMatch[1])
          if (parsedBudget === undefined) {
            return {
              kind: "output",
              text: `Invalid goal token budget '${budgetMatch[1]}'. Example: /goal --budget 200k Fix failing tests`
            }
          }
          tokenBudget = parsedBudget
          objectiveText = (budgetMatch[2] ?? "").trim()
        }

        // Match Codex: `/goal` enables persistent mode, while only `/persistent` turns it off.
        this.enablePersistentMode()
        const created = this.goalStore.createGoal(objectiveText, tokenBudget)
        const budgetSuffix =
          created.tokenBudget !== undefined
            ? ` · budget: ${created.tokenBudget.toLocaleString("en-US")} tok`
            : ""
        return {
          kind: "goal-run",
          prompt: `Pursue and verify the following thread goal until every requirement is proven complete, then call \`update_goal({ status: "complete" })\`:\n\n<goal_objective>\n${created.objective}\n</goal_objective>`,
          goal: created,
          notice: `Goal started (${created.goalId}${budgetSuffix}): ${created.objective}`
        }
      }

      case "mcp": {
        const parts = parsed.args
          .trim()
          .split(/\s+/)
          .filter((p) => p.length > 0)
        const sub = parts[0]?.toLowerCase()
        if (!sub || sub === "status" || sub === "list") {
          return { kind: "mcp", action: "status" }
        }
        if (sub === "connect" || sub === "reconnect") {
          return { kind: "mcp", action: "connect", target: parts[1] ?? "all" }
        }
        if (sub === "disconnect" || sub === "stop") {
          return { kind: "mcp", action: "disconnect", target: parts[1] ?? "all" }
        }
        if (sub === "refresh" || sub === "reload") {
          return { kind: "mcp", action: "refresh" }
        }
        return {
          kind: "output",
          text: "Usage: /mcp [status | connect <name|all> | disconnect <name|all> | refresh]"
        }
      }

      case "todos":
        return { kind: "output", text: this.todoStore.formatList() }

      case "decision": {
        const raw = parsed.args.trim()
        const parts = raw.length > 0 ? raw.split(/\s+/) : []
        const sub = (parts[0] ?? "status").toLowerCase()
        if (sub === "status") {
          return {
            kind: "output",
            text: formatDecisionStatus(
              this.decisionSettings,
              this.lastDecisionEndpoint,
              this.decisionStore.getReceipts()
            )
          }
        }
        if (sub === "on" || sub === "enable") {
          this.decisionSettings = { ...this.decisionSettings, enabled: true }
          return { kind: "output", text: "Nemotron-3.5-Decision gate enabled." }
        }
        if (sub === "off" || sub === "disable") {
          this.decisionSettings = { ...this.decisionSettings, enabled: false }
          return { kind: "output", text: "Nemotron-3.5-Decision gate disabled." }
        }
        if (sub === "layout") {
          const arg = (parts[1] ?? "").toLowerCase()
          if (arg === "accuracy" || arg === "state_sees_own_question") {
            this.decisionSettings = { ...this.decisionSettings, layout: "state_sees_own_question" }
            return { kind: "output", text: "Decision layout set to accuracy (state_sees_own_question)." }
          }
          if (arg === "throughput" || arg === "packed" || arg === "state_sees_no_questions") {
            this.decisionSettings = { ...this.decisionSettings, layout: "state_sees_no_questions" }
            return { kind: "output", text: "Decision layout set to throughput (state_sees_no_questions)." }
          }
          if (arg === "all" || arg === "state_sees_all_questions") {
            this.decisionSettings = { ...this.decisionSettings, layout: "state_sees_all_questions" }
            return { kind: "output", text: "Decision layout set to all (state_sees_all_questions)." }
          }
          return { kind: "output", text: DECISION_USAGE }
        }
        if (sub === "url") {
          const targetUrl = parts[1]?.trim()
          if (!targetUrl) return { kind: "output", text: DECISION_USAGE }
          if (targetUrl.toLowerCase() === "clear" || targetUrl.toLowerCase() === "auto") {
            this.decisionSettings = { ...this.decisionSettings, explicitBaseUrl: undefined }
            this.lastDecisionEndpoint = undefined
            return { kind: "output", text: "Cleared explicit decision URL (will auto-discover)." }
          }
          this.decisionSettings = { ...this.decisionSettings, explicitBaseUrl: targetUrl }
          this.lastDecisionEndpoint = undefined
          return { kind: "output", text: `Decision endpoint URL set to ${targetUrl}.` }
        }
        if (sub === "receipts") {
          const receipts = this.decisionStore.getReceipts()
          if (receipts.length === 0) {
            return { kind: "output", text: "No decision receipts recorded in this session yet." }
          }
          const lines = receipts
            .slice(-12)
            .map(
              (r) =>
                `${r.id} · ${r.kind} -> ${r.verdict} (${r.fallback ? "fallback" : `${r.model} · ${r.layout} · ${Math.round(r.latencyMs)}ms`})`
            )
          return { kind: "output", text: lines.join("\n") }
        }
        if (sub === "trace") {
          return {
            kind: "output",
            text: formatPolicyTraceTable(
              this.decisionStore.getManifest(),
              this.decisionStore.getSpans()
            )
          }
        }
        if (sub === "manifest") {
          return {
            kind: "output",
            text: formatPolicyManifestSummary(this.decisionStore.getManifest())
          }
        }
        return { kind: "output", text: DECISION_USAGE }
      }

      case "perm":
      case "permission":
      case "permissions": {
        const target = parsed.args.trim().toLowerCase()
        if (target.length === 0) {
          return {
            kind: "output",
            text: `Permission mode: ${formatPermissionModeLabel(this.permissionMode)}\nUsage: /perm auto | plan | ask   (or press Shift+Tab)`
          }
        }
        const decoded = Schema.decodeUnknownOption(AgentPermissionMode)(target)
        if (Option.isSome(decoded)) {
          this.setPermissionMode(decoded.value)
          return {
            kind: "permission-changed",
            mode: decoded.value,
            text: `Permission mode set to ${formatPermissionModeLabel(decoded.value)}.`
          }
        }
        return {
          kind: "output",
          text: `Invalid permission mode '${target}'. Use: /perm auto | plan | ask`
        }
      }

      case "checkpoint": {
        const label = parsed.args.trim()
        return { kind: "checkpoint-save", label: label.length > 0 ? label : undefined }
      }

      case "checkpoints":
        return { kind: "checkpoint-list" }

      case "undo": {
        const id = parsed.args.trim()
        return { kind: "checkpoint-undo", checkpointId: id.length > 0 ? id : undefined }
      }

      case "skills":
        return {
          kind: "output",
          text: formatSkillsAndCommandsList(this.skills, this.customCommands)
        }

      case "help":
        return {
          kind: "output",
          text: [
            "Available commands:",
            "  /resume [id|#]     List or resume saved sessions for this workspace",
            "  /sessions          List saved sessions for this workspace",
            "  /fork              Fork the current conversation into a new session file",
            "  /compact [focus]   Condense conversation history to save context tokens",
            "  /find <text>       Search lines in the current session transcript",
            "  /diff [--staged]   Show colored git diff for the current workspace",
            "  /export [path]     Export the current session as ATIF-v1.8 (--atif|--jsonl|--md, --no-redact)",
            "  /rsi [objective]   Recursive Self-Improvement loop (status|scorecard|run-shift|pause|resume|cap|mine)",
            "  /bench [task|cmd]  Load & run Terminal-Bench tasks live in Docker (list|random|load|verify|status|reset|stop|sync)",
            "  /goal [objective]  Autonomous multi-turn thread goal (--budget <n>|edit|pause|resume|clear)",
            "  /persistent [mode] Toggle persistent multi-turn execution mode (on|off|status)",
            "  /theme <name>      Switch color theme (dark, light, or none)",
            "  /mcp [action]      Inspect, connect, or disconnect MCP servers & tools",
            "  /skills            List discovered skills and custom slash commands",
            "  /todos             Show current session todo checklist",
            "  /perm [mode]       Switch permission mode: auto, plan (read-only), or ask (Shift+Tab)",
            "  /checkpoint [lbl]  Save a git workspace checkpoint (/checkpoints to list)",
            "  /undo [id]         Restore workspace files from a saved git checkpoint",
            "  /model [id|#]      List or switch across Cloud and Local Psionic models",
            "  /mode [mode]       Switch between auto, cloud, and local modes",
            "  /harness [profile] Inspect or switch PQ4A decoder harness (off|fast|balanced|peak|auto)",
            "  /effort [level]    Inspect or switch PQ4A reasoning effort (off|low|medium|high|xhigh|auto)",
            "  /tools             List active workspace tools (read, write, edit, bash, agent, mcp)",
            "  /agents            List built-in subagent profiles (explore, plan, general, fork, verify, past_chat)",
            "  /login [email|key] Log in to OpenAgents Cloud (unlocks all remote models)",
            "  /logout            Log out of OpenAgents Cloud",
            "  /whoami            Show logged-in OpenAgents account and credits",
            "  /log               Show path to this session's JSONL transcript",
            "  /status            Show active mode, account, provider, and endpoint",
            "  /usage             Show session & estimated context token counts",
            "  /clear             Clear conversation history",
            "  /exit              Quit Psionic Code"
          ].join("\n")
        }

      default: {
        const customCmd = this.customCommands.find((c) => c.name === parsed.name)
        if (customCmd) {
          const expanded = expandCustomCommandPrompt(customCmd, parsed.args)
          if (expanded) {
            return { kind: "prompt", prompt: expanded }
          }
        }
        const matchedSkill = this.skills.find((s) => s.name.toLowerCase() === parsed.name)
        if (matchedSkill) {
          const expanded = expandSkillPrompt(matchedSkill, parsed.args)
          if (expanded) {
            return { kind: "prompt", prompt: expanded }
          }
        }
        return {
          kind: "output",
          text: `Unknown command '/${parsed.name}'. Type /help for available commands.`
        }
      }
    }
  }

  streamTurn(
    userPrompt: string,
    options: {
      readonly signal?: AbortSignal | undefined
      readonly fetchImpl?: typeof fetch | undefined
      readonly onApprovalRequest?: ToolApprovalHandler | undefined
    } = {}
  ): Stream.Stream<ChatTurnEvent, ChatProviderError> {
    const { visibleTools, dynamicToolCandidates, deferredCandidatePool, toolMap } =
      this.resolveTurnToolSurface()
    const wireTools = toWireToolDefinitions(visibleTools)
    const toolContext: ToolExecutionContext = {
      cwd: this.cwd,
      sessionId: this.transcript?.sessionId ?? "psionic-session",
      agentId: "psionic-main",
      model: this.endpoint.model,
      modelLabel: this.getActiveModelLabel(),
      provider: this.endpoint.provider,
      mode: this.mode,
      endpointBaseUrl: this.endpoint.baseUrl,
      signal: options.signal
    }

    return this.streamMultiStepTurn(
      userPrompt,
      wireTools,
      dynamicToolCandidates,
      deferredCandidatePool,
      toolMap,
      toolContext,
      options
    )
  }

  private streamMultiStepTurn(
    userPrompt: string,
    baseWireTools: ReadonlyArray<ReturnType<typeof toWireToolDefinitions>[number]>,
    dynamicToolCandidates: ReadonlyArray<WorkspaceTool>,
    deferredCandidatePool: ReadonlyArray<WorkspaceTool>,
    toolMap: ReadonlyMap<string, WorkspaceTool>,
    toolContext: ToolExecutionContext,
    options: {
      readonly signal?: AbortSignal | undefined
      readonly fetchImpl?: typeof fetch | undefined
      readonly onApprovalRequest?: ToolApprovalHandler | undefined
    }
  ): Stream.Stream<ChatTurnEvent, ChatProviderError> {
    const wireTools: Array<ReturnType<typeof toWireToolDefinitions>[number]> = [...baseWireTools]
    const turnNumber = this.turns + 1
    this.decisionStore.setTurnNumber(turnNumber)
    this.transcript?.recordUserPrompt(turnNumber, userPrompt)
    const expanded = expandPromptFileMentions(userPrompt, this.cwd)

    const turnMessages: Array<ChatMessage> = [
      { role: "system", content: this.getSystemPrompt() },
      ...this.history,
      { role: "user", content: expanded.promptForModel }
    ]
    const newHistoryEntries: Array<ChatMessage> = [
      { role: "user", content: expanded.promptForModel }
    ]
    const executedCalls = new Set<string>()
    const zeroMatchQueries = new Map<string, number>()
    const exhaustiveUnfilteredGreps = new Map<string, string>()

    let totalInput = 0
    let totalCachedInput = 0
    let sawCachedInput = false
    let totalOutput = 0
    let sawUsage = false
    let latestMetrics: ChatTurnMetrics | undefined
    let aggregatedHarness: ChatHarnessMetrics | undefined
    let lastNonEmptyText = ""
    let consecutiveToolErrors = 0
    let lastRoundHadReadOrSearch = false
    let lastRoundMutated = false
    let lastRoundBashFailed = false
    let limitNoticeSent = false
    let activeTurnEndpoint = this.endpoint
    let routedEffortOverride: ReasoningEffortProfile | undefined
    let truncatedRetries = 0
    let lengthContinuations = 0
    let autoCompactsThisTurn = 0
    let reactiveCompactionAttempts = 0
    let zeroWriteContinuations = 0
    let containerFileWrites = 0
    let totalToolsExecuted = 0
    let consecutiveReadOnlyRounds = 0
    let retryEffortOverride: ReasoningEffortProfile | undefined
    let nemotronEffortOverride: ReasoningEffortProfile | undefined
    let activeDecisionEndpointForTurn: DecisionEndpoint | undefined
    let containerVerifyRepairPasses = 0
    let midTurnAuditDone = false
    let lastPhaseTacticRound = -4
    let hybridEscalated = false
    let hasRunSelfTest = false
    let latestTestOutput = ""
    const editedFilesSet = new Set<string>()
    const editCountsByFile: Record<string, number> = {}
    const recentToolLabels: Array<string> = []
    const stepZeroInlined = userPrompt.includes("=== INLINE_SOURCE ===")
    const taskSummaryForTactics = (() => {
      const idx = userPrompt.indexOf("Task Instruction:")
      const raw = idx >= 0 ? userPrompt.slice(idx + "Task Instruction:".length) : userPrompt
      const cut = raw.indexOf("[Step-0 Container Snapshot]")
      return (cut >= 0 ? raw.slice(0, cut) : raw).trim().slice(0, 900)
    })()

    const stepDownEffort = (
      current: ReasoningEffortProfile | undefined
    ): ReasoningEffortProfile => {
      if (current === "xhigh") return "high"
      if (current === "high") return "medium"
      return "low"
    }

    let briefingApplied = false
    const injectBriefingIntoSystemPrompt = (briefingBlock: string): void => {
      if (briefingApplied || briefingBlock.length === 0 || !turnMessages[0]) return
      const currentSystem = turnMessages[0].content
      const separator = currentSystem.includes(PSIONIC_SYSTEM_PROMPT_DYNAMIC_BOUNDARY)
        ? "\n\n"
        : `\n${PSIONIC_SYSTEM_PROMPT_DYNAMIC_BOUNDARY}\n`
      turnMessages[0] = {
        role: "system",
        content: `${currentSystem}${separator}${briefingBlock}`
      }
      briefingApplied = true
    }

    const runTurnCompaction = (
      kind: "auto_compact" | "reactive_compact",
      aggressive: boolean,
      overflowAttempt = 1
    ): Effect.Effect<{ readonly compacted: boolean; readonly notice?: ChatTurnEvent | undefined }> =>
      Effect.gen(function* () {
        const systemMsg = turnMessages[0]
        const nonSystem = turnMessages.slice(1)
        if (!systemMsg || (kind === "auto_compact" && nonSystem.length <= 1) || nonSystem.length === 0) {
          sessionSelf.consecutiveCompactionFailures += 1
          return { compacted: false }
        }

        // For reactive context/max_seq overflow recovery, NEVER send the already-overflowing
        // prompt back to the same overflowing endpoint. Run fast deterministic tool-pair-safe
        // recovery (<2ms) that preserves the latest atomic tool round and shrinks total prompt
        // size reliably even on small max_seq slots (e.g. 8K TPU/local servers).
        if (kind === "reactive_compact") {
          const recovered = compactForOverflowRecovery(nonSystem, {
            systemContent: systemMsg.content,
            userPrompt,
            attempt: overflowAttempt
          })
          if (recovered.afterTokens >= recovered.beforeTokens && !recovered.trimmedSystem) {
            sessionSelf.consecutiveCompactionFailures += 1
            return { compacted: false }
          }
          const nextSystemMsg: ChatMessage = recovered.trimmedSystem
            ? { role: "system", content: recovered.systemContent }
            : systemMsg
          turnMessages.length = 0
          turnMessages.push(nextSystemMsg, ...recovered.compactedMessages)
          sessionSelf.history = [...recovered.compactedMessages]
          executedCalls.clear()
          zeroMatchQueries.clear()
          exhaustiveUnfilteredGreps.clear()
          sessionSelf.consecutiveCompactionFailures = 0
          sessionSelf.lastCompactedAtTurn = sessionSelf.turns
          sessionSelf.transcript?.recordCompaction?.({
            beforeMessages: nonSystem.length,
            afterMessages: recovered.compactedMessages.length,
            beforeTokens: recovered.beforeTokens,
            afterTokens: recovered.afterTokens,
            summary: recovered.summary
          })
          const notice = ChatTurnEvent.cases.SystemOneNotice.make({
            component: "reactive_compact",
            summary: `Recovered context overflow: ${nonSystem.length} → ${recovered.compactedMessages.length} msgs (~${recovered.beforeTokens} → ~${recovered.afterTokens} tok${recovered.trimmedSystem ? ", trimmed workspace instructions" : ""})`,
            latencyMs: 0,
            fallback: false
          })
          return { compacted: true, notice }
        }

        const beforeTokens = estimateHistoryTokens(nonSystem)
        const resultOpt = yield* compactConversationWithDecision(
          activeTurnEndpoint,
          activeDecisionEndpointForTurn,
          nonSystem,
          {
            focus: userPrompt.slice(0, 400),
            keepRecentCount: aggressive ? 1 : 2,
            decisionSettings: sessionSelf.decisionSettings,
            store: sessionSelf.decisionStore,
            signal: options.signal,
            fetchImpl: options.fetchImpl
          }
        ).pipe(Effect.option)

        let nextMessages: Array<ChatMessage> | undefined
        let summaryText = ""
        let afterTokens = beforeTokens

        if (Option.isSome(resultOpt) && resultOpt.value.afterTokens < beforeTokens) {
          nextMessages = [...resultOpt.value.compactedMessages]
          summaryText = resultOpt.value.summary
          afterTokens = resultOpt.value.afterTokens
        } else {
          // Fall back to extractive/model summarization when scoring kept too much verbatim
          const baseOpt = yield* compactConversationHistory(activeTurnEndpoint, nonSystem, {
            focus: userPrompt.slice(0, 400),
            signal: options.signal,
            fetchImpl: options.fetchImpl
          }).pipe(Effect.option)
          if (Option.isSome(baseOpt) && baseOpt.value.afterTokens < beforeTokens) {
            nextMessages = repairToolPairInvariants(baseOpt.value.compactedMessages)
            summaryText = baseOpt.value.summary
            afterTokens = estimateHistoryTokens(nextMessages)
          } else if (aggressive && nonSystem.length > 1) {
            // Last-resort head-drop preserving the newest turn cleanly for 413 recovery
            const tail = repairToolPairInvariants(nonSystem.slice(-1))
            const headDigest = nonSystem
              .slice(0, -1)
              .map((m) => `- [${m.role}] ${m.content.replace(/\s+/g, " ").slice(0, 120)}`)
              .slice(-12)
              .join("\n")
            const fallbackCompacted: Array<ChatMessage> = [
              {
                role: "user",
                content: `<compacted_context>\nEmergency overflow compaction:\n${headDigest}\n</compacted_context>`
              },
              ...tail
            ]
            const fallbackTokens = estimateHistoryTokens(fallbackCompacted)
            if (fallbackTokens < beforeTokens) {
              nextMessages = fallbackCompacted
              summaryText = "Emergency overflow compaction (trimmed older turns)."
              afterTokens = fallbackTokens
            }
          }
        }

        if (!nextMessages || afterTokens >= beforeTokens) {
          sessionSelf.consecutiveCompactionFailures += 1
          return { compacted: false }
        }

        turnMessages.length = 0
        turnMessages.push(systemMsg, ...nextMessages)
        sessionSelf.history = [...nextMessages]
        executedCalls.clear()
        zeroMatchQueries.clear()
        exhaustiveUnfilteredGreps.clear()
        sessionSelf.consecutiveCompactionFailures = 0
        if (sessionSelf.turns - sessionSelf.lastCompactedAtTurn <= 1) {
          sessionSelf.rapidCompactionCount += 1
        } else {
          sessionSelf.rapidCompactionCount = 1
        }
        sessionSelf.lastCompactedAtTurn = sessionSelf.turns
        sessionSelf.transcript?.recordCompaction?.({
          beforeMessages: nonSystem.length,
          afterMessages: nextMessages.length,
          beforeTokens,
          afterTokens,
          summary: summaryText
        })

        const notice = ChatTurnEvent.cases.SystemOneNotice.make({
          component: kind,
          summary: `Auto-compacted context: ${nonSystem.length} → ${nextMessages.length} msgs (~${beforeTokens} → ~${afterTokens} tok)`,
          latencyMs: 0,
          fallback: false
        })
        return { compacted: true, notice }
      })

    const runRound = (
      round: number,
      synthesisMode: "normal" | "notice" | "hard-none"
    ): Stream.Stream<ChatTurnEvent, ChatProviderError> => {
      if (round > 0 && !briefingApplied && this.lastTurnBriefing?.briefingBlock) {
        injectBriefingIntoSystemPrompt(this.lastTurnBriefing.briefingBlock)
      }
      const configuredContextWindow =
        this.contextWindowTokensOverride ?? resolveModelContextWindowTokens(activeTurnEndpoint)
      const contextWindow =
        this.learnedContextWindowTokens !== undefined
          ? Math.min(configuredContextWindow, this.learnedContextWindowTokens)
          : configuredContextWindow
      const estimatedToolSchemaTokens = wireTools.length * 140
      const estimatedTurnTokens = estimateHistoryTokens(turnMessages) + estimatedToolSchemaTokens
      const autoCompactThreshold = Math.floor(contextWindow * AUTO_COMPACT_THRESHOLD_RATIO)
      const shouldProactivelyCompact =
        turnMessages.length > 3 &&
        estimatedTurnTokens >= autoCompactThreshold &&
        this.consecutiveCompactionFailures < AUTO_COMPACT_MAX_CONSECUTIVE_FAILURES &&
        this.rapidCompactionCount < AUTO_COMPACT_RAPID_REFILL_LIMIT &&
        autoCompactsThisTurn < 2

      const executeRoundBody = (): Stream.Stream<ChatTurnEvent, ChatProviderError> => {
      let roundDone:
        | {
            readonly text: string
            readonly reasoning: string
            readonly toolCalls: ReadonlyArray<ChatToolCall>
            readonly thoughtSignature?: string | undefined
            readonly thoughtSignatureModelId?: string | undefined
            readonly usage?: ChatUsage | undefined
            readonly metrics?: ChatTurnMetrics | undefined
            readonly finishReason?: string | undefined
            readonly truncated?: boolean | undefined
          }
        | undefined

      // Keep the identical `tools` array on synthesis rounds so local Psionic `--auto-prefix-cache`
      // preserves 100% of the KV prefix instead of cold-prefilling. Keep `toolChoice: "auto"` on
      // the native budget-notice round so Qwen4 isn't prematurely hard-masked, falling back to
      // `toolChoice: "none"` only if the model violates the notice and still emits tool calls.
      const toolChoice: "auto" | "none" | undefined = Match.value(synthesisMode).pipe(
        Match.when("hard-none", () => "none" as const),
        Match.when("notice", () => "auto" as const),
        Match.when("normal", () => undefined),
        Match.exhaustive
      )
      // Round-aware IR6 in-place effort for local PQ4A/Qwen4; inside Terminal-Bench containers
      // Nemotron-3.5-Decision-8B Tactic A (`nemotronEffortOverride`) drives dynamic per-phase
      // effort (`high` for diagnosis/complex edits, `low` for routine reads/tests). When off,
      // keep `auto` at fast `"low"` on read/normal rounds so PQ4A doesn't burn 20s thinking per read.
      const isLocalQwen4 = isLocalPsionicQwen4Endpoint(activeTurnEndpoint)
      const isContainerBound = this.containerBinding !== null
      const effectiveEffort: ReasoningEffortProfile | undefined = retryEffortOverride
        ? retryEffortOverride
        : nemotronEffortOverride && isContainerBound
          ? nemotronEffortOverride
          : isLocalQwen4
            ? resolveRoundReasoningEffort({
                baseEffort:
                  this.reasoningEffort === "auto" &&
                  routedEffortOverride !== undefined &&
                  !isContainerBound
                    ? routedEffortOverride
                    : this.reasoningEffort,
                round,
                synthesisMode,
                consecutiveToolErrors,
                lastRoundHadReadOrSearch: isContainerBound ? false : lastRoundHadReadOrSearch,
                lastRoundMutated,
                lastRoundBashFailed
              })
            : this.reasoningEffort === "auto"
              ? routedEffortOverride
              : this.reasoningEffort
      // Consume one-shot Nemotron effort boost so it never pins local PQ4A into slow thinking across rounds.
      if (nemotronEffortOverride !== undefined) {
        nemotronEffortOverride = undefined
      }
      const workspaceSnippets = isLocalQwen4
        ? this.workspaceContext.getSnippets(this.workspaceSessionId)
        : undefined
      const modelStream = streamChatTurn(activeTurnEndpoint, turnMessages, {
        tools: wireTools,
        toolChoice,
        decoderHarness: this.decoderHarness,
        reasoningEffort: effectiveEffort,
        workspaceSnippets,
        signal: options.signal,
        fetchImpl: options.fetchImpl
      }).pipe(
        Stream.filter((event) => {
          if (ChatTurnEvent.guards.Done(event)) {
            roundDone = {
              text: event.text,
              reasoning: event.reasoning,
              toolCalls: synthesisMode === "hard-none" ? [] : (event.toolCalls ?? []),
              thoughtSignature: event.thoughtSignature,
              thoughtSignatureModelId: event.thoughtSignatureModelId,
              usage: event.usage,
              metrics: event.metrics,
              finishReason: event.finishReason,
              truncated: event.truncated
            }
            return false
          }
          return true
        })
      )

      const afterModel: Stream.Stream<ChatTurnEvent, ChatProviderError> = Stream.suspend(() => {
        const done = roundDone
        if (!done) {
          return Stream.empty
        }
        if (done.text.trim().length > 0) {
          lastNonEmptyText = done.text
        }
        if (done.usage) {
          sawUsage = true
          totalInput += done.usage.inputTokens
          totalOutput += done.usage.outputTokens
          if (done.usage.cachedInputTokens !== undefined) {
            sawCachedInput = true
            totalCachedInput += done.usage.cachedInputTokens
          }
        }
        if (done.metrics) {
          if (done.metrics.harness) {
            aggregatedHarness = mergeHarnessMetrics(aggregatedHarness, done.metrics.harness)
          }
          latestMetrics =
            aggregatedHarness !== undefined
              ? { ...done.metrics, harness: aggregatedHarness }
              : done.metrics
        }

        if (done.toolCalls.length === 0 || synthesisMode === "hard-none") {
          // L1 recovery (LAW-TB-007): if the upstream SSE connection closed before `[DONE]` / `finish_reason`
          // with zero text and zero tool calls (e.g., mid-reasoning cloud gateway timeout), retry up to 2x
          // stepping down reasoning effort so the model emits a concrete tool call instead of silently ending.
          if (
            done.truncated === true &&
            done.toolCalls.length === 0 &&
            done.text.trim().length === 0 &&
            synthesisMode === "normal" &&
            !options.signal?.aborted &&
            truncatedRetries < 2
          ) {
            truncatedRetries += 1
            retryEffortOverride = stepDownEffort(effectiveEffort)
            turnMessages.push({
              role: "user",
              content:
                "Your previous response stream was interrupted mid-reasoning before emitting any output or tool call. Keep reasoning brief and invoke the next concrete tool call (or write/edit target files) immediately."
            })
            return Stream.suspend(() => runRound(round + 1, "normal"))
          }
          // Output-length continuation: if the model stopped mid-response due to `length` / `max_tokens`
          // with partial prose and no tool calls, issue up to 2 clean continuations.
          if (
            done.toolCalls.length === 0 &&
            done.text.trim().length > 0 &&
            (done.finishReason === "length" || done.finishReason === "max_tokens") &&
            synthesisMode === "normal" &&
            !options.signal?.aborted &&
            lengthContinuations < 2
          ) {
            lengthContinuations += 1
            turnMessages.push(
              { role: "assistant", content: done.text },
              {
                role: "user",
                content:
                  "Your previous response hit the output token limit. Continue directly from where you stopped without repeating earlier text."
              }
            )
            return Stream.suspend(() => runRound(round + 1, "normal"))
          }
          // F6 recovery (DEAD-TB-007): inside a Terminal-Bench container, if the model ended a turn with
          // prose planning and zero workspace mutations, automatically nudge it to implement and test.
          if (
            this.containerBinding !== null &&
            done.toolCalls.length === 0 &&
            synthesisMode === "normal" &&
            !options.signal?.aborted &&
            containerFileWrites === 0 &&
            zeroWriteContinuations < 2
          ) {
            zeroWriteContinuations += 1
            if (done.text.trim().length > 0) {
              const planMsg: ChatMessage = {
                role: "assistant",
                content: done.text.slice(0, 3_000)
              }
              turnMessages.push(planMsg)
              newHistoryEntries.push(planMsg)
            }
            const nudgeMsg: ChatMessage = {
              role: "user",
              content:
                "No workspace files have been written or edited yet. Do not stop with a prose plan — use `write` or `edit` right now to implement the solution and run a self-test script in `bash`."
            }
            turnMessages.push(nudgeMsg)
            newHistoryEntries.push(nudgeMsg)
            return Stream.suspend(() => runRound(round + 1, "normal"))
          }

          // Tactic B + C (`verify-repair` / `hybrid-delegate`): Before finishing a container turn
          // that edited files, run deterministic container evidence collection + Nemotron-3.5-Decision-8B
          // narrow requirement verification (`SO-08`), driving bounded high-effort repair passes for
          // unsatisfied requirements (`p < 0.65`) and optional Nemotron-gated Neon diagnosis.
          if (
            this.containerBinding !== null &&
            done.toolCalls.length === 0 &&
            synthesisMode === "normal" &&
            !options.signal?.aborted &&
            containerFileWrites > 0 &&
            containerVerifyRepairPasses < 2 &&
            tacticEnablesVerifyRepair(this.containerTacticProfile) &&
            this.decisionSettings.enabled
          ) {
            const activeBinding = this.containerBinding
            const assistantSnapshot = done.text.trim().length > 0 ? done.text : lastNonEmptyText
            return Stream.unwrap(
              Effect.gen(function* () {
                const evidence = yield* Effect.promise(() =>
                  collectContainerVerificationEvidence(
                    activeBinding,
                    [...editedFilesSet],
                    latestTestOutput
                  )
                )
                const judge = yield* judgeContainerRequirementsDecision(
                  activeDecisionEndpointForTurn,
                  {
                    rawPrompt: userPrompt,
                    assistantFinalText: assistantSnapshot,
                    evidence,
                    repairPass: containerVerifyRepairPasses,
                    maxRepairPasses: 2
                  },
                  sessionSelf.decisionSettings,
                  sessionSelf.decisionStore
                )
                const noticeEvent = !judge.fallback
                  ? ChatTurnEvent.cases.SystemOneNotice.make({
                      component: "verify_judge",
                      summary: judge.allSatisfied
                        ? `Verified ${judge.verdicts.length}/${judge.verdicts.length} container requirements.`
                        : `Flagged ${judge.failedRequirements.length}/${judge.verdicts.length} unsatisfied requirements -> repair pass ${containerVerifyRepairPasses + 1}.`,
                      latencyMs: judge.latencyMs,
                      fallback: false
                    })
                  : undefined

                if (judge.shouldRepair && judge.repairPrompt) {
                  containerVerifyRepairPasses += 1
                  let repairContent = judge.repairPrompt

                  // Tactic C (`hybrid-delegate`): if local PQ4A still failed after repair pass 1
                  // and Nemotron flags `shouldEscalateDiagnose`, dispatch ONE read-only Cloud Neon
                  // diagnosis subagent over the container files + failing requirements, then let
                  // local PQ4A execute the edits and verify.
                  if (
                    tacticEnablesHybridDelegate(sessionSelf.containerTacticProfile) &&
                    containerVerifyRepairPasses >= 2 &&
                    judge.shouldEscalateDiagnose &&
                    !hybridEscalated &&
                    sessionSelf.cloudAuth?.accessToken &&
                    isLocalPsionicQwen4Endpoint(activeTurnEndpoint)
                  ) {
                    hybridEscalated = true
                    const diagEndpoint: ChatEndpoint = {
                      provider: "openagents",
                      protocol: "openai",
                      baseUrl: `${sessionSelf.cloudAuth.origin.replace(/\/+$/, "")}/api/v1`,
                      model: "google/gemini-4-neon",
                      apiKey: sessionSelf.cloudAuth.accessToken
                    }
                    const readOnlyContainerTools = sessionSelf.baseTools.filter((t) => t.readOnly)
                    const diagSession = new ChatSession(
                      diagEndpoint,
                      "You are a concise read-only senior debugging specialist. Inspect the container files and failing requirements, and output a crisp, exact, line-level root-cause checklist of the remaining bugs and exact fixes needed. Do not modify files.",
                      [],
                      "cloud",
                      sessionSelf.cloudAuth,
                      readOnlyContainerTools,
                      sessionSelf.cwd,
                      undefined,
                      {
                        depth: 1,
                        enableSubagents: false,
                        reasoningEffort: "low",
                        decisionSettings: { enabled: false },
                        containerTacticProfile: "off"
                      }
                    )
                    diagSession.bindContainer(activeBinding)
                    const diagPrompt = [
                      "Diagnose the remaining bugs for this task:",
                      taskSummaryForTactics,
                      "",
                      "Failing / unverified requirements:",
                      ...judge.failedRequirements.map((f, i) => `${i + 1}. ${f.requirement.text}`),
                      "",
                      "Current diff / code excerpt:",
                      evidence.diffOrCodeExcerpt.slice(0, 3_000),
                      "",
                      "Read any relevant files under `/app` and return exact, concise line-level fixes (keep total response under 3,000 characters: one crisp bullet per bug with file, function, and exact change)."
                    ].join("\n")
                    let diagText = ""
                    yield* diagSession
                      .streamTurn(diagPrompt, { signal: options.signal })
                      .pipe(
                        Stream.runForEach((ev) =>
                          Effect.sync(() => {
                            if (ev._tag === "Delta") diagText += ev.text
                          })
                        ),
                        Effect.catch(() => Effect.void)
                      )
                    if (diagText.trim().length > 0) {
                      repairContent = `${repairContent}\n\n[Specialist Root-Cause Diagnosis]\n${diagText.trim().slice(0, 7_000)}`
                    }
                  }

                  if (assistantSnapshot.trim().length > 0) {
                    const prevAssist: ChatMessage = {
                      role: "assistant",
                      content: assistantSnapshot.slice(0, 2_500)
                    }
                    turnMessages.push(prevAssist)
                    newHistoryEntries.push(prevAssist)
                  }
                  const repairMsg: ChatMessage = {
                    role: "user",
                    content: repairContent
                  }
                  turnMessages.push(repairMsg)
                  newHistoryEntries.push(repairMsg)
                  nemotronEffortOverride = "medium"
                  const nextStream = Stream.suspend(() => runRound(round + 1, "normal"))
                  return noticeEvent
                    ? Stream.concat(Stream.make(noticeEvent), nextStream)
                    : nextStream
                }

                // All requirements satisfied (or repair budget spent): emit normal Done
                const finalText = assistantSnapshot
                const assistantEntry: ChatMessage = {
                  role: "assistant",
                  content: finalText,
                  ...(done.reasoning.length > 0 ? { reasoningContent: done.reasoning } : {}),
                  ...(done.thoughtSignature ? { thoughtSignature: done.thoughtSignature } : {}),
                  ...(done.thoughtSignatureModelId
                    ? { thoughtSignatureModelId: done.thoughtSignatureModelId }
                    : {})
                }
                newHistoryEntries.push(assistantEntry)
                sessionSelf.history.push(...newHistoryEntries)
                sessionSelf.turns += 1
                if (sawUsage) {
                  sessionSelf.totalInputTokens += totalInput
                  sessionSelf.totalOutputTokens += totalOutput
                }
                const finalDone: {
                  text: string
                  reasoning: string
                  usage?: ChatUsage
                  metrics?: ChatTurnMetrics
                } = { text: finalText, reasoning: done.reasoning }
                if (sawUsage) {
                  finalDone.usage = sawCachedInput
                    ? {
                        inputTokens: totalInput,
                        outputTokens: totalOutput,
                        cachedInputTokens: totalCachedInput
                      }
                    : { inputTokens: totalInput, outputTokens: totalOutput }
                }
                if (latestMetrics) finalDone.metrics = latestMetrics
                sessionSelf.transcript?.recordAssistantTurn({
                  turn: turnNumber,
                  text: finalText,
                  reasoning: done.reasoning,
                  rounds: round + 1,
                  forcedSynthesis: false,
                  ...(done.thoughtSignature ? { thoughtSignature: done.thoughtSignature } : {}),
                  ...(done.thoughtSignatureModelId
                    ? { thoughtSignatureModelId: done.thoughtSignatureModelId }
                    : {}),
                  usage: finalDone.usage,
                  metrics: finalDone.metrics,
                  harness: finalDone.metrics?.harness
                })
                const doneEvent = ChatTurnEvent.cases.Done.make(finalDone)
                return noticeEvent
                  ? Stream.make(noticeEvent, doneEvent)
                  : Stream.make(doneEvent)
              })
            )
          }

          const finalText = done.text.trim().length > 0 ? done.text : lastNonEmptyText
          const assistantEntry: ChatMessage = {
            role: "assistant",
            content: finalText,
            ...(done.reasoning.length > 0 ? { reasoningContent: done.reasoning } : {}),
            ...(done.thoughtSignature ? { thoughtSignature: done.thoughtSignature } : {}),
            ...(done.thoughtSignatureModelId
              ? { thoughtSignatureModelId: done.thoughtSignatureModelId }
              : {})
          }
          newHistoryEntries.push(assistantEntry)
          this.history.push(...newHistoryEntries)
          this.turns += 1
          if (sawUsage) {
            this.totalInputTokens += totalInput
            this.totalOutputTokens += totalOutput
          }
          interface FinalDoneFields {
            text: string
            reasoning: string
            usage?: ChatUsage
            metrics?: ChatTurnMetrics
          }
          const finalDone: FinalDoneFields = {
            text: finalText,
            reasoning: done.reasoning
          }
          if (sawUsage) {
            finalDone.usage = sawCachedInput
              ? {
                  inputTokens: totalInput,
                  outputTokens: totalOutput,
                  cachedInputTokens: totalCachedInput
                }
              : { inputTokens: totalInput, outputTokens: totalOutput }
          }
          if (latestMetrics) {
            finalDone.metrics = latestMetrics
          }
          this.transcript?.recordAssistantTurn({
            turn: turnNumber,
            text: finalText,
            reasoning: done.reasoning,
            rounds: round + 1,
            forcedSynthesis: synthesisMode !== "normal",
            ...(done.thoughtSignature ? { thoughtSignature: done.thoughtSignature } : {}),
            ...(done.thoughtSignatureModelId
              ? { thoughtSignatureModelId: done.thoughtSignatureModelId }
              : {}),
            usage: finalDone.usage,
            metrics: finalDone.metrics,
            harness: finalDone.metrics?.harness
          })
          return Stream.make(ChatTurnEvent.cases.Done.make(finalDone))
        }

        // Clear one-shot retry effort step-down once a round successfully emits tool calls.
        retryEffortOverride = undefined
        // Only enforce a round ceiling if an explicit finite `maxToolRounds` was configured.
        // By default (`Number.POSITIVE_INFINITY`), both main sessions and subagents run until completion.
        const effectiveMaxRounds = this.maxToolRounds
        if (limitNoticeSent || round >= effectiveMaxRounds) {
          const fallbackReminder =
            "Tool calls are disabled for this final response. Write your concise final answer now using only the evidence gathered above."
          const lastMsg = turnMessages[turnMessages.length - 1]
          if (lastMsg && lastMsg.role === "user") {
            turnMessages[turnMessages.length - 1] = {
              role: "user",
              content: `${lastMsg.content}\n${fallbackReminder}`
            }
          } else {
            turnMessages.push({ role: "user", content: fallbackReminder })
          }
          return Stream.suspend(() => runRound(round + 1, "hard-none"))
        }

        const assistantWithCalls: ChatMessage = {
          role: "assistant",
          content: done.text,
          toolCalls: done.toolCalls,
          ...(done.reasoning.length > 0 ? { reasoningContent: done.reasoning } : {}),
          ...(done.thoughtSignature ? { thoughtSignature: done.thoughtSignature } : {}),
          ...(done.thoughtSignatureModelId
            ? { thoughtSignatureModelId: done.thoughtSignatureModelId }
            : {})
        }
        turnMessages.push(assistantWithCalls)
        newHistoryEntries.push(assistantWithCalls)

        const startEvents: ReadonlyArray<ChatTurnEvent> = done.toolCalls.map((call) => {
          const tool = toolMap.get(call.name)
          const summary = tool ? tool.summarizeArgs(call.arguments) : ""
          return ChatTurnEvent.cases.ToolCallStart.make({
            id: call.id,
            name: call.name,
            summary,
            rawArgs: call.arguments
          })
        })

        const effectiveToolContext: ToolExecutionContext =
          options.signal && toolContext.signal !== options.signal
            ? { ...toolContext, signal: options.signal }
            : toolContext

        const resolvePermissionTarget = (
          call: ChatToolCall,
          tool: WorkspaceTool
        ): {
          readonly effectiveTool: WorkspaceTool
          readonly effectiveName: string
          readonly effectiveSummary: string
          readonly effectiveRawArgs: string
        } => {
          if (tool.name === CALL_DYNAMIC_TOOL_NAME) {
            const resolved = parseDeferredToolInvocation(call.arguments, deferredCandidatePool)
            if (resolved.ok) {
              return {
                effectiveTool: resolved.tool,
                effectiveName: resolved.tool.name,
                effectiveSummary: resolved.tool.summarizeArgs(resolved.targetRawArgs),
                effectiveRawArgs: resolved.targetRawArgs
              }
            }
          }
          return {
            effectiveTool: tool,
            effectiveName: tool.name,
            effectiveSummary: tool.summarizeArgs(call.arguments),
            effectiveRawArgs: call.arguments
          }
        }

        const batches = partitionToolCalls(
          done.toolCalls,
          (call) => {
            const tool = toolMap.get(call.name)
            if (!tool) return false
            const resolved = resolvePermissionTarget(call, tool).effectiveTool
            if (!resolved.isConcurrencySafe()) return false
            if (
              this.permissionMode === "ask" &&
              isMutatingToolName(resolved.name, resolved.readOnly)
            ) {
              return false
            }
            return true
          },
          MAX_TOOL_CONCURRENCY
        )

        let nextSynthesisMode: "normal" | "notice" =
          round + 1 >= effectiveMaxRounds ? "notice" : "normal"
        const transcript = this.transcript
        const currentPermMode = this.permissionMode
        const approvedForSession = this.sessionApprovedTools
        const workspaceContext = this.workspaceContext
        const workspaceSessionId = this.workspaceSessionId
        const spillSessionId = this.transcript?.sessionId ?? this.spillSessionId
        const spillBaseTmpDir = this.spillBaseTmpDir
        const contentReplacementState = this.contentReplacementState
        const activeEndpoint = this.endpoint
        const decisionSettings = this.decisionSettings
        const decisionStore = this.decisionStore
        const decisionCwd = this.cwd
        const cloudApiKey = this.cloudAuth?.accessToken
        const recentUserPrompt = userPrompt
        const setLastDecisionEndpoint = (ep: DecisionEndpoint | undefined): void => {
          this.lastDecisionEndpoint = ep
        }
        const escalateEffortInPlace = (): void => {
          if (this.reasoningEffort !== "high" && this.reasoningEffort !== "xhigh") {
            this.reasoningEffort = "high"
          }
        }
        const currentEffortForGate = this.reasoningEffort

        const toolExecutionStream: Stream.Stream<ChatTurnEvent, ChatProviderError> =
          Stream.callback<ChatTurnEvent, ChatProviderError>((queue) =>
            Effect.forkScoped(
              Effect.gen(function* () {
                for (const startEvent of startEvents) {
                  Queue.offerUnsafe(queue, startEvent)
                }

                // Freeze parent prompt + conversation snapshot once per tool batch so all parallel
                // `subagent_type: "fork"` siblings share a 100% byte-identical prefix.
                const turnForkSnapshot: PsionicParentForkSnapshot = {
                  provider: activeTurnEndpoint.provider,
                  model: activeTurnEndpoint.model,
                  baseUrl: activeTurnEndpoint.baseUrl,
                  systemPrompt: turnMessages[0]?.content ?? sessionSelf.getSystemPrompt(),
                  messages: turnMessages.slice(1).map((m) => ({
                    ...m,
                    ...(m.toolCalls ? { toolCalls: m.toolCalls.map((tc) => ({ ...tc })) } : {})
                  }))
                }

                const hasMutatingCall = done.toolCalls.some((call) => {
                  const t = toolMap.get(call.name)
                  if (!t) return false
                  const permTarget = resolvePermissionTarget(call, t)
                  return isMutatingToolName(permTarget.effectiveName, permTarget.effectiveTool.readOnly)
                })
                const activeDecisionEndpoint =
                  decisionSettings.enabled && (hasMutatingCall || consecutiveToolErrors >= 1)
                    ? yield* resolveActiveDecisionEndpoint(decisionSettings, {
                        cloudApiKey
                      })
                    : undefined
                if (activeDecisionEndpoint) {
                  setLastDecisionEndpoint(activeDecisionEndpoint)
                }

                interface ExecutedToolCallRecord {
                  readonly call: ChatToolCall
                  readonly summary: string
                  readonly deduped: boolean
                  readonly mutated: boolean
                  readonly ok: boolean
                  readonly preview: string
                  readonly durationMs: number
                  readonly content: string
                  readonly rawOutput?: string | undefined
                }

                const executeSingleCall = (
                  call: ChatToolCall
                ): Effect.Effect<ExecutedToolCallRecord> =>
                  Effect.gen(function* () {
                    const started = Date.now()
                    const tool = toolMap.get(call.name)
                    const summary = tool ? tool.summarizeArgs(call.arguments) : ""
                    const dedupeKey = `${call.name}:${canonicalizeToolArgs(call.name, call.arguments)}`
                    const grepMeta =
                      call.name === "grep" ? parseGrepMeta(call.arguments) : undefined

                    if (options.signal?.aborted) {
                      const durationMs = Date.now() - started
                      const event = ChatTurnEvent.cases.ToolCallResult.make({
                        id: call.id,
                        name: call.name,
                        summary,
                        preview: "aborted",
                        ok: false,
                        durationMs
                      })
                      Queue.offerUnsafe(queue, event)
                      return {
                        call,
                        summary,
                        deduped: false,
                        mutated: false,
                        ok: false,
                        preview: "aborted",
                        durationMs,
                        content: `Aborted ${call.name}.`
                      }
                    }

                    const isDedupeEligible = Boolean(tool?.isReadOnly())
                    if (isDedupeEligible && executedCalls.has(dedupeKey)) {
                      const durationMs = Date.now() - started
                      const event = ChatTurnEvent.cases.ToolCallResult.make({
                        id: call.id,
                        name: call.name,
                        summary,
                        preview: "duplicate skipped",
                        ok: false,
                        durationMs
                      })
                      Queue.offerUnsafe(queue, event)
                      return {
                        call,
                        summary,
                        deduped: true,
                        mutated: false,
                        ok: false,
                        preview: "duplicate skipped",
                        durationMs,
                        content:
                          `Duplicate tool call skipped: ${call.name}(${summary}) already ran earlier in this turn with unchanged workspace state. ` +
                          "Do not repeat identical calls — use the previous result or give your final answer now."
                      }
                    }

                    // If an unfiltered grep(pattern) already exhaustively returned all matches (< max limit),
                    // any narrower extension/path-filtered grep for the same query is strictly redundant.
                    if (grepMeta && !grepMeta.isUnfiltered) {
                      const priorSummary = exhaustiveUnfilteredGreps.get(grepMeta.query)
                      if (priorSummary !== undefined) {
                        const durationMs = Date.now() - started
                        const event = ChatTurnEvent.cases.ToolCallResult.make({
                          id: call.id,
                          name: call.name,
                          summary,
                          preview: "already searched all files",
                          ok: false,
                          durationMs
                        })
                        Queue.offerUnsafe(queue, event)
                        return {
                          call,
                          summary,
                          deduped: true,
                          mutated: false,
                          ok: false,
                          preview: "already searched all files",
                          durationMs,
                          content:
                            `Skipped redundant filtered search: an unfiltered grep("${grepMeta.query}") already searched ALL files in ${effectiveToolContext.cwd} (${priorSummary}). ` +
                            "Do not sweep individual file extensions — synthesize your answer from the unfiltered results (or report that it is absent from this checkout)."
                        }
                      }
                    }

                    if (isDedupeEligible) {
                      executedCalls.add(dedupeKey)
                    }

                    if (!tool) {
                      const msg = `Unknown tool '${call.name}'.`
                      const durationMs = Date.now() - started
                      const event = ChatTurnEvent.cases.ToolCallResult.make({
                        id: call.id,
                        name: call.name,
                        summary,
                        preview: "unknown tool",
                        ok: false,
                        durationMs
                      })
                      Queue.offerUnsafe(queue, event)
                      return {
                        call,
                        summary,
                        deduped: false,
                        mutated: false,
                        ok: false,
                        preview: "unknown tool",
                        durationMs,
                        content: msg
                      }
                    }

                    // Enforce permission modes (`plan` read-only / `ask` interactive approval),
                    // unwrapping `call_dynamic_tool` to the resolved target tool so deferred
                    // MCP/dynamic tools never bypass permission, worktree, or decision-gate policies.
                    const permTarget = resolvePermissionTarget(call, tool)
                    if (
                      isMutatingToolName(
                        permTarget.effectiveName,
                        permTarget.effectiveTool.readOnly
                      )
                    ) {
                      if (currentPermMode === "plan") {
                        const durationMs = Date.now() - started
                        const event = ChatTurnEvent.cases.ToolCallResult.make({
                          id: call.id,
                          name: call.name,
                          summary,
                          preview: "blocked (plan mode)",
                          ok: false,
                          durationMs
                        })
                        Queue.offerUnsafe(queue, event)
                        return {
                          call,
                          summary,
                          deduped: false,
                          mutated: false,
                          ok: false,
                          preview: "blocked (plan mode)",
                          durationMs,
                          content: `Blocked '${permTarget.effectiveName}' because Psionic Code is in read-only plan mode. Ask the user to press Shift+Tab (or run /perm auto) to enable edits.`
                        }
                      }
                      // Inside an isolated disposable Terminal-Bench container, containerTools.ts
                      // already deterministically enforces `/tests` and `/solution` boundaries in 0ms;
                      // skip the ~3-6s per-call Nemotron host safety gate so the agent keeps full speed.
                      const safetyDecision =
                        sessionSelf.containerBinding !== null
                          ? { action: "allow" as const, reason: "isolated container sandbox" }
                          : yield* evaluateToolSafetyDecision(
                              activeDecisionEndpoint,
                              {
                                cwd: decisionCwd,
                                permissionMode: currentPermMode,
                                toolName: permTarget.effectiveName,
                                summary: permTarget.effectiveSummary,
                                rawArgs: permTarget.effectiveRawArgs,
                                recentUserPrompt
                              },
                              decisionSettings,
                              decisionStore
                            )
                      if (safetyDecision.action === "block") {
                        const durationMs = Date.now() - started
                        const event = ChatTurnEvent.cases.ToolCallResult.make({
                          id: call.id,
                          name: call.name,
                          summary,
                          preview: "blocked (decision gate)",
                          ok: false,
                          durationMs
                        })
                        Queue.offerUnsafe(queue, event)
                        return {
                          call,
                          summary,
                          deduped: false,
                          mutated: false,
                          ok: false,
                          preview: "blocked (decision gate)",
                          durationMs,
                          content: `${safetyDecision.reason} Do not execute this command without explicit user approval.`
                        }
                      }

                      const worktreeCheck =
                        sessionSelf.worktreeRoot !== undefined
                          ? checkWorktreeToolConfinement({
                              toolName: permTarget.effectiveName,
                              rawArgs: permTarget.effectiveRawArgs,
                              worktreeRoot: sessionSelf.worktreeRoot,
                              readOnlyMode: false
                            })
                          : { safe: true as const }

                      const approvalRequest = options.onApprovalRequest
                      const needsApproval =
                        !worktreeCheck.safe ||
                        (currentPermMode === "ask" &&
                          !approvedForSession.has(permTarget.effectiveName)) ||
                        safetyDecision.action === "prompt_user"
                      if (needsApproval) {
                        const approvalReason = !worktreeCheck.safe
                          ? (worktreeCheck.reason ?? "worktree confinement violation")
                          : safetyDecision.reason
                        if (!approvalRequest) {
                          const durationMs = Date.now() - started
                          const event = ChatTurnEvent.cases.ToolCallResult.make({
                            id: call.id,
                            name: call.name,
                            summary,
                            preview: !worktreeCheck.safe
                              ? "blocked (worktree confinement)"
                              : "denied (non-interactive)",
                            ok: false,
                            durationMs
                          })
                          Queue.offerUnsafe(queue, event)
                          return {
                            call,
                            summary,
                            deduped: false,
                            mutated: false,
                            ok: false,
                            preview: !worktreeCheck.safe
                              ? "blocked (worktree confinement)"
                              : "denied (non-interactive)",
                            durationMs,
                            content: `Blocked '${permTarget.effectiveName}(${permTarget.effectiveSummary})': explicit user approval is required (${approvalReason}), but this session is non-interactive.`
                          }
                        }
                        const decision = yield* Effect.promise(() =>
                          approvalRequest({
                            toolName: permTarget.effectiveName,
                            summary: permTarget.effectiveSummary,
                            rawArgs: permTarget.effectiveRawArgs
                          })
                        )
                        if (decision === "allow-session" && worktreeCheck.safe) {
                          approvedForSession.add(permTarget.effectiveName)
                        } else if (decision === "deny") {
                          const durationMs = Date.now() - started
                          const event = ChatTurnEvent.cases.ToolCallResult.make({
                            id: call.id,
                            name: call.name,
                            summary,
                            preview: "denied by user",
                            ok: false,
                            durationMs
                          })
                          Queue.offerUnsafe(queue, event)
                          return {
                            call,
                            summary,
                            deduped: false,
                            mutated: false,
                            ok: false,
                            preview: "denied by user",
                            durationMs,
                            content: `User denied execution of '${permTarget.effectiveName}(${permTarget.effectiveSummary})'. Do not retry this call unless asked.`
                          }
                        }
                      }
                    }

                    const output = isSubagentTool(tool)
                      ? yield* tool.executeWithHooks(call.arguments, effectiveToolContext, {
                          signal: options.signal,
                          fetchImpl: options.fetchImpl,
                          onApprovalRequest: options.onApprovalRequest,
                          parentForkSnapshot: turnForkSnapshot,
                          onProgress: (detail) => {
                            Queue.offerUnsafe(
                              queue,
                              ChatTurnEvent.cases.ToolCallProgress.make({
                                id: call.id,
                                name: call.name,
                                detail
                              })
                            )
                          }
                        })
                      : yield* tool.executeRaw(call.arguments, effectiveToolContext)

                    const durationMs = Date.now() - started
                    let content = output.content

                    // Reset read/search deduplication caches after any workspace mutation (write/edit/mutating bash/subagent)
                    if (output.mutated) {
                      executedCalls.clear()
                      zeroMatchQueries.clear()
                      exhaustiveUnfilteredGreps.clear()
                    }

                    // Passive post-edit LSP diagnostics (host workspace only, lazy & deduplicated)
                    if (
                      output.ok &&
                      (call.name === "write" || call.name === "edit") &&
                      sessionSelf.containerBinding === null
                    ) {
                      const mutatedPath = extractMutatedFilePath(call.arguments)
                      if (
                        mutatedPath &&
                        sessionSelf.lspBridge.supportsPassiveDiagnostics(mutatedPath)
                      ) {
                        const passive = yield* sessionSelf.lspBridge.collectPassivePostEditDiagnostics(
                          mutatedPath,
                          effectiveToolContext.cwd
                        )
                        if (passive.formattedBlock) {
                          content = `${content}\n\n${passive.formattedBlock}`
                        }
                      }
                    }

                    if (grepMeta) {
                      if (grepMeta.isUnfiltered && output.ok) {
                        const matchCount = Number.parseInt(output.preview, 10)
                        if (Number.isFinite(matchCount) && matchCount < 20) {
                          exhaustiveUnfilteredGreps.set(grepMeta.query, output.preview)
                        }
                      }
                      if (output.preview === "0 matches") {
                        const count = (zeroMatchQueries.get(grepMeta.query) ?? 0) + 1
                        zeroMatchQueries.set(grepMeta.query, count)
                        if (count >= ZERO_MATCH_WARN_THRESHOLD) {
                          content +=
                            `\nNote: '${grepMeta.query}' returned 0 matches across ${count} searches in ${effectiveToolContext.cwd}. ` +
                            "Stop repeating this search and report what you found (or that it is absent from this checkout)."
                        }
                      }
                    }

                    const event = ChatTurnEvent.cases.ToolCallResult.make({
                      id: call.id,
                      name: call.name,
                      summary,
                      preview: output.preview,
                      ok: output.ok,
                      durationMs,
                      mutated: output.mutated === true
                    })
                    Queue.offerUnsafe(queue, event)

                    return {
                      call,
                      summary,
                      deduped: false,
                      mutated: output.mutated === true,
                      ok: output.ok,
                      preview: output.preview,
                      durationMs,
                      content,
                      ...(output.rawOutput !== undefined ? { rawOutput: output.rawOutput } : {})
                    }
                  })

                const results: Array<ExecutedToolCallRecord> = []
                for (const batch of batches) {
                  const batchResults = yield* Effect.forEach(batch.calls, executeSingleCall, {
                    concurrency: batch.concurrency
                  })
                  results.push(...batchResults)
                }

                const allDeduped = results.length > 0 && results.every((r) => r.deduped)
                if (allDeduped) {
                  nextSynthesisMode = "notice"
                }
                let workspaceDirty = false
                let roundHadReadOrSearch = false
                let roundMutated = false
                let roundBashFailed = false
                let roundRemainingChars = DEFAULT_ROUND_AGGREGATE_OUTPUT_CHARS
                for (let resultIdx = 0; resultIdx < results.length; resultIdx += 1) {
                  const r = results[resultIdx]!
                  let resultContent = r.content
                  if (!r.deduped) {
                    const spillSource = r.rawOutput ?? r.content
                    try {
                      const spillRes = spillToolOutputIfNeeded({
                        toolCallId: r.call.id,
                        toolName: r.call.name,
                        content: spillSource,
                        sessionId: spillSessionId,
                        state: contentReplacementState,
                        roundRemainingChars,
                        baseTmpDir: spillBaseTmpDir
                      })
                      resultContent = spillRes.content
                    } catch {
                      resultContent = r.content
                    }
                    roundRemainingChars = Math.max(0, roundRemainingChars - resultContent.length)
                  }
                  if (
                    r.call.name === "read" ||
                    r.call.name === "grep" ||
                    r.call.name === "glob" ||
                    r.call.name === "list" ||
                    r.call.name === LSP_TOOL_NAME
                  ) {
                    roundHadReadOrSearch = true
                  }
                  if (r.mutated && r.ok) {
                    roundMutated = true
                  }
                  if (r.call.name === "bash" && !r.ok) {
                    roundBashFailed = true
                  }
                  if (r.ok) {
                    consecutiveToolErrors = 0
                    if (
                      isLocalPsionicQwen4Endpoint(activeEndpoint) &&
                      (r.call.name === "read" || r.call.name === "edit" || r.call.name === "write")
                    ) {
                      let parsedInput: unknown
                      try {
                        parsedInput = JSON.parse(r.call.arguments)
                      } catch {
                        parsedInput = undefined
                      }
                      if (
                        workspaceContext.recordToolCompletion(workspaceSessionId, {
                          tool: r.call.name,
                          input: parsedInput,
                          result: r.content
                        })
                      ) {
                        workspaceDirty = true
                      }
                    }
                  } else {
                    consecutiveToolErrors += 1
                    if (consecutiveToolErrors >= 2) {
                      resultContent += TWO_CONSECUTIVE_TOOL_ERRORS_NOTE
                      if (decisionSettings.enabled && activeDecisionEndpoint) {
                        const escDecision = yield* evaluateEscalationDecision(
                          activeDecisionEndpoint,
                          {
                            consecutiveErrors: consecutiveToolErrors,
                            currentEffort: currentEffortForGate,
                            recentToolName: r.call.name,
                            recentToolError: resultContent,
                            userPrompt: recentUserPrompt
                          },
                          decisionSettings,
                          decisionStore
                        )
                        if (escDecision.action === "escalate_effort_inplace") {
                          escalateEffortInPlace()
                          resultContent +=
                            "\nNote (Nemotron Decision): Escalated reasoning effort to 'high' in-place while preserving resident prefix cache."
                        } else if (escDecision.action === "compact_and_handoff") {
                          resultContent +=
                            "\nNote (Nemotron Decision): Repeated failures detected — summarize a concise diagnostic brief or escalate to a specialist model / user."
                        }
                      }
                    }
                  }
                  transcript?.recordToolCall({
                    turn: turnNumber,
                    round: round + 1,
                    id: r.call.id,
                    name: r.call.name,
                    arguments: r.call.arguments,
                    summary: r.summary,
                    deduped: r.deduped,
                    ok: r.ok,
                    preview: r.preview,
                    durationMs: r.durationMs,
                    content: resultContent,
                    ...(resultIdx === 0 && done.text.length > 0
                      ? { assistantContent: done.text }
                      : {}),
                    ...(resultIdx === 0 && done.reasoning.length > 0
                      ? { assistantReasoning: done.reasoning }
                      : {}),
                    ...(resultIdx === 0 && done.thoughtSignature
                      ? { assistantThoughtSignature: done.thoughtSignature }
                      : {}),
                    ...(resultIdx === 0 && done.thoughtSignatureModelId
                      ? { assistantThoughtSignatureModelId: done.thoughtSignatureModelId }
                      : {}),
                    ...(r.call.thoughtSignature
                      ? { callThoughtSignature: r.call.thoughtSignature }
                      : {}),
                    ...(r.call.thoughtSignatureModelId
                      ? { callThoughtSignatureModelId: r.call.thoughtSignatureModelId }
                      : {})
                  })
                  const toolMsg: ChatMessage = {
                    role: "tool",
                    content: resultContent,
                    toolCallId: r.call.id,
                    toolName: r.call.name
                  }
                  turnMessages.push(toolMsg)
                  newHistoryEntries.push(toolMsg)
                }
                lastRoundHadReadOrSearch = roundHadReadOrSearch
                lastRoundMutated = roundMutated
                lastRoundBashFailed = roundBashFailed
                // Track per-file edits, reusable self-tests, and recent tool labels for Nemotron tactics
                for (const r of results) {
                  totalToolsExecuted += 1
                  recentToolLabels.push(`${r.call.name}(${r.summary.slice(0, 48)})${r.ok ? "" : ":ERR"}`)
                  if (recentToolLabels.length > 16) recentToolLabels.shift()
                  if (r.ok && (r.call.name === "write" || r.call.name === "edit")) {
                    const target = r.summary.split(":")[0]?.trim() || r.summary
                    if (target && !target.startsWith("/tmp/")) {
                      editedFilesSet.add(target)
                      editCountsByFile[target] = (editCountsByFile[target] ?? 0) + 1
                    }
                    if (target.startsWith("/tmp/") && /test|verify/i.test(target)) {
                      hasRunSelfTest = true
                    }
                  }
                  if (r.call.name === "bash") {
                    if (/\/tmp\/[^\s'"]*(?:test|verify)|pytest\b/i.test(r.call.arguments)) {
                      hasRunSelfTest = true
                      latestTestOutput = r.content.slice(-1_600)
                    } else if (r.ok && r.content.length > 0) {
                      latestTestOutput = r.content.slice(-800)
                    }
                  }
                }
                if (roundMutated) {
                  containerFileWrites += 1
                  consecutiveReadOnlyRounds = 0
                } else {
                  consecutiveReadOnlyRounds += 1
                }
                // Tactic A (`phase-effort`): Nemotron-3.5-Decision-8B inflection monitor with strict
                // 4-round cooldown so total overhead stays < 5s and local PQ4A keeps fast `low` throughput.
                const maxSingleFileEdits = Math.max(0, ...Object.values(editCountsByFile))
                const cooldownReady = round - lastPhaseTacticRound >= 4
                const shouldRunPhaseTactic =
                  sessionSelf.containerBinding !== null &&
                  tacticEnablesPhaseEffort(sessionSelf.containerTacticProfile) &&
                  cooldownReady &&
                  ((containerFileWrites === 0 && consecutiveReadOnlyRounds >= 4) ||
                    (maxSingleFileEdits >= 3 && !hasRunSelfTest) ||
                    roundBashFailed ||
                    (round + 1) % 6 === 0)
                if (shouldRunPhaseTactic) {
                  lastPhaseTacticRound = round
                  const tacticDecision = yield* evaluateContainerPhaseTactic(
                    activeDecisionEndpointForTurn,
                    {
                      taskSummary: taskSummaryForTactics,
                      round: round + 1,
                      stepZeroInlined,
                      filesEdited: [...editedFilesSet],
                      editCountsByFile,
                      consecutiveReadOnlyRounds,
                      consecutiveErrors: consecutiveToolErrors,
                      recentTools: recentToolLabels,
                      hasRunSelfTest,
                      lastToolOk: results.every((r) => r.ok)
                    },
                    sessionSelf.decisionSettings,
                    sessionSelf.decisionStore
                  )
                  if (tacticDecision.recommendedEffort !== "low") {
                    nemotronEffortOverride = tacticDecision.recommendedEffort
                  }
                  if (!tacticDecision.fallback) {
                    Queue.offerUnsafe(
                      queue,
                      ChatTurnEvent.cases.SystemOneNotice.make({
                        component: "monitor_signal",
                        summary: `Nemotron tactic: effort=${tacticDecision.recommendedEffort}${tacticDecision.pivotToEdit ? " · pivot_to_edit" : ""}${tacticDecision.editThrash ? " · break_edit_thrash" : ""}${tacticDecision.needsFullSelftest ? " · write_selftest" : ""}`,
                        latencyMs: tacticDecision.latencyMs,
                        fallback: false
                      })
                    )
                  }
                  if (tacticDecision.deterministicCue && turnMessages.length > 0) {
                    const lastIdx = turnMessages.length - 1
                    const prevMsg = turnMessages[lastIdx]
                    if (prevMsg && prevMsg.role === "tool") {
                      turnMessages[lastIdx] = {
                        ...prevMsg,
                        content: `${prevMsg.content}\n\n${tacticDecision.deterministicCue}`
                      }
                    }
                  }
                } else if (
                  sessionSelf.containerBinding !== null &&
                  containerFileWrites === 0 &&
                  (consecutiveReadOnlyRounds === 6 || consecutiveReadOnlyRounds === 12) &&
                  turnMessages.length > 0
                ) {
                  const lastIdx = turnMessages.length - 1
                  const prevMsg = turnMessages[lastIdx]
                  if (prevMsg && prevMsg.role === "tool") {
                    turnMessages[lastIdx] = {
                      ...prevMsg,
                      content:
                        `${prevMsg.content}\n\n[Container Checkpoint] ${consecutiveReadOnlyRounds} tool rounds elapsed with 0 file edits/writes. ` +
                        "Stop exploratory probing, write or edit the target files now, and verify with a single reusable test script in /tmp."
                    }
                  }
                }
                // Mid-turn Tactic B + C audit at round 14 once target files have been edited:
                // catches incomplete fixes before wall-clock runs out (and gates Tactic C Neon
                // read-only diagnosis in `hybrid-delegate` mode!).
                if (
                  sessionSelf.containerBinding !== null &&
                  !midTurnAuditDone &&
                  totalToolsExecuted >= 12 &&
                  editedFilesSet.size > 0 &&
                  tacticEnablesVerifyRepair(sessionSelf.containerTacticProfile) &&
                  sessionSelf.decisionSettings.enabled &&
                  turnMessages.length > 0
                ) {
                  midTurnAuditDone = true
                  const activeBinding = sessionSelf.containerBinding
                  const evidence = yield* Effect.promise(() =>
                    collectContainerVerificationEvidence(
                      activeBinding,
                      [...editedFilesSet],
                      latestTestOutput
                    )
                  )
                  const judge = yield* judgeContainerRequirementsDecision(
                    activeDecisionEndpointForTurn,
                    {
                      rawPrompt: userPrompt,
                      assistantFinalText: lastNonEmptyText,
                      evidence,
                      repairPass: containerVerifyRepairPasses,
                      maxRepairPasses: 2
                    },
                    sessionSelf.decisionSettings,
                    sessionSelf.decisionStore
                  )
                  if (!judge.fallback) {
                    Queue.offerUnsafe(
                      queue,
                      ChatTurnEvent.cases.SystemOneNotice.make({
                        component: "verify_judge",
                        summary: judge.allSatisfied
                          ? `Mid-turn audit: ${judge.verdicts.length}/${judge.verdicts.length} requirements look verified.`
                          : `Mid-turn audit: ${judge.failedRequirements.length}/${judge.verdicts.length} requirements still unverified (escalateP=${judge.escalateProbability.toFixed(2)}).`,
                        latencyMs: judge.latencyMs,
                        fallback: false
                      })
                    )
                  }
                  if (!judge.allSatisfied && judge.repairPrompt) {
                    let auditNote = judge.repairPrompt
                    if (
                      tacticEnablesHybridDelegate(sessionSelf.containerTacticProfile) &&
                      judge.shouldEscalateDiagnose &&
                      !hybridEscalated &&
                      sessionSelf.cloudAuth?.accessToken &&
                      isLocalPsionicQwen4Endpoint(activeTurnEndpoint)
                    ) {
                      hybridEscalated = true
                      const diagEndpoint: ChatEndpoint = {
                        provider: "openagents",
                        protocol: "openai",
                        baseUrl: `${sessionSelf.cloudAuth.origin.replace(/\/+$/, "")}/api/v1`,
                        model: "google/gemini-4-neon",
                        apiKey: sessionSelf.cloudAuth.accessToken
                      }
                      const readOnlyContainerTools = sessionSelf.baseTools.filter((t) => t.readOnly)
                      const diagSession = new ChatSession(
                        diagEndpoint,
                        "You are a concise read-only senior debugging specialist. Inspect the container files and failing requirements, and output a crisp, exact, line-level root-cause checklist of the remaining bugs and exact fixes needed. Do not modify files.",
                        [],
                        "cloud",
                        sessionSelf.cloudAuth,
                        readOnlyContainerTools,
                        sessionSelf.cwd,
                        undefined,
                        {
                          depth: 1,
                          enableSubagents: false,
                          reasoningEffort: "low",
                          decisionSettings: { enabled: false },
                          containerTacticProfile: "off"
                        }
                      )
                      diagSession.bindContainer(activeBinding)
                      const diagPrompt = [
                        "Diagnose the remaining bugs in `/app` for this task:",
                        taskSummaryForTactics,
                        "",
                        "Unverified requirements:",
                        ...judge.failedRequirements.map((f, i) => `${i + 1}. ${f.requirement.text}`),
                        "",
                        "Current container diff/code:",
                        evidence.diffOrCodeExcerpt.slice(0, 3_000),
                        "",
                        "Read any needed files under `/app` and return exact, concise line-level fixes (keep total response under 3,000 characters: one crisp bullet per bug with file, function, and exact change)."
                      ].join("\n")
                      let diagText = ""
                      const diagStart = Date.now()
                      yield* diagSession
                        .streamTurn(diagPrompt, { signal: options.signal })
                        .pipe(
                          Stream.runForEach((ev) =>
                            Effect.sync(() => {
                              if (ev._tag === "Delta") diagText += ev.text
                            })
                          ),
                          Effect.catch(() => Effect.void)
                        )
                      if (diagText.trim().length > 0) {
                        Queue.offerUnsafe(
                          queue,
                          ChatTurnEvent.cases.SystemOneNotice.make({
                            component: "escalation",
                            summary: `Nemotron-gated read-only Neon diagnosis delivered (${diagText.length} chars) -> local PQ4A executing fixes.`,
                            latencyMs: Date.now() - diagStart,
                            fallback: false
                          })
                        )
                        auditNote = `${auditNote}\n\n[Specialist Root-Cause Diagnosis]\n${diagText.trim().slice(0, 7_000)}`
                      }
                    }
                    const lastIdx = turnMessages.length - 1
                    const prevMsg = turnMessages[lastIdx]
                    if (prevMsg && prevMsg.role === "tool") {
                      turnMessages[lastIdx] = {
                        ...prevMsg,
                        content: `${prevMsg.content}\n\n${auditNote}`
                      }
                    }
                  }
                }
                if (workspaceDirty) {
                  const snippets = workspaceContext.getSnippets(workspaceSessionId)
                  if (snippets.length > 0) {
                    // Coalesced synchronous loopback sync (~1-2ms) BEFORE the next inference round
                    // so POST /v1/workspace-context never races behind streamChatTurn on sv->mu.
                    yield* Effect.promise(() =>
                      forwardPsionicQwen4WorkspaceContext(activeEndpoint.baseUrl, snippets, {
                        fetchImpl: options.fetchImpl,
                        timeoutMs: 120
                      }).catch(() => undefined)
                    )
                  }
                }
                if (nextSynthesisMode === "notice") {
                  limitNoticeSent = true
                  turnMessages.push({
                    role: "user",
                    content: allDeduped
                      ? "Duplicate tool call loop detected. Using only the evidence gathered above, write your concise final answer now without calling more tools."
                      : "Configured round limit reached for this turn. Using only the evidence gathered above, write your concise final answer now without calling more tools."
                  })
                }
                Queue.endUnsafe(queue)
              })
            )
          )

        return Stream.concat(
          toolExecutionStream,
          Stream.suspend(() => runRound(round + 1, nextSynthesisMode))
        )
      })

      const rawRoundStream = Stream.concat(modelStream, afterModel).pipe(
        Stream.catch((err) => {
          if (
            isContextOverflowError(err) &&
            !options.signal?.aborted &&
            reactiveCompactionAttempts < 3 &&
            this.consecutiveCompactionFailures < AUTO_COMPACT_MAX_CONSECUTIVE_FAILURES &&
            turnMessages.length >= 2
          ) {
            reactiveCompactionAttempts += 1
            // Learn the server's real effective max_seq ceiling so later rounds in this
            // session proactively compact BEFORE hitting max_seq again.
            const observedCeiling = Math.max(4_096, Math.floor(estimatedTurnTokens * 0.85))
            this.learnedContextWindowTokens =
              this.learnedContextWindowTokens !== undefined
                ? Math.min(this.learnedContextWindowTokens, observedCeiling)
                : observedCeiling
            const attemptNum = reactiveCompactionAttempts
            return Stream.unwrap(
              Effect.map(runTurnCompaction("reactive_compact", true, attemptNum), (res) => {
                if (!res.compacted) {
                  return Stream.fail(err)
                }
                const retryStream = Stream.suspend(() => runRound(round, synthesisMode))
                return res.notice ? Stream.concat(Stream.make(res.notice), retryStream) : retryStream
              })
            )
          }
          return Stream.fail(err)
        })
      )
      return rawRoundStream
      }

      if (shouldProactivelyCompact) {
        autoCompactsThisTurn += 1
        return Stream.unwrap(
          Effect.map(runTurnCompaction("auto_compact", false), (res) => {
            const body = executeRoundBody()
            return res.notice ? Stream.concat(Stream.make(res.notice), body) : body
          })
        )
      }
      return executeRoundBody()
    }

    const shouldBriefTurn =
      this.depth === 0 &&
      this.containerBinding === null &&
      this.decisionSettings.enabled &&
      (turnNumber === 1 || this.history.length === 0)
    const shouldPrepareSystemOne = this.depth === 0
    const sessionSelf = this

    const turnStream: Stream.Stream<ChatTurnEvent, ChatProviderError> = shouldPrepareSystemOne
      ? Stream.unwrap(
          Effect.gen(function* () {
            const endpoint = sessionSelf.decisionSettings.enabled
              ? yield* resolveActiveDecisionEndpoint(sessionSelf.decisionSettings, {
                  cloudOrigin: sessionSelf.cloudAuth?.origin,
                  cloudApiKey: sessionSelf.cloudAuth?.accessToken
                })
              : undefined
            if (endpoint) {
              sessionSelf.lastDecisionEndpoint = endpoint
              activeDecisionEndpointForTurn = endpoint
            }

            const preEvents: Array<ChatTurnEvent> = []
            let touchedPaths: ReadonlyArray<string> = [...expanded.attachedPaths]

            // Never fire slow local-GPU Decision-8B HTTP reads (`:8094`) synchronously
            // before Turn 1 when the main executor shares the same local GPU: waiting
            // stalls Turn 1 by 4-8s, while client-side timeout aborts leave
            // psionic-decision-serve burning Metal/CUDA bandwidth during PQ4A prefill
            // and decode (collapsing TTFT & tok/s). Fall back to 0ms heuristics on
            // Turn 1 when sharing local GPU; fast/explicit/cloud endpoints still run
            // inline within the 450ms budget.
            const TURN_ONE_INLINE_BUDGET_MS = 450
            const turnOneDecisionSettings = {
              ...sessionSelf.decisionSettings,
              timeoutMs: Math.min(sessionSelf.decisionSettings.timeoutMs, TURN_ONE_INLINE_BUDGET_MS)
            }
            const sharesLocalGpuWithDecision =
              endpoint?.source === "local" &&
              (sessionSelf.endpoint.provider.startsWith("psionic-") ||
                sessionSelf.endpoint.provider === "local")
            const turnOneEndpoint = sharesLocalGpuWithDecision ? undefined : endpoint

            // Security-aware per-task profiler & effective-cost router (SO-05)
            // Always runs fail-closed secret/PII detection even when Decision-8B is offline!
            const route = yield* routeTaskExecution(
              turnOneEndpoint,
              {
                userPrompt,
                attachedContext:
                  expanded.attachedPaths.length > 0 ? expanded.promptForModel : undefined,
                mode: sessionSelf.mode,
                currentEndpoint: sessionSelf.endpoint,
                catalog: sessionSelf.catalog
              },
              turnOneDecisionSettings,
              sessionSelf.decisionStore
            )
            sessionSelf.lastTaskRoute = route
            if (route.blockedCloudEgress) {
              return Stream.fail(
                new ChatProviderError({
                  message: route.reason,
                  provider: "systemone-security-wall"
                })
              )
            }
            // Never silently hijack an explicitly selected model (e.g. google/gemini-4-neon,
            // google/gemini-4-carbon, local/pq4a) to a different endpoint/provider. Only swap
            // endpoints when the fail-closed secrets_or_pii security wall fires OR the user
            // explicitly selected the `openagents` Auto Router model.
            const allowAutoEndpointSwap =
              route.localOnlyWall || sessionSelf.endpoint.model === "openagents"
            if (allowAutoEndpointSwap) {
              const chosen = route.selectedEndpoint
              const fallbackCloudKey =
                chosen.provider === "openagents" && !chosen.apiKey
                  ? (sessionSelf.cloudAuth?.accessToken ?? sessionSelf.endpoint.apiKey)
                  : undefined
              activeTurnEndpoint = fallbackCloudKey
                ? { ...chosen, apiKey: fallbackCloudKey }
                : chosen
            } else {
              activeTurnEndpoint = sessionSelf.endpoint
            }
            if (sessionSelf.reasoningEffort === "auto" && !route.profile.fallback) {
              routedEffortOverride = route.recommendedEffort
            }
            if (route.localOnlyWall && route.selectedEndpoint.baseUrl !== sessionSelf.endpoint.baseUrl) {
              preEvents.push(
                ChatTurnEvent.cases.SystemOneNotice.make({
                  component: "task_route",
                  summary: route.reason,
                  latencyMs: route.profile.latencyMs,
                  fallback: route.profile.fallback
                })
              )
            }

            if (shouldBriefTurn) {
              const briefing = yield* buildTurnBriefing(
                turnOneEndpoint,
                {
                  cwd: sessionSelf.cwd,
                  userPrompt,
                  skills: sessionSelf.skills
                },
                turnOneDecisionSettings,
                sessionSelf.decisionStore
              )
              sessionSelf.lastTurnBriefing = briefing
              touchedPaths = [...touchedPaths, ...briefing.selectedFiles]
              injectBriefingIntoSystemPrompt(briefing.briefingBlock)
              if (!briefing.fallback && briefing.notice.length > 0) {
                preEvents.push(
                  ChatTurnEvent.cases.SystemOneNotice.make({
                    component: "turn_briefing",
                    summary: briefing.notice,
                    latencyMs: briefing.latencyMs,
                    fallback: briefing.fallback
                  })
                )
              }
            }

            if (
              dynamicToolCandidates.length > 0 &&
              sessionSelf.dynamicTools.length <= DEFERRED_TOOL_DIRECT_ATTACH_LIMIT
            ) {
              const toolSel = yield* selectDynamicToolsDecision(
                turnOneEndpoint,
                {
                  userPrompt,
                  candidates: dynamicToolCandidates
                },
                turnOneDecisionSettings,
                sessionSelf.decisionStore
              )
              // When deferred discovery tools (`get_dynamic_tools` + `call_dynamic_tool`) are
              // attached, never mutate top-level `wireTools` on offline lexical fallback so the
              // prompt/tool prefix stays byte-identical across turns.
              const allowDirectAttach =
                toolSel.selectedTools.length > 0 &&
                (!toolSel.fallback || sessionSelf.dynamicTools.length === 0)
              if (allowDirectAttach) {
                const existingNames = new Set(wireTools.map((w) => w.name))
                for (const def of toWireToolDefinitions(toolSel.selectedTools)) {
                  if (!existingNames.has(def.name)) {
                    wireTools.push(def)
                    existingNames.add(def.name)
                  }
                }
              }
            }

            const discoveredGotchas = discoverSubdirectoryGotchas(sessionSelf.cwd, touchedPaths)
            if (discoveredGotchas.length > 0) {
              const gotchaSel = yield* selectRelevantGotchasDecision(
                turnOneEndpoint,
                { userPrompt, gotchas: discoveredGotchas },
                turnOneDecisionSettings
              )
              if (gotchaSel.selected.length > 0) {
                const mergedByPath = new Map(sessionSelf.pinnedGotchas.map((g) => [g.filePath, g]))
                for (const g of gotchaSel.selected) mergedByPath.set(g.filePath, g)
                sessionSelf.pinnedGotchas = [...mergedByPath.values()]
                const gotchasBlock = formatCompactionImmuneGotchasBlock(sessionSelf.pinnedGotchas)
                if (
                  gotchasBlock.length > 0 &&
                  turnMessages[0] &&
                  !turnMessages[0].content.includes("<compaction_immune_gotchas>")
                ) {
                  const currentSystem = turnMessages[0].content
                  const separator = currentSystem.includes(PSIONIC_SYSTEM_PROMPT_DYNAMIC_BOUNDARY)
                    ? "\n\n"
                    : `\n${PSIONIC_SYSTEM_PROMPT_DYNAMIC_BOUNDARY}\n`
                  turnMessages[0] = {
                    role: "system",
                    content: `${currentSystem}${separator}${gotchasBlock}`
                  }
                }
              }
            }

            if (preEvents.length > 0) {
              return Stream.concat(Stream.fromIterable(preEvents), runRound(0, "normal"))
            }
            return runRound(0, "normal")
          })
        )
      : runRound(0, "normal")

    const monitoredStream =
      this.depth === 0
        ? attachConcurrentTurnMonitor(turnStream, {
            userPrompt,
            decisionEndpoint: this.lastDecisionEndpoint,
            settings: this.decisionSettings,
            store: this.decisionStore
          })
        : turnStream

    return monitoredStream.pipe(
      Stream.tapError((error) =>
        Effect.sync(() => {
          this.transcript?.recordError(turnNumber, error.message)
        })
      )
    )
  }
}
