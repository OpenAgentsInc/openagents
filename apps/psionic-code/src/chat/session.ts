/**
 * Layer 2 — In-memory chat session state and Cloud + Local slash-command controller.
 */
import { execFileSync } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import { canonicalizeToolCallInput } from "@openagentsinc/agent/harness/loopBreaker.ts"
import {
  createQwen4WorkspaceContextTracker,
  forwardPsionicQwen4WorkspaceContext
} from "@openagentsinc/agent/providers/qwen4WorkspaceContext.ts"
import { DEFAULT_MAX_SHELL_OUTPUT_BYTES } from "@openagentsinc/agent/sandbox/hostShellSandbox.ts"
import { ShellOutputWatchdog } from "@openagentsinc/agent/sandbox/shellOutputWatchdog.ts"
import * as Effect from "effect/Effect"
import * as Match from "effect/Match"
import * as Option from "effect/Option"
import * as Queue from "effect/Queue"
import * as Schema from "effect/Schema"
import * as Stream from "effect/Stream"
import type { DiscoveredLocalMcpServer } from "@openagentsinc/agent/mcp/localMcpDiscovery.ts"
import {
  discoverCustomAgentProfiles,
  filterToolsByPolicy,
  type CustomAgentProfile
} from "../agents/customProfiles.ts"
import type { OpenAgentsStoredAuth } from "../auth/openagentsAuth.ts"
import type { McpManager } from "../mcp/client.ts"
import {
  discoverOutputStyles,
  findOutputStyle,
  formatOutputStyleBlock,
  type OutputStyleDefinition
} from "../outputStyles/loader.ts"
import {
  PluginManifestCache,
  loadDeclarativePlugins,
  registerPluginLspBackends,
  type LoadedPluginBundle,
  type PluginLoadResult,
  type PluginLspServerSpec,
  type PluginManagedPolicy
} from "../plugins/index.ts"
import {
  formatTurnId,
  makeAgentId,
  makeSessionId,
  makeToolCallId,
  type AgentId,
  type SessionId,
  type TurnId
} from "../contracts/ids.ts"
import { assembleToolPool, type ToolExecutionContext } from "../contracts/tool.ts"
import {
  MemoryConsolidator,
  planLocalLlmMemoryConsolidation,
  prefetchRelevantMemories,
  readLegacyMemoryEntries,
  scheduleBackgroundConsolidation,
  scheduleTurnMemoryExtraction,
  scheduleTurnMemoryExtractionWithLocalLlm,
  type LegacyMemoryEntry,
  type LocalLlmMemoryCaller,
  type MemoryConsolidatorOptions,
  type MemoryPrefetchHandle,
  type PlanLocalLlmConsolidationOutcome
} from "../memory/index.ts"
import { CronScheduler } from "../runtime/scheduler.ts"
import {
  TaskRuntime,
  formatTaskNotificationsBlock,
  type PromotedForegroundTaskResult
} from "../runtime/taskRuntime.ts"
import { cloudCapabilities } from "#capabilities/cloud"
import type { CloudOtelExporterLike } from "../capabilities/cloud.types.ts"
import { tbenchCapabilities } from "#capabilities/tbench"
import type {
  RemoteControlBridge,
  RemoteControlBridgeOptions,
  RemoteControlStatus
} from "../remote/remoteControl.ts"
import {
  buildDynamicSlashDescriptors,
  createSkillHotReloadWatcher,
  createSkillTool,
  discoverCustomSlashCommands,
  discoverSkills,
  expandSkillPrompt,
  formatInvokedSkillsBlock,
  isSkillTool,
  matchesSkillPaths,
  readSkillBody,
  type DiscoveredCustomCommand,
  type DiscoveredSkillEntry,
  type InvokedSkillRecord,
  type SkillForkInvocationInput,
  type SkillHotReloadWatcher
} from "../skills/discovery.ts"
import type { SessionContainerBinding } from "@openagentsinc/agent/sandbox/containerToolRouter.ts"
import {
  TodoStore,
  createTodoTools,
  createWebFetchTool,
  type WebFetchDnsLookup
} from "../tools/extraTools.ts"
import {
  HookRunner,
  arbitratePreToolDecision,
  type HookDefinition,
  type HookDispatchResult,
  type HookEventPayload,
  type HookReloadResult
} from "../hooks/index.ts"
import {
  EXECUTE_BATCH_TOOL_NAME,
  createExecuteBatchWorkspaceTool,
  isCodeModeEnvEnabled,
  isExecuteBatchTool,
  type ExecuteBatchWorkspaceTool
} from "../tools/executeBatchTool.ts"
import {
  LSP_TOOL_NAME,
  SessionLspBridge,
  createLspTool,
  extractMutatedFilePath
} from "../tools/lspTools.ts"
import {
  READ_PDF_TOOL_NAME,
  createReadPdfWorkspaceTool,
  type CreateReadPdfToolOptions
} from "../tools/pdfTool.ts"
import { TeamMailboxStore } from "../agents/mailbox.ts"
import {
  ImplicitTeamManager,
  buildPsionicCoordinatorSystemPrompt,
  createWorkerApprovalHandler,
  isToolAllowedInCoordinatorMode
} from "../agents/team.ts"
import {
  LIST_AGENTS_TOOL_NAME,
  SEND_MESSAGE_TOOL_NAME,
  TEAM_CREATE_TOOL_NAME,
  TEAM_DELETE_TOOL_NAME,
  createTeamLifecycleTools,
  createTeamTools,
  isSendMessageTool
} from "../tools/teamTools.ts"
import {
  SYNTHETIC_OUTPUT_TOOL_NAME,
  TASK_CREATE_TOOL_NAME,
  TaskDagStore,
  createSyntheticOutputTool,
  createTaskDagTools,
  type JsonSchemaObject,
  type SyntheticOutputWorkspaceTool
} from "../tools/taskDagTools.ts"
import {
  NOTEBOOK_EDIT_TOOL_NAME,
  NOTEBOOK_READ_TOOL_NAME,
  createNotebookTools
} from "../tools/notebookTool.ts"
import {
  CONFIG_TOOL_NAME,
  createConfigTool,
  type SessionAccentColor
} from "../tools/configTool.ts"
import { IdeContextTracker } from "../ide/ideAttachments.ts"
import type { IdeBridgeClient } from "../ide/ideBridgeClient.ts"
import {
  CRON_CREATE_TOOL_NAME,
  SLEEP_TOOL_NAME,
  SleepWakeupBus,
  createSchedulerTools
} from "../tools/schedulerTools.ts"
import {
  TASK_OUTPUT_TOOL_NAME,
  TASK_STOP_TOOL_NAME,
  createTaskOutputTool,
  createTaskStopTool
} from "../tools/taskTools.ts"
import {
  ENTER_PLAN_MODE_TOOL_NAME,
  EXIT_PLAN_MODE_TOOL_NAME,
  createPlanTools,
  type PlanApprovalHandler
} from "../tools/planTools.ts"
import {
  ASK_USER_QUESTION_TOOL_NAME,
  createAskUserQuestionTool,
  type AskUserQuestionHandler
} from "../tools/askUserQuestionTool.ts"
import {
  ENTER_WORKTREE_TOOL_NAME,
  EXIT_WORKTREE_TOOL_NAME,
  MainSessionWorktreeManager,
  createWorktreeTools
} from "../tools/worktreeTools.ts"
import {
  LIST_MCP_RESOURCES_TOOL_NAME,
  READ_MCP_RESOURCE_TOOL_NAME,
  createMcpResourceTools
} from "../tools/mcpResourceTools.ts"
import {
  formatDoctorReport,
  runDoctorChecks,
  type DoctorReport,
  type RunDoctorChecksOptions
} from "../modes/doctorCli.ts"
import type { CommandModalId } from "../contracts/command.ts"
import {
  WEBSEARCH_TOOL_NAME,
  createWebSearchWorkspaceTool,
  type CreateWebSearchToolOptions
} from "../tools/webSearchTool.ts"
import {
  WORKFLOW_TOOL_NAME,
  createWorkflowTool,
  isWorkflowTool
} from "../tools/workflowTool.ts"
import { resolveWorkflowsRoot } from "../workflows/journal.ts"
import {
  resetSessionBashCwd,
  setSessionBashCwd
} from "@openagentsinc/agent/tools/workspaceTools.ts"
import {
  FileStateCache,
  createDefaultWorkspaceTools,
  resolveHostShellSandboxStatus,
  resolveToolPath,
  toWireToolDefinitions,
  validateToolParameters,
  type HostShellSandboxAuditReceipt,
  type HostShellSandboxStatus,
  type WorkspaceTool,
  type WorkspaceToolContext,
  type WorkspaceToolImageAttachment,
  type WorkspaceToolSandboxOptions
} from "../tools/workspaceTools.ts"
import {
  CommandRegistry,
  type CommandModalDispatcher,
  type CommandSessionAdapter,
  type PluginReloadSummary,
  type SlashActionResult
} from "./commandRegistry.ts"
import {
  TurnAttachmentTracker,
  type AttachmentMcpServerState,
  type TurnStartAttachmentResult
} from "./attachments.ts"
import {
  calculateContextBreakdown,
  formatContextBreakdownText,
  type ContextBreakdownReport
} from "./contextBreakdown.ts"
import {
  MicroCompactState,
  decideMicroCompactMode,
  type MicroCompactResult
} from "./microCompact.ts"
import { PlanStore, isPlanFilePath } from "./planStore.ts"
import {
  TurnSnapshotStore,
  type PendingPreEditSnapshot,
  type RewindMode,
  type RewindSelector,
  type TurnRewindResult
} from "./turnSnapshots.ts"
import {
  AUTO_COMPACT_MAX_CONSECUTIVE_FAILURES,
  AUTO_COMPACT_RAPID_REFILL_LIMIT,
  AUTO_COMPACT_THRESHOLD_RATIO,
  MID_TURN_COMPACT_COOLDOWN_ROUNDS,
  MID_TURN_COMPACT_HIGH_WATER_RATIO,
  MID_TURN_COMPACT_KEEP_RECENT_ROUNDS,
  buildPostCompactionRestorationMessages,
  collectRecentFilesForRestoration,
  compactConversationHistory,
  compactConversationWithDecision,
  compactForOverflowRecovery,
  compactMidTurnMessages,
  estimateConservativeTokensFromChars,
  estimateHistoryChars,
  estimateHistoryTokens,
  estimateTurnPromptTokensConservative,
  formatMidTurnCompactionNoticeSummary,
  isContextOverflowError,
  parseExplicitContextLimitFromError,
  repairToolPairInvariants,
  resolveMidTurnContextBudgetTokens,
  resolveModelContextWindowTokens,
  type CompactionResult,
  type DecisionCompactionResult,
  type MidTurnCompactionOptions,
  type PostCompactionMcpInstruction,
  type PostCompactionMode
} from "./compaction.ts"
import {
  DEFAULT_DECISION_GATE_SETTINGS,
  DecisionAuditStore,
  evaluateEscalationDecision,
  evaluateToolSafetyDecision,
  resolveActiveDecisionEndpoint,
  type DecisionAuditReceipt,
  type DecisionGateSettings
} from "./decisionGate.ts"
import type { DecisionEndpoint } from "@openagentsinc/agent/providers/systemOneDecision.ts"
import {
  harvestGotchaCandidate,
  runBackgroundDiffRiskReview
} from "../systemone/background.ts"
import type { ComponentTraceSpan, PolicyManifest } from "../systemone/manifest.ts"
import type {
  ContainerPhaseDecision,
  ContainerPhaseObservation,
  ContainerTacticProfile,
  VerifyJudgeDedupState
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
  hasDeferredToolSurface,
  mergeDeferredToolCandidates,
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
  buildPersistentFollowUpPrompt,
  buildPersistentModeInstructions,
  createGoalTools,
  DEFAULT_MAX_GOAL_CONTINUATIONS,
  formatGoalStatusLabel,
  GoalStore,
  type ThreadGoal
} from "./goalMode.ts"
import {
  buildActiveRsiSystemContext,
  buildRsiBudgetLimitPrompt,
  buildRsiContinuationPrompt,
  createRsiTools,
  RsiLoopStore,
  type RsiSessionLoop
} from "./rsiMode.ts"
import {
  NestedInstructionTracker,
  discoverWorkspaceInstructions,
  expandPromptFileMentions,
  formatWorkspaceInstructionsBlock,
  type DiscoveredInstructionFile
} from "./instructions.ts"
import { PsionicMemoryStore } from "./memoryStore.ts"
import {
  PsionicSpeculativeCompactionController,
  type PsionicSpeculativeCompactionOptions,
  type SpeculativeCompactionSnapshot
} from "./speculativeCompaction.ts"
import {
  AgentPermissionMode,
  enforcePermissionFloor,
  evaluatePermission,
  extractBlanketDeniedToolNames,
  extractDangerouslyDisableSandbox,
  formatApprovalFeedbackForModel,
  isFileEditToolName,
  isMutatingToolName,
  loadPersistedPermissionRules,
  normalizeToolApprovalDecision,
  parsePermissionRuleSpec,
  persistPermissionRuleToSettings,
  toContractPermissionMode,
  type PermissionDecision,
  type PermissionRule,
  type StructuredToolApprovalHandler,
  type ToolApprovalHandler
} from "./permissions.ts"
import {
  abortInFlightPsionicPrewarm,
  BACKGROUND_SIDE_INFERENCE_RETRY_OPTIONS,
  buildAbortedTurnHistoryCommit,
  buildDefaultSystemPrompt,
  buildOpenAgentsCloudEndpoint,
  buildSessionRetryOptions,
  ChatProviderError,
  ChatTurnEvent,
  DEFAULT_DECODER_HARNESS_PROFILE,
  DEFAULT_REASONING_EFFORT,
  DecoderHarnessProfile,
  isLocalPsionicQwen4Endpoint,
  isSingleSlotLocalEndpoint,
  matchCatalogModel,
  OPENAGENTS_CARBON_MODEL_ID,
  OPENAGENTS_NEON_MODEL_ID,
  optionToEndpoint,
  prewarmPsionicQwen4Prefix,
  PSIONIC_SYSTEM_PROMPT_DYNAMIC_BOUNDARY,
  ReasoningEffortProfile,
  resolveKnownCloudModel,
  resolveLocalPsionicFallbackEndpoints,
  type AbortedTurnCommitResult,
  type AvailableModelOption,
  type ChatEndpoint,
  type ChatHarnessMetrics,
  type ChatMessage,
  type ChatToolCall,
  type ChatTurnMetrics,
  type ChatUsage,
  type ExecutionMode,
  type ProviderRetryNotice,
  type ProviderRetryOptions,
  streamChatTurn
} from "./provider.ts"
import {
  AGENT_TOOL_NAME,
  SubagentRegistry,
  createSubagentTool,
  isSubagentTool,
  type PsionicParentForkSnapshot,
  type SubagentWorkspaceTool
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
  getActiveCliSettingsContext,
  loadSettingsCascade,
  watchSettingsCascade,
  type BareIsolationPolicy,
  type PsionicSettings,
  type SettingsCascadeResult,
  type SettingsCascadeWatcherHandle,
  type SettingsWarning
} from "../runtime/settingsCascade.ts"
import { isWorkspaceTrustFeatureEnabled } from "../features.ts"
import {
  canonicalizeWorkspacePath,
  inspectWorkspaceUntrustedArtifacts,
  isWorkspaceTrusted,
  revokeWorkspaceTrust as revokeWorkspaceTrustStore,
  trustWorkspace as trustWorkspaceStore
} from "../runtime/trust.ts"
import {
  StreamingToolExecutor,
  type FinishedToolEntry,
  type StreamingToolExecutionInput,
  type StreamingToolExecutionOutcome,
  type StreamingToolExecutorOptions,
  type StreamingToolMetadata,
  type StreamingToolStatus
} from "./streamingToolExecutor.ts"
import {
  extractPersistedToolDiffMetadata,
  listSavedSessions,
  type CompactionTrigger,
  type LoadedSession,
  type PersistedToolDiffMetadata,
  type SessionTranscriptWriter
} from "./transcript.ts"
import {
  EnterprisePolicyError,
  checkModelAllowed,
  evaluateEnterprisePolicyConstraints,
  extractManagedHooks,
  extractManagedMcpServerNames,
  extractManagedPermissionRules,
  filterPermissionRulesForPolicy,
  loadLocalEnterpriseManagedPolicySync,
  type EnterpriseManagedPolicy,
  type EnterprisePolicyEvaluation,
  type ModelGovernanceCheckResult
} from "../policy/managedPolicy.ts"
import { PromptCacheTracker } from "../telemetry/cacheForensics.ts"
import { CostLedger } from "../telemetry/costLedger.ts"
import type { LazyOtlpExporter } from "../telemetry/otel.ts"
import { PSIONIC_CODE_VERSION } from "../version.ts"

export interface RichToolCallResultMetadata {
  readonly fullOutput?: string | undefined
  readonly exitCode?: number | undefined
  readonly stderr?: string | undefined
  readonly diff?: PersistedToolDiffMetadata | undefined
}

export function parseBashToolResultMetadata(
  content: string,
  preview: string,
  ok: boolean,
  rawOutput?: string | undefined
): RichToolCallResultMetadata {
  const source = rawOutput ?? content
  const lines = source.split(/\r?\n/)
  const firstLine = lines[0]?.trim() ?? ""
  const exitMatch =
    /^exit\s+(\d+)\b/i.exec(preview.trim()) ?? /^exit\s+(\d+)\b/i.exec(firstLine)
  const exitCode = exitMatch?.[1] !== undefined ? Number.parseInt(exitMatch[1], 10) : ok ? 0 : undefined
  const body =
    /^exit\s+(?:\d+|error)\b/i.test(firstLine) || /^timed out after/i.test(firstLine)
      ? lines.slice(1).join("\n")
      : source
  const fullOutput = body.length > 0 ? body : source
  let stderr: string | undefined
  const stderrIdx = fullOutput.indexOf("\nstderr:\n")
  if (stderrIdx >= 0) {
    const tail = fullOutput.slice(stderrIdx + "\nstderr:\n".length).trim()
    if (tail.length > 0) stderr = tail
  } else if (!ok && exitCode !== undefined && exitCode !== 0 && body.trim().length > 0) {
    stderr = body.trim()
  }
  return {
    ...(fullOutput.length > 0 ? { fullOutput } : {}),
    ...(exitCode !== undefined && Number.isFinite(exitCode) ? { exitCode } : {}),
    ...(stderr !== undefined ? { stderr } : {})
  }
}

export function extractRichToolCallResultMetadata(
  event: ChatTurnEvent
): RichToolCallResultMetadata | undefined {
  if (!ChatTurnEvent.guards.ToolCallResult(event)) return undefined
  const rec = event as unknown as Record<string, unknown>
  const fullOutput = typeof rec["fullOutput"] === "string" ? rec["fullOutput"] : undefined
  const exitCode = typeof rec["exitCode"] === "number" ? rec["exitCode"] : undefined
  const stderr = typeof rec["stderr"] === "string" ? rec["stderr"] : undefined
  const diff =
    typeof rec["diff"] === "object" && rec["diff"] !== null
      ? (rec["diff"] as PersistedToolDiffMetadata)
      : undefined
  if (
    fullOutput === undefined &&
    exitCode === undefined &&
    stderr === undefined &&
    diff === undefined
  ) {
    return undefined
  }
  return {
    ...(fullOutput !== undefined ? { fullOutput } : {}),
    ...(exitCode !== undefined ? { exitCode } : {}),
    ...(stderr !== undefined ? { stderr } : {}),
    ...(diff !== undefined ? { diff } : {})
  }
}

function attachRichToolResultMetadata(
  event: ChatTurnEvent,
  meta: RichToolCallResultMetadata | undefined
): ChatTurnEvent {
  if (!meta) return event
  const extra: Record<string, unknown> = {}
  if (meta.fullOutput !== undefined) extra["fullOutput"] = meta.fullOutput
  if (meta.exitCode !== undefined) extra["exitCode"] = meta.exitCode
  if (meta.stderr !== undefined) extra["stderr"] = meta.stderr
  if (meta.diff !== undefined) extra["diff"] = meta.diff
  if (Object.keys(extra).length === 0) return event
  return Object.assign({}, event, extra) as ChatTurnEvent
}

export {
  ContentReplacementState,
  MAX_TOOL_CONCURRENCY,
  partitionToolCalls,
  spillToolOutputIfNeeded,
  StreamingToolExecutor,
  type FinishedToolEntry,
  type SlashActionResult,
  type StreamingToolExecutionInput,
  type StreamingToolExecutionOutcome,
  type StreamingToolExecutorOptions,
  type StreamingToolMetadata,
  type StreamingToolStatus,
  type ToolCallBatch
}

const DEFAULT_MAX_TOOL_ROUNDS = Number.POSITIVE_INFINITY
const ZERO_MATCH_WARN_THRESHOLD = 3
const REPEATED_TOOL_BLOCK_THRESHOLD = 2
// Container sessions (Terminal-Bench #14740) run dedicated selftest_thrash + Nemotron
// verify_judge audits on the 3rd identical self-test pass; keep the container hard-block
// threshold at 4 so the 3rd run triggers verify_judge repair/wrap-up while runaway loops
// past the audit are still hard-blocked.
const REPEATED_TOOL_BLOCK_THRESHOLD_CONTAINER = 4
const TWO_CONSECUTIVE_TOOL_ERRORS_NOTE =
  "\nNote: Two consecutive tool calls failed. Stop retrying the same failing approach — diagnose the underlying error from the output above and try a different step."

const NON_MUTATING_INSPECTION_GIT_SUBCOMMANDS = new Set([
  "status",
  "log",
  "diff",
  "show",
  "branch",
  "rev-parse",
  "ls-files",
  "ls-tree",
  "check-ignore",
  "remote",
  "merge-base",
  "cat-file",
  "describe",
  "tag",
  "for-each-ref",
  "shortlog",
  "blame",
  "grep",
  "rev-list",
  "show-ref",
  "name-rev",
  "symbolic-ref"
])

const NON_MUTATING_INSPECTION_BINARIES = new Set([
  "ls",
  "cat",
  "head",
  "tail",
  "grep",
  "egrep",
  "fgrep",
  "rg",
  "wc",
  "echo",
  "printf",
  "pwd",
  "stat",
  "file",
  "which",
  "type",
  "ps",
  "ss",
  "env",
  "printenv",
  "uname",
  "hostname",
  "id",
  "whoami",
  "sort",
  "uniq",
  "cut",
  "tr",
  "diff",
  "true",
  "false",
  "test",
  "[",
  "readlink",
  "realpath",
  "basename",
  "dirname",
  "du",
  "df"
])

/**
 * Splits a shell command into top-level segments separated by `;`, `&&`, `||`, or `|`
 * while respecting single and double quotes. Returns `undefined` if unsafe subshell
 * substitution or output redirection (other than `2>&1` / `2>/dev/null`) is present.
 */
function splitInspectionShellSegments(command: string): ReadonlyArray<string> | undefined {
  const trimmed = command.trim()
  if (trimmed.length === 0) return undefined
  // Strip harmless stderr redirections (`2>&1`, `2>/dev/null`, `2> /dev/null`)
  const cleaned = trimmed
    .replace(/(^|\s)2>&1(?=\s|[;|&)]|$)/g, "$1 ")
    .replace(/(^|\s)2>\s*\/dev\/null(?=\s|[;|&)]|$)/g, "$1 ")

  const segments: Array<string> = []
  let current = ""
  let quote: "'" | '"' | null = null
  for (let i = 0; i < cleaned.length; i += 1) {
    const ch = cleaned[i]!
    if (quote !== null) {
      if (quote === '"' && (ch === "`" || (ch === "$" && cleaned[i + 1] === "("))) {
        return undefined
      }
      current += ch
      if (ch === "\\" && quote === '"' && i + 1 < cleaned.length) {
        i += 1
        current += cleaned[i]!
      } else if (ch === quote) {
        quote = null
      }
      continue
    }
    if (ch === "'" || ch === '"') {
      quote = ch
      current += ch
      continue
    }
    // Reject unquoted redirections, command substitutions, and subshells
    if (ch === ">" || ch === "<" || ch === "`" || (ch === "$" && cleaned[i + 1] === "(")) {
      return undefined
    }
    if (ch === ";" || ch === "\n") {
      if (current.trim().length > 0) segments.push(current.trim())
      current = ""
      continue
    }
    if (ch === "&" && cleaned[i + 1] === "&") {
      if (current.trim().length > 0) segments.push(current.trim())
      current = ""
      i += 1
      continue
    }
    if (ch === "|") {
      if (current.trim().length > 0) segments.push(current.trim())
      current = ""
      if (cleaned[i + 1] === "|") i += 1
      continue
    }
    current += ch
  }
  if (quote !== null) return undefined
  if (current.trim().length > 0) segments.push(current.trim())
  return segments.length > 0 ? segments : undefined
}

function isNonMutatingInspectionSegment(segment: string): boolean {
  const tokens = segment
    .trim()
    .split(/\s+/)
    .filter((t) => t.length > 0 && !/^[A-Za-z_][A-Za-z0-9_]*=/.test(t))
  if (tokens.length === 0) return false
  const bin = tokens[0]!
  if (NON_MUTATING_INSPECTION_BINARIES.has(bin)) return true
  if (bin === "sed") {
    return tokens.includes("-n") && !tokens.some((t) => t === "-i" || t.startsWith("-i"))
  }
  if (bin === "awk") {
    return !/\bsystem\s*\(/.test(segment)
  }
  if (bin === "find") {
    return !tokens.some((t) => t === "-delete" || t === "-exec" || t === "-execdir")
  }
  if (bin === "git") {
    // Skip global git flags like `-C <dir>`, `--no-pager`, `-c k=v`
    let idx = 1
    while (idx < tokens.length) {
      const tok = tokens[idx]!
      if (tok === "-C" || tok === "-c" || tok === "--git-dir" || tok === "--work-tree") {
        idx += 2
        continue
      }
      if (tok.startsWith("-")) {
        idx += 1
        continue
      }
      break
    }
    const sub = tokens[idx]
    if (!sub) return false
    if (NON_MUTATING_INSPECTION_GIT_SUBCOMMANDS.has(sub)) {
      if (sub === "branch") {
        return !tokens.slice(idx + 1).some((t) => /^-(d|D|m|M|c|C|f)$/.test(t) || t === "--delete" || t === "--move")
      }
      if (sub === "tag") {
        return tokens.slice(idx + 1).every((t) => t.startsWith("-l") || t === "--list" || t === "--contains" || t.startsWith("--sort"))
      }
      if (sub === "remote") {
        const rest = tokens.slice(idx + 1)
        return rest.length === 0 || rest.every((t) => t === "-v" || t === "--verbose" || t === "show" || t === "get-url" || !t.startsWith("-"))
          && !rest.some((t) => t === "add" || t === "remove" || t === "rm" || t === "rename" || t === "set-url" || t === "prune")
      }
      return true
    }
    if (sub === "stash") {
      const stashSub = tokens[idx + 1]
      return stashSub === "list" || stashSub === "show"
    }
    if (sub === "submodule") {
      return tokens[idx + 1] === "status"
    }
    if (sub === "config") {
      return tokens.slice(idx + 1).some((t) => t === "--get" || t === "--get-all" || t === "--list" || t === "-l")
    }
    return false
  }
  return false
}

/**
 * Classifies read-only piped/chained inspection shell commands (e.g.
 * `git log ...; git branch ... | head -5 || echo ...`) that do not mutate workspace state.
 * Used by the intra-turn loop breaker so repeated read-only `bash` inspections never clear
 * repeat-call tracking even though `bash` conservatively reports `mutated: true` on pipes.
 */
export function isNonMutatingInspectionBashCommand(command: string): boolean {
  const segments = splitInspectionShellSegments(command)
  if (!segments) return false
  return segments.every((seg) => isNonMutatingInspectionSegment(seg))
}

export function hashToolResultForLoopDetection(content: string): string {
  return crypto
    .createHash("sha256")
    .update(content.trim())
    .digest("hex")
    .slice(0, 16)
}

function extractBashCommandFromRawArgs(rawArgs: string): string {
  const decoded = Schema.decodeOption(JsonRecordSchema)(rawArgs.trim() || "{}")
  if (Option.isNone(decoded)) return ""
  const cmd = decoded.value["command"]
  return typeof cmd === "string" ? cmd : ""
}

export function mergeHarnessMetrics(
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
  // `gdn_min_rank == 0` is the decoder harness's uninitialized sentinel when a short round
  // (< 32 `<think>` tokens) never sampled GDN anatomy; do not let it clobber a real rank (#14785).
  const prevRank = prev.gdnMinRank !== undefined && prev.gdnMinRank > 0 ? prev.gdnMinRank : undefined
  const nextRank = next.gdnMinRank !== undefined && next.gdnMinRank > 0 ? next.gdnMinRank : undefined
  if (prevRank !== undefined && nextRank !== undefined) {
    merged.gdnMinRank = Math.min(prevRank, nextRank)
  } else if (nextRank !== undefined) {
    merged.gdnMinRank = nextRank
  } else if (prevRank !== undefined) {
    merged.gdnMinRank = prevRank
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
  readonly sandbox?: WorkspaceToolSandboxOptions | undefined
  readonly fileStateCache?: FileStateCache | undefined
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
  /**
   * Explicit workspace trust override. When omitted:
   * - if `enforceWorkspaceTrust` is `true`, resolves via `isWorkspaceTrusted(cwd, { homeDir })`
   * - otherwise defaults to `true` for backwards-compatible direct programmatic callers.
   */
  readonly trustedWorkspace?: boolean | undefined
  /** Enforce workspace trust gate from persisted user trust state when `trustedWorkspace` is omitted. */
  readonly enforceWorkspaceTrust?: boolean | undefined
  /** Optional CLI-flag settings layer applied above `local` and below `managed`. */
  readonly cliSettingsFlags?: Partial<PsionicSettings> | undefined
  /** Optional override for managed enterprise settings path (primarily for tests). */
  readonly managedSettingsPath?: string | undefined
  /** Enable live settings reload watcher with self-write echo suppression (default: `false`). */
  readonly watchSettings?: boolean | undefined
  /** Optional callback invoked when watched settings files change externally. */
  readonly onSettingsChange?:
    | ((changedFiles: ReadonlyArray<string>, merged: SettingsCascadeResult) => void)
    | undefined
  /** Strip sensitive parent credentials from child subprocesses (default: `true`). */
  readonly scrubEnv?: boolean | undefined
  /** Explicit parent env variable names permitted through subprocess secret scrubbing. */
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
  readonly managedPluginDirs?: ReadonlyArray<string> | undefined
  readonly managedAgentDirs?: ReadonlyArray<string> | undefined
  readonly cliAgentDirs?: ReadonlyArray<string> | undefined
  readonly cliAgentProfiles?: ReadonlyArray<CustomAgentProfile> | undefined
  readonly pluginManagedPolicy?: PluginManagedPolicy | undefined
  readonly mcpManager?: McpManager | undefined
  readonly initialOutputStyle?: string | undefined
  readonly allowedToolsPolicy?: ReadonlyArray<string> | undefined
  readonly disallowedToolsPolicy?: ReadonlyArray<string> | undefined
  readonly enablePlugins?: boolean | undefined
  /** Enable Coordinator Mode (4-phase orchestration, strips direct edit/write/bash from leader). */
  readonly coordinatorMode?: boolean | undefined
  /** Override directory for file-locked team mailboxes and cross-session `registry.json`. */
  readonly teamsDir?: string | undefined
  /** Optional explicit team namespace ID (defaults to this session's `sessionId`). */
  readonly teamId?: string | undefined
  /** Optional leader agent ID for out-of-process worker sessions (enables mailbox permission IPC fallback). */
  readonly leaderAgentId?: string | undefined
  /** Human-readable name registered for this session's agent in `registry.json`. */
  readonly agentName?: string | undefined
  /** Role label registered for this session's agent in `registry.json`. */
  readonly agentRole?: string | undefined
  /** Explicitly register this session in `registry.json` on startup. */
  readonly registerInTeamDirectory?: boolean | undefined
  /** Timeout (ms) for mailbox-based permission IPC fallback (default: 15000). */
  readonly mailboxPermissionTimeoutMs?: number | undefined
  /** Poll interval (ms) for mailbox-based permission IPC fallback (default: 20). */
  readonly mailboxPermissionPollIntervalMs?: number | undefined
  /** Enterprise managed policy governing lockouts, model allow/deny, kill-switch, and version pinning. */
  readonly enterprisePolicy?: EnterpriseManagedPolicy | undefined
  /** Optional shared per-model USD cost ledger. */
  readonly costLedger?: CostLedger | undefined
  /** Optional shared prompt-cache prefix forensics tracker. */
  readonly promptCacheTracker?: PromptCacheTracker | undefined
  /** Optional post-trust lazy OTLP exporter. */
  readonly otelExporter?: CloudOtelExporterLike | LazyOtlpExporter | undefined
  /** Optional fallback local Psionic model ID for overload failover (`R2-01`). */
  readonly fallbackModel?: string | undefined
  /** Optional explicit local Psionic fallback endpoints for overload failover (`R2-01`). */
  readonly fallbackEndpoints?: ReadonlyArray<ChatEndpoint> | undefined
  /** Optional custom provider retry options (merged with local Psionic failover defaults). */
  readonly retryOptions?: ProviderRetryOptions | undefined
  /** Optional callback notified when provider retry or failover triggers. */
  readonly onRetry?: ((info: ProviderRetryNotice) => void) | undefined
  /**
   * When `true` (default), commit structurally valid partial aborted-turn messages (with synthetic
   * interrupted `tool_result` blocks for dangling `tool_use`) directly into `this.history`.
   */
  readonly commitAbortedTurns?: boolean | undefined
  /** Enable Layer-1 prefix-preserving microcompaction across turns (default: `true`). */
  readonly microCompactEnabled?: boolean | undefined
  /** Enable turn-start `<system-reminder>` attachments (default: `true` for root sessions). */
  readonly enableTurnAttachments?: boolean | undefined
  /** Optional Plan Mode store override (`R2-10`). */
  readonly planStore?: PlanStore | undefined
  /** Optional directory for persisted Plan Mode files. */
  readonly plansDir?: string | undefined
  /** Optional interactive approval handler for `exit_plan_mode`. */
  readonly onPlanApprovalRequest?: PlanApprovalHandler | undefined
  /** Optional interactive handler for `ask_user_question`. */
  readonly onAskUserQuestion?: AskUserQuestionHandler | undefined
  /** Optional worktree manager override for `enter_worktree`/`exit_worktree`. */
  readonly worktreeManager?: MainSessionWorktreeManager | undefined
  /** Optional base directory where session worktrees are created. */
  readonly worktreesBaseDir?: string | undefined
  /** Optional secondary workspace directories authorized on startup (`--add-dir`). */
  readonly additionalDirs?: ReadonlyArray<string> | undefined
  /** Optional custom human-readable session title (`/rename` / `--name`). */
  readonly sessionName?: string | undefined
  /** Optional text appended below the default system prompt (`--append-system-prompt`). */
  readonly appendSystemPrompt?: string | undefined
  /** Explicit `--bare` isolation override (also read from active CLI settings context). */
  readonly bare?: boolean | undefined
  /** Extra session plugin directories (`--plugin-dir`). */
  readonly pluginDirs?: ReadonlyArray<string> | undefined
  /** HTTP request timeout in milliseconds (`PSIONIC_API_TIMEOUT_MS`). */
  readonly apiTimeoutMs?: number | undefined
  /** Explicit built-in tool name restriction (`--tools`). */
  readonly toolsFilter?: ReadonlyArray<string> | undefined
  /** Active named agent profile (`--agent`). */
  readonly activeAgent?: string | undefined
  /** True when the caller explicitly selected a model on the CLI (`--model`). */
  readonly explicitModel?: boolean | undefined
  /** Inline JSON custom agent definitions (`--agents`). */
  readonly inlineAgents?: Readonly<Record<string, unknown>> | undefined
  /** Optional JSON Schema for `synthetic_output` structured validation (`--json-schema`). */
  readonly jsonSchema?: JsonSchemaObject | undefined
  /** Enable `fs.watch` SKILL.md hot-reload watcher (defaults to `true` for root non-bare sessions). */
  readonly watchSkills?: boolean | undefined
  /** Enable optional local-LLM auto-memory extraction pass (defaults to `false`; heuristic runs always). */
  readonly enableLocalLlmMemory?: boolean | undefined
  /** Optional custom local-LLM caller for auto-memory extraction & consolidation tests. */
  readonly localLlmMemoryCaller?: LocalLlmMemoryCaller | undefined
  /** Optional IDE context tracker (`R2-25` / `3F`). */
  readonly ideContextTracker?: IdeContextTracker | undefined
  /** Optional override directory for persisted Task DAG board (`R2-28` / `3H`). */
  readonly taskDagDir?: string | undefined
  /** Optional pre-created `TaskDagStore` (`R2-28` / `3H`). */
  readonly taskDagStore?: TaskDagStore | undefined
  /** Optional session accent color (`R2-31`). */
  readonly sessionColor?: SessionAccentColor | undefined
  /** Optional reduced-motion accessibility preference (`R2-32`). */
  readonly prefersReducedMotion?: boolean | undefined
}

const BUILTIN_LEARNING_OUTPUT_STYLE: OutputStyleDefinition = {
  name: "learning",
  description: "Collaborative learning style explaining trade-offs with occasional TODO(human) exercises",
  instructions: [
    "Adopt a collaborative, hands-on learning style.",
    "- Explain key architecture, invariants, and trade-offs alongside code changes.",
    "- For small meaningful decisions or short functions, offer concise `TODO(human)` prompts when helpful.",
    "- Ground every explanation in exact file paths, symbols, and verification commands."
  ].join("\n"),
  keepCodingInstructions: true,
  source: "built-in"
}

function mergeBuiltinLearningOutputStyle(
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

function parseInlineAgentProfiles(
  raw: Readonly<Record<string, unknown>> | undefined
): ReadonlyArray<CustomAgentProfile> {
  if (!raw) return []
  const profiles: Array<CustomAgentProfile> = []
  for (const [rawName, rawSpec] of Object.entries(raw)) {
    const name = rawName.trim()
    if (!name || typeof rawSpec !== "object" || rawSpec === null || Array.isArray(rawSpec)) {
      continue
    }
    const spec = rawSpec as Record<string, unknown>
    const description =
      typeof spec["description"] === "string" && spec["description"].trim().length > 0
        ? spec["description"].trim()
        : `Inline CLI agent '${name}'`
    const systemPrompt =
      typeof spec["prompt"] === "string"
        ? spec["prompt"]
        : typeof spec["systemPrompt"] === "string"
          ? spec["systemPrompt"]
          : ""
    const rawTools = Array.isArray(spec["tools"])
      ? spec["tools"].filter((t): t is string => typeof t === "string" && t.trim().length > 0)
      : undefined
    const rawDisallowed = Array.isArray(spec["disallowedTools"])
      ? spec["disallowedTools"].filter(
          (t): t is string => typeof t === "string" && t.trim().length > 0
        )
      : undefined
    const model =
      typeof spec["model"] === "string" && spec["model"].trim().length > 0
        ? spec["model"].trim()
        : undefined
    profiles.push({
      name,
      description,
      systemPrompt,
      filePath: `<cli-agents>:${name}`,
      realPath: `<cli-agents>:${name}`,
      tier: "cli",
      ...(rawTools && rawTools.length > 0 ? { allowedTools: rawTools } : {}),
      ...(rawDisallowed && rawDisallowed.length > 0 ? { disallowedTools: rawDisallowed } : {}),
      ...(model ? { model } : {})
    })
  }
  return profiles
}

function extractToolFilePath(rawArgs: string): string | undefined {
  const parsed = parseJsonArgsStrict(rawArgs)
  if (!parsed.ok) return undefined
  for (const key of ["filePath", "path", "file_path", "notebook_path", "notebookPath"]) {
    const val = parsed.value[key]
    if (typeof val === "string" && val.trim().length > 0) {
      return val.trim()
    }
  }
  return undefined
}

function dedupePermissionRules(rules: ReadonlyArray<PermissionRule>): Array<PermissionRule> {
  const seen = new Set<string>()
  const out: Array<PermissionRule> = []
  for (const rule of rules) {
    const pat = rule.pattern?.trim() ?? ""
    const key = `${rule.source}|${rule.behavior}|${rule.toolName}|${pat}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push(rule)
  }
  return out
}

function canonicalizeDirForSession(cwd: string, rawDir: string): string | undefined {
  const trimmed = rawDir.trim()
  if (trimmed.length === 0) return undefined
  const resolved = path.resolve(cwd, trimmed)
  try {
    return fs.realpathSync(resolved)
  } catch {
    return resolved
  }
}

function parseJsonArgsStrict(
  rawArgs: string
):
  | { readonly ok: true; readonly value: Record<string, unknown> }
  | { readonly ok: false; readonly error: string } {
  const trimmed = rawArgs.trim()
  if (trimmed.length === 0) {
    return { ok: true, value: {} }
  }
  try {
    const parsed: unknown = JSON.parse(trimmed)
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return { ok: false, error: "Expected a JSON object for tool arguments." }
    }
    return { ok: true, value: parsed as Record<string, unknown> }
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err)
    return { ok: false, error: `Malformed JSON arguments: ${detail}` }
  }
}

const MALFORMED_TOOL_CALL_TAG_RE =
  /<\/?(?:tool_call|function|parameter)\b[^>]*>|<function=[^\s>]+/i

export function hasMalformedToolCallLeak(text: string): boolean {
  return MALFORMED_TOOL_CALL_TAG_RE.test(text)
}

export function stripMalformedToolCallTags(text: string): string {
  return text
    .replace(/<\/?(?:tool_call|function|parameter)\b[^>]*>/gi, "")
    .replace(/<function=[^\s>]+>/gi, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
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
  private readonly containerLogsTool: WorkspaceTool | undefined
  private readonly containerReadImageTool: WorkspaceTool | undefined
  private readonly containerVncScreenshotTool: WorkspaceTool | undefined
  private readonly containerVncActionTool: WorkspaceTool | undefined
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
  private readonly planStore: PlanStore
  private planApprovalHandler: PlanApprovalHandler | undefined
  private askUserQuestionHandler: AskUserQuestionHandler | undefined
  private readonly worktreeManager: MainSessionWorktreeManager
  private readonly microCompactState = new MicroCompactState()
  private readonly microCompactEnabled: boolean
  private lastMicroCompactResult: MicroCompactResult | undefined
  private readonly turnAttachmentTracker = new TurnAttachmentTracker()
  private readonly turnAttachmentsEnabled: boolean
  private lastTurnAttachments: TurnStartAttachmentResult | undefined
  private todoUpdatedSinceLastTurn = false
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
  private readonly taskDagStore: TaskDagStore
  private readonly syntheticOutputTool: SyntheticOutputWorkspaceTool | undefined
  private skillHotReloadWatcher: SkillHotReloadWatcher | undefined
  private readonly ideContextTracker: IdeContextTracker
  private ideBridgeAttached = false
  private readonly enableLocalLlmMemory: boolean
  private readonly localLlmMemoryCaller: LocalLlmMemoryCaller | undefined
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
  private readonly mailboxApprovalConfig:
    | {
        readonly teamsDir?: string | undefined
        readonly homeDir?: string | undefined
        readonly teamId: string
        readonly leaderId: string
        readonly workerId: string
        readonly workerName: string
        readonly timeoutMs?: number | undefined
        readonly pollIntervalMs?: number | undefined
      }
    | undefined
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
  private readonly nestedInstructionTracker: NestedInstructionTracker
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
  private readonly sandboxConfig: WorkspaceToolSandboxOptions | undefined
  private hostShellSandboxEnabled: boolean
  private shellOutputWatchdog: ShellOutputWatchdog | undefined
  private readonly shellSandboxReceipts: Array<HostShellSandboxAuditReceipt> = []
  private readonly workspaceInstructions: ReadonlyArray<DiscoveredInstructionFile>
  private readonly pluginCache = new PluginManifestCache()
  private readonly managedPluginDirs: ReadonlyArray<string> | undefined
  private readonly managedAgentDirs: ReadonlyArray<string> | undefined
  private readonly cliAgentDirs: ReadonlyArray<string> | undefined
  private readonly cliAgentProfiles: ReadonlyArray<CustomAgentProfile> | undefined
  private readonly pluginManagedPolicy: PluginManagedPolicy | undefined
  private readonly enterprisePolicy: EnterpriseManagedPolicy | undefined
  private readonly costLedger: CostLedger
  private readonly promptCacheTracker: PromptCacheTracker
  private readonly otelExporter: CloudOtelExporterLike
  private readonly pluginsEnabled: boolean
  private mcpManager: McpManager | undefined
  private pluginLoadResult: PluginLoadResult
  private customAgentProfiles: ReadonlyArray<CustomAgentProfile>
  private outputStyles: ReadonlyArray<OutputStyleDefinition>
  private activeOutputStyleName: string
  private skills: ReadonlyArray<DiscoveredSkillEntry>
  private customCommands: ReadonlyArray<DiscoveredCustomCommand>
  private commandRegistry: CommandRegistry
  private readonly invokedSkills = new Map<string, InvokedSkillRecord>()
  private readonly activatedPathSkills = new Set<string>()
  private readonly workspaceContext = createQwen4WorkspaceContextTracker()
  private readonly workspaceSessionId: SessionId
  private readonly spillSessionId: SessionId
  private readonly agentId: AgentId
  private activeTurnId: TurnId | undefined
  private readonly spillBaseTmpDir: string | undefined
  private readonly contentReplacementState: ContentReplacementState
  private readonly fileStateCache: FileStateCache
  private readonly turnSnapshots: TurnSnapshotStore
  private readonly hookRunner: HookRunner
  private readonly hookFetchImpl: typeof fetch | undefined
  private readonly hookLookupImpl: WebFetchDnsLookup | undefined
  private sessionStartHookFired = false
  private readonly pendingHookTasks = new Set<Promise<void>>()
  private history: Array<ChatMessage> = []
  private sessionStartedAt: string = new Date().toISOString()
  private activeTurnMessages: ReadonlyArray<ChatMessage> | undefined = undefined
  private activeTurnUsageReader:
    | (() => { readonly inputTokens: number; readonly outputTokens: number })
    | undefined = undefined
  private lastIncompleteTurnMessages: ReadonlyArray<ChatMessage> | undefined = undefined
  private lastIncompleteTurnUsage:
    | { readonly inputTokens: number; readonly outputTokens: number }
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

  constructor(
    endpoint: ChatEndpoint,
    systemPrompt?: string,
    catalog: ReadonlyArray<AvailableModelOption> = [],
    mode: ExecutionMode = "auto",
    cloudAuth?: OpenAgentsStoredAuth,
    tools?: ReadonlyArray<WorkspaceTool>,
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
    this.sessionBashCwd = cwd
    this.sessionTitle = sessionOptions?.sessionName?.trim() || undefined
    for (const rawDir of sessionOptions?.additionalDirs ?? []) {
      const trimmedDir = rawDir.trim()
      if (trimmedDir.length > 0) {
        const canonical = canonicalizeDirForSession(this.cwd, trimmedDir)
        if (canonical && !this.additionalDirs.includes(canonical)) {
          this.additionalDirs.push(canonical)
        }
      }
    }
    const resolvedTools: ReadonlyArray<WorkspaceTool> =
      tools ??
      createDefaultWorkspaceTools({
        allowedRoots: () => this.additionalDirs
      })
    this.fallbackEndpoints = sessionOptions?.fallbackEndpoints
    this.retryOptionsOverride = sessionOptions?.retryOptions
    this.onRetryCallback = sessionOptions?.onRetry
    this.localLlmMemoryCaller = sessionOptions?.localLlmMemoryCaller
    this.sessionColor = sessionOptions?.sessionColor ?? "default"
    this.prefersReducedMotion =
      sessionOptions?.prefersReducedMotion ??
      (process.env["PSIONIC_REDUCED_MOTION"] === "1" || process.env["REDUCE_MOTION"] === "1")
    this.ideContextTracker = sessionOptions?.ideContextTracker ?? new IdeContextTracker()
    this.commitAbortedTurns = sessionOptions?.commitAbortedTurns ?? true
    this.microCompactEnabled = sessionOptions?.microCompactEnabled !== false
    this.explicitSystemPrompt = systemPrompt
    this.catalog = catalog
    this.mode = cloudCapabilities.cloudEnabled ? mode : "local"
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
    this.cloudAuth = cloudCapabilities.cloudEnabled ? cloudAuth : undefined
    const wrappedTools = tbenchCapabilities.wrapWorkspaceToolsForContainer(
      resolvedTools,
      () => this.containerBinding
    )
    const containerExtras = tbenchCapabilities.createContainerExtraTools(
      () => this.containerBinding
    )
    this.containerLogsTool = containerExtras.logsTool
    this.containerReadImageTool = containerExtras.readImageTool
    this.containerVncScreenshotTool = containerExtras.vncScreenshotTool
    this.containerVncActionTool = containerExtras.vncActionTool
    this.baseTools = wrappedTools
    this.transcript = transcript
    this.workspaceSessionId = transcript?.sessionId ?? makeSessionId("psionic-session")
    this.spillSessionId =
      transcript?.sessionId ?? makeSessionId(`psionic-${crypto.randomBytes(6).toString("hex")}`)
    this.spillBaseTmpDir = sessionOptions?.spillBaseTmpDir
    this.contentReplacementState =
      sessionOptions?.contentReplacementState ?? new ContentReplacementState()
    this.fileStateCache = sessionOptions?.fileStateCache ?? new FileStateCache()
    this.turnSnapshots = new TurnSnapshotStore({
      sessionId: this.spillSessionId,
      homeDir: sessionOptions?.homeDir,
      snapshotDir: sessionOptions?.snapshotDir
    })
    this.depth = sessionOptions?.depth ?? 0
    this.agentId = makeAgentId(
      sessionOptions?.agentId?.trim() ||
        (this.depth === 0 ? "psionic-main" : `psionic-subagent-${this.depth}`)
    )
    this.maxToolRounds =
      sessionOptions?.maxToolRounds !== undefined &&
      Number.isFinite(sessionOptions.maxToolRounds) &&
      sessionOptions.maxToolRounds > 0
        ? Math.round(sessionOptions.maxToolRounds)
        : DEFAULT_MAX_TOOL_ROUNDS
    this.contextWindowTokensOverride = sessionOptions?.contextWindowTokens
    this.subagents = new SubagentRegistry()
    this.coordinatorMode = this.depth === 0 && sessionOptions?.coordinatorMode === true
    this.enableBackgroundReviews = sessionOptions?.enableBackgroundReviews
    this.taskRuntime =
      sessionOptions?.taskRuntime ??
      new TaskRuntime({
        sessionId: this.spillSessionId,
        defaultOwnerAgentId: this.agentId,
        homeDir: sessionOptions?.homeDir,
        tasksDir: sessionOptions?.tasksDir,
        maxOutputBytes: sessionOptions?.sandbox?.maxOutputBytes
      })
    this.workflowsDir = resolveWorkflowsRoot({
      workflowsDir: sessionOptions?.workflowsDir,
      homeDir: sessionOptions?.homeDir
    })
    this.todoStore = new TodoStore()
    this.planStore =
      sessionOptions?.planStore ??
      new PlanStore({
        sessionId: this.spillSessionId,
        homeDir: sessionOptions?.homeDir,
        plansDir: sessionOptions?.plansDir
      })
    this.planApprovalHandler = sessionOptions?.onPlanApprovalRequest
    this.askUserQuestionHandler = sessionOptions?.onAskUserQuestion
    const explicitLspBridgeProvided = sessionOptions?.lspBridge !== undefined
    this.lspBridge = sessionOptions?.lspBridge ?? new SessionLspBridge(this.cwd)
    this.worktreeManager =
      sessionOptions?.worktreeManager ??
      new MainSessionWorktreeManager({
        initialCwd: this.cwd,
        getCwd: () => this.cwd,
        worktreesBaseDir: sessionOptions?.worktreesBaseDir,
        onCwdChange: (nextCwd, previousCwd) => {
          this.cwd = nextCwd
          this.sessionBashCwd = nextCwd
          const sid = this.getSessionId()
          resetSessionBashCwd(sid)
          setSessionBashCwd(sid, nextCwd, nextCwd)
          if (!explicitLspBridgeProvided) {
            const preservedBackends = [...this.lspBridge.getExternalBackends()]
            this.lspBridge.dispose()
            this.lspBridge = new SessionLspBridge(nextCwd, {
              externalBackends: preservedBackends
            })
            this.rebuildTools()
          } else {
            this.lspBridge.clearDiagnosticCache()
          }
          if (previousCwd !== nextCwd) {
            this.scheduleBackgroundHook({
              ...this.buildHookBaseFields(),
              event: "CwdChanged",
              previousCwd,
              nextCwd,
              source: "worktree"
            })
          }
        },
        onWorktreeCreate: (worktree) => {
          this.scheduleBackgroundHook({
            ...this.buildHookBaseFields(),
            event: "WorktreeCreate",
            worktreePath: worktree.worktreePath,
            repoRoot: worktree.repoRoot,
            ...(worktree.branchName !== undefined ? { branch: worktree.branchName } : {}),
            ...(worktree.baseHead ? { headSha: worktree.baseHead } : {}),
            ...(worktree.name ? { name: worktree.name } : {})
          })
        },
        onWorktreeRemove: (info) => {
          this.scheduleBackgroundHook({
            ...this.buildHookBaseFields(),
            event: "WorktreeRemove",
            worktreePath: info.worktree.worktreePath,
            repoRoot: info.worktree.repoRoot,
            ...(info.worktree.branchName !== undefined
              ? { branch: info.worktree.branchName }
              : {}),
            keptChanges: info.keptChanges,
            removed: info.removed
          })
        }
      })
    this.turnAttachmentsEnabled =
      this.depth === 0 && sessionOptions?.enableTurnAttachments !== false
    this.memoryStore = new PsionicMemoryStore({
      cwd: this.cwd,
      sessionId: this.workspaceSessionId,
      memoryDir: sessionOptions?.memoryDir,
      homeDir: sessionOptions?.homeDir,
      enabled: this.depth === 0 && sessionOptions?.enableMemory !== false
    })
    this.memoryPromptSectionSnapshot = this.memoryStore.formatPromptSection()
    this.enableMemoryExtraction =
      this.depth === 0 &&
      this.memoryStore.enabled &&
      sessionOptions?.enableMemoryExtraction !== false
    this.enableMemoryConsolidation =
      this.depth === 0 &&
      this.memoryStore.enabled &&
      sessionOptions?.enableMemoryConsolidation !== false
    this.memoryConsolidator = new MemoryConsolidator({
      memoryStore: this.memoryStore,
      ...sessionOptions?.memoryConsolidationOptions
    })
    this.cronScheduler = new CronScheduler({
      cwd: this.cwd,
      sessionId: this.workspaceSessionId,
      durableStorePath: sessionOptions?.durableCronStorePath,
      leaseDir: sessionOptions?.cronLeaseDir
    })
    this.sleepWakeupBus = sessionOptions?.sleepWakeupBus ?? new SleepWakeupBus()
    this.speculativeCompaction = new PsionicSpeculativeCompactionController(
      sessionOptions?.speculativeCompaction
    )
    this.midTurnCompactionOptions = sessionOptions?.midTurnCompaction ?? {}
    this.codeModeEnabled =
      sessionOptions?.enableCodeMode !== undefined
        ? sessionOptions.enableCodeMode
        : isCodeModeEnvEnabled()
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
      ...sessionOptions?.decisionSettings,
      ...(cloudCapabilities.cloudEnabled ? {} : { allowCloudFallback: false })
    }
    this.containerTacticProfile =
      sessionOptions?.containerTacticProfile ??
      tbenchCapabilities.parseContainerTacticProfile(
        process.env["PSIONIC_TBENCH_NEMOTRON_TACTIC"],
        tbenchCapabilities.DEFAULT_CONTAINER_TACTIC_PROFILE
      )
    this.turnBudgetMs =
      sessionOptions?.turnBudgetMs !== undefined &&
      Number.isFinite(sessionOptions.turnBudgetMs) &&
      sessionOptions.turnBudgetMs > 0
        ? Math.round(sessionOptions.turnBudgetMs)
        : undefined
    this.toolSurfaceMode = sessionOptions?.toolSurfaceMode ?? "lean"
    this.headlessMode = sessionOptions?.headless === true
    this.homeDir = sessionOptions?.homeDir
    this.worktreeRoot = sessionOptions?.worktreeRoot
    this.sandboxConfig = sessionOptions?.sandbox
    this.cliSettingsFlags = sessionOptions?.cliSettingsFlags
    this.managedSettingsPath = sessionOptions?.managedSettingsPath
    this.loadSettingsPermissionsEnabled = sessionOptions?.loadSettingsPermissions !== false
    this.explicitPermissionRules = sessionOptions?.permissionRules ?? []
    this.workspaceTrusted =
      sessionOptions?.trustedWorkspace ??
      (sessionOptions?.enforceWorkspaceTrust === true && isWorkspaceTrustFeatureEnabled()
        ? isWorkspaceTrusted(this.cwd, { homeDir: this.homeDir })
        : true)
    const activeCliContext = getActiveCliSettingsContext()
    const mergedCliFlags: Partial<PsionicSettings> | undefined =
      activeCliContext?.cliFlags || this.cliSettingsFlags
        ? { ...activeCliContext?.cliFlags, ...this.cliSettingsFlags }
        : undefined
    this.settingsCascade = loadSettingsCascade({
      cwd: this.cwd,
      homeDir: this.homeDir,
      configDir: activeCliContext?.configDir,
      trustedWorkspace: this.workspaceTrusted,
      cliFlags: mergedCliFlags,
      extraSettings: activeCliContext?.extraSettings,
      settingSources: activeCliContext?.settingSources,
      bare: sessionOptions?.bare ?? activeCliContext?.bare,
      managedSettingsPath: this.managedSettingsPath
    })
    const bareIsolation = this.settingsCascade.bareIsolation
    const cascadedSettings = this.settingsCascade.settings
    this.bareMode = this.settingsCascade.bare
    this.explicitModelOverride =
      sessionOptions?.explicitModel === true || Boolean(mergedCliFlags?.model?.trim())
    this.enableLocalLlmMemory =
      sessionOptions?.enableLocalLlmMemory ?? cascadedSettings.enableLocalLlmMemory ?? false
    if (sessionOptions?.toolSurfaceMode === undefined && cascadedSettings.toolSurfaceMode) {
      this.toolSurfaceMode = cascadedSettings.toolSurfaceMode
    }
    if (sessionOptions?.reasoningEffort === undefined && cascadedSettings.reasoningEffort) {
      this.reasoningEffort = cascadedSettings.reasoningEffort
    }
    this.fallbackModel =
      sessionOptions?.fallbackModel?.trim() || cascadedSettings.fallbackModel?.trim() || undefined
    this.appendSystemPromptText =
      sessionOptions?.appendSystemPrompt?.trim() ||
      cascadedSettings.appendSystemPrompt?.trim() ||
      undefined
    this.apiTimeoutMs = sessionOptions?.apiTimeoutMs ?? cascadedSettings.apiTimeoutMs
    this.toolsFilter = sessionOptions?.toolsFilter ?? cascadedSettings.tools
    this.activeAgentName =
      sessionOptions?.activeAgent?.trim() || cascadedSettings.agent?.trim() || undefined
    for (const rawDir of cascadedSettings.additionalDirectories ?? []) {
      const trimmedDir = rawDir.trim()
      if (trimmedDir.length > 0) {
        const canonical = canonicalizeDirForSession(this.cwd, trimmedDir)
        if (canonical && !this.additionalDirs.includes(canonical)) {
          this.additionalDirs.push(canonical)
        }
      }
    }
    this.taskDagStore =
      sessionOptions?.taskDagStore ??
      new TaskDagStore({
        boardId: this.workspaceSessionId,
        homeDir: this.homeDir,
        ...(sessionOptions?.taskDagDir ? { boardDir: sessionOptions.taskDagDir } : {}),
        onTaskCreated: (task) => {
          this.scheduleBackgroundHook({
            ...this.buildHookBaseFields(),
            event: "TaskCreated",
            taskId: task.id,
            taskKind: "task_dag",
            label: task.subject,
            ...(task.owner !== undefined ? { ownerAgentId: task.owner } : {})
          })
        },
        onTaskCompleted: (task) => {
          const createdMs = Date.parse(task.createdAt)
          const updatedMs = Date.parse(task.updatedAt)
          const durationMs =
            Number.isFinite(createdMs) && Number.isFinite(updatedMs)
              ? Math.max(0, updatedMs - createdMs)
              : 0
          this.scheduleBackgroundHook({
            ...this.buildHookBaseFields(),
            event: "TaskCompleted",
            taskId: task.id,
            taskKind: "task_dag",
            label: task.subject,
            status: "completed",
            durationMs
          })
        }
      })
    this.syntheticOutputTool =
      this.depth === 0 && sessionOptions?.jsonSchema !== undefined
        ? createSyntheticOutputTool({
            schema: sessionOptions.jsonSchema
          })
        : undefined
    const cascadeDisableSandbox =
      cascadedSettings.disableHostSandbox === true || cascadedSettings.sandbox?.enabled === false
    const cascadeEnableSandbox = cascadedSettings.sandbox?.enabled === true
    const explicitSandboxOption =
      sessionOptions?.sandbox?.enabled !== undefined
        ? sessionOptions.sandbox.enabled
        : sessionOptions?.sandbox !== undefined
          ? true
          : undefined
    this.hostShellSandboxEnabled =
      explicitSandboxOption ??
      (!cascadeDisableSandbox &&
        process.env["OA_DISABLE_HOST_SANDBOX"] !== "1" &&
        (cascadeEnableSandbox || process.env["OA_ENABLE_HOST_SANDBOX"] === "1"))
    this.scrubEnvEnabled =
      sessionOptions?.scrubEnv ??
      (cascadedSettings.allowAllEnvVars === true || cascadedSettings.scrubSubprocessEnv === false
        ? false
        : true)
    this.envAllowlist = sessionOptions?.envAllowlist ?? cascadedSettings.envAllowlist
    this.permissionModeFloor = sessionOptions?.permissionModeFloor
    this.permissionMode = enforcePermissionFloor(
      this.permissionModeFloor ?? "bypassPermissions",
      sessionOptions?.permissionMode ??
        cascadedSettings.permissionMode ??
        this.permissionModeFloor ??
        "bypassPermissions"
    )
    this.enterprisePolicy =
      sessionOptions?.enterprisePolicy ??
      loadLocalEnterpriseManagedPolicySync({
        cwd: this.cwd,
        homeDir: this.homeDir,
        managedSettingsPath: this.managedSettingsPath
      })
    this.configuredPermissionRules = [
      ...this.computeConfiguredPermissionRules(this.settingsCascade)
    ]
    this.costLedger = sessionOptions?.costLedger ?? new CostLedger()
    this.promptCacheTracker = sessionOptions?.promptCacheTracker ?? new PromptCacheTracker()
    this.otelExporter =
      sessionOptions?.otelExporter ??
      cloudCapabilities.createOtelExporter({
        trustedWorkspace: this.workspaceTrusted,
        endpoint: this.enterprisePolicy?.telemetry?.otlpEndpoint,
        headers: this.enterprisePolicy?.telemetry?.headers,
        optedIn: this.enterprisePolicy?.telemetry?.enabled
      })
    this.hookFetchImpl = sessionOptions?.hookFetchImpl
    this.hookLookupImpl = sessionOptions?.hookLookupImpl
    const mergedPluginDirs = [
      ...(sessionOptions?.managedPluginDirs ?? []),
      ...(sessionOptions?.pluginDirs ?? []),
      ...(cascadedSettings.pluginDirs ?? [])
    ]
    this.managedPluginDirs = mergedPluginDirs.length > 0 ? mergedPluginDirs : undefined
    this.managedAgentDirs = sessionOptions?.managedAgentDirs
    this.cliAgentDirs = sessionOptions?.cliAgentDirs
    const inlineAgentsProfiles = parseInlineAgentProfiles(
      sessionOptions?.inlineAgents ?? cascadedSettings.agents
    )
    const combinedCliProfiles = [
      ...(sessionOptions?.cliAgentProfiles ?? []),
      ...inlineAgentsProfiles
    ]
    this.cliAgentProfiles = combinedCliProfiles.length > 0 ? combinedCliProfiles : undefined
    this.pluginManagedPolicy = sessionOptions?.pluginManagedPolicy ?? this.enterprisePolicy?.pluginPolicy
    this.pluginsEnabled =
      bareIsolation.skipPlugins
        ? false
        : sessionOptions?.enablePlugins !== undefined
          ? sessionOptions.enablePlugins
          : this.depth === 0
    this.mcpManager = sessionOptions?.mcpManager
    this.pluginLoadResult = this.pluginsEnabled
      ? loadDeclarativePlugins({
          cwd: this.cwd,
          homeDir: this.homeDir,
          trustedWorkspace: this.workspaceTrusted,
          managedSettingsPath: this.managedSettingsPath,
          managedPluginDirs: this.managedPluginDirs,
          managedPolicy: this.pluginManagedPolicy,
          rawManagedPolicyBlock: this.settingsCascade.settings.managedPolicy,
          cache: this.pluginCache
        })
      : {
          cacheVersion: 0,
          plugins: [],
          rejected: [],
          commands: [],
          skills: [],
          agents: [],
          hooks: [],
          mcpServers: [],
          lspServers: [],
          outputStyles: []
        }
    if (this.mcpManager) {
      if (this.pluginLoadResult.mcpServers.length > 0) {
        this.mcpManager.setPluginServers(this.pluginLoadResult.mcpServers)
      }
      if (this.enterprisePolicy?.allowManagedMcpServersOnly) {
        this.mcpManager.setManagedMcpPolicy({
          allowManagedMcpServersOnly: true,
          managedMcpServerNames: [...extractManagedMcpServerNames(this.enterprisePolicy)]
        })
      }
    }
    const initialPluginLspServers =
      this.pluginLoadResult.resolvedLspServers ?? this.pluginLoadResult.lspServers
    if (!bareIsolation.skipLsp && initialPluginLspServers.length > 0) {
      registerPluginLspBackends(this.lspBridge, initialPluginLspServers, {
        scrubEnv: this.scrubEnvEnabled,
        envAllowlist: this.envAllowlist
      })
    }
    this.hookRunner = new HookRunner({
      cwd: this.cwd,
      homeDir: this.homeDir,
      sessionHooks: sessionOptions?.hooks,
      pluginHooks: bareIsolation.skipHooks ? [] : this.pluginLoadResult.hooks,
      managedHooks: extractManagedHooks(this.enterprisePolicy),
      allowManagedHooksOnly: this.enterprisePolicy?.allowManagedHooksOnly === true,
      loadSettingsHooks: bareIsolation.skipHooks ? false : sessionOptions?.loadSettingsHooks,
      trustWorkspaceHooks: sessionOptions?.trustWorkspaceHooks ?? this.workspaceTrusted,
      fetchImpl: this.hookFetchImpl,
      lookupImpl: this.hookLookupImpl,
      agentTools: this.baseTools
    })
    this.hookRunner.setAgentTools(this.baseTools)
    if (sessionOptions?.watchSettings === true) {
      this.settingsWatcher = watchSettingsCascade({
        cwd: this.cwd,
        homeDir: this.homeDir,
        trustedWorkspace: this.workspaceTrusted,
        cliFlags: this.cliSettingsFlags,
        managedSettingsPath: this.managedSettingsPath,
        onConfigChange: (changedFiles, merged) => {
          this.applyReloadedSettingsCascade(merged)
          Effect.runFork(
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
      if (priorUserTurns > 0) {
        this.turns = priorUserTurns
      }
    }
    if (
      this.goalStore.getGoal()?.status === "active" ||
      this.rsiStore.getLoop()?.status === "active"
    ) {
      this.persistentMode = true
    }
    const shouldLoadInitialWorkspaceInstructions =
      this.depth === 0 && systemPrompt === undefined && !bareIsolation.skipInstructions
    this.workspaceInstructions = shouldLoadInitialWorkspaceInstructions
      ? discoverWorkspaceInstructions(this.cwd, {
          includeGlobalScopes: true,
          homeDir: this.homeDir,
          managedInstructionsPath: sessionOptions?.managedInstructionsPath
        })
      : []
    this.nestedInstructionTracker = new NestedInstructionTracker({
      cwd: this.cwd,
      initialInstructionPaths: this.workspaceInstructions.map((f) => f.filePath),
      disabled: bareIsolation.skipInstructions,
      onlyStrictlyBelowCwd: !shouldLoadInitialWorkspaceInstructions
    })
    if (this.workspaceInstructions.length > 0) {
      this.scheduleBackgroundHook({
        ...this.buildHookBaseFields(),
        event: "InstructionsLoaded",
        files: this.workspaceInstructions.map((f) => f.filePath),
        totalChars: this.workspaceInstructions.reduce((sum, f) => sum + f.content.length, 0),
        scopes: [...new Set(this.workspaceInstructions.map((f) => f.scope))]
      })
    }
    if (bareIsolation.skipAutoMemory) {
      this.memoryPromptSectionSnapshot = ""
      this.legacyMemoryEntries = []
    } else if (this.depth === 0 && this.memoryStore.enabled) {
      this.legacyMemoryEntries = readLegacyMemoryEntries({
        projectCwd: this.cwd,
        homeDir: this.homeDir
      })
      if (this.legacyMemoryEntries.length > 0) {
        const legacyLines = this.legacyMemoryEntries
          .slice(0, 8)
          .map((e) => `- [${e.source}] ${e.title}: ${e.content.slice(0, 240)}`)
        const legacyBlock = `<legacy_memory read_only="true">\n${legacyLines.join("\n")}\n</legacy_memory>`
        this.memoryPromptSectionSnapshot =
          this.memoryPromptSectionSnapshot.length > 0
            ? `${this.memoryPromptSectionSnapshot}\n\n${legacyBlock}`
            : legacyBlock
      }
    }
    this.skills =
      sessionOptions?.inheritedSkills !== undefined
        ? sessionOptions.inheritedSkills
        : discoverSkills(this.cwd, {
            homeDir: sessionOptions?.homeDir,
            pluginSkills: this.pluginLoadResult.skills,
            includeBundled: true
          })
    if (
      this.depth === 0 &&
      !bareIsolation.skipPlugins &&
      sessionOptions?.inheritedSkills === undefined &&
      sessionOptions?.watchSkills !== false
    ) {
      this.skillHotReloadWatcher = createSkillHotReloadWatcher({
        cwd: this.cwd,
        homeDir: sessionOptions?.homeDir,
        pluginSkills: () => this.pluginLoadResult.skills,
        includeBundled: true,
        onReload: (event) => {
          this.skills = event.skills
          this.commandRegistry = new CommandRegistry({
            customCommands: this.customCommands,
            skills: this.skills,
            modalHandlers: this.commandRegistry.getModalHandlersSnapshot()
          })
          this.rebuildTools()
        }
      })
    }
    this.customCommands =
      this.depth === 0
        ? discoverCustomSlashCommands(this.cwd, {
            homeDir: sessionOptions?.homeDir,
            pluginCommands: this.pluginLoadResult.commands
          })
        : []
    this.customAgentProfiles =
      this.depth === 0
        ? discoverCustomAgentProfiles(this.cwd, {
            homeDir: this.homeDir,
            trustedWorkspace: this.workspaceTrusted,
            pluginProfiles: this.pluginLoadResult.agents,
            cliProfiles: this.cliAgentProfiles,
            cliAgentDirs: this.cliAgentDirs,
            managedAgentDirs: this.managedAgentDirs,
            managedSettingsPath: this.managedSettingsPath
          })
        : []
    const startupActiveProfile = this.getActiveAgentProfile()
    if (startupActiveProfile) {
      if (
        startupActiveProfile.model &&
        startupActiveProfile.model.toLowerCase() !== "inherit" &&
        !this.explicitModelOverride
      ) {
        this.applyAgentProfileModel(startupActiveProfile.model)
      }
      if (
        startupActiveProfile.effort &&
        startupActiveProfile.effort !== "inherit" &&
        sessionOptions?.reasoningEffort === undefined &&
        cascadedSettings.effortLevel === undefined
      ) {
        this.reasoningEffort = startupActiveProfile.effort
      }
      if (
        startupActiveProfile.permissionMode &&
        sessionOptions?.permissionMode === undefined &&
        cascadedSettings.permissionMode === undefined
      ) {
        this.permissionMode = enforcePermissionFloor(
          this.permissionModeFloor ?? "bypassPermissions",
          startupActiveProfile.permissionMode
        )
      }
    }
    this.outputStyles =
      this.depth === 0
        ? mergeBuiltinLearningOutputStyle(
            discoverOutputStyles(this.cwd, {
              homeDir: this.homeDir,
              trustedWorkspace: this.workspaceTrusted,
              pluginStyles: this.pluginLoadResult.outputStyles
            })
          )
        : []
    const requestedStyle = sessionOptions?.initialOutputStyle?.trim()
    this.activeOutputStyleName =
      requestedStyle && findOutputStyle(this.outputStyles, requestedStyle)
        ? findOutputStyle(this.outputStyles, requestedStyle)!.name
        : "default"
    this.commandRegistry = new CommandRegistry({
      customCommands: this.customCommands,
      skills: this.skills
    })

    // Child subagents with explicit tool allow/deny policies only auto-attach `skill` if permitted.
    const dummySkillProbe: WorkspaceTool = {
      name: "skill",
      description: "",
      origin: "builtin",
      parameters: { type: "object", properties: {}, required: [] },
      readOnly: true,
      concurrencySafe: true,
      destructive: false,
      isEnabled: () => true,
      isConcurrencySafe: () => true,
      isReadOnly: () => true,
      isDestructive: () => false,
      summarizeArgs: () => "",
      executeRaw: () => Effect.succeed({ ok: true, preview: "", content: "" })
    }
    this.allowAutoSkillTool =
      !resolvedTools.some((t) => t.name === "skill") &&
      filterToolsByPolicy([dummySkillProbe], {
        allowedTools: sessionOptions?.allowedToolsPolicy,
        disallowedTools: sessionOptions?.disallowedToolsPolicy
      }).length > 0
    this.allowAutoLspTool =
      this.depth === 0 && !resolvedTools.some((t) => t.name === LSP_TOOL_NAME)

    const extraBuiltins: Array<WorkspaceTool> = []
    if (this.depth === 0) {
      if (!resolvedTools.some((t) => t.name === "todowrite")) {
        extraBuiltins.push(...createTodoTools(this.todoStore))
      }
      if (!resolvedTools.some((t) => t.name === "webfetch")) {
        extraBuiltins.push(
          createWebFetchTool(
            (input, init) => (this.activeTurnFetchImpl ?? this.hookFetchImpl ?? fetch)(input, init),
            {
              lookupImpl: this.hookLookupImpl,
              extractWithPrompt: async (req) => {
                try {
                  let extractedText = ""
                  await Effect.runPromise(
                    streamChatTurn(
                      this.endpoint,
                      [
                        {
                          role: "system",
                          content:
                            "Extract concise, accurate answers from the provided web page Markdown according to the user's extraction prompt. Do not call tools."
                        },
                        {
                          role: "user",
                          content: `URL: ${req.url}\nExtraction prompt: ${req.prompt}\n\nFetched content:\n${req.content.slice(0, 32_000)}`
                        }
                      ],
                      {
                        toolChoice: "none",
                        reasoningEffort: "low",
                        retry: BACKGROUND_SIDE_INFERENCE_RETRY_OPTIONS,
                        signal: req.signal,
                        fetchImpl: this.activeTurnFetchImpl ?? this.hookFetchImpl
                      }
                    ).pipe(
                      Stream.runForEach((ev) =>
                        Effect.sync(() => {
                          if (ChatTurnEvent.guards.Delta(ev)) {
                            extractedText += ev.text
                          } else if (
                            ChatTurnEvent.guards.Done(ev) &&
                            extractedText.trim().length === 0 &&
                            ev.text.trim().length > 0
                          ) {
                            extractedText = ev.text
                          }
                        })
                      )
                    )
                  )
                  const trimmed = extractedText.trim()
                  return trimmed.length > 0 ? trimmed : req.content
                } catch {
                  return req.content
                }
              }
            }
          )
        )
      }
      if (!resolvedTools.some((t) => t.name === READ_PDF_TOOL_NAME)) {
        extraBuiltins.push(
          createReadPdfWorkspaceTool({
            ...sessionOptions?.readPdfOptions,
            getProviderId:
              sessionOptions?.readPdfOptions?.getProviderId ?? (() => this.endpoint.provider)
          })
        )
      }
      if (!resolvedTools.some((t) => t.name === WEBSEARCH_TOOL_NAME)) {
        extraBuiltins.push(createWebSearchWorkspaceTool(sessionOptions?.webSearchOptions))
      }
      if (!resolvedTools.some((t) => t.name === TASK_CREATE_TOOL_NAME)) {
        extraBuiltins.push(...createTaskDagTools(this.taskDagStore))
      }
      if (
        this.syntheticOutputTool &&
        !resolvedTools.some((t) => t.name === SYNTHETIC_OUTPUT_TOOL_NAME)
      ) {
        extraBuiltins.push(this.syntheticOutputTool)
      }
      if (
        !resolvedTools.some((t) => t.name === NOTEBOOK_READ_TOOL_NAME) &&
        !resolvedTools.some((t) => t.name === NOTEBOOK_EDIT_TOOL_NAME)
      ) {
        extraBuiltins.push(
          ...createNotebookTools({
            fileStateCache: this.fileStateCache,
            cwd: () => this.sessionBashCwd,
            allowedRoots: () => this.additionalDirs
          })
        )
      }
      if (!resolvedTools.some((t) => t.name === CONFIG_TOOL_NAME)) {
        extraBuiltins.push(
          createConfigTool({
            homeDir: this.homeDir,
            getSnapshot: () => ({
              reasoningEffort: this.reasoningEffort,
              decoderHarness: this.decoderHarness,
              outputStyle: this.activeOutputStyleName,
              color: this.sessionColor,
              prefersReducedMotion: this.prefersReducedMotion,
              subagentEffort: this.subagentEffort ?? "inherit"
            }),
            getAvailableOutputStyles: () => this.outputStyles.map((s) => s.name),
            onApplySetting: (key, value) => {
              if (key === "reasoningEffort" && typeof value === "string") {
                this.setReasoningEffort(value as ReasoningEffortProfile)
                return { ok: true, value }
              }
              if (key === "decoderHarness" && typeof value === "string") {
                this.setDecoderHarness(value as DecoderHarnessProfile)
                return { ok: true, value }
              }
              if (key === "outputStyle" && typeof value === "string") {
                const res = this.setOutputStyle(value)
                return res.ok && res.style
                  ? { ok: true, value: res.style.name }
                  : { ok: false, error: res.message }
              }
              if (key === "color" && typeof value === "string") {
                this.setSessionColor(value as SessionAccentColor)
                return { ok: true, value }
              }
              if (key === "prefersReducedMotion" && typeof value === "boolean") {
                this.setPrefersReducedMotion(value)
                return { ok: true, value }
              }
              if (key === "subagentEffort" && typeof value === "string") {
                this.setSubagentEffort(
                  value === "inherit" ? undefined : (value as ReasoningEffortProfile)
                )
                return { ok: true, value }
              }
              return { ok: true, value }
            }
          })
        )
      }
      if (!resolvedTools.some((t) => t.name === TASK_STOP_TOOL_NAME)) {
        extraBuiltins.push(createTaskStopTool(this.taskRuntime))
      }
      if (!resolvedTools.some((t) => t.name === TASK_OUTPUT_TOOL_NAME)) {
        extraBuiltins.push(createTaskOutputTool(this.taskRuntime))
      }
      if (
        !resolvedTools.some((t) => t.name === ENTER_WORKTREE_TOOL_NAME) &&
        !resolvedTools.some((t) => t.name === EXIT_WORKTREE_TOOL_NAME)
      ) {
        extraBuiltins.push(...createWorktreeTools(this.worktreeManager).tools)
      }
      if (
        !resolvedTools.some((t) => t.name === CRON_CREATE_TOOL_NAME) &&
        !resolvedTools.some((t) => t.name === SLEEP_TOOL_NAME)
      ) {
        extraBuiltins.push(
          ...createSchedulerTools({
            scheduler: this.cronScheduler,
            wakeupBus: this.sleepWakeupBus,
            taskRuntime: this.taskRuntime
          })
        )
      }
      if (!resolvedTools.some((t) => t.name === "get_goal")) {
        extraBuiltins.push(...createGoalTools(this.goalStore, () => this.persistentMode))
      }
      if (!resolvedTools.some((t) => t.name === "rsi_loop_state")) {
        extraBuiltins.push(
          ...createRsiTools({
            store: this.rsiStore,
            getCloudAuth: () => this.cloudAuth,
            getCwd: () => this.cwd
          })
        )
      }
    }
    const createManagedChildSession = (
      input: import("./subagent.ts").SubagentSessionFactoryInput
    ): ChatSession =>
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
          enablePlugins: false,
          reasoningEffort: input.reasoningEffort,
          contentReplacementState: this.contentReplacementState.clone(),
          fileStateCache:
            input.subagentType === "fork"
              ? this.fileStateCache.clone()
              : new FileStateCache(),
          spillBaseTmpDir: this.spillBaseTmpDir,
          lspBridge: this.lspBridge,
          permissionMode: input.permissionMode,
          permissionModeFloor: input.permissionMode,
          permissionRules: this.getPermissionRules(),
          loadSettingsPermissions: false,
          hooks: this.hookRunner.getSnapshot(),
          loadSettingsHooks: false,
          hookFetchImpl: this.hookFetchImpl,
          hookLookupImpl: this.hookLookupImpl,
          inheritedSkills: input.skills,
          allowedToolsPolicy: input.allowedToolsPolicy,
          disallowedToolsPolicy: input.disallowedToolsPolicy,
          initialHistory: input.initialHistory,
          worktreeRoot: input.worktreeRoot,
          homeDir: this.homeDir,
          teamsDir: sessionOptions?.teamsDir,
          sandbox: this.getSandboxOptionsForChild(),
          trustedWorkspace: this.workspaceTrusted,
          scrubEnv: this.scrubEnvEnabled,
          envAllowlist: this.envAllowlist,
          ...(this.bareMode ? { bare: true } : {})
        }
      )

    if (this.depth === 0) {
      this.teamManager = new ImplicitTeamManager({
        sessionId: this.getSessionId(),
        teamId: sessionOptions?.teamId,
        leaderId: this.agentId,
        leaderName: sessionOptions?.agentName ?? "leader",
        leaderRole:
          sessionOptions?.agentRole ?? (this.coordinatorMode ? "coordinator" : "leader"),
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
        getPermissionMode: () => this.permissionMode,
        onLeaderAllowSessionRule: (toolName, _opts) => {
          // preserveMode: true — adds session allow rule without ever weakening leader permissionMode
          this.addSessionAllowRule(toolName)
        },
        getParentTranscript: () => this.transcript,
        getHomeDir: () => this.homeDir,
        teamsDir: sessionOptions?.teamsDir,
        subagentRegistry: this.subagents,
        taskRuntime: this.taskRuntime,
        createChildSession: createManagedChildSession,
        autoRegisterLeader:
          sessionOptions?.registerInTeamDirectory === true ||
          sessionOptions?.teamsDir !== undefined ||
          sessionOptions?.homeDir !== undefined,
        mailboxPermissionTimeoutMs: sessionOptions?.mailboxPermissionTimeoutMs,
        mailboxPermissionPollIntervalMs: sessionOptions?.mailboxPermissionPollIntervalMs
      })
    } else {
      this.teamManager = undefined
    }

    const explicitLeaderId = sessionOptions?.leaderAgentId?.trim()
    if (explicitLeaderId && explicitLeaderId.length > 0) {
      this.mailboxApprovalConfig = {
        teamsDir: sessionOptions?.teamsDir,
        homeDir: this.homeDir,
        teamId: sessionOptions?.teamId?.trim() || this.getSessionId(),
        leaderId: explicitLeaderId,
        workerId: this.agentId,
        workerName: sessionOptions?.agentName?.trim() || this.agentId,
        timeoutMs: sessionOptions?.mailboxPermissionTimeoutMs,
        pollIntervalMs: sessionOptions?.mailboxPermissionPollIntervalMs
      }
    } else {
      this.mailboxApprovalConfig = undefined
    }

    if (this.depth === 0 && this.teamManager) {
      const teamTools = [
        ...createTeamTools(this.teamManager),
        ...createTeamLifecycleTools({
          teamManager: this.teamManager,
          homeDir: this.homeDir,
          ...(sessionOptions?.teamsDir ? { teamsRootDir: sessionOptions.teamsDir } : {})
        })
      ]
      for (const teamTool of teamTools) {
        if (
          !resolvedTools.some((t) => t.name === teamTool.name) &&
          !extraBuiltins.some((t) => t.name === teamTool.name)
        ) {
          extraBuiltins.push(teamTool)
        }
      }
    } else if (
      this.depth === 0 &&
      !resolvedTools.some((t) => t.name === TEAM_CREATE_TOOL_NAME) &&
      !resolvedTools.some((t) => t.name === TEAM_DELETE_TOOL_NAME)
    ) {
      extraBuiltins.push(
        ...createTeamLifecycleTools({
          homeDir: this.homeDir,
          ...(sessionOptions?.teamsDir ? { teamsRootDir: sessionOptions.teamsDir } : {})
        })
      )
    }
    const shouldAttachAgent =
      this.depth === 0 &&
      sessionOptions?.enableSubagents !== false &&
      !resolvedTools.some((tool) => tool.name === AGENT_TOOL_NAME)

    let attachedSubagentTool: import("./subagent.ts").SubagentWorkspaceTool | undefined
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
        getCustomAgentProfiles: () => this.customAgentProfiles,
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
        taskRuntime: this.taskRuntime,
        wrapApprovalHandler: ({ workerId, workerName, leaderHandler, signal }) => {
          if (!leaderHandler) return undefined
          return async (req) => {
            if (signal?.aborted) return "deny"
            const label = workerName.trim() || workerId
            const rawDecision = await leaderHandler({
              ...req,
              summary: `[worker: ${label}] ${req.summary}`,
              reason: `${req.reason} (requested by subagent '${label}')`,
              workerId,
              workerName: label
            })
            const normalized = normalizeToolApprovalDecision(rawDecision)
            if (normalized.kind === "allow-session") {
              this.addSessionAllowRule(req.toolName)
            }
            return rawDecision
          }
        },
        onSubagentStart: (info) => {
          this.teamManager?.recordSubagentLifecycle({
            agentId: info.subagentId,
            name: info.description,
            role: info.subagentType,
            cwd: info.cwd ?? this.cwd,
            status: "running",
            sidechainPath: info.sidechainPath
          })
          return this.dispatchHook({
            ...this.buildHookBaseFields(),
            event: "SubagentStart",
            subagentId: info.subagentId,
            subagentType: info.subagentType,
            description: info.description,
            model: info.model,
            permissionMode: info.permissionMode
          }).pipe(Effect.asVoid)
        },
        onSubagentStop: (info) => {
          this.teamManager?.recordSubagentLifecycle({
            agentId: info.subagentId,
            name: this.subagents.get(info.subagentId)?.description ?? info.subagentId,
            role: info.subagentType,
            cwd: info.cwd ?? this.cwd,
            status: info.status === "stopped" ? "stopped" : info.ok ? "completed" : "failed",
            sidechainPath: info.sidechainPath
          })
          return this.dispatchHook({
            ...this.buildHookBaseFields(),
            event: "SubagentStop",
            subagentId: info.subagentId,
            subagentType: info.subagentType,
            status: info.status,
            ok: info.ok,
            durationMs: info.durationMs,
            toolCount: info.toolCount,
            tokenCount: info.tokenCount,
            ...(info.error !== undefined ? { error: info.error } : {})
          }).pipe(Effect.asVoid)
        },
        createChildSession: createManagedChildSession
      })
      this.subagentTool = subagentTool
      attachedSubagentTool = subagentTool
      extraBuiltins.push(subagentTool)
    }

    if (
      this.depth === 0 &&
      attachedSubagentTool &&
      !resolvedTools.some((tool) => tool.name === WORKFLOW_TOOL_NAME)
    ) {
      extraBuiltins.push(
        createWorkflowTool({
          getDepth: () => this.depth,
          getWorkflowsDir: () => this.workflowsDir,
          getSubagentTool: () => attachedSubagentTool,
          taskRuntime: this.taskRuntime
        })
      )
    }

    this.executeBatchTool =
      this.depth === 0 && !resolvedTools.some((t) => t.name === EXECUTE_BATCH_TOOL_NAME)
        ? createExecuteBatchWorkspaceTool({
            isEnabled: () => this.codeModeEnabled,
            getAvailableTools: () => this.getTools(),
            maxToolCalls: sessionOptions?.codeModeMaxToolCalls,
            defaultInvokeInnerTool: ({ tool, rawArgs, context }) =>
              this.invokeAuditedInnerToolDirect(tool, rawArgs, context)
          })
        : undefined

    this.staticExtraBuiltins = extraBuiltins
    this.tools = []
    this.rebuildTools()
  }

  private computeConfiguredPermissionRules(
    cascade: SettingsCascadeResult
  ): ReadonlyArray<PermissionRule> {
    const managedPolicyPermissionRules = extractManagedPermissionRules(this.enterprisePolicy)
    if (!this.loadSettingsPermissionsEnabled) {
      return filterPermissionRulesForPolicy(
        dedupePermissionRules([
          ...managedPolicyPermissionRules,
          ...this.explicitPermissionRules
        ]),
        this.enterprisePolicy
      )
    }
    if (
      cascade.bare &&
      cascade.bareIsolation.skipUserSettings &&
      cascade.bareIsolation.skipProjectSettings &&
      cascade.bareIsolation.skipLocalSettings
    ) {
      return filterPermissionRulesForPolicy(
        dedupePermissionRules([
          ...managedPolicyPermissionRules,
          ...this.explicitPermissionRules,
          ...cascade.permissionRules
        ]),
        this.enterprisePolicy
      )
    }
    const allowedRuleSources = new Set<string>(["policy", "cli"])
    for (const src of cascade.activeSources) {
      if (src === "user") allowedRuleSources.add("userSettings")
      else if (src === "project") allowedRuleSources.add("projectSettings")
      else if (src === "local") allowedRuleSources.add("localSettings")
      else allowedRuleSources.add(src)
    }
    const persistedRules = loadPersistedPermissionRules({
      cwd: this.cwd,
      homeDir: this.homeDir,
      trustedWorkspace: this.workspaceTrusted,
      managedSettingsPath: this.managedSettingsPath
    }).filter((rule) => allowedRuleSources.has(rule.source))
    return filterPermissionRulesForPolicy(
      dedupePermissionRules([
        ...managedPolicyPermissionRules,
        ...this.explicitPermissionRules,
        ...cascade.permissionRules,
        ...persistedRules
      ]),
      this.enterprisePolicy
    )
  }

  private applyAgentProfileModel(requestedModel: string): void {
    const trimmed = requestedModel.trim()
    if (trimmed.length === 0 || trimmed.toLowerCase() === "inherit") return
    const matched = matchCatalogModel(this.catalog, trimmed)
    if (matched) {
      if (checkModelAllowed(matched.id, matched.provider, this.enterprisePolicy).allowed) {
        this.endpoint = optionToEndpoint(matched)
        this.learnedContextWindowTokens = undefined
      }
      return
    }
    if (cloudCapabilities.cloudEnabled && this.mode !== "local" && this.cloudAuth) {
      const knownCloud = resolveKnownCloudModel(trimmed)
      if (knownCloud) {
        const cloudEndpoint = buildOpenAgentsCloudEndpoint(this.cloudAuth, knownCloud.id)
        if (
          checkModelAllowed(cloudEndpoint.model, cloudEndpoint.provider, this.enterprisePolicy)
            .allowed
        ) {
          this.endpoint = cloudEndpoint
          this.learnedContextWindowTokens = undefined
          return
        }
      }
    }
    if (
      this.catalog.length === 0 &&
      checkModelAllowed(trimmed, this.endpoint.provider, this.enterprisePolicy).allowed
    ) {
      this.endpoint = { ...this.endpoint, model: trimmed }
      this.learnedContextWindowTokens = undefined
    }
  }

  private getActiveAgentPermissionRules(): ReadonlyArray<PermissionRule> {
    const profile = this.getActiveAgentProfile()
    if (!profile) return []
    const rules: Array<PermissionRule> = []
    for (const rawSpec of profile.disallowedTools ?? []) {
      const parsed = parsePermissionRuleSpec(rawSpec, "deny", "cli")
      if (parsed) rules.push(parsed)
    }
    for (const rawSpec of profile.allowedTools ?? []) {
      const parsed = parsePermissionRuleSpec(rawSpec, "allow", "cli")
      if (parsed) rules.push(parsed)
    }
    if (
      (profile.allowedTools && profile.allowedTools.length > 0) ||
      (profile.mcpServers && profile.mcpServers.length > 0)
    ) {
      const candidateTools = [...this.allAssembledTools, ...this.dynamicTools]
      const permittedNames = new Set(
        filterToolsByPolicy(candidateTools, {
          allowedTools: profile.allowedTools,
          mcpServers: profile.mcpServers
        }).map((t) => t.name)
      )
      for (const tool of candidateTools) {
        if (!permittedNames.has(tool.name)) {
          rules.push({
            toolName: tool.name,
            behavior: "deny",
            source: "cli"
          })
        }
      }
    }
    return dedupePermissionRules(rules)
  }

  private buildSessionSkillTool(): WorkspaceTool | undefined {
    if (!this.allowAutoSkillTool || this.skills.length === 0) return undefined
    return createSkillTool(() => this.skills, {
      onSkillInvoked: (skill, body, source) => {
        this.recordInvokedSkill(skill, body, source)
      },
      executeForkedSkill: (input) => this.executeForkedSkillInput(input)
    })
  }

  private buildInteractiveAndMcpTools(): ReadonlyArray<WorkspaceTool> {
    if (this.depth !== 0) return []
    const dynamicBuiltins: Array<WorkspaceTool> = []
    const baseAndStaticNames = new Set([
      ...this.baseTools.map((t) => t.name),
      ...this.staticExtraBuiltins.map((t) => t.name)
    ])
    if (
      !baseAndStaticNames.has(ENTER_PLAN_MODE_TOOL_NAME) &&
      !baseAndStaticNames.has(EXIT_PLAN_MODE_TOOL_NAME)
    ) {
      dynamicBuiltins.push(
        ...createPlanTools({
          planStore: this.planStore,
          getPermissionMode: () => this.permissionMode,
          onEnterPlanMode: () => {
            this.setPermissionMode("plan")
          },
          getContextUsedPercent: () => {
            const win = Math.max(1, this.getEffectiveContextWindowTokens())
            return Math.min(100, Math.round((this.getEstimatedContextTokens() / win) * 100))
          },
          onPlanApprovalRequest: this.planApprovalHandler,
          onPlanApproved: (decision) => {
            if (decision.clearContext) {
              this.clear()
            }
            if (decision.nextPermissionMode) {
              this.setPermissionMode(decision.nextPermissionMode)
            }
          }
        })
      )
    }
    if (!baseAndStaticNames.has(ASK_USER_QUESTION_TOOL_NAME)) {
      dynamicBuiltins.push(
        createAskUserQuestionTool({
          onAskUserQuestion: this.askUserQuestionHandler
        })
      )
    }
    if (
      this.allowAutoLspTool &&
      !this.settingsCascade.bareIsolation.skipLsp &&
      !baseAndStaticNames.has(LSP_TOOL_NAME)
    ) {
      dynamicBuiltins.push(createLspTool(this.lspBridge))
    }
    if (
      this.mcpManager &&
      !baseAndStaticNames.has(LIST_MCP_RESOURCES_TOOL_NAME) &&
      !baseAndStaticNames.has(READ_MCP_RESOURCE_TOOL_NAME)
    ) {
      dynamicBuiltins.push(...createMcpResourceTools(this.mcpManager))
    }
    return dynamicBuiltins
  }

  private rebuildTools(): void {
    this.hookRunner.setAgentTools(this.baseTools)
    const skillTool = this.buildSessionSkillTool()
    const interactiveAndMcp = this.buildInteractiveAndMcpTools()
    let assembled = assembleToolPool([
      ...this.baseTools,
      ...this.staticExtraBuiltins,
      ...interactiveAndMcp,
      ...(skillTool ? [skillTool] : [])
    ])
    if (this.toolsFilter !== undefined) {
      const allowSet = new Set(this.toolsFilter.map((name) => name.trim().toLowerCase()))
      if (allowSet.size === 0) {
        assembled = []
      } else if (!allowSet.has("default")) {
        assembled = assembled.filter((tool) => allowSet.has(tool.name.toLowerCase()))
      }
    }
    this.allAssembledTools = assembled
    const activeProfile = this.getActiveAgentProfile()
    let filtered = activeProfile
      ? filterToolsByPolicy(assembled, {
          allowedTools: activeProfile.allowedTools,
          disallowedTools: activeProfile.disallowedTools,
          mcpServers: activeProfile.mcpServers
        })
      : assembled
    const blanketDenied = this.getBlanketDeniedToolNames(filtered)
    if (blanketDenied.size > 0) {
      filtered = filtered.filter((tool) => !blanketDenied.has(tool.name))
    }
    this.tools = filtered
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
    if (!cloudCapabilities.cloudEnabled || this.mode === "local") return []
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
    const invokedSkillsBlock = formatInvokedSkillsBlock([...this.invokedSkills.values()])
    const outputStyleBlock = formatOutputStyleBlock(this.getActiveOutputStyleDefinition())

    if (this.explicitSystemPrompt !== undefined) {
      const dynamicExtras: Array<string> = []
      if (this.coordinatorMode) {
        dynamicExtras.push(
          buildPsionicCoordinatorSystemPrompt({
            cwd: this.cwd,
            modelIdentity: this.getActiveModelLabel() ?? this.endpoint.model
          })
        )
      }
      const activeProfile = this.getActiveAgentProfile()
      if (activeProfile && activeProfile.systemPrompt.trim().length > 0) {
        dynamicExtras.push(
          `<agent_profile name="${activeProfile.name}">\n${activeProfile.systemPrompt.trim()}\n</agent_profile>`
        )
      }
      if (this.appendSystemPromptText && this.appendSystemPromptText.length > 0) {
        dynamicExtras.push(this.appendSystemPromptText)
      }
      if (invokedSkillsBlock.length > 0) dynamicExtras.push(invokedSkillsBlock)
      if (outputStyleBlock.length > 0) dynamicExtras.push(outputStyleBlock)
      if (dynamicExtras.length === 0) {
        return this.explicitSystemPrompt
      }
      const sep = this.explicitSystemPrompt.includes(PSIONIC_SYSTEM_PROMPT_DYNAMIC_BOUNDARY)
        ? "\n\n"
        : `\n${PSIONIC_SYSTEM_PROMPT_DYNAMIC_BOUNDARY}\n\n`
      return `${this.explicitSystemPrompt}${sep}${dynamicExtras.join("\n\n")}`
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
      availableCloudSubagentModels: this.getAvailableCloudSubagentModels(),
      hostShellSandbox: this.formatSandboxStatusLine()
    }
    const base = this.headlessMode
      ? buildHeadlessSystemPrompt(this.cwd, identity)
      : buildDefaultSystemPrompt(this.cwd, identity)
    const sections: Array<string> = [base]
    if (this.coordinatorMode) {
      sections.push(
        buildPsionicCoordinatorSystemPrompt({
          cwd: this.cwd,
          modelIdentity: identity.label ?? identity.model
        })
      )
    }
    const instructionsBlock = formatWorkspaceInstructionsBlock(this.workspaceInstructions)
    if (instructionsBlock.length > 0) {
      sections.push(instructionsBlock)
    }
    const gotchasBlock = formatCompactionImmuneGotchasBlock(this.pinnedGotchas)
    if (gotchasBlock.length > 0) {
      sections.push(gotchasBlock)
    }
    if (invokedSkillsBlock.length > 0) {
      sections.push(invokedSkillsBlock)
    }
    // PROMPT-CACHE INVARIANT: Keep `<verified_memory>` frozen to the session-start
    // snapshot (refreshed only on explicit `/memory` mutations or `/clear`) so
    // background turn-end memory extraction & consolidation persist facts to disk
    // for future sessions without mutating `messages[0]` mid-conversation and
    // invalidating local PQ4A KV cache.
    const memoryBlock = this.memoryPromptSectionSnapshot
    if (memoryBlock.length > 0) {
      sections.push(memoryBlock)
    }
    const catalogTools =
      this.toolSurfaceMode === "lean" && this.depth === 0
        ? mergeDeferredToolCandidates(
            this.resolveTurnToolSurface().dynamicToolCandidates,
            []
          )
        : this.dynamicTools.filter(
            (t) => !this.getBlanketDeniedToolNames(this.dynamicTools).has(t.name)
          )
    const dynamicCatalogBlock = formatDynamicToolCatalogBlock(catalogTools)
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
          ...(this.containerBinding.composeProjectName
            ? [
                `- Compose Project: ${this.containerBinding.composeProjectName} (primary: ${this.containerBinding.primaryService ?? "main"}; services: ${(this.containerBinding.composeServices ?? []).join(", ")})`,
                "- Use read-only `container_logs({ service, tail, since })` to inspect sibling compose service logs."
              ]
            : []),
          ...(this.containerBinding.vnc
            ? (() => {
                const vncLine = tbenchCapabilities.formatVncBridgePromptLine(
                  this.containerBinding.vnc
                )
                return vncLine ? [vncLine] : []
              })()
            : []),
          "- All workspace tools (`bash`, `read`, `read_image`, `list`, `glob`, `grep`, `write`, `edit`) execute directly inside this isolated Linux container.",
          "- The official verifier tests are NOT mounted inside this container — do not search `/` for hidden test files. Move promptly from inspection to writing/editing target files, and verify with a reusable self-test script under `/tmp` (leave `/app` clean of temporary files)."
        ].join("\n")
      )
    }
    const activeProfile = this.getActiveAgentProfile()
    if (activeProfile && activeProfile.systemPrompt.trim().length > 0) {
      sections.push(
        `<agent_profile name="${activeProfile.name}">\n${activeProfile.systemPrompt.trim()}\n</agent_profile>`
      )
    }
    if (this.appendSystemPromptText && this.appendSystemPromptText.length > 0) {
      sections.push(this.appendSystemPromptText)
    }
    // PROMPT-CACHE INVARIANT: `<output_style>` is strictly appended BELOW
    // `PSIONIC_SYSTEM_PROMPT_DYNAMIC_BOUNDARY` so switching styles never alters
    // a single byte of the static cacheable prefix.
    if (outputStyleBlock.length > 0) {
      sections.push(outputStyleBlock)
    }
    return sections.join("\n\n")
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
  }

  unbindContainer(): void {
    if (this.containerBinding) {
      tbenchCapabilities.resetContainerBashSpillCounter(this.containerBinding.containerName)
    }
    this.containerBinding = null
  }

  getContainerBinding(): SessionContainerBinding | null {
    return this.containerBinding
  }

  private getBlanketDeniedToolNames(tools: ReadonlyArray<WorkspaceTool>): ReadonlySet<string> {
    return extractBlanketDeniedToolNames(
      tools.map((t) => t.name),
      this.getPermissionRules()
    )
  }

  getResolvedSystemPrompt(): string {
    return this.getSystemPrompt()
  }

  getMemoryStore(): PsionicMemoryStore {
    return this.memoryStore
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
      this.scheduleConfigChange("codeMode", String(prev), String(enabled), "session")
    }
    return this.codeModeEnabled
  }

  private buildHookBaseFields(turnId?: TurnId) {
    const activeId = turnId ?? this.activeTurnId
    return {
      sessionId: this.getSessionId(),
      cwd: this.cwd,
      timestamp: new Date().toISOString(),
      agentId: this.agentId,
      ...(activeId !== undefined ? { turnId: activeId } : {})
    } as const
  }

  private dispatchHook(
    payload: HookEventPayload,
    overrides: {
      readonly endpoint?: ChatEndpoint | undefined
      readonly fetchImpl?: typeof fetch | undefined
      readonly signal?: AbortSignal | undefined
    } = {}
  ): Effect.Effect<HookDispatchResult> {
    return this.hookRunner.dispatch(payload, {
      endpoint: overrides.endpoint ?? this.endpoint,
      fetchImpl: overrides.fetchImpl ?? this.hookFetchImpl,
      lookupImpl: this.hookLookupImpl,
      signal: overrides.signal
    })
  }

  private scheduleBackgroundHook(payload: HookEventPayload): void {
    if (!this.hookRunner.hasHooksForEvent(payload.event)) return
    const task = Effect.runPromise(this.dispatchHook(payload))
      .then(() => undefined)
      .catch(() => undefined)
    this.pendingHookTasks.add(task)
    void task.finally(() => {
      this.pendingHookTasks.delete(task)
    })
  }

  private scheduleConfigChange(
    setting: string,
    previousValue: string | undefined,
    nextValue: string | undefined,
    source = "session"
  ): void {
    this.scheduleBackgroundHook({
      ...this.buildHookBaseFields(),
      event: "ConfigChange",
      setting,
      ...(previousValue !== undefined ? { previousValue } : {}),
      ...(nextValue !== undefined ? { nextValue } : {}),
      source
    })
  }

  async flushPendingHooks(): Promise<void> {
    while (this.pendingHookTasks.size > 0) {
      await Promise.all([...this.pendingHookTasks])
    }
  }

  getHookRunner(): HookRunner {
    return this.hookRunner
  }

  getHookSnapshot(): ReadonlyArray<HookDefinition> {
    return this.hookRunner.getSnapshot()
  }

  reloadHooks(): HookReloadResult {
    const res = this.hookRunner.reload()
    this.scheduleConfigChange(
      "hooks",
      String(res.previousCount),
      String(res.nextCount),
      "reloadHooks"
    )
    return res
  }

  notifyConfigChange(input: {
    readonly setting: string
    readonly previousValue?: string | undefined
    readonly nextValue?: string | undefined
    readonly source?: string | undefined
    readonly fetchImpl?: typeof fetch | undefined
    readonly signal?: AbortSignal | undefined
  }): Effect.Effect<HookDispatchResult> {
    return this.dispatchHook(
      {
        ...this.buildHookBaseFields(),
        event: "ConfigChange",
        setting: input.setting,
        ...(input.previousValue !== undefined ? { previousValue: input.previousValue } : {}),
        ...(input.nextValue !== undefined ? { nextValue: input.nextValue } : {}),
        ...(input.source !== undefined ? { source: input.source } : {})
      },
      { fetchImpl: input.fetchImpl, signal: input.signal }
    )
  }

  endSession(
    reason?: string,
    options: {
      readonly fetchImpl?: typeof fetch | undefined
      readonly signal?: AbortSignal | undefined
    } = {}
  ): Effect.Effect<HookDispatchResult> {
    return this.dispatchHook(
      {
        ...this.buildHookBaseFields(),
        event: "SessionEnd",
        ...(reason !== undefined ? { reason } : {}),
        turns: this.turns,
        totalInputTokens: this.totalInputTokens,
        totalOutputTokens: this.totalOutputTokens
      },
      options
    )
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

  private invokeAuditedInnerToolDirect(
    tool: WorkspaceTool,
    rawArgs: string,
    context: WorkspaceToolContext
  ): Effect.Effect<{
    readonly ok: boolean
    readonly content: string
    readonly preview: string
    readonly mutated?: boolean | undefined
    readonly rawOutput?: string | undefined
  }> {
    const self = this
    return Effect.gen(function* () {
      const summary = tool.summarizeArgs(rawArgs)
      const parsed = parseJsonArgsStrict(rawArgs)
      if (!parsed.ok) {
        return {
          ok: false,
          preview: "invalid arguments",
          content: `Invalid arguments for '${tool.name}': ${parsed.error}`
        }
      }
      const parsedInput = parsed.value
      const validation = tool.validateInput
        ? tool.validateInput(parsedInput, context)
        : validateToolParameters(tool.parameters, parsedInput)
      if (!validation.ok) {
        return {
          ok: false,
          preview: "invalid arguments",
          content: validation.error
        }
      }
      if (self.coordinatorMode) {
        const coordCheck = isToolAllowedInCoordinatorMode(tool)
        if (!coordCheck.allowed) {
          return {
            ok: false,
            preview: "blocked (coordinator mode)",
            content:
              coordCheck.reason ??
              `Blocked '${tool.name}' because Coordinator Mode prohibits direct mutations. Delegate via \`agent\` or \`send_message\`.`
          }
        }
      }
      const sandboxBypassRequested =
        self.containerBinding === null &&
        self.hostShellSandboxEnabled &&
        extractDangerouslyDisableSandbox(tool.name, rawArgs)
      const inputReadOnly = tool.isReadOnly(parsedInput)
      const permDecision = self.evaluateToolPermission(tool.name, {
        isReadOnly: inputReadOnly,
        rawArgs,
        parsedInput,
        dangerouslyDisableSandbox: sandboxBypassRequested
      })
      if (permDecision.behavior === "deny") {
        if (permDecision.reason._tag === "Mode" && permDecision.reason.mode === "plan") {
          return {
            ok: false,
            preview: "blocked (plan mode)",
            content: `Blocked '${tool.name}' because Psionic Code is in read-only plan mode. Ask the user to press Shift+Tab (or run /perm auto) to enable edits.`
          }
        }
        return {
          ok: false,
          preview: "blocked (deny rule)",
          content: `Blocked '${tool.name}' by active permission policy.`
        }
      }
      const isMutating = isMutatingToolName(tool.name, inputReadOnly)
      if (isMutating) {
        const safetyDecision =
          self.containerBinding !== null || self.permissionMode === "bypassPermissions"
            ? { action: "allow" as const, reason: "permission allowed" }
            : yield* evaluateToolSafetyDecision(
                self.lastDecisionEndpoint,
                {
                  cwd: self.cwd,
                  permissionMode: self.permissionMode,
                  toolName: tool.name,
                  summary,
                  rawArgs,
                  recentUserPrompt: ""
                },
                self.decisionSettings,
                self.decisionStore
              )
        if (safetyDecision.action === "block") {
          return {
            ok: false,
            preview: "blocked (decision gate)",
            content: `${safetyDecision.reason} Do not execute this command without explicit user approval.`
          }
        }
        const worktreeCheck =
          self.worktreeRoot !== undefined
            ? checkWorktreeToolConfinement({
                toolName: tool.name,
                rawArgs,
                worktreeRoot: self.worktreeRoot,
                readOnlyMode: false
              })
            : { safe: true as const }
        const needsApproval =
          !worktreeCheck.safe ||
          sandboxBypassRequested ||
          permDecision.behavior === "ask" ||
          safetyDecision.action === "prompt_user"
        if (needsApproval) {
          const reason = !worktreeCheck.safe
            ? (worktreeCheck.reason ?? "worktree confinement violation")
            : sandboxBypassRequested
              ? "dangerouslyDisableSandbox requested"
              : permDecision.behavior === "ask"
                ? `permission mode '${self.permissionMode}' requires approval`
                : safetyDecision.reason
          return {
            ok: false,
            preview: !worktreeCheck.safe
              ? "blocked (worktree confinement)"
              : "denied (non-interactive)",
            content: `Blocked '${tool.name}(${summary})': explicit user approval is required (${reason}), but this session is non-interactive.`
          }
        }
      }
      return yield* tool.executeRaw(rawArgs, context)
    })
  }

  private getActiveContainerExtraTools(): ReadonlyArray<WorkspaceTool> {
    if (!this.containerBinding) return []
    const extras: Array<WorkspaceTool> = []
    if (this.containerReadImageTool) {
      extras.push(this.containerReadImageTool)
    }
    if (this.containerBinding.composeProjectName && this.containerLogsTool) {
      extras.push(this.containerLogsTool)
    }
    if (this.containerBinding.vnc) {
      if (this.containerVncScreenshotTool) extras.push(this.containerVncScreenshotTool)
      if (this.containerVncActionTool) extras.push(this.containerVncActionTool)
    }
    return extras
  }

  getTools(): ReadonlyArray<WorkspaceTool> {
    const baseWithBatch =
      this.codeModeEnabled && this.executeBatchTool
        ? [...this.tools, this.executeBatchTool]
        : this.tools
    const containerExtras = this.getActiveContainerExtraTools()
    const withContainerExtras =
      containerExtras.length > 0 ? [...baseWithBatch, ...containerExtras] : baseWithBatch
    const combined =
      this.dynamicTools.length === 0
        ? withContainerExtras
        : [...withContainerExtras, ...this.dynamicTools]
    return assembleToolPool(combined, this.getBlanketDeniedToolNames(combined))
  }

  /**
   * Tools actually sent on the wire (system prompt + tool definitions) for a turn.
   *
   * Strips blanket-denied tools (from explicit deny permission rules) and inactive
   * goal/RSI tools, while enforcing built-in precedence via `assembleToolPool()`.
   */
  private resolveTurnToolSurface(): {
    readonly visibleTools: ReadonlyArray<WorkspaceTool>
    readonly dynamicToolCandidates: ReadonlyArray<WorkspaceTool>
    readonly deferredCandidatePool: ReadonlyArray<WorkspaceTool>
    readonly toolMap: ReadonlyMap<string, WorkspaceTool>
  } {
    const registeredBase =
      this.allAssembledTools.length > 0 ? this.allAssembledTools : this.tools
    const registeredWithBatch =
      this.codeModeEnabled && this.executeBatchTool
        ? [...registeredBase, this.executeBatchTool]
        : registeredBase
    const containerExtras = this.getActiveContainerExtraTools()
    const withContainerExtras =
      containerExtras.length > 0
        ? [...registeredWithBatch, ...containerExtras]
        : registeredWithBatch
    const allRegistered = assembleToolPool(
      this.dynamicTools.length === 0
        ? withContainerExtras
        : [...withContainerExtras, ...this.dynamicTools]
    )
    const activeProfile = this.getActiveAgentProfile()
    const profileFiltered = activeProfile
      ? filterToolsByPolicy(allRegistered, {
          allowedTools: activeProfile.allowedTools,
          disallowedTools: activeProfile.disallowedTools,
          mcpServers: activeProfile.mcpServers
        })
      : allRegistered
    const blanketDenied = this.getBlanketDeniedToolNames(allRegistered)
    const allActive = assembleToolPool(profileFiltered, blanketDenied)
    const partition = partitionToolSurface(allActive, {
      surfaceMode: this.toolSurfaceMode,
      goalActive: this.goalStore.getGoal() !== undefined,
      rsiActive: this.rsiStore.getLoop() !== undefined,
      persistentActive: this.persistentMode,
      coordinatorActive: this.coordinatorMode,
      stableLocalSurface: isLocalPsionicQwen4Endpoint(this.endpoint),
      depth: this.depth
    })
    const filterForSession = (list: ReadonlyArray<WorkspaceTool>): ReadonlyArray<WorkspaceTool> => {
      let filtered =
        this.permissionMode === "plan"
          ? list.filter(
              (t) =>
                t.readOnly ||
                t.name === AGENT_TOOL_NAME ||
                t.name === SEND_MESSAGE_TOOL_NAME ||
                t.name === LIST_AGENTS_TOOL_NAME ||
                t.name === EXECUTE_BATCH_TOOL_NAME ||
                t.name === WORKFLOW_TOOL_NAME
            )
          : list
      if (this.coordinatorMode) {
        filtered = filtered.filter((t) => isToolAllowedInCoordinatorMode(t).allowed)
      }
      if (this.containerBinding !== null) {
        filtered = filtered.filter((t) => t.name !== "web_fetch" && t.name !== LSP_TOOL_NAME)
      }
      return filtered
    }
    const visibleBaseList = filterForSession(partition.alwaysVisible)
    const activeVisibleExtras = filterForSession(containerExtras).filter(
      (extra) =>
        !blanketDenied.has(extra.name) &&
        !visibleBaseList.some((existing) => existing.name === extra.name)
    )
    let visibleBase =
      activeVisibleExtras.length > 0
        ? [...visibleBaseList, ...activeVisibleExtras]
        : visibleBaseList
    const syntheticActive =
      this.syntheticOutputTool !== undefined &&
      allActive.some((t) => t.name === SYNTHETIC_OUTPUT_TOOL_NAME)
    if (
      syntheticActive &&
      this.syntheticOutputTool &&
      !visibleBase.some((t) => t.name === SYNTHETIC_OUTPUT_TOOL_NAME)
    ) {
      visibleBase = [...visibleBase, this.syntheticOutputTool]
    }
    // Keep full dynamic candidates in `deferredCandidatePool` (excluding only container/coordinator
    // exclusions) so `call_dynamic_tool` can unwrap mutating tools and return explicit
    // `plan mode` / permission denials rather than `unknown tool` / `invalid arguments`.
    let deferredCandidatePool =
      this.containerBinding !== null
        ? partition.dynamicCandidates.filter((t) => t.name !== "web_fetch" && t.name !== LSP_TOOL_NAME)
        : partition.dynamicCandidates
    if (this.coordinatorMode) {
      deferredCandidatePool = deferredCandidatePool.filter(
        (t) => isToolAllowedInCoordinatorMode(t).allowed
      )
    }
    if (syntheticActive) {
      deferredCandidatePool = deferredCandidatePool.filter(
        (t) => t.name !== SYNTHETIC_OUTPUT_TOOL_NAME
      )
    }
    const dynamicToolCandidates = filterForSession(
      syntheticActive
        ? partition.dynamicCandidates.filter((t) => t.name !== SYNTHETIC_OUTPUT_TOOL_NAME)
        : partition.dynamicCandidates
    )
    // Include registered (even blanket-denied) tools in toolMap so hallucinated calls
    // hit `evaluatePermission()` and return an explicit permission-rule denial.
    const toolMap = new Map<string, WorkspaceTool>(allRegistered.map((t) => [t.name, t]))

    let visibleTools: ReadonlyArray<WorkspaceTool> = visibleBase
    if (
      hasDeferredToolSurface(deferredCandidatePool, {
        surfaceMode: this.toolSurfaceMode,
        depth: this.depth
      })
    ) {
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
      visibleTools: assembleToolPool(visibleTools, blanketDenied),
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
    const prev = this.toolSurfaceMode
    this.toolSurfaceMode = mode
    if (prev !== mode) {
      this.scheduleConfigChange("toolSurfaceMode", prev, mode, "session")
    }
    return this.toolSurfaceMode
  }

  getPinnedGotchas(): ReadonlyArray<DiscoveredGotchaFile> {
    return this.pinnedGotchas
  }

  setDynamicTools(tools: ReadonlyArray<WorkspaceTool>): void {
    this.dynamicTools = assembleToolPool(tools)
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
    if (this.depth > 0) {
      return false
    }
    const prev = this.coordinatorMode
    this.coordinatorMode = enabled
    if (prev !== enabled) {
      this.scheduleConfigChange("coordinatorMode", String(prev), String(enabled), "session")
      if (this.teamManager) {
        this.teamManager.mailbox.updateAgentStatusSync(this.agentId, this.getSessionId(), {
          role: enabled ? "coordinator" : "leader"
        })
      }
    }
    return this.coordinatorMode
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

  disposeTasks(): Promise<void> {
    return this.taskRuntime.dispose()
  }

  getTodoStore(): TodoStore {
    return this.todoStore
  }

  getLspBridge(): SessionLspBridge {
    return this.lspBridge
  }

  disposeLsp(): void {
    this.scheduleBackgroundHook({
      ...this.buildHookBaseFields(),
      event: "SessionEnd",
      reason: "dispose",
      turns: this.turns,
      totalInputTokens: this.totalInputTokens,
      totalOutputTokens: this.totalOutputTokens
    })
    this.lspBridge.dispose()
    this.disposeSandboxWatchdog()
    this.disposeSettingsWatcher()
    this.disposeSkillHotReloadWatcher()
    this.ideContextTracker.detach()
    this.ideBridgeAttached = false
    this.cronScheduler.dispose()
    this.teamManager?.disposeSync()
    this.taskRuntime.disposeSync()
  }

  close(): void {
    this.disposeLsp()
  }

  disposeSkillHotReloadWatcher(): void {
    if (this.skillHotReloadWatcher) {
      this.skillHotReloadWatcher.dispose()
      this.skillHotReloadWatcher = undefined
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

  getActiveAgentProfile(): CustomAgentProfile | undefined {
    if (!this.activeAgentName) return undefined
    const needle = this.activeAgentName.toLowerCase()
    return this.customAgentProfiles.find((p) => p.name.toLowerCase() === needle)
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

  getIdeContextTracker(): IdeContextTracker {
    return this.ideContextTracker
  }

  attachIdeBridge(client: IdeBridgeClient): void {
    this.ideContextTracker.attach(client)
    this.ideBridgeAttached = true
  }

  detachIdeBridge(): void {
    this.ideContextTracker.detach()
    this.ideBridgeAttached = false
  }

  isIdeBridgeAttached(): boolean {
    return this.ideBridgeAttached
  }

  /**
   * Append a TUI `!bash` immediate shell escape result into conversation history
   * (`<bash-input>/<bash-stdout>/<bash-stderr>`) so subsequent turns see the command output
   * without spending a model round-trip.
   */
  appendBashEscapeContext(entry: {
    readonly command: string
    readonly stdout: string
    readonly stderr: string
    readonly exitCode: number
    readonly timedOut?: boolean | undefined
  }): ChatMessage {
    const blocks: Array<string> = [
      `<bash-input>${entry.command}</bash-input>`,
      `<bash-stdout>${entry.stdout}</bash-stdout>`,
      `<bash-stderr>${entry.stderr}</bash-stderr>`
    ]
    if (entry.exitCode !== 0 || entry.timedOut) {
      blocks.push(
        `<bash-status exit_code="${entry.exitCode}"${entry.timedOut ? ' timed_out="true"' : ""} />`
      )
    }
    const content = blocks.join("\n")
    const msg: ChatMessage = { role: "user", content }
    this.history.push(msg)
    this.transcript?.recordUserPrompt(this.turns, content)
    return msg
  }

  async consolidateMemoriesWithLocalLlm(options?: {
    readonly signal?: AbortSignal | undefined
  }): Promise<PlanLocalLlmConsolidationOutcome> {
    if (this.settingsCascade.bareIsolation.skipAutoMemory || !this.memoryStore.enabled) {
      return { strategy: "deterministic" }
    }
    const facts = this.memoryStore.listActiveFacts()
    return planLocalLlmMemoryConsolidation(facts, {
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

  private applyReloadedSettingsCascade(next: SettingsCascadeResult): void {
    this.settingsCascade = next
    const s = next.settings
    if (this.loadSettingsPermissionsEnabled) {
      this.configuredPermissionRules = [...this.computeConfiguredPermissionRules(next)]
      this.rebuildTools()
    }
    if (s.permissionMode !== undefined) {
      this.permissionMode = enforcePermissionFloor(
        this.permissionModeFloor ?? "bypassPermissions",
        s.permissionMode
      )
    }
    if (s.envAllowlist !== undefined) {
      this.envAllowlist = s.envAllowlist
    }
    if (s.allowAllEnvVars === true || s.scrubSubprocessEnv === false) {
      this.scrubEnvEnabled = false
    } else if (s.scrubSubprocessEnv === true) {
      this.scrubEnvEnabled = true
    }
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
    const entry = trustWorkspaceStore(this.cwd, {
      homeDir: this.homeDir,
      source: "command"
    })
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
    const canonicalPath = canonicalizeWorkspacePath(this.cwd)
    const artifacts = inspectWorkspaceUntrustedArtifacts(canonicalPath)
    const lines = [
      `Workspace trust: ${this.workspaceTrusted ? "TRUSTED (Phase 2)" : "UNTRUSTED (Phase 1 safe env only)"}`,
      `Workspace root:  ${canonicalPath}`
    ]
    if (artifacts.detectedPaths.length > 0) {
      lines.push(`Repo config(s):  ${artifacts.detectedPaths.length} detected`)
      for (const p of artifacts.detectedPaths) {
        lines.push(`  • ${p}`)
      }
    } else {
      lines.push("Repo config(s):  (none detected)")
    }
    if (this.settingsCascade.warnings.length > 0) {
      lines.push(`Settings warnings (${this.settingsCascade.warnings.length}):`)
      for (const w of this.settingsCascade.warnings) {
        lines.push(`  • [${w.code}] ${w.message}`)
      }
    }
    lines.push("Usage: /trust status | /trust grant | /trust revoke")
    return lines.join("\n")
  }

  disposeSandboxWatchdog(): void {
    if (this.shellOutputWatchdog) {
      this.shellOutputWatchdog.dispose()
      this.shellOutputWatchdog = undefined
    }
  }

  getHostShellSandboxStatus(): HostShellSandboxStatus {
    return resolveHostShellSandboxStatus({
      ...this.sandboxConfig,
      enabled: this.hostShellSandboxEnabled
    })
  }

  isHostShellSandboxEnabled(): boolean {
    return this.hostShellSandboxEnabled
  }

  setHostShellSandboxEnabled(enabled: boolean): void {
    const prev = this.hostShellSandboxEnabled
    this.hostShellSandboxEnabled = enabled
    if (prev !== enabled) {
      this.scheduleConfigChange("hostShellSandbox", String(prev), String(enabled), "session")
    }
  }

  getLastShellSandboxReceipt(): HostShellSandboxAuditReceipt | undefined {
    return this.shellSandboxReceipts[this.shellSandboxReceipts.length - 1]
  }

  getShellSandboxReceipts(): ReadonlyArray<HostShellSandboxAuditReceipt> {
    return [...this.shellSandboxReceipts]
  }

  private recordShellSandboxReceipt(audit: HostShellSandboxAuditReceipt): void {
    this.shellSandboxReceipts.push(audit)
    if (this.shellSandboxReceipts.length > 64) {
      this.shellSandboxReceipts.splice(0, this.shellSandboxReceipts.length - 64)
    }
  }

  private formatSandboxStatusLine(): string {
    if (this.containerBinding !== null) {
      return `container (${this.containerBinding.containerName}; host sandbox skipped)`
    }
    return this.getHostShellSandboxStatus()
  }

  private getOrCreateShellOutputWatchdog(): ShellOutputWatchdog {
    if (this.sandboxConfig?.watchdog) {
      return this.sandboxConfig.watchdog
    }
    if (!this.shellOutputWatchdog) {
      const configuredMax = this.sandboxConfig?.maxOutputBytes
      const envMaxRaw = process.env["OA_MAX_SHELL_OUTPUT_BYTES"]?.trim()
      const envMax = envMaxRaw ? Number.parseInt(envMaxRaw, 10) : Number.NaN
      const maxOutputBytes =
        typeof configuredMax === "number" && Number.isFinite(configuredMax) && configuredMax > 0
          ? configuredMax
          : Number.isFinite(envMax) && envMax > 0
            ? envMax
            : DEFAULT_MAX_SHELL_OUTPUT_BYTES
      this.shellOutputWatchdog = new ShellOutputWatchdog({
        maxOutputBytes,
        pollIntervalMs: this.sandboxConfig?.watchdogPollIntervalMs ?? 50,
        shellOutputDirs: []
      })
    }
    return this.shellOutputWatchdog
  }

  private buildActiveSandboxOptions(): WorkspaceToolSandboxOptions {
    const sessionsRoot =
      this.sandboxConfig?.sessionsRoot ??
      (this.homeDir ? path.join(this.homeDir, ".openagents", "sessions") : undefined)
    const extraWriteDirs = [
      ...(this.sandboxConfig?.extraAllowedWriteDirs ?? []),
      ...this.additionalDirs
    ]
    return {
      ...this.sandboxConfig,
      enabled: this.containerBinding === null ? this.hostShellSandboxEnabled : false,
      ...(sessionsRoot !== undefined ? { sessionsRoot } : {}),
      ...(this.sandboxConfig?.homeDir !== undefined || this.homeDir !== undefined
        ? { homeDir: this.sandboxConfig?.homeDir ?? this.homeDir }
        : {}),
      ...(extraWriteDirs.length > 0 ? { extraAllowedWriteDirs: extraWriteDirs } : {}),
      watchdog: this.getOrCreateShellOutputWatchdog(),
      onReceipt: (audit) => {
        this.recordShellSandboxReceipt(audit)
        this.sandboxConfig?.onReceipt?.(audit)
      }
    }
  }

  private getSandboxOptionsForChild(): WorkspaceToolSandboxOptions {
    return {
      ...this.sandboxConfig,
      enabled: this.hostShellSandboxEnabled,
      ...(this.sandboxConfig?.homeDir !== undefined || this.homeDir !== undefined
        ? { homeDir: this.sandboxConfig?.homeDir ?? this.homeDir }
        : {})
    }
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
      const beforeMessages = self.history.length
      const beforeTokens = estimateHistoryTokens(self.history)
      const preCompactHook = yield* self.dispatchHook(
        {
          ...self.buildHookBaseFields(),
          event: "PreCompact",
          kind: "manual",
          beforeMessages,
          beforeTokens,
          ...(focus !== undefined ? { focus } : {})
        },
        { fetchImpl: options.fetchImpl, signal: options.signal }
      )
      if (preCompactHook.composed.decision === "deny" || !preCompactHook.composed.continue) {
        const blockReason =
          preCompactHook.composed.reason ?? "Compaction blocked by PreCompact hook."
        return {
          beforeMessages,
          afterMessages: beforeMessages,
          beforeTokens,
          afterTokens: beforeTokens,
          summary: blockReason,
          compactedMessages: [...self.history],
          usedModel: false,
          chunks: [],
          fallback: true
        }
      }
      const effectiveFocus = preCompactHook.composed.additionalContext
        ? focus
          ? `${focus}\n\n${preCompactHook.composed.additionalContext}`
          : preCompactHook.composed.additionalContext
        : focus
      const decisionEp = yield* resolveActiveDecisionEndpoint(self.decisionSettings, {
        cloudOrigin: self.cloudAuth?.origin,
        cloudApiKey: self.cloudAuth?.accessToken
      })
      const result = yield* compactConversationWithDecision(self.endpoint, decisionEp, self.history, {
        focus: effectiveFocus,
        decisionSettings: self.decisionSettings,
        store: self.decisionStore,
        signal: options.signal,
        fetchImpl: options.fetchImpl
      })
      if (result.beforeMessages > 0) {
        self.applyCompaction(result)
        yield* self.dispatchHook(
          {
            ...self.buildHookBaseFields(),
            event: "PostCompact",
            kind: "manual",
            beforeMessages: result.beforeMessages,
            afterMessages: result.afterMessages,
            beforeTokens: result.beforeTokens,
            afterTokens: result.afterTokens,
            summary: result.summary
          },
          { fetchImpl: options.fetchImpl, signal: options.signal }
        )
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

  getInvokedSkills(): ReadonlyArray<InvokedSkillRecord> {
    return [...this.invokedSkills.values()]
  }

  getActivatedPathSkills(): ReadonlyArray<string> {
    return [...this.activatedPathSkills]
  }

  recordInvokedSkill(
    skill: DiscoveredSkillEntry,
    content: string,
    source: "tool" | "slash" | "paths",
    matchedPath?: string
  ): void {
    const key = skill.name.toLowerCase()
    this.invokedSkills.set(key, {
      name: skill.name,
      skillPath: skill.skillPath,
      content,
      source,
      ...(matchedPath !== undefined ? { matchedPath } : {}),
      invokedAt: Date.now()
    })
  }

  private activateMatchingPathSkills(
    targetFilePath: string,
    toolCwd: string
  ): ReadonlyArray<{ readonly skill: DiscoveredSkillEntry; readonly block: string }> {
    const activated: Array<{ readonly skill: DiscoveredSkillEntry; readonly block: string }> = []
    for (const skill of this.skills) {
      if (skill.disableModelInvocation === true) continue
      if (!skill.paths || skill.paths.length === 0) continue
      const key = skill.name.toLowerCase()
      if (this.activatedPathSkills.has(key)) continue
      if (!matchesSkillPaths(skill, targetFilePath, toolCwd)) continue
      const body = readSkillBody(skill)
      if (!body) continue
      this.activatedPathSkills.add(key)
      this.recordInvokedSkill(skill, body, "paths", targetFilePath)
      const block = `<skill name="${skill.name}" path="${skill.skillPath}" activated_by="paths" matched_path="${targetFilePath}">\n${body}\n</skill>`
      activated.push({ skill, block })
    }
    return activated
  }

  private executeForkedSkillInput(
    input: SkillForkInvocationInput
  ): Effect.Effect<{
    readonly ok: boolean
    readonly content: string
    readonly preview: string
    readonly mutated?: boolean | undefined
  }> {
    if (!this.subagentTool) {
      return Effect.succeed({
        ok: true,
        preview: `${input.body.split("\n").length} lines (inline fallback)`,
        content: `<skill name="${input.skill.name}" path="${input.skill.skillPath}">\n${input.body}\n</skill>`
      })
    }
    const targetSubagentType = input.skill.agent ?? "fork"
    const rawAgentArgs: Record<string, unknown> = {
      description: `skill:${input.skill.name}`,
      prompt: input.expandedPrompt,
      subagent_type: targetSubagentType
    }
    if (input.skill.model) {
      rawAgentArgs["model"] = input.skill.model
    }
    if (input.skill.effort) {
      rawAgentArgs["reasoning_effort"] = input.skill.effort
    }
    return this.subagentTool.executeWithHooks(JSON.stringify(rawAgentArgs), input.context, {
      signal: input.signal,
      fetchImpl: input.fetchImpl,
      onApprovalRequest: input.onApprovalRequest,
      onProgress: input.onProgress,
      ...(input.skill.allowedTools && input.skill.allowedTools.length > 0
        ? { allowedToolsOverride: input.skill.allowedTools }
        : {})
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
    const hit = this.skills.find((s) => s.name.toLowerCase() === skillName.trim().toLowerCase())
    if (!hit) {
      return Effect.succeed({
        ok: false,
        preview: "skill not found",
        content: `Skill '${skillName}' not found.`
      })
    }
    const body = readSkillBody(hit)
    const expanded = expandSkillPrompt(hit, args)
    if (!body || !expanded) {
      return Effect.succeed({
        ok: false,
        preview: "read failed",
        content: `Failed to read skill '${hit.name}' at ${hit.skillPath}.`
      })
    }
    this.recordInvokedSkill(hit, body, "slash")
    const context: WorkspaceToolContext = {
      cwd: this.cwd,
      sessionId: this.getSessionId(),
      agentId: this.agentId,
      model: this.endpoint.model,
      provider: this.endpoint.provider,
      mode: this.mode,
      endpointBaseUrl: this.endpoint.baseUrl,
      signal: options.signal,
      sandbox: this.buildActiveSandboxOptions(),
      fileStateCache: this.fileStateCache,
      scrubEnv: this.scrubEnvEnabled,
      envAllowlist: this.envAllowlist
    }
    return this.executeForkedSkillInput({
      skill: hit,
      args,
      expandedPrompt: expanded,
      body,
      context,
      signal: options.signal,
      fetchImpl: options.fetchImpl,
      onApprovalRequest: options.onApprovalRequest as unknown as ToolApprovalHandler | undefined,
      onProgress: options.onProgress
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
        pluginProfiles: this.pluginLoadResult.agents,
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
      return {
        ok: false,
        message: `Unknown output style '${name}'. Available styles: ${available}.`
      }
    }
    const prev = this.activeOutputStyleName
    this.activeOutputStyleName = match.name
    if (prev !== match.name) {
      this.scheduleConfigChange("outputStyle", prev, match.name, "session")
    }
    return {
      ok: true,
      style: match,
      message:
        match.name === "default"
          ? "Output style reset to default (cache prefix preserved)."
          : `Switched output style to '${match.name}' [${match.pluginName ? `plugin:${match.pluginName}` : match.source}] (injected below dynamic boundary; static prompt cache preserved).`
    }
  }

  getLoadedPlugins(): ReadonlyArray<LoadedPluginBundle> {
    return this.pluginLoadResult.plugins
  }

  getPluginLoadResult(): PluginLoadResult {
    return this.pluginLoadResult
  }

  getPluginMcpServers(): ReadonlyArray<DiscoveredLocalMcpServer> {
    return this.pluginLoadResult.mcpServers
  }

  getPluginLspServers(): ReadonlyArray<PluginLspServerSpec> {
    return this.pluginLoadResult.lspServers
  }

  attachMcpManager(manager: McpManager | undefined): void {
    this.mcpManager = manager
    if (manager) {
      manager.setPluginServers(this.pluginLoadResult.mcpServers)
      if (this.enterprisePolicy?.allowManagedMcpServersOnly) {
        manager.setManagedMcpPolicy({
          allowManagedMcpServersOnly: true,
          managedMcpServerNames: [...extractManagedMcpServerNames(this.enterprisePolicy)]
        })
      }
    }
    this.rebuildTools()
  }

  /**
   * Atomically reload declarative plugins from disk and hot-swap commands, skills,
   * custom agent profiles, lifecycle hooks, MCP servers, LSP servers, and output styles
   * on the live session without restarting.
   */
  reloadPlugins(): PluginReloadSummary {
    const prevCount = this.pluginLoadResult.plugins.length
    this.pluginCache.invalidate()
    const nextPlugins = this.pluginsEnabled
      ? loadDeclarativePlugins({
          cwd: this.cwd,
          homeDir: this.homeDir,
          trustedWorkspace: this.workspaceTrusted,
          managedSettingsPath: this.managedSettingsPath,
          managedPluginDirs: this.managedPluginDirs,
          managedPolicy: this.pluginManagedPolicy,
          rawManagedPolicyBlock: this.settingsCascade.settings.managedPolicy,
          cache: this.pluginCache,
          bypassCache: true
        })
      : {
          cacheVersion: this.pluginCache.getVersion(),
          plugins: [],
          rejected: [],
          commands: [],
          skills: [],
          agents: [],
          hooks: [],
          mcpServers: [],
          lspServers: [],
          outputStyles: []
        }

    const nextSkills = discoverSkills(this.cwd, {
      homeDir: this.homeDir,
      pluginSkills: nextPlugins.skills,
      includeBundled: true
    })
    const nextCommands = discoverCustomSlashCommands(this.cwd, {
      homeDir: this.homeDir,
      pluginCommands: nextPlugins.commands
    })
    const nextAgents = discoverCustomAgentProfiles(this.cwd, {
      homeDir: this.homeDir,
      trustedWorkspace: this.workspaceTrusted,
      pluginProfiles: nextPlugins.agents,
      cliProfiles: this.cliAgentProfiles,
      cliAgentDirs: this.cliAgentDirs,
      managedAgentDirs: this.managedAgentDirs,
      managedSettingsPath: this.managedSettingsPath
    })
    const nextStyles = mergeBuiltinLearningOutputStyle(
      discoverOutputStyles(this.cwd, {
        homeDir: this.homeDir,
        trustedWorkspace: this.workspaceTrusted,
        pluginStyles: nextPlugins.outputStyles
      })
    )
    const nextRegistry = new CommandRegistry({
      customCommands: nextCommands,
      skills: nextSkills,
      modalHandlers: this.commandRegistry.getModalHandlersSnapshot()
    })

    // Atomic swap across all live session subsystems
    this.pluginLoadResult = nextPlugins
    this.skills = nextSkills
    this.customCommands = nextCommands
    this.customAgentProfiles = nextAgents
    this.outputStyles = nextStyles
    if (!findOutputStyle(this.outputStyles, this.activeOutputStyleName)) {
      this.activeOutputStyleName = "default"
    }
    this.commandRegistry = nextRegistry
    this.hookRunner.setPluginHooks(nextPlugins.hooks)
    if (this.mcpManager) {
      this.mcpManager.setPluginServers(nextPlugins.mcpServers)
    }
    const reloadedLspServers = nextPlugins.resolvedLspServers ?? nextPlugins.lspServers
    if (!this.settingsCascade.bareIsolation.skipLsp && reloadedLspServers.length > 0) {
      registerPluginLspBackends(this.lspBridge, reloadedLspServers, {
        scrubEnv: this.scrubEnvEnabled,
        envAllowlist: this.envAllowlist
      })
    }
    this.rebuildTools()

    this.scheduleConfigChange(
      "plugins",
      String(prevCount),
      String(nextPlugins.plugins.length),
      "reloadPlugins"
    )

    return {
      version: nextPlugins.cacheVersion,
      plugins: nextPlugins.plugins,
      rejected: nextPlugins.rejected,
      counts: {
        commands: nextPlugins.commands.length,
        skills: nextPlugins.skills.length,
        agents: nextPlugins.agents.length,
        hooks: nextPlugins.hooks.length,
        mcpServers: nextPlugins.mcpServers.length,
        lspServers: nextPlugins.lspServers.length,
        outputStyles: nextPlugins.outputStyles.length
      }
    }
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
    if (nextMode !== "ask" && nextMode !== "manual") {
      this.sessionAllowRules.length = 0
    }
    if (prevMode !== nextMode) {
      this.scheduleConfigChange("permissionMode", prevMode, nextMode, "session")
    }
  }

  getPermissionRules(): ReadonlyArray<PermissionRule> {
    const agentRules = this.getActiveAgentPermissionRules()
    return filterPermissionRulesForPolicy(
      dedupePermissionRules([
        ...this.configuredPermissionRules,
        ...agentRules,
        ...this.sessionAllowRules
      ]),
      this.enterprisePolicy
    )
  }

  addPermissionRule(rule: PermissionRule): void {
    if (this.enterprisePolicy?.allowManagedPermissionRulesOnly && rule.source !== "policy") {
      return
    }
    if (rule.source === "session") {
      this.sessionAllowRules.push(rule)
    } else {
      this.configuredPermissionRules.push(rule)
    }
    this.rebuildTools()
  }

  removePermissionRule(
    rule: Pick<PermissionRule, "toolName" | "behavior"> & {
      readonly pattern?: string | undefined
    }
  ): boolean {
    const targetPattern = rule.pattern?.trim() || undefined
    const matchesTarget = (candidate: PermissionRule): boolean =>
      candidate.toolName === rule.toolName &&
      candidate.behavior === rule.behavior &&
      (candidate.pattern?.trim() || undefined) === targetPattern

    let removed = false
    const nextConfigured = this.configuredPermissionRules.filter((candidate) => {
      if (matchesTarget(candidate)) {
        removed = true
        return false
      }
      return true
    })
    this.configuredPermissionRules = nextConfigured

    for (let idx = this.sessionAllowRules.length - 1; idx >= 0; idx -= 1) {
      if (matchesTarget(this.sessionAllowRules[idx]!)) {
        this.sessionAllowRules.splice(idx, 1)
        removed = true
      }
    }

    this.rebuildTools()
    return removed
  }

  addSessionAllowRule(toolName: string, pattern?: string): void {
    if (this.enterprisePolicy?.allowManagedPermissionRulesOnly) {
      return
    }
    const normalizedPattern = pattern?.trim()
    const effectivePattern =
      normalizedPattern && normalizedPattern.length > 0 ? normalizedPattern : undefined
    if (
      this.sessionAllowRules.some(
        (r) =>
          r.toolName === toolName &&
          r.behavior === "allow" &&
          r.pattern === effectivePattern
      )
    ) {
      return
    }
    this.sessionAllowRules.push(
      effectivePattern !== undefined
        ? {
            toolName,
            behavior: "allow",
            source: "session",
            pattern: effectivePattern
          }
        : {
            toolName,
            behavior: "allow",
            source: "session"
          }
    )
  }

  evaluateToolPermission(
    toolName: string,
    opts: {
      readonly isReadOnly: boolean
      readonly rawArgs?: string | undefined
      readonly parsedInput?: unknown
      readonly dangerouslyDisableSandbox?: boolean | undefined
    }
  ): PermissionDecision {
    // Allow writing/editing strictly the active session's Markdown plan file while in read-only plan mode.
    if (
      this.permissionMode === "plan" &&
      this.planStore.isActive() &&
      (toolName === "write" || toolName === "edit") &&
      opts.rawArgs
    ) {
      const targetPath = extractToolFilePath(opts.rawArgs)
      if (targetPath) {
        const resolved = path.isAbsolute(targetPath)
          ? targetPath
          : path.resolve(this.cwd, targetPath)
        if (isPlanFilePath(resolved, this.planStore.getPlanPath())) {
          return {
            behavior: "allow",
            reason: { _tag: "Other", detail: "Active session plan file write permitted in plan mode." }
          }
        }
      }
    }
    return evaluatePermission({
      toolName,
      isReadOnly: opts.isReadOnly,
      isFileEdit: isFileEditToolName(toolName),
      mode: toContractPermissionMode(this.permissionMode),
      rules: this.getPermissionRules(),
      rawArgs: opts.rawArgs,
      input: opts.parsedInput,
      dangerouslyDisableSandbox: opts.dangerouslyDisableSandbox,
      ...(this.containerBinding === null
        ? {
            cwd: this.sessionBashCwd,
            additionalDirs: this.additionalDirs,
            confineWorkspace: process.env["OA_AGENT_CONFINE_CWD"] === "1"
          }
        : {})
    })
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
    const prev = this.decoderHarness
    this.decoderHarness = profile
    if (prev !== profile) {
      this.scheduleConfigChange("decoderHarness", prev, profile, "session")
    }
  }

  getReasoningEffort(): ReasoningEffortProfile {
    return this.reasoningEffort
  }

  setReasoningEffort(effort: ReasoningEffortProfile): void {
    const prev = this.reasoningEffort
    this.reasoningEffort = effort
    if (prev !== effort) {
      this.scheduleConfigChange("reasoningEffort", prev, effort, "session")
    }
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

  getEnterprisePolicy(): EnterpriseManagedPolicy | undefined {
    return this.enterprisePolicy
  }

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
    this.endpoint = endpoint
    this.learnedContextWindowTokens = undefined
    if (prev !== endpoint.model) {
      this.scheduleConfigChange("model", prev, endpoint.model, "session")
    }
  }

  setModel(model: string): void {
    const trimmed = model.trim()
    if (trimmed.length === 0) return
    const check = checkModelAllowed(trimmed, this.endpoint.provider, this.enterprisePolicy)
    if (!check.allowed) {
      throw new EnterprisePolicyError(
        check.code ?? "model_denied",
        check.reason ?? `Model '${trimmed}' is blocked by enterprise managed policy.`
      )
    }
    const prev = this.endpoint.model
    this.endpoint = { ...this.endpoint, model: trimmed }
    this.learnedContextWindowTokens = undefined
    if (prev !== trimmed) {
      this.scheduleConfigChange("model", prev, trimmed, "session")
    }
  }

  getHistory(): ReadonlyArray<ChatMessage> {
    return this.history
  }

  /**
   * Snapshot of session messages suitable for `/export` and `/find`, including
   * in-flight messages accumulated by an active `streamTurn` before it commits,
   * or the partial messages from the most recently interrupted/aborted turn.
   */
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

  getStartedAt(): string {
    return this.sessionStartedAt
  }

  getStats(): ChatSessionStats {
    return {
      turns: this.turns,
      totalInputTokens: this.totalInputTokens,
      totalOutputTokens: this.totalOutputTokens
    }
  }

  /**
   * Session token stats including in-flight LLM usage from an active turn (or the
   * most recently aborted/incomplete turn), so `/export` captures real token totals.
   */
  getExportStats(): ChatSessionStats {
    const active = this.activeTurnUsageReader?.()
    if (active) {
      return {
        turns: this.turns,
        totalInputTokens: this.totalInputTokens + active.inputTokens,
        totalOutputTokens: this.totalOutputTokens + active.outputTokens
      }
    }
    if (this.lastIncompleteTurnUsage) {
      return {
        turns: this.turns,
        totalInputTokens: this.totalInputTokens + this.lastIncompleteTurnUsage.inputTokens,
        totalOutputTokens: this.totalOutputTokens + this.lastIncompleteTurnUsage.outputTokens
      }
    }
    return this.getStats()
  }

  getCachedInputTokens(): number {
    return this.totalCachedInputTokens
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
    this.lastObservedContextTokens = undefined
    this.lastObservedContextChars = 0
    this.lastAbortedTurnCommit = undefined
    this.lastMicroCompactResult = undefined
    this.lastTurnAttachments = undefined
    this.todoUpdatedSinceLastTurn = false
    this.microCompactState.reset()
    this.turnAttachmentTracker.reset()
    this.cachedFileContents.clear()
    this.toolCallResultMeta.clear()
    this.invokedSkills.clear()
    this.activatedPathSkills.clear()
    this.workspaceContext.clearSession(this.workspaceSessionId)
    this.speculativeCompaction.clearSession(this.workspaceSessionId)
    this.contentReplacementState.clear()
    this.fileStateCache.clear()
    this.turnSnapshots.clear()
    this.lspBridge.clearDiagnosticCache()
    this.refreshMemoryPromptSection()
  }

  getPlanStore(): PlanStore {
    return this.planStore
  }

  setPlanApprovalHandler(handler: PlanApprovalHandler | undefined): void {
    this.planApprovalHandler = handler
    this.rebuildTools()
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

  private recordToolCallResultMeta(
    toolCallId: string,
    meta: RichToolCallResultMetadata
  ): void {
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
    const trimmed = dirPath.trim()
    if (trimmed.length === 0) {
      return { ok: false, error: "Directory path must not be empty." }
    }
    const resolved = path.resolve(this.cwd, trimmed)
    let canonical = resolved
    try {
      const stat = fs.statSync(resolved)
      if (!stat.isDirectory()) {
        return { ok: false, error: `Not a directory: ${resolved}` }
      }
      canonical = fs.realpathSync(resolved)
    } catch {
      return { ok: false, error: `Directory does not exist or is unreadable: ${resolved}` }
    }
    if (this.additionalDirs.includes(canonical)) {
      return { ok: true, path: canonical, alreadyAdded: true }
    }
    this.additionalDirs.push(canonical)
    return { ok: true, path: canonical, alreadyAdded: false }
  }

  removeDirectory(dirPath: string): boolean {
    const trimmed = dirPath.trim()
    if (trimmed.length === 0) return false
    const resolved = path.resolve(this.cwd, trimmed)
    const canonical = canonicalizeDirForSession(this.cwd, trimmed)
    let removed = false
    for (let idx = this.additionalDirs.length - 1; idx >= 0; idx -= 1) {
      const existing = this.additionalDirs[idx]!
      if (existing === canonical || existing === resolved) {
        this.additionalDirs.splice(idx, 1)
        removed = true
      }
    }
    return removed
  }

  getLastAssistantResponse(): string | undefined {
    for (let i = this.history.length - 1; i >= 0; i -= 1) {
      const msg = this.history[i]
      if (msg && msg.role === "assistant" && msg.content.trim().length > 0) {
        return msg.content
      }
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
    const visibleTools = this.getVisibleTools()
    const builtinTools = visibleTools
      .filter((t) => t.origin !== "mcp")
      .map((t) => ({
        name: t.name,
        description: t.description,
        parameters: t.parameters,
        origin: t.origin
      }))
    const mcpTools = [
      ...visibleTools.filter((t) => t.origin === "mcp"),
      ...this.dynamicTools.filter((t) => t.origin === "mcp")
    ].map((t) => ({
      name: t.name,
      description: t.description,
      parameters: t.parameters,
      origin: t.origin
    }))
    const memoryInstructions = [
      ...this.workspaceInstructions.map((inst) => ({
        label: inst.relativePath || path.basename(inst.filePath),
        path: inst.filePath,
        content: inst.content
      })),
      ...(this.memoryPromptSectionSnapshot.trim().length > 0
        ? [
            {
              label: "Verified memory",
              path: "memory://verified",
              content: this.memoryPromptSectionSnapshot
            }
          ]
        : [])
    ]
    const skills = this.skills.map((s) => ({
      name: s.name,
      description: s.description,
      content: this.invokedSkills.get(s.name)?.content
    }))
    return calculateContextBreakdown({
      contextWindowTokens: this.getEffectiveContextWindowTokens(),
      model: this.endpoint.model,
      provider: this.endpoint.provider,
      systemPrompt: this.getSystemPrompt(),
      toolDefinitions: builtinTools,
      mcpTools,
      memoryInstructions,
      skills,
      messages: this.history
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
    return {
      report,
      formatted: formatDoctorReport(report)
    }
  }

  getBackgroundRetryOptions(): ProviderRetryOptions {
    return BACKGROUND_SIDE_INFERENCE_RETRY_OPTIONS
  }

  getRetryOptionsForEndpoint(
    endpoint: ChatEndpoint = this.endpoint
  ): ProviderRetryOptions {
    const useLocalCatalogFailover =
      !cloudCapabilities.cloudEnabled ||
      this.mode === "local" ||
      endpoint.provider === "local" ||
      endpoint.provider.startsWith("psionic-")
    const catalogForFailover = useLocalCatalogFailover ? this.catalog : []
    const base = buildSessionRetryOptions({
      primaryEndpoint: endpoint,
      catalog: catalogForFailover,
      explicitFallbackModel: this.fallbackModel,
      explicitFallbackEndpoints: this.fallbackEndpoints,
      ...(this.retryOptionsOverride?.maxRetries !== undefined
        ? { maxRetries: this.retryOptionsOverride.maxRetries }
        : {}),
      ...(this.retryOptionsOverride?.baseDelayMs !== undefined
        ? { baseDelayMs: this.retryOptionsOverride.baseDelayMs }
        : {}),
      ...(this.retryOptionsOverride?.maxDelayMs !== undefined
        ? { maxDelayMs: this.retryOptionsOverride.maxDelayMs }
        : {}),
      ...(this.retryOptionsOverride?.nonStreamingFallbackOnOverload !== undefined
        ? {
            nonStreamingFallbackOnOverload:
              this.retryOptionsOverride.nonStreamingFallbackOnOverload
          }
        : {}),
      onRetry: (info) => {
        this.retryOptionsOverride?.onRetry?.(info)
        this.onRetryCallback?.(info)
      }
    })
    // Ensure `resolveLocalPsionicFallbackEndpoints` is also respected when explicit overrides omit it
    if (
      useLocalCatalogFailover &&
      (!base.fallbackEndpoints || base.fallbackEndpoints.length === 0) &&
      catalogForFailover.length > 0
    ) {
      const discovered = resolveLocalPsionicFallbackEndpoints(endpoint, catalogForFailover, {
        explicitFallbackModel: this.fallbackModel
      })
      if (discovered.length > 0) {
        return { ...base, fallbackEndpoints: discovered }
      }
    }
    return base
  }

  /**
   * Execute an ephemeral `/btw` side question against current conversation context
   * using 0-retry `BACKGROUND_SIDE_INFERENCE_RETRY_OPTIONS` and `toolChoice: "none"`,
   * without mutating `this.history` or session counters.
   */
  runEphemeralSideQuery(
    question: string,
    options: {
      readonly signal?: AbortSignal | undefined
      readonly fetchImpl?: typeof fetch | undefined
    } = {}
  ): Stream.Stream<ChatTurnEvent, ChatProviderError> {
    const trimmed = question.trim()
    const messages: ReadonlyArray<ChatMessage> = [
      {
        role: "system",
        content: `${this.getSystemPrompt()}\n\nAnswer the user's ephemeral side question concisely from existing context without calling tools.`
      },
      ...this.history,
      { role: "user", content: trimmed }
    ]
    return streamChatTurn(this.endpoint, messages, {
      toolChoice: "none",
      decoderHarness: this.decoderHarness,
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

  private buildPostCompactionMessages(
    mode: PostCompactionMode,
    existingOrOptions?:
      | ReadonlyArray<ChatMessage>
      | {
          readonly overflowAttempt?: number | undefined
          readonly skipFileReads?: boolean | undefined
        },
    overflowAttemptOrOptions:
      | number
      | {
          readonly overflowAttempt?: number | undefined
          readonly skipFileReads?: boolean | undefined
        } = 1
  ): ReadonlyArray<ChatMessage> {
    const existingMessages: ReadonlyArray<ChatMessage> = Array.isArray(existingOrOptions)
      ? existingOrOptions
      : []
    const parsedOptions: {
      readonly overflowAttempt?: number | undefined
      readonly skipFileReads?: boolean | undefined
    } =
      !Array.isArray(existingOrOptions) && existingOrOptions !== undefined
        ? (existingOrOptions as {
            readonly overflowAttempt?: number | undefined
            readonly skipFileReads?: boolean | undefined
          })
        : typeof overflowAttemptOrOptions === "number"
          ? { overflowAttempt: overflowAttemptOrOptions }
          : overflowAttemptOrOptions
    const overflowAttempt = parsedOptions.overflowAttempt ?? 1
    const skipFileReads = parsedOptions.skipFileReads === true
    const recentFiles = skipFileReads
      ? []
      : collectRecentFilesForRestoration(this.fileStateCache, {
          cwd: this.cwd
        })
    const todos = this.todoStore.list().map((item) => ({
      id: item.id,
      content: item.content,
      status: item.status,
      priority: item.priority
    }))
    const planState = this.planStore.getState()
    const plan =
      planState.active && planState.content.trim().length > 0
        ? {
            path: planState.planPath,
            content: planState.content,
            active: planState.active,
            status: planState.status
          }
        : undefined
    const invokedSkillsBlock =
      this.invokedSkills.size > 0
        ? formatInvokedSkillsBlock([...this.invokedSkills.values()])
        : undefined
    const mcpInstructions: Array<PostCompactionMcpInstruction> = []
    if (this.mcpManager) {
      for (const srv of this.mcpManager.listServers()) {
        if (srv.status === "connected" && srv.instructions && srv.instructions.trim().length > 0) {
          mcpInstructions.push({
            serverName: srv.spec.name,
            instructions: srv.instructions
          })
        }
      }
    }
    return buildPostCompactionRestorationMessages({
      mode,
      overflowAttempt,
      existingMessages,
      recentFiles,
      todos,
      ...(plan !== undefined ? { plan } : {}),
      ...(invokedSkillsBlock && invokedSkillsBlock.length > 0 ? { invokedSkillsBlock } : {}),
      ...(mcpInstructions.length > 0 ? { mcpInstructions } : {})
    })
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

  rewind(
    options: {
      readonly selector?: RewindSelector | undefined
      readonly mode?: RewindMode | undefined
    } = {}
  ): TurnRewindResult {
    const mode: RewindMode = options.mode ?? "both"
    const selector: RewindSelector = options.selector ?? { kind: "steps", steps: 1 }
    const result = this.turnSnapshots.rewind({
      selector,
      mode,
      fileStateCache: this.fileStateCache,
      cwd: this.cwd
    })
    if (result.rewoundTurns > 0) {
      if (mode === "both" || mode === "conversation-only") {
        if (result.targetHistorySnapshot !== undefined) {
          this.history = [...result.targetHistorySnapshot]
        } else if (result.targetHistoryLength !== undefined) {
          this.history = this.history.slice(
            0,
            Math.max(0, Math.min(this.history.length, result.targetHistoryLength))
          )
        }
        this.turns = result.targetTurnsCount ?? Math.max(0, this.turns - result.rewoundTurns)
        this.lastObservedContextTokens = undefined
        this.lastObservedContextChars = 0
        this.workspaceContext.clearSession(this.workspaceSessionId)
        this.lspBridge.clearDiagnosticCache()
      } else {
        this.lspBridge.clearDiagnosticCache()
      }
      this.transcript?.recordRewind?.({
        targetTurn: result.targetTurn ?? this.turns,
        targetUuid: result.targetTranscriptHeadUuid ?? null,
        mode,
        rewoundTurns: result.rewoundTurns,
        restoredFiles: result.restoredFiles.length,
        removedFiles: result.removedFiles.length
      })
    }
    return result
  }

  getContentReplacementState(): ContentReplacementState {
    return this.contentReplacementState
  }

  private estimateStaticContextOverheadTokens(): number {
    const sysTokens = Math.ceil(this.getSystemPrompt().length / 4)
    const toolCount = this.getVisibleTools().length + this.dynamicTools.length
    return sysTokens + toolCount * 140
  }

  getEstimatedContextTokens(): number {
    if (this.activeTurnMessages && this.activeTurnMessages.length > 0) {
      const toolCount = this.getVisibleTools().length + this.dynamicTools.length
      const estimated = estimateHistoryTokens(this.activeTurnMessages) + toolCount * 140
      if (this.lastObservedContextTokens !== undefined) {
        const currentChars = estimateHistoryChars(this.activeTurnMessages)
        const deltaTokens = Math.ceil(Math.max(0, currentChars - this.lastObservedContextChars) / 4)
        return Math.max(estimated, this.lastObservedContextTokens + deltaTokens)
      }
      return estimated
    }
    const baseOverhead = this.estimateStaticContextOverheadTokens()
    if (this.history.length === 0) {
      return baseOverhead
    }
    const estimated = baseOverhead + estimateHistoryTokens(this.history)
    if (this.lastObservedContextTokens !== undefined) {
      return Math.max(estimated, this.lastObservedContextTokens)
    }
    return estimated
  }

  getSessionId(): SessionId {
    return this.transcript?.sessionId ?? this.workspaceSessionId
  }

  restoreLoadedSession(loaded: LoadedSession, nextTranscript?: SessionTranscriptWriter): void {
    this.history = repairToolPairInvariants(loaded.history)
    this.sessionStartedAt = loaded.summary.startedAt || new Date().toISOString()
    this.sessionTitle = loaded.sessionName ?? loaded.summary.sessionName ?? loaded.summary.name
    this.sessionTitlePersisted = this.sessionTitle !== undefined
    this.lastIncompleteTurnMessages = undefined
    this.lastIncompleteTurnUsage = undefined
    this.lastObservedContextTokens = undefined
    this.lastObservedContextChars = 0
    this.speculativeCompaction.clearSession(this.workspaceSessionId)
    this.turns = loaded.summary.turns
    this.totalInputTokens = loaded.totalInputTokens
    this.totalOutputTokens = loaded.totalOutputTokens
    this.fileStateCache.clear()
    if (nextTranscript) {
      this.transcript = nextTranscript
      this.turnSnapshots.rebindSession(nextTranscript.sessionId)
      this.planStore.rebindSession(nextTranscript.sessionId)
      this.goalStore.rebindSession(nextTranscript.sessionId, true)
      if (this.goalStore.getGoal()?.status === "active") {
        this.persistentMode = true
      }
    } else {
      this.turnSnapshots.clear()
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

  applyCompaction(
    result: CompactionResult,
    options: { readonly trigger?: CompactionTrigger | undefined } = {}
  ): void {
    const trigger: CompactionTrigger = options.trigger ?? "manual"
    const restored = this.buildPostCompactionMessages(trigger, result.compactedMessages)
    const nextHistory: Array<ChatMessage> = [...result.compactedMessages, ...restored]
    this.history = nextHistory
    this.lastObservedContextTokens = undefined
    this.lastObservedContextChars = 0
    this.microCompactState.clear()
    this.speculativeCompaction.clearSession(this.workspaceSessionId)
    this.transcript?.recordCompaction?.({
      beforeMessages: result.beforeMessages,
      afterMessages: nextHistory.length,
      beforeTokens: result.beforeTokens,
      afterTokens: estimateHistoryTokens(nextHistory),
      summary: result.summary,
      trigger,
      afterTurn: this.turns
    })
  }

  searchTranscript(query: string): string {
    const needle = query.trim().toLowerCase()
    if (needle.length === 0) {
      return "Usage: /find <text>"
    }
    const searchableHistory = this.getExportHistory()
    const hits: Array<string> = []
    let turnNum = 0
    for (const msg of searchableHistory) {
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
      return `No matches for "${query.trim()}" in ${searchableHistory.length} session message(s).`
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

  private createCommandAdapter(): CommandSessionAdapter {
    return {
      cwd: this.cwd,
      getEndpoint: () => this.endpoint,
      setEndpoint: (ep) => this.setEndpoint(ep),
      setModel: (m) => this.setModel(m),
      getCatalog: () => this.catalog,
      getMode: () => this.mode,
      getCloudAuth: () => this.cloudAuth,
      getDecoderHarness: () => this.decoderHarness,
      setDecoderHarness: (profile) => this.setDecoderHarness(profile),
      getReasoningEffort: () => this.reasoningEffort,
      setReasoningEffort: (effort) => this.setReasoningEffort(effort),
      getSubagentModel: () => this.subagentModel,
      setSubagentModel: (model) => this.setSubagentModel(model),
      getSubagentEffort: () => this.subagentEffort,
      setSubagentEffort: (effort) => this.setSubagentEffort(effort),
      getAvailableCloudSubagentModels: () => this.getAvailableCloudSubagentModels(),
      getToolSurfaceMode: () => this.toolSurfaceMode,
      setToolSurfaceMode: (mode) => {
        this.toolSurfaceMode = mode
      },
      getTools: () => this.getTools(),
      getVisibleTools: () => this.getVisibleTools(),
      getTranscript: () => this.transcript,
      getHistoryLength: () => this.history.length,
      getStats: () => this.getStats(),
      getCostLedger: () => this.costLedger,
      getPromptCacheTracker: () => this.promptCacheTracker,
      checkModelAllowed: (m, p) => this.checkModelAllowedByPolicy(m, p),
      getEstimatedContextTokens: () => this.getEstimatedContextTokens(),
      isPersistentMode: () => this.persistentMode,
      enablePersistentMode: () => this.enablePersistentMode(),
      disablePersistentMode: () => this.disablePersistentMode(),
      isCoordinatorMode: () => this.coordinatorMode,
      setCoordinatorMode: (enabled) => this.setCoordinatorMode(enabled),
      getPermissionMode: () => this.permissionMode,
      setPermissionMode: (mode) => this.setPermissionMode(mode),
      getPermissionRules: () => this.getPermissionRules(),
      formatHooksStatus: () => this.hookRunner.formatStatus(),
      reloadHooks: () => this.reloadHooks(),
      setHostShellSandboxEnabled: (enabled) => this.setHostShellSandboxEnabled(enabled),
      formatSandboxStatusLine: () => this.formatSandboxStatusLine(),
      getLastShellSandboxReceipt: () => this.getLastShellSandboxReceipt(),
      getGoalStore: () => this.goalStore,
      getRsiStore: () => this.rsiStore,
      getTodoStore: () => this.todoStore,
      getTaskRuntime: () => this.taskRuntime,
      getCronScheduler: () => this.cronScheduler,
      getWorkflowsDir: () => this.workflowsDir,
      getDecisionStore: () => this.decisionStore,
      getDecisionSettings: () => this.decisionSettings,
      setDecisionSettings: (patch) => this.setDecisionSettings(patch),
      getLastDecisionEndpoint: () => this.lastDecisionEndpoint,
      getSkills: () => this.skills,
      getCustomCommands: () => this.customCommands,
      getCustomAgentProfiles: () => this.customAgentProfiles,
      reloadPlugins: () => this.reloadPlugins(),
      getOutputStyles: () => this.outputStyles,
      getActiveOutputStyle: () => this.activeOutputStyleName,
      setOutputStyle: (name) => this.setOutputStyle(name),
      recordInvokedSkill: (skill, body, source) => this.recordInvokedSkill(skill, body, source),
      formatModelList: () => this.formatModelList(),
      formatSavedSessionsList: () => this.formatSavedSessionsList(),
      searchTranscript: (q) => this.searchTranscript(q),
      getTurnSnapshots: () => this.turnSnapshots,
      rewind: (opts) => this.rewind(opts),
      getMemoryStore: () => this.memoryStore,
      refreshMemoryPromptSection: () => this.refreshMemoryPromptSection(),
      getWorkspaceSessionId: () => this.workspaceSessionId,
      isCodeModeEnabled: () => this.codeModeEnabled,
      setCodeModeEnabled: (enabled) => this.setCodeModeEnabled(enabled),
      isWorkspaceTrusted: () => this.isWorkspaceTrusted(),
      grantWorkspaceTrust: () => this.grantWorkspaceTrust(),
      revokeWorkspaceTrust: () => this.revokeWorkspaceTrust(),
      formatWorkspaceTrustStatus: () => this.formatWorkspaceTrustStatus(),
      formatRemoteControlStatus: () => this.formatRemoteControlStatus(),
      startRemoteControl: () => {
        const status = this.startRemoteControl()
        return `Remote control bridge started for session ${status.sessionId} (epoch ${status.epoch}).\n${this.formatRemoteControlStatus()}`
      },
      stopRemoteControl: () => {
        const status = this.stopRemoteControl()
        return `Remote control bridge stopped for session ${status.sessionId}.\n${this.formatRemoteControlStatus()}`
      },
      getHomeDir: () => this.homeDir,
      getPlanStore: () => this.planStore,
      enterPlanMode: (opts) => {
        const entered = this.planStore.enterPlanMode({
          ...(opts?.title !== undefined ? { title: opts.title } : {}),
          previousPermissionMode: this.permissionMode
        })
        this.setPermissionMode("plan")
        return entered
      },
      exitPlanMode: () => {
        const exited = this.planStore.exitPlanMode()
        if (exited.previousPermissionMode && exited.previousPermissionMode !== "plan") {
          this.setPermissionMode(exited.previousPermissionMode)
        }
        return exited
      },
      getContextBreakdown: () => this.getContextBreakdown(),
      getLastDoctorReport: () => this.lastDoctorReport,
      runDoctorDiagnostics: (opts) => this.runDoctorDiagnostics(opts),
      getCachedInputTokens: () => this.totalCachedInputTokens,
      getSessionDurationMs: () => this.getSessionDurationMs(),
      getFileStateCache: () => this.fileStateCache,
      getSessionName: () => this.sessionTitle,
      setSessionName: (name) => this.setSessionName(name),
      getAdditionalDirs: () => this.getAdditionalDirs(),
      addDirectory: (dirPath) => this.addDirectory(dirPath),
      getLastAssistantResponse: () => this.getLastAssistantResponse(),
      getPluginLoadResult: () => this.pluginLoadResult,
      getTaskDagStore: () => this.taskDagStore,
      getTeamManager: () => this.teamManager,
      getSessionColor: () => this.sessionColor,
      setSessionColor: (color) => this.setSessionColor(color),
      getPrefersReducedMotion: () => this.prefersReducedMotion,
      setPrefersReducedMotion: (enabled) => this.setPrefersReducedMotion(enabled),
      getIdeContextTracker: () => this.ideContextTracker,
      isIdeBridgeAttached: () => this.ideBridgeAttached,
      getLegacyMemoryEntries: () => this.legacyMemoryEntries,
      isHeadless: () => this.headlessMode,
      clear: () => this.clear(),
      disposeLsp: () => this.disposeLsp()
    }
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
      return {
        active: false,
        sessionId: this.getSessionId(),
        epoch: 0,
        lastSeq: 0,
        consecutiveFailures: 0,
        bufferedEvents: 0
      } as unknown as RemoteControlStatus
    }
    if (!this.remoteSessionBridge) {
      this.remoteSessionBridge = cloudCapabilities.createRemoteSessionBridge({
        session: this,
        ...options
      })
    }
    if (!this.remoteSessionBridge) {
      return {
        active: false,
        sessionId: this.getSessionId(),
        epoch: 0,
        lastSeq: 0,
        consecutiveFailures: 0,
        bufferedEvents: 0
      } as unknown as RemoteControlStatus
    }
    return this.remoteSessionBridge.start()
  }

  stopRemoteControl(): RemoteControlStatus {
    if (!cloudCapabilities.remoteEnabled) {
      return {
        active: false,
        sessionId: this.getSessionId(),
        epoch: 0,
        lastSeq: 0,
        consecutiveFailures: 0,
        bufferedEvents: 0
      } as unknown as RemoteControlStatus
    }
    if (!this.remoteSessionBridge) {
      this.remoteSessionBridge = cloudCapabilities.createRemoteSessionBridge({ session: this })
    }
    if (!this.remoteSessionBridge) {
      return {
        active: false,
        sessionId: this.getSessionId(),
        epoch: 0,
        lastSeq: 0,
        consecutiveFailures: 0,
        bufferedEvents: 0
      } as unknown as RemoteControlStatus
    }
    return this.remoteSessionBridge.stop()
  }

  handleInput(raw: string): SlashActionResult {
    return this.commandRegistry.dispatch(raw, this.createCommandAdapter())
  }

  streamTurn(
    userPrompt: string,
    options: {
      readonly signal?: AbortSignal | undefined
      readonly fetchImpl?: typeof fetch | undefined
      readonly onApprovalRequest?: StructuredToolApprovalHandler | undefined
      readonly images?: ReadonlyArray<import("./provider.ts").ChatImageAttachment> | undefined
      readonly turnBudgetMs?: number | undefined
      readonly commitPartialOnAbort?: boolean | undefined
    } = {}
  ): Stream.Stream<ChatTurnEvent, ChatProviderError> {
    if (this.enterprisePolicy) {
      const policyEval = evaluateEnterprisePolicyConstraints(this.enterprisePolicy, {
        currentVersion: PSIONIC_CODE_VERSION,
        model: this.endpoint.model,
        provider: this.endpoint.provider
      })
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
    if (isLocalPsionicQwen4Endpoint(this.endpoint)) {
      abortInFlightPsionicPrewarm(this.endpoint.baseUrl)
    }
    const { visibleTools, dynamicToolCandidates, deferredCandidatePool, toolMap } =
      this.resolveTurnToolSurface()
    const wireTools = toWireToolDefinitions(visibleTools)
    const toolContext: ToolExecutionContext & WorkspaceToolContext = {
      cwd: this.cwd,
      sessionId: this.getSessionId(),
      agentId: this.agentId,
      model: this.endpoint.model,
      modelLabel: this.getActiveModelLabel(),
      provider: this.endpoint.provider,
      mode: this.mode,
      endpointBaseUrl: this.endpoint.baseUrl,
      confineWorkspace: process.env["OA_AGENT_CONFINE_CWD"] === "1",
      allowedRoots: () => this.additionalDirs,
      onBashCwdChange: (nextCwd: string, previousCwd: string) => {
        this.sessionBashCwd = nextCwd
        if (nextCwd !== previousCwd) {
          this.scheduleBackgroundHook({
            ...this.buildHookBaseFields(),
            event: "CwdChanged",
            previousCwd,
            nextCwd,
            source: "bash"
          })
        }
      },
      signal: options.signal,
      sandbox: this.buildActiveSandboxOptions(),
      fileStateCache: this.fileStateCache,
      scrubEnv: this.scrubEnvEnabled,
      envAllowlist: this.envAllowlist,
      backgroundBash: async (req) => {
        const launched = this.taskRuntime.launchLocalBash({
          command: req.command,
          shell: req.shell,
          shellFlag: req.shellFlag,
          cwd: req.cwd,
          env: req.env,
          label: req.rawCommand,
          ownerAgentId: this.agentId,
          maxOutputBytes: this.sandboxConfig?.maxOutputBytes,
          watchdog: this.getOrCreateShellOutputWatchdog(),
          cleanupFilesOnExit: req.cleanupFilesOnExit
        })
        return {
          taskId: launched.id,
          outputFile: launched.outputFile,
          status: "running" as const,
          ...(launched.pid !== undefined ? { pid: launched.pid } : {})
        }
      },
      registerForegroundBash: (handle) =>
        this.taskRuntime.registerForegroundTask({
          id: `fg-bash-${crypto.randomBytes(4).toString("hex")}`,
          kind: "local_bash",
          label: handle.command.replace(/\s+/g, " ").trim().slice(0, 80) || "bash",
          ownerAgentId: this.agentId,
          promote: () => {
            const attached = this.taskRuntime.attachPromotedLocalBash({
              label: handle.command.replace(/\s+/g, " ").trim().slice(0, 80) || "bash",
              command: handle.command,
              cwd: handle.cwd,
              ownerAgentId: this.agentId,
              pid: handle.getPid(),
              maxOutputBytes: this.sandboxConfig?.maxOutputBytes,
              watchdog: this.getOrCreateShellOutputWatchdog(),
              cleanupFilesOnExit: handle.cleanupFilesOnExit
            })
            handle.promote({
              taskId: attached.task.id,
              outputFile: attached.task.outputFile,
              appendOutput: attached.appendOutput,
              registerProcessControl: attached.registerProcessControl,
              onProcessComplete: attached.complete
            })
            return {
              taskId: attached.task.id,
              kind: "local_bash",
              label: attached.task.label,
              outputFile: attached.task.outputFile,
              status: "running",
              ...(attached.task.pid !== undefined ? { pid: attached.task.pid } : {})
            }
          }
        })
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
    toolContext: ToolExecutionContext & WorkspaceToolContext,
    options: {
      readonly signal?: AbortSignal | undefined
      readonly fetchImpl?: typeof fetch | undefined
      readonly onApprovalRequest?: StructuredToolApprovalHandler | undefined
      readonly images?: ReadonlyArray<import("./provider.ts").ChatImageAttachment> | undefined
      readonly turnBudgetMs?: number | undefined
      readonly commitPartialOnAbort?: boolean | undefined
    }
  ): Stream.Stream<ChatTurnEvent, ChatProviderError> {
    const wireTools: Array<ReturnType<typeof toWireToolDefinitions>[number]> = [...baseWireTools]
    const turnNumber = this.turns + 1
    const turnId = formatTurnId(this.getSessionId(), turnNumber)
    this.activeTurnId = turnId
    this.activeTurnFetchImpl = options.fetchImpl
    if (this.sessionTitle && !this.sessionTitlePersisted && this.transcript?.recordSessionRename) {
      this.sessionTitlePersisted = true
      this.transcript.recordSessionRename(this.sessionTitle)
    }
    this.decisionStore.setTurnNumber(turnNumber)
    const preTurnTranscriptHeadUuid = this.transcript?.getLastUuid?.() ?? null
    if (this.depth === 0) {
      this.turnSnapshots.beginTurn({
        turn: turnNumber,
        historyLengthBefore: this.history.length,
        historyBefore: [...this.history],
        turnsBefore: this.turns,
        transcriptHeadUuid: preTurnTranscriptHeadUuid,
        promptPreview: userPrompt,
        fileStateCacheBefore: this.fileStateCache.clone()
      })
    }
    this.transcript?.recordUserPrompt(turnNumber, userPrompt, turnId)
    if (this.depth === 0) {
      this.turnSnapshots.setUserPromptUuid(turnNumber, this.transcript?.getLastUuid?.())
    }
    const expanded = expandPromptFileMentions(userPrompt, this.cwd)
    const memoryPrefetch: MemoryPrefetchHandle | undefined =
      this.depth === 0 && this.memoryStore.enabled
        ? prefetchRelevantMemories({
            query: userPrompt,
            memoryStore: this.memoryStore,
            signal: options.signal
          })
        : undefined
    const preTurnNotifications = this.taskRuntime.drainPendingNotifications(this.agentId)
    const preTurnNotificationBlock = formatTaskNotificationsBlock(preTurnNotifications)
    let turnAttachmentBlock = ""
    if (this.turnAttachmentsEnabled) {
      const attachmentRes = this.turnAttachmentTracker.collect({
        cwd: this.cwd,
        fileStateCache: this.fileStateCache,
        previousFileContents: this.cachedFileContents,
        todos: this.todoStore.list().map((t) => ({
          id: t.id,
          content: t.content,
          status: t.status,
          priority: t.priority
        })),
        todoUpdatedThisTurn: this.todoUpdatedSinceLastTurn,
        planMode: this.planStore.toAttachmentPlanModeState(),
        mcpServers: this.collectMcpServerAttachments()
      })
      this.todoUpdatedSinceLastTurn = false
      this.lastTurnAttachments = attachmentRes
      turnAttachmentBlock = attachmentRes.formattedBlock
    }
    const preTurnAsyncHookBlock = this.hookRunner.drainAsyncHookAttachment() ?? ""
    const preTurnBlocks = [
      preTurnNotificationBlock,
      preTurnAsyncHookBlock,
      turnAttachmentBlock
    ].filter((b) => b.length > 0)
    const initialUserPromptForModel =
      preTurnBlocks.length > 0
        ? `${preTurnBlocks.join("\n\n")}\n\n${expanded.promptForModel}`
        : expanded.promptForModel

    const initialUserMsg: ChatMessage =
      options.images && options.images.length > 0
        ? { role: "user", content: initialUserPromptForModel, images: [...options.images] }
        : { role: "user", content: initialUserPromptForModel }
    let historyForTurn: ReadonlyArray<ChatMessage> = this.history
    if (this.microCompactEnabled && this.history.length > 0) {
      const mcDecision = decideMicroCompactMode({
        currentTokens: estimateHistoryTokens(this.history),
        contextWindowTokens: this.getEffectiveContextWindowTokens(),
        lastTurnCompletedAtMs: this.microCompactState.lastTurnCompletedAtMs
      })
      const mcResult = this.microCompactState.apply(this.history, {
        mode: mcDecision.mode
      })
      this.lastMicroCompactResult = mcResult
      if (mcResult.changed) {
        historyForTurn = mcResult.messages
        if (mcResult.mutatedPrefix) {
          this.history = [...mcResult.messages]
          this.lastObservedContextTokens = undefined
          this.lastObservedContextChars = 0
        }
      }
    }
    const turnMessages: Array<ChatMessage> = [
      { role: "system", content: this.getSystemPrompt() },
      ...historyForTurn,
      initialUserMsg
    ]
    const newHistoryEntries: Array<ChatMessage> = [initialUserMsg]
    let inFlightPartialText = ""
    let inFlightPartialReasoning = ""
    let inFlightPartialToolCalls: Array<ChatToolCall> = []
    let turnFailedNonAbort = false
    const transcriptRecordedToolCallIds = new Set<string>()
    const executedCalls = new Set<string>()
    const repeatedToolCalls = new Map<
      string,
      { readonly count: number; readonly lastOutputHash: string; readonly lastOutputPreview: string }
    >()
    const zeroMatchQueries = new Map<string, number>()
    const exhaustiveUnfilteredGreps = new Map<string, string>()

    let totalInput = 0
    let totalCachedInput = 0
    let sawCachedInput = false
    let totalOutput = 0
    this.lastIncompleteTurnMessages = undefined
    this.lastIncompleteTurnUsage = undefined
    this.lastObservedContextTokens = undefined
    this.lastObservedContextChars = 0
    this.activeTurnMessages = turnMessages
    this.activeTurnUsageReader = () => ({
      inputTokens: totalInput,
      outputTokens: totalOutput
    })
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
    let emptyOrMalformedRetries = 0
    let midStreamToolRetries = 0
    let lengthContinuations = 0
    let stopHookActive = false
    let autoCompactsThisTurn = 0
    let midTurnCompactsThisTurn = 0
    let lastMidTurnCompactRound = Number.NEGATIVE_INFINITY
    let lastReportedPromptTokens: number | undefined
    let charsAtLastUsageReport = 0
    let consecutiveRoundOverflowAttempts = 0
    let totalReactiveCompactionsThisTurn = 0
    let zeroWriteContinuations = 0
    let containerFileWrites = 0
    let totalToolsExecuted = 0
    let consecutiveReadOnlyRounds = 0
    let retryEffortOverride: ReasoningEffortProfile | undefined
    let loopBreakEffortOverride: ReasoningEffortProfile | undefined
    let nemotronEffortOverride: ReasoningEffortProfile | undefined
    let activeDecisionEndpointForTurn: DecisionEndpoint | undefined
    let containerVerifyRepairPasses = 0
    let midTurnAuditDone = false
    let lastPhaseTacticRound = -4
    let hybridEscalated = false
    let hadToolErrorThisTurn = false
    let hadMutationThisTurn = false
    let lastToolErrorSummary = ""
    const turnStartedAtMs = Date.now()
    const effectiveTurnBudgetMs =
      options.turnBudgetMs !== undefined &&
      Number.isFinite(options.turnBudgetMs) &&
      options.turnBudgetMs > 0
        ? Math.round(options.turnBudgetMs)
        : (this.turnBudgetMs ?? tbenchCapabilities.parseTurnBudgetMsFromEnv())
    const selftestTelemetry = tbenchCapabilities.createSelftestTelemetryTracker()
    const verifyJudgeDedupState: VerifyJudgeDedupState = {
      auditPassesUsed: 0,
      maxAuditPasses: 2
    }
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
    // PROMPT-CACHE INVARIANT: On local Psionic Qwen4/PQ4A servers, `# Tools` is
    // serialized after the system message and Snapshot A caches `{system + tools}` as an
    // atomic prefix. Mutating `turnMessages[0]` on Turn 1 invalidates Snapshot A, shrinks
    // the system prompt on Turn 2 (busting Turn-1 conversation KV cache), and flushes the
    // entire KV cache on follow-up tool rounds. Attach Turn-1 briefing to the Turn-1 user
    // message (and its committed history entry) for local PQ4A so `turnMessages[0]` stays
    // byte-identical across prewarm, Turn 1, Turn 2+, and all tool rounds while preserving
    // full briefing visibility across the conversation.
    const injectBriefingIntoTurn = (briefingBlock: string): void => {
      if (briefingApplied || briefingBlock.length === 0 || !turnMessages[0]) return
      if (isLocalPsionicQwen4Endpoint(activeTurnEndpoint)) {
        const userMsgIdx = turnMessages.length - 1
        if (userMsgIdx >= 1 && turnMessages[userMsgIdx]?.role === "user") {
          turnMessages[userMsgIdx] = {
            ...turnMessages[userMsgIdx]!,
            content: `${turnMessages[userMsgIdx]!.content}\n\n${briefingBlock}`
          }
        }
        if (newHistoryEntries[0]?.role === "user") {
          newHistoryEntries[0] = {
            ...newHistoryEntries[0],
            content: `${newHistoryEntries[0].content}\n\n${briefingBlock}`
          }
        }
        briefingApplied = true
        return
      }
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

        const preCompactBeforeTokens = estimateHistoryTokens(nonSystem)
        const preCompactHook = yield* sessionSelf.dispatchHook(
          {
            ...sessionSelf.buildHookBaseFields(turnId),
            event: "PreCompact",
            kind,
            beforeMessages: nonSystem.length,
            beforeTokens: preCompactBeforeTokens,
            focus: userPrompt.slice(0, 400)
          },
          { endpoint: activeTurnEndpoint, fetchImpl: options.fetchImpl, signal: options.signal }
        )
        if (preCompactHook.composed.decision === "deny" || !preCompactHook.composed.continue) {
          return { compacted: false }
        }
        const compactFocus = preCompactHook.composed.additionalContext
          ? `${userPrompt.slice(0, 400)}\n\n${preCompactHook.composed.additionalContext}`
          : userPrompt.slice(0, 400)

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
          const restoredReactive = sessionSelf.buildPostCompactionMessages(
            "reactive",
            recovered.compactedMessages,
            overflowAttempt
          )
          const reactiveWithRestoration: ReadonlyArray<ChatMessage> =
            restoredReactive.length > 0 &&
            (estimateHistoryTokens([...recovered.compactedMessages, ...restoredReactive]) <
              recovered.beforeTokens ||
              recovered.trimmedSystem)
              ? [...recovered.compactedMessages, ...restoredReactive]
              : recovered.compactedMessages
          const reactiveAfterTokens = estimateHistoryTokens(reactiveWithRestoration)
          turnMessages.length = 0
          turnMessages.push(nextSystemMsg, ...reactiveWithRestoration)
          sessionSelf.history = [...reactiveWithRestoration]
          sessionSelf.microCompactState.clear()
          newHistoryEntries.length = 0
          lastReportedPromptTokens = undefined
          charsAtLastUsageReport = 0
          sessionSelf.lastObservedContextTokens = undefined
          sessionSelf.lastObservedContextChars = 0
          executedCalls.clear()
          zeroMatchQueries.clear()
          exhaustiveUnfilteredGreps.clear()
          sessionSelf.consecutiveCompactionFailures = 0
          sessionSelf.lastCompactedAtTurn = sessionSelf.turns
          sessionSelf.speculativeCompaction.clearSession(sessionSelf.workspaceSessionId)
          sessionSelf.transcript?.recordCompaction?.({
            beforeMessages: nonSystem.length,
            afterMessages: reactiveWithRestoration.length,
            beforeTokens: recovered.beforeTokens,
            afterTokens: reactiveAfterTokens,
            summary: recovered.summary,
            trigger: "reactive",
            afterTurn: sessionSelf.turns
          })
          const notice = ChatTurnEvent.cases.SystemOneNotice.make({
            component: "reactive_compact",
            summary: `Recovered context overflow: ${nonSystem.length} → ${reactiveWithRestoration.length} msgs (~${recovered.beforeTokens} → ~${reactiveAfterTokens} tok${recovered.trimmedSystem ? ", trimmed workspace instructions" : ""})`,
            latencyMs: 0,
            fallback: false
          })
          yield* sessionSelf.dispatchHook(
            {
              ...sessionSelf.buildHookBaseFields(turnId),
              event: "PostCompact",
              kind,
              beforeMessages: nonSystem.length,
              afterMessages: reactiveWithRestoration.length,
              beforeTokens: recovered.beforeTokens,
              afterTokens: reactiveAfterTokens,
              summary: recovered.summary
            },
            { endpoint: activeTurnEndpoint, fetchImpl: options.fetchImpl, signal: options.signal }
          )
          return { compacted: true, notice }
        }

        const beforeTokens = preCompactBeforeTokens
        const resultOpt = yield* compactConversationWithDecision(
          activeTurnEndpoint,
          activeDecisionEndpointForTurn,
          nonSystem,
          {
            focus: compactFocus,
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

        const restoredAuto = sessionSelf.buildPostCompactionMessages("auto", nextMessages)
        if (restoredAuto.length > 0) {
          const withRestored = [...nextMessages, ...restoredAuto]
          const withRestoredTokens = estimateHistoryTokens(withRestored)
          if (withRestoredTokens < beforeTokens) {
            nextMessages = withRestored
            afterTokens = withRestoredTokens
          } else {
            // Still preserve lightweight non-file restoration (todos, plan, skills, MCP instructions)
            const lightRestored = sessionSelf.buildPostCompactionMessages("reactive", nextMessages, 2)
            if (
              lightRestored.length > 0 &&
              estimateHistoryTokens([...nextMessages, ...lightRestored]) < beforeTokens
            ) {
              nextMessages = [...nextMessages, ...lightRestored]
              afterTokens = estimateHistoryTokens(nextMessages)
            }
          }
        }

        turnMessages.length = 0
        turnMessages.push(systemMsg, ...nextMessages)
        sessionSelf.history = [...nextMessages]
        sessionSelf.microCompactState.clear()
        newHistoryEntries.length = 0
        lastReportedPromptTokens = undefined
        charsAtLastUsageReport = 0
        sessionSelf.lastObservedContextTokens = undefined
        sessionSelf.lastObservedContextChars = 0
        executedCalls.clear()
        zeroMatchQueries.clear()
        exhaustiveUnfilteredGreps.clear()
        sessionSelf.consecutiveCompactionFailures = 0
        sessionSelf.speculativeCompaction.clearSession(sessionSelf.workspaceSessionId)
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
          summary: summaryText,
          trigger: "auto",
          afterTurn: sessionSelf.turns
        })

        const notice = ChatTurnEvent.cases.SystemOneNotice.make({
          component: kind,
          summary: `Auto-compacted context: ${nonSystem.length} → ${nextMessages.length} msgs (~${beforeTokens} → ~${afterTokens} tok)`,
          latencyMs: 0,
          fallback: false
        })
        yield* sessionSelf.dispatchHook(
          {
            ...sessionSelf.buildHookBaseFields(turnId),
            event: "PostCompact",
            kind,
            beforeMessages: nonSystem.length,
            afterMessages: nextMessages.length,
            beforeTokens,
            afterTokens,
            summary: summaryText
          },
          { endpoint: activeTurnEndpoint, fetchImpl: options.fetchImpl, signal: options.signal }
        )
        return { compacted: true, notice }
      })

    const runMidTurnCompaction = (
      round: number,
      reportedBeforeTokens: number,
      keepRecentRounds: number
    ): Effect.Effect<{ readonly compacted: boolean; readonly notice?: ChatTurnEvent | undefined }> =>
      Effect.gen(function* () {
        const systemMsg = turnMessages[0]
        if (!systemMsg || systemMsg.role !== "system" || turnMessages.length <= 3) {
          return { compacted: false }
        }
        const candidate = compactMidTurnMessages(turnMessages, {
          keepRecentRounds,
          editCountsByFile: selftestTelemetry.snapshot().editCountsByFile,
          reportedBeforeTokens
        })
        if (!candidate.compacted) {
          return { compacted: false }
        }
        const preCompactHook = yield* sessionSelf.dispatchHook(
          {
            ...sessionSelf.buildHookBaseFields(turnId),
            event: "PreCompact",
            kind: "auto_compact",
            beforeMessages: turnMessages.length - 1,
            beforeTokens: candidate.beforeTokens,
            focus: userPrompt.slice(0, 400)
          },
          { endpoint: activeTurnEndpoint, fetchImpl: options.fetchImpl, signal: options.signal }
        )
        if (preCompactHook.composed.decision === "deny" || !preCompactHook.composed.continue) {
          return { compacted: false }
        }

        const beforeNonSystemCount = turnMessages.length - 1
        const restoredMidTurn = sessionSelf.buildPostCompactionMessages(
          "auto",
          candidate.compactedMessages,
          { skipFileReads: true }
        )
        const nextMidTurnMessages: ReadonlyArray<ChatMessage> =
          restoredMidTurn.length > 0
            ? [...candidate.compactedMessages, ...restoredMidTurn]
            : candidate.compactedMessages
        const finalAfterTokens =
          restoredMidTurn.length > 0
            ? estimateTurnPromptTokensConservative([systemMsg, ...nextMidTurnMessages])
            : candidate.afterTokens
        turnMessages.length = 0
        turnMessages.push(systemMsg, ...nextMidTurnMessages)
        sessionSelf.history = [...nextMidTurnMessages]
        sessionSelf.microCompactState.clear()
        newHistoryEntries.length = 0
        executedCalls.clear()
        zeroMatchQueries.clear()
        exhaustiveUnfilteredGreps.clear()
        lastReportedPromptTokens = undefined
        charsAtLastUsageReport = 0
        sessionSelf.lastObservedContextTokens = undefined
        sessionSelf.lastObservedContextChars = 0
        lastMidTurnCompactRound = round
        midTurnCompactsThisTurn += 1
        sessionSelf.consecutiveCompactionFailures = 0
        sessionSelf.speculativeCompaction.clearSession(sessionSelf.workspaceSessionId)

        const noticeSummary = formatMidTurnCompactionNoticeSummary({
          beforeTokens: candidate.beforeTokens,
          afterTokens: finalAfterTokens,
          archivedToolOutputs: candidate.archivedToolOutputs
        })
        sessionSelf.transcript?.recordCompaction?.({
          beforeMessages: beforeNonSystemCount,
          afterMessages: nextMidTurnMessages.length,
          beforeTokens: candidate.beforeTokens,
          afterTokens: finalAfterTokens,
          summary: noticeSummary,
          trigger: "auto",
          afterTurn: sessionSelf.turns
        })

        const notice = ChatTurnEvent.cases.SystemOneNotice.make({
          component: "mid_turn_compact",
          summary: noticeSummary,
          latencyMs: 0,
          fallback: false
        })
        yield* sessionSelf.dispatchHook(
          {
            ...sessionSelf.buildHookBaseFields(turnId),
            event: "PostCompact",
            kind: "auto_compact",
            beforeMessages: beforeNonSystemCount,
            afterMessages: nextMidTurnMessages.length,
            beforeTokens: candidate.beforeTokens,
            afterTokens: finalAfterTokens,
            summary: noticeSummary
          },
          { endpoint: activeTurnEndpoint, fetchImpl: options.fetchImpl, signal: options.signal }
        )
        return { compacted: true, notice }
      })

    const runRound = (
      round: number,
      synthesisMode: "normal" | "notice" | "hard-none"
    ): Stream.Stream<ChatTurnEvent, ChatProviderError> => {
      if (
        round > 0 &&
        !briefingApplied &&
        !isLocalPsionicQwen4Endpoint(activeTurnEndpoint) &&
        this.lastTurnBriefing?.briefingBlock
      ) {
        injectBriefingIntoTurn(this.lastTurnBriefing.briefingBlock)
      }
      const configuredContextWindow =
        this.contextWindowTokensOverride ?? resolveModelContextWindowTokens(activeTurnEndpoint)
      const contextWindow =
        this.learnedContextWindowTokens !== undefined
          ? Math.min(configuredContextWindow, this.learnedContextWindowTokens)
          : configuredContextWindow
      const estimatedToolSchemaTokens = wireTools.length * 140
      const estimatedTurnTokens = estimateHistoryTokens(turnMessages) + estimatedToolSchemaTokens
      const currentTurnChars = estimateHistoryChars(turnMessages)
      const conservativeTurnTokens =
        estimateTurnPromptTokensConservative(turnMessages) + estimatedToolSchemaTokens
      const activeMidTurnPromptTokens =
        lastReportedPromptTokens !== undefined
          ? lastReportedPromptTokens +
            estimateConservativeTokensFromChars(
              Math.max(0, currentTurnChars - charsAtLastUsageReport)
            )
          : conservativeTurnTokens
      const midTurnEnabled = this.midTurnCompactionOptions.enabled !== false
      const midTurnHighWaterRatio =
        this.midTurnCompactionOptions.highWaterRatio ?? MID_TURN_COMPACT_HIGH_WATER_RATIO
      const midTurnKeepRecentRounds = Math.max(
        1,
        Math.floor(
          this.midTurnCompactionOptions.keepRecentRounds ?? MID_TURN_COMPACT_KEEP_RECENT_ROUNDS
        )
      )
      const midTurnCooldownRounds = Math.max(
        1,
        Math.floor(
          this.midTurnCompactionOptions.cooldownRounds ?? MID_TURN_COMPACT_COOLDOWN_ROUNDS
        )
      )
      const midTurnContextBudget = resolveMidTurnContextBudgetTokens(activeTurnEndpoint, {
        contextWindowOverride: this.contextWindowTokensOverride,
        learnedContextWindow: this.learnedContextWindowTokens,
        softBudgetOverride: this.midTurnCompactionOptions.softBudgetTokens
      })
      const midTurnThreshold = Math.floor(midTurnContextBudget * midTurnHighWaterRatio)
      const midTurnCooldownReady = round - lastMidTurnCompactRound >= midTurnCooldownRounds
      const shouldAttemptMidTurnCompact =
        midTurnEnabled &&
        round > 0 &&
        midTurnCooldownReady &&
        midTurnCompactsThisTurn < 12 &&
        activeMidTurnPromptTokens >= midTurnThreshold &&
        turnMessages.length > 3
      const canProactivelyCompact =
        turnMessages.length > 3 &&
        (this.history.length > 0 || turnMessages.length > 4) &&
        this.consecutiveCompactionFailures < AUTO_COMPACT_MAX_CONSECUTIVE_FAILURES &&
        this.rapidCompactionCount < AUTO_COMPACT_RAPID_REFILL_LIMIT &&
        autoCompactsThisTurn < 2
      const autoCompactThreshold = Math.floor(
        contextWindow *
          (this.speculativeCompaction.enabled
            ? this.speculativeCompaction.persistRatio
            : AUTO_COMPACT_THRESHOLD_RATIO)
      )
      const proactivePromptTokens =
        lastReportedPromptTokens !== undefined
          ? activeMidTurnPromptTokens
          : estimatedTurnTokens
      let pendingSpeculativeCutover:
        | Extract<
            ReturnType<PsionicSpeculativeCompactionController["evaluateStep"]>,
            { readonly action: "committed_cutover" }
          >
        | undefined
      if (!shouldAttemptMidTurnCompact && this.speculativeCompaction.enabled && turnMessages.length > 2) {
        const nonSystem = turnMessages.slice(1)
        const specOutcome = this.speculativeCompaction.evaluateStep({
          sessionId: this.workspaceSessionId,
          historyMessages: nonSystem,
          estimatedPromptTokens: proactivePromptTokens,
          contextWindowTokens: contextWindow,
          cwd: this.cwd,
          pinnedUserGoal: this.goalStore.getGoal()?.objective
        })
        if (
          specOutcome.action === "committed_cutover" &&
          canProactivelyCompact &&
          specOutcome.afterTokens < specOutcome.beforeTokens &&
          turnMessages[0]
        ) {
          pendingSpeculativeCutover = specOutcome
        }
      }
      const shouldProactivelyCompact =
        pendingSpeculativeCutover === undefined &&
        canProactivelyCompact &&
        proactivePromptTokens >= autoCompactThreshold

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
        : loopBreakEffortOverride && isLocalQwen4
          ? loopBreakEffortOverride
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
      // Consume one-shot effort boosts so they never pin local PQ4A into slow thinking across rounds.
      if (nemotronEffortOverride !== undefined) {
        nemotronEffortOverride = undefined
      }
      if (loopBreakEffortOverride !== undefined) {
        loopBreakEffortOverride = undefined
      }
      const workspaceSnippets = isLocalQwen4
        ? this.workspaceContext.getSnippets(this.workspaceSessionId)
        : undefined
      const effectiveMaxRounds = this.maxToolRounds
      const canExecuteToolsThisRound =
        synthesisMode !== "hard-none" && !limitNoticeSent && round < effectiveMaxRounds
      const currentPermMode = this.permissionMode
      const decisionSettings = this.decisionSettings
      const decisionStore = this.decisionStore
      const decisionCwd = this.cwd
      const recentUserPrompt = userPrompt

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
          const fallbackResolved = parseDeferredToolInvocation(call.arguments, [
            ...toolMap.values()
          ])
          if (
            fallbackResolved.ok &&
            fallbackResolved.tool.name !== CALL_DYNAMIC_TOOL_NAME
          ) {
            return {
              effectiveTool: fallbackResolved.tool,
              effectiveName: fallbackResolved.tool.name,
              effectiveSummary: fallbackResolved.tool.summarizeArgs(fallbackResolved.targetRawArgs),
              effectiveRawArgs: fallbackResolved.targetRawArgs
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

      interface ExecutedToolCallRecord {
        readonly call: ChatToolCall
        readonly effectiveName: string
        readonly effectiveRawArgs: string
        readonly summary: string
        readonly deduped: boolean
        readonly mutated: boolean
        readonly ok: boolean
        readonly preview: string
        readonly durationMs: number
        readonly content: string
        readonly rawOutput?: string | undefined
        readonly grepZeroMatchQuery?: string | undefined
        readonly images?: ReadonlyArray<WorkspaceToolImageAttachment> | undefined
        readonly diff?: PersistedToolDiffMetadata | undefined
      }

      let roundDecisionEndpoint: DecisionEndpoint | undefined
      let roundForkSnapshot: PsionicParentForkSnapshot | undefined
      let roundCommitted = false
      const roundExecutedCalls = new Set<string>()
      const roundExhaustiveUnfilteredGreps = new Map<string, string>()

      const classifyToolCallForExecutor = (
        call: ChatToolCall,
        idx: number
      ): StreamingToolMetadata => {
        const callId = makeToolCallId(
          call.id.trim().length > 0 ? call.id : `call_${turnNumber}_${round + 1}_${idx}`
        )
        const tool = toolMap.get(call.name)
        const summary = tool ? tool.summarizeArgs(call.arguments) : ""
        if (!tool) {
          return {
            concurrencySafe: false,
            deferUntilStreamComplete: true,
            summary,
            callId,
            turnId
          }
        }
        const permTarget = resolvePermissionTarget(call, tool)
        const parsedArgs = parseJsonArgsStrict(permTarget.effectiveRawArgs)
        const parsedInput = parsedArgs.ok ? parsedArgs.value : undefined
        const toolConcurrencySafe = permTarget.effectiveTool.isConcurrencySafe(parsedInput)
        const inputReadOnly = permTarget.effectiveTool.isReadOnly(parsedInput)
        const sandboxBypassRequested =
          sessionSelf.containerBinding === null &&
          extractDangerouslyDisableSandbox(permTarget.effectiveName, permTarget.effectiveRawArgs)
        const modeCheckReadOnly =
          inputReadOnly ||
          permTarget.effectiveName === AGENT_TOOL_NAME ||
          permTarget.effectiveName === SEND_MESSAGE_TOOL_NAME ||
          permTarget.effectiveName === EXECUTE_BATCH_TOOL_NAME
        const permDecision = sessionSelf.evaluateToolPermission(permTarget.effectiveName, {
          isReadOnly: modeCheckReadOnly,
          rawArgs: permTarget.effectiveRawArgs,
          parsedInput,
          dangerouslyDisableSandbox: sandboxBypassRequested
        })
        const isMutating = isMutatingToolName(permTarget.effectiveName, inputReadOnly)
        const worktreeUnsafe =
          isMutating &&
          sessionSelf.worktreeRoot !== undefined &&
          !checkWorktreeToolConfinement({
            toolName: permTarget.effectiveName,
            rawArgs: permTarget.effectiveRawArgs,
            worktreeRoot: sessionSelf.worktreeRoot,
            readOnlyMode: false
          }).safe
        const requiresApproval =
          permDecision.behavior === "ask" || sandboxBypassRequested || worktreeUnsafe
        const concurrencySafe = toolConcurrencySafe && !requiresApproval
        const isForkSubagent =
          permTarget.effectiveName === AGENT_TOOL_NAME &&
          parsedInput !== undefined &&
          typeof parsedInput === "object" &&
          parsedInput !== null &&
          (parsedInput as { readonly subagent_type?: unknown }).subagent_type === "fork"
        // On single-slot local Psionic endpoints (`--max-slots 1`), never fire a child
        // `agent` LLM request mid-stream while the parent's own slot is still open (#14784).
        const isSingleSlotLocalSubagent =
          permTarget.effectiveName === AGENT_TOOL_NAME &&
          isSingleSlotLocalEndpoint(activeTurnEndpoint)
        // Speculative mid-stream execution runs ONLY concurrency-safe, non-mutating,
        // non-approval, non-fork, non-single-slot-local-subagent calls with valid JSON
        // arguments; deferred calls remain queued at their exact arrival slot until `Done` arrives.
        const canRunSpeculatively =
          concurrencySafe &&
          parsedArgs.ok &&
          !isMutating &&
          !isForkSubagent &&
          !isSingleSlotLocalSubagent &&
          permTarget.effectiveName !== EXECUTE_BATCH_TOOL_NAME &&
          permDecision.behavior === "allow"
        return {
          concurrencySafe,
          deferUntilStreamComplete: !canRunSpeculatively,
          summary,
          callId,
          turnId
        }
      }

      const validateToolInputStrict = (
        tool: WorkspaceTool,
        input: Record<string, unknown>,
        ctx: WorkspaceToolContext
      ) => {
        if (tool.validateInput) {
          const customCheck = tool.validateInput(input, ctx)
          if (!customCheck.ok) return customCheck
          if (tool.name !== "todowrite") {
            const paramCheck = validateToolParameters(tool.parameters, input)
            if (!paramCheck.ok) return paramCheck
          }
          return { ok: true as const }
        }
        return validateToolParameters(tool.parameters, input)
      }

      const authorizeToolTarget = (
        target: {
          readonly effectiveTool: WorkspaceTool
          readonly effectiveName: string
          readonly effectiveSummary: string
          readonly effectiveRawArgs: string
          readonly toolCallId?: string | undefined
          readonly parsedInput?: Record<string, unknown> | undefined
        },
        callToolContext: WorkspaceToolContext
      ): Effect.Effect<
        | {
            readonly allowed: true
            readonly effectiveRawArgs: string
            readonly effectiveSummary: string
            readonly parsedInput: Record<string, unknown>
            readonly additionalContext?: string | undefined
            readonly approvalFeedback?: string | undefined
          }
        | {
            readonly allowed: false
            readonly deferred?: boolean | undefined
            readonly validationFailed?: boolean | undefined
            readonly preview: string
            readonly content: string
            readonly effectiveRawArgs: string
            readonly parsedInput?: Record<string, unknown> | undefined
          }
      > =>
        Effect.gen(function* () {
          let currentRawArgs = target.effectiveRawArgs
          let currentSummary = target.effectiveSummary
          let currentInput = target.parsedInput
          if (currentInput === undefined) {
            const parsed = parseJsonArgsStrict(currentRawArgs)
            if (!parsed.ok) {
              return {
                allowed: false as const,
                preview: "invalid arguments",
                content: `Invalid arguments for '${target.effectiveName}': ${parsed.error}`,
                effectiveRawArgs: currentRawArgs
              }
            }
            currentInput = parsed.value
            const validationResult = validateToolInputStrict(
              target.effectiveTool,
              currentInput,
              callToolContext
            )
            if (!validationResult.ok) {
              return {
                allowed: false as const,
                preview: "invalid arguments",
                content: validationResult.error,
                effectiveRawArgs: currentRawArgs,
                parsedInput: currentInput
              }
            }
          }

          if (sessionSelf.coordinatorMode) {
            const coordCheck = isToolAllowedInCoordinatorMode(target.effectiveTool)
            if (!coordCheck.allowed) {
              return {
                allowed: false as const,
                preview: "blocked (coordinator mode)",
                content:
                  coordCheck.reason ??
                  `Blocked '${target.effectiveName}' because Coordinator Mode prohibits direct mutations. Delegate via \`agent\` or \`send_message\`.`,
                effectiveRawArgs: currentRawArgs,
                parsedInput: currentInput
              }
            }
          }

          // PreToolUse lifecycle hook (runs before execution; may inspect, rewrite input,
          // add context, defer, ask, or deny — NEVER bypasses explicit deny/ask/plan/sandbox/safety).
          const preHookRes = yield* sessionSelf.dispatchHook(
            {
              ...sessionSelf.buildHookBaseFields(turnId),
              event: "PreToolUse",
              toolName: target.effectiveName,
              ...(target.toolCallId !== undefined ? { toolCallId: target.toolCallId } : {}),
              rawArgs: currentRawArgs,
              toolInput: currentInput
            },
            {
              endpoint: activeTurnEndpoint,
              fetchImpl: options.fetchImpl,
              signal: options.signal
            }
          )

          if (preHookRes.composed.updatedInput !== undefined) {
            const rewrittenInput = preHookRes.composed.updatedInput
            const rewrittenRawArgs = JSON.stringify(rewrittenInput)
            const reval = validateToolInputStrict(
              target.effectiveTool,
              rewrittenInput,
              callToolContext
            )
            if (!reval.ok) {
              return {
                allowed: false as const,
                validationFailed: true as const,
                preview: "invalid arguments (hook)",
                content: `Invalid rewritten arguments from PreToolUse hook for '${target.effectiveName}': ${reval.error}`,
                effectiveRawArgs: rewrittenRawArgs,
                parsedInput: rewrittenInput
              }
            }
            currentInput = rewrittenInput
            currentRawArgs = rewrittenRawArgs
            currentSummary = target.effectiveTool.summarizeArgs(currentRawArgs)
          }

          const sandboxBypassRequested =
            sessionSelf.containerBinding === null &&
            sessionSelf.hostShellSandboxEnabled &&
            extractDangerouslyDisableSandbox(target.effectiveName, currentRawArgs)
          const inputReadOnly = target.effectiveTool.isReadOnly(currentInput)
          // `agent` itself delegates into a child session enforcing strict parent
          // `permissionModeFloor` + `permissionRules`, so mode-level read-only checks
          // allow delegation while explicit `deny`/`ask` rules on `agent` still apply.
          const modeCheckReadOnly =
            inputReadOnly ||
            target.effectiveName === AGENT_TOOL_NAME ||
            target.effectiveName === SEND_MESSAGE_TOOL_NAME ||
            target.effectiveName === EXECUTE_BATCH_TOOL_NAME ||
            target.effectiveName === WORKFLOW_TOOL_NAME
          const permDecision = sessionSelf.evaluateToolPermission(target.effectiveName, {
            isReadOnly: modeCheckReadOnly,
            rawArgs: currentRawArgs,
            parsedInput: currentInput,
            dangerouslyDisableSandbox: sandboxBypassRequested
          })

          const isMutatingCall = isMutatingToolName(target.effectiveName, inputReadOnly)

          // Inside an isolated disposable Terminal-Bench container, containerTools.ts
          // already deterministically enforces `/tests` and `/solution` boundaries in 0ms;
          // skip the ~3-6s per-call Nemotron host safety gate so the agent keeps full speed.
          const safetyDecision =
            permDecision.behavior === "deny" ||
            !isMutatingCall ||
            sessionSelf.containerBinding !== null ||
            currentPermMode === "bypassPermissions"
              ? { action: "allow" as const, reason: "permission allowed" }
              : yield* evaluateToolSafetyDecision(
                  roundDecisionEndpoint,
                  {
                    cwd: decisionCwd,
                    permissionMode: currentPermMode,
                    toolName: target.effectiveName,
                    summary: currentSummary,
                    rawArgs: currentRawArgs,
                    recentUserPrompt
                  },
                  decisionSettings,
                  decisionStore
                )

          const worktreeCheck =
            isMutatingCall && sessionSelf.worktreeRoot !== undefined
              ? checkWorktreeToolConfinement({
                  toolName: target.effectiveName,
                  rawArgs: currentRawArgs,
                  worktreeRoot: sessionSelf.worktreeRoot,
                  readOnlyMode: false
                })
              : { safe: true as const }

          const arbitrated = arbitratePreToolDecision({
            permissionDecision: permDecision,
            safetyAction: safetyDecision.action,
            safetyReason: safetyDecision.reason,
            worktreeSafe: worktreeCheck.safe,
            worktreeReason: worktreeCheck.safe ? undefined : worktreeCheck.reason,
            sandboxBypassRequested,
            hookDecision: preHookRes.composed
          })

          const emitPermissionDenied = (reason: string) =>
            sessionSelf.dispatchHook(
              {
                ...sessionSelf.buildHookBaseFields(turnId),
                event: "PermissionDenied",
                toolName: target.effectiveName,
                rawArgs: currentRawArgs,
                toolInput: currentInput!,
                permissionMode: currentPermMode,
                reason
              },
              {
                endpoint: activeTurnEndpoint,
                fetchImpl: options.fetchImpl,
                signal: options.signal
              }
            )

          if (arbitrated.behavior === "deny") {
            let denyContent: string
            if (arbitrated.reason._tag === "SandboxOverride") {
              denyContent = `Blocked '${target.effectiveName}': ${arbitrated.reason.detail}.`
            } else if (
              arbitrated.reason._tag === "Mode" &&
              arbitrated.reason.mode === "plan"
            ) {
              denyContent = `Blocked '${target.effectiveName}' because Psionic Code is in read-only plan mode. Ask the user to press Shift+Tab (or run /perm auto) to enable edits.`
            } else if (
              arbitrated.reason._tag === "Mode" &&
              arbitrated.reason.mode === "dontAsk"
            ) {
              denyContent = `Blocked '${target.effectiveName}' because Psionic Code is in non-interactive dontAsk mode and no explicit allow rule matched.`
            } else if (arbitrated.reason._tag === "Rule") {
              const r = arbitrated.reason.rule
              const patLabel = r.pattern ? ` matching '${r.pattern}'` : ""
              denyContent = `Blocked '${target.effectiveName}' by ${r.source} deny rule (${r.toolName}${patLabel}).`
            } else if (arbitrated.reason._tag === "SafetyCheck") {
              denyContent = `${arbitrated.detail} Do not execute this command without explicit user approval.`
            } else if (arbitrated.reason._tag === "Hook") {
              denyContent = `Blocked '${target.effectiveName}' by PreToolUse hook (${arbitrated.reason.hookName}): ${arbitrated.detail}`
            } else {
              denyContent = `Blocked '${target.effectiveName}' by active permission policy.`
            }
            yield* emitPermissionDenied(denyContent)
            return {
              allowed: false as const,
              preview: arbitrated.preview,
              content: denyContent,
              effectiveRawArgs: currentRawArgs,
              parsedInput: currentInput
            }
          }

          if (arbitrated.behavior === "defer") {
            return {
              allowed: false as const,
              deferred: true as const,
              preview: "deferred by hook",
              content: `Deferred '${target.effectiveName}(${currentSummary})' by PreToolUse hook (${arbitrated.hookName}): ${arbitrated.detail}`,
              effectiveRawArgs: currentRawArgs,
              parsedInput: currentInput
            }
          }

          let approvalFeedbackForModel: string | undefined
          if (arbitrated.behavior === "ask") {
            const approvalReason = arbitrated.detail
            const permReqHook = yield* sessionSelf.dispatchHook(
              {
                ...sessionSelf.buildHookBaseFields(turnId),
                event: "PermissionRequest",
                toolName: target.effectiveName,
                rawArgs: currentRawArgs,
                toolInput: currentInput,
                permissionMode: currentPermMode,
                reason: approvalReason
              },
              {
                endpoint: activeTurnEndpoint,
                fetchImpl: options.fetchImpl,
                signal: options.signal
              }
            )

            if (permReqHook.composed.decision === "deny" || !permReqHook.composed.continue) {
              const denyContent =
                permReqHook.composed.reason ??
                `Blocked '${target.effectiveName}' by PermissionRequest hook.`
              yield* emitPermissionDenied(denyContent)
              return {
                allowed: false as const,
                preview: "blocked (hook)",
                content: denyContent,
                effectiveRawArgs: currentRawArgs,
                parsedInput: currentInput
              }
            }

            const isModeOnlyAsk =
              arbitrated.reason._tag === "Mode" &&
              worktreeCheck.safe &&
              !sandboxBypassRequested &&
              safetyDecision.action === "allow"
            if (permReqHook.composed.decision === "allow" && isModeOnlyAsk) {
              return {
                allowed: true as const,
                effectiveRawArgs: currentRawArgs,
                effectiveSummary: currentSummary,
                parsedInput: currentInput,
                ...(preHookRes.composed.additionalContext !== undefined
                  ? { additionalContext: preHookRes.composed.additionalContext }
                  : {})
              }
            }

            const approvalRequest =
              options.onApprovalRequest ??
              (sessionSelf.mailboxApprovalConfig
                ? createWorkerApprovalHandler({
                    workerId: sessionSelf.mailboxApprovalConfig.workerId,
                    workerName: sessionSelf.mailboxApprovalConfig.workerName,
                    workerSessionId: sessionSelf.getSessionId(),
                    leaderId: sessionSelf.mailboxApprovalConfig.leaderId,
                    teamId: sessionSelf.mailboxApprovalConfig.teamId,
                    mailbox: new TeamMailboxStore({
                      teamsDir: sessionSelf.mailboxApprovalConfig.teamsDir,
                      homeDir: sessionSelf.mailboxApprovalConfig.homeDir
                    }),
                    enableMailboxFallback: true,
                    mailboxTimeoutMs: sessionSelf.mailboxApprovalConfig.timeoutMs,
                    mailboxPollIntervalMs: sessionSelf.mailboxApprovalConfig.pollIntervalMs,
                    signal: options.signal
                  })
                : undefined)
            if (!approvalRequest) {
              const previewLabel = !worktreeCheck.safe
                ? "blocked (worktree confinement)"
                : sandboxBypassRequested
                  ? "blocked (sandbox bypass requires approval)"
                  : "denied (non-interactive)"
              const denyContent = `Blocked '${target.effectiveName}(${currentSummary})': explicit user approval is required (${approvalReason}), but this session is non-interactive.`
              yield* emitPermissionDenied(denyContent)
              return {
                allowed: false as const,
                preview: previewLabel,
                content: denyContent,
                effectiveRawArgs: currentRawArgs,
                parsedInput: currentInput
              }
            }
            const rawDecision = yield* Effect.promise(() =>
              approvalRequest({
                toolName: target.effectiveName,
                summary: currentSummary,
                rawArgs: currentRawArgs,
                reason: approvalReason
              })
            )
            const decision = normalizeToolApprovalDecision(rawDecision)
            approvalFeedbackForModel = formatApprovalFeedbackForModel(
              decision,
              target.effectiveName
            )

            if (decision.switchToMode) {
              sessionSelf.setPermissionMode(decision.switchToMode)
            }

            // Apply structured permission updates (session or persisted settings scopes)
            let appliedExplicitAllowRule = false
            for (const update of decision.permissionUpdates ?? []) {
              if (update.action === "setMode" && update.mode) {
                sessionSelf.setPermissionMode(update.mode)
              } else if (update.action === "addRule" && update.rule) {
                sessionSelf.addPermissionRule(update.rule)
                if (update.rule.behavior === "allow") {
                  appliedExplicitAllowRule = true
                }
                if (update.scope && update.scope !== "session") {
                  try {
                    persistPermissionRuleToSettings({
                      cwd: sessionSelf.cwd,
                      homeDir: sessionSelf.homeDir,
                      scope: update.scope,
                      rule: update.rule
                    })
                  } catch {
                    // Never fail approval if settings persistence encounters an I/O error
                  }
                }
              } else if (update.action === "removeRule" && update.rule) {
                const targetRule = update.rule
                const matchesTarget = (r: PermissionRule): boolean =>
                  r.toolName === targetRule.toolName &&
                  r.behavior === targetRule.behavior &&
                  r.pattern === targetRule.pattern
                sessionSelf.configuredPermissionRules =
                  sessionSelf.configuredPermissionRules.filter((r) => !matchesTarget(r))
                for (let idx = sessionSelf.sessionAllowRules.length - 1; idx >= 0; idx -= 1) {
                  if (matchesTarget(sessionSelf.sessionAllowRules[idx]!)) {
                    sessionSelf.sessionAllowRules.splice(idx, 1)
                  }
                }
              }
            }

            if (decision.kind !== "deny" && decision.updatedInput !== undefined) {
              const amendedInput = { ...decision.updatedInput }
              const reval = validateToolInputStrict(
                target.effectiveTool,
                amendedInput,
                callToolContext
              )
              if (reval.ok) {
                currentInput = amendedInput
                currentRawArgs = JSON.stringify(amendedInput)
                currentSummary = target.effectiveTool.summarizeArgs(currentRawArgs)
              }
            }

            const isExplicitAskRule =
              permDecision.reason._tag === "Rule" &&
              permDecision.reason.rule.behavior === "ask"
            if (
              decision.kind === "allow-session" &&
              !appliedExplicitAllowRule &&
              worktreeCheck.safe &&
              !sandboxBypassRequested &&
              !isExplicitAskRule
            ) {
              sessionSelf.addSessionAllowRule(target.effectiveName)
            } else if (decision.kind === "deny") {
              const denyContent = approvalFeedbackForModel
                ? `User denied execution of '${target.effectiveName}(${currentSummary})'.\n${approvalFeedbackForModel}\nAdjust your approach according to the user's feedback.`
                : `User denied execution of '${target.effectiveName}(${currentSummary})'. Do not retry this call unless asked.`
              yield* emitPermissionDenied(denyContent)
              return {
                allowed: false as const,
                preview: approvalFeedbackForModel ? "denied with feedback" : "denied by user",
                content: denyContent,
                effectiveRawArgs: currentRawArgs,
                parsedInput: currentInput
              }
            }
          }

          return {
            allowed: true as const,
            effectiveRawArgs: currentRawArgs,
            effectiveSummary: currentSummary,
            parsedInput: currentInput,
            ...(preHookRes.composed.additionalContext !== undefined
              ? { additionalContext: preHookRes.composed.additionalContext }
              : {}),
            ...(approvalFeedbackForModel !== undefined
              ? { approvalFeedback: approvalFeedbackForModel }
              : {})
          }
        })

      const executeSingleCall = (
        input: StreamingToolExecutionInput
      ): Effect.Effect<StreamingToolExecutionOutcome<ExecutedToolCallRecord>> => {
        const { call, index, metadata, signal: toolSignal, emitProgress } = input
        const started = Date.now()
        const callId =
          metadata.callId ??
          makeToolCallId(
            call.id.trim().length > 0 ? call.id : `call_${turnNumber}_${round + 1}_${index}`
          )
        const tool = toolMap.get(call.name)
        const summary = metadata.summary ?? (tool ? tool.summarizeArgs(call.arguments) : "")
        const dedupeKey = `${call.name}:${canonicalizeToolArgs(call.name, call.arguments)}`
        const grepMeta = call.name === "grep" ? parseGrepMeta(call.arguments) : undefined
        const callToolContext: ToolExecutionContext & WorkspaceToolContext = {
          ...toolContext,
          cwd: sessionSelf.cwd,
          signal: toolSignal
        }

        // Synchronous intra-turn dedupe check BEFORE yielding to Effect fibers so two
        // identical parallel calls in the same round deterministically dedupe the second.
        const isDedupeEligible =
          Boolean(tool?.isReadOnly()) && call.name !== tbenchCapabilities.visualCaptureToolName
        const alreadySeen = executedCalls.has(dedupeKey) || roundExecutedCalls.has(dedupeKey)
        let bypassIntraTurnDedupe = false
        if (
          isDedupeEligible &&
          alreadySeen &&
          call.name === "read" &&
          sessionSelf.containerBinding === null
        ) {
          const readTarget = extractMutatedFilePath(call.arguments)
          if (readTarget) {
            try {
              const resolvedRead = resolveToolPath(
                callToolContext.cwd,
                readTarget,
                process.env["OA_AGENT_CONFINE_CWD"] === "1"
              )
              if (sessionSelf.fileStateCache.isStaleOnDisk(resolvedRead)) {
                bypassIntraTurnDedupe = true
              }
            } catch {
              // Fall through to standard dedupe
            }
          }
        }
        const isDuplicateCall = isDedupeEligible && alreadySeen && !bypassIntraTurnDedupe
        if (isDedupeEligible && !isDuplicateCall) {
          roundExecutedCalls.add(dedupeKey)
        }
        const priorRepeat = repeatedToolCalls.get(dedupeKey)
        const effectiveRepeatBlockThreshold =
          sessionSelf.containerBinding !== null
            ? REPEATED_TOOL_BLOCK_THRESHOLD_CONTAINER
            : REPEATED_TOOL_BLOCK_THRESHOLD
        const isRepeatedLoopBlocked =
          !isDuplicateCall &&
          call.name !== tbenchCapabilities.visualCaptureToolName &&
          priorRepeat !== undefined &&
          priorRepeat.count >= effectiveRepeatBlockThreshold

        return Effect.gen(function* () {
          if (toolSignal.aborted || options.signal?.aborted) {
            const durationMs = Date.now() - started
            const event = ChatTurnEvent.cases.ToolCallResult.make({
              id: callId,
              turnId,
              name: call.name,
              summary,
              preview: "aborted",
              ok: false,
              durationMs
            })
            return {
              events: [event],
              result: {
                call,
                effectiveName: call.name,
                effectiveRawArgs: call.arguments,
                summary,
                deduped: false,
                mutated: false,
                ok: false,
                preview: "aborted",
                durationMs,
                content: `Aborted ${call.name}.`
              }
            }
          }

          if (isDuplicateCall) {
            const durationMs = Date.now() - started
            const event = ChatTurnEvent.cases.ToolCallResult.make({
              id: callId,
              turnId,
              name: call.name,
              summary,
              preview: "duplicate skipped",
              ok: false,
              durationMs
            })
            return {
              events: [event],
              result: {
                call,
                effectiveName: call.name,
                effectiveRawArgs: call.arguments,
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
          }

          if (isRepeatedLoopBlocked && priorRepeat) {
            const durationMs = Date.now() - started
            const event = ChatTurnEvent.cases.ToolCallResult.make({
              id: callId,
              turnId,
              name: call.name,
              summary,
              preview: "duplicate loop blocked",
              ok: false,
              durationMs
            })
            const priorSnippet = priorRepeat.lastOutputPreview.trim()
            const snippetSuffix =
              priorSnippet.length > 0
                ? `\n\nPrior observed output from this exact call:\n${priorSnippet}`
                : ""
            return {
              events: [event],
              result: {
                call,
                effectiveName: call.name,
                effectiveRawArgs: call.arguments,
                summary,
                deduped: true,
                mutated: false,
                ok: false,
                preview: "duplicate loop blocked",
                durationMs,
                content:
                  `Duplicate tool call blocked: ${call.name}(${summary}) already ran ${priorRepeat.count}× with identical output. ` +
                  `Do not repeat identical calls — use the previous result, change strategy, or give your final answer now.${snippetSuffix}`
              }
            }
          }

          // If an unfiltered grep(pattern) already exhaustively returned all matches (< max limit),
          // any narrower extension/path-filtered grep for the same query is strictly redundant.
          if (grepMeta && !grepMeta.isUnfiltered) {
            const priorSummary =
              roundExhaustiveUnfilteredGreps.get(grepMeta.query) ??
              exhaustiveUnfilteredGreps.get(grepMeta.query)
            if (priorSummary !== undefined) {
              const durationMs = Date.now() - started
              const event = ChatTurnEvent.cases.ToolCallResult.make({
                id: callId,
                turnId,
                name: call.name,
                summary,
                preview: "already searched all files",
                ok: false,
                durationMs
              })
              return {
                events: [event],
                result: {
                  call,
                  effectiveName: call.name,
                  effectiveRawArgs: call.arguments,
                  summary,
                  deduped: true,
                  mutated: false,
                  ok: false,
                  preview: "already searched all files",
                  durationMs,
                  content:
                    `Skipped redundant filtered search: an unfiltered grep("${grepMeta.query}") already searched ALL files in ${callToolContext.cwd} (${priorSummary}). ` +
                    "Do not sweep individual file extensions — synthesize your answer from the unfiltered results (or report that it is absent from this checkout)."
                }
              }
            }
          }

          if (!tool) {
            const msg = `Unknown tool '${call.name}'.`
            const durationMs = Date.now() - started
            const event = ChatTurnEvent.cases.ToolCallResult.make({
              id: callId,
              turnId,
              name: call.name,
              summary,
              preview: "unknown tool",
              ok: false,
              durationMs
            })
            return {
              events: [event],
              result: {
                call,
                effectiveName: call.name,
                effectiveRawArgs: call.arguments,
                summary,
                deduped: false,
                mutated: false,
                ok: false,
                preview: "unknown tool",
                durationMs,
                content: msg
              }
            }
          }

          // Step 1 (Pre-permission validation): parse & validate tool input BEFORE
          // evaluating permissions or prompting the user, so malformed JSON / missing
          // required fields / wrong types fail fast without ever triggering approval UI.
          const outerParsed = parseJsonArgsStrict(call.arguments)
          if (!outerParsed.ok) {
            const durationMs = Date.now() - started
            const errorText = `Invalid arguments for '${call.name}': ${outerParsed.error}`
            const event = ChatTurnEvent.cases.ToolCallResult.make({
              id: callId,
              turnId,
              name: call.name,
              summary,
              preview: "invalid arguments",
              ok: false,
              durationMs
            })
            return {
              events: [event],
              result: {
                call,
                effectiveName: call.name,
                effectiveRawArgs: call.arguments,
                summary,
                deduped: false,
                mutated: false,
                ok: false,
                preview: "invalid arguments",
                durationMs,
                content: errorText
              }
            }
          }

          const permTarget = resolvePermissionTarget(call, tool)
          if (
            tool.name === CALL_DYNAMIC_TOOL_NAME &&
            permTarget.effectiveTool === tool &&
            tool.validateInput
          ) {
            const outerValidation = tool.validateInput(outerParsed.value, callToolContext)
            if (!outerValidation.ok) {
              const durationMs = Date.now() - started
              const event = ChatTurnEvent.cases.ToolCallResult.make({
                id: callId,
                turnId,
                name: call.name,
                summary,
                preview: "invalid arguments",
                ok: false,
                durationMs
              })
              return {
                events: [event],
                result: {
                  call,
                  effectiveName: call.name,
                  effectiveRawArgs: call.arguments,
                  summary,
                  deduped: false,
                  mutated: false,
                  ok: false,
                  preview: "invalid arguments",
                  durationMs,
                  content: outerValidation.error
                }
              }
            }
          }
          const effectiveParsed =
            permTarget.effectiveTool === tool
              ? outerParsed
              : parseJsonArgsStrict(permTarget.effectiveRawArgs)
          if (!effectiveParsed.ok) {
            const durationMs = Date.now() - started
            const errorText = `Invalid arguments for '${permTarget.effectiveName}': ${effectiveParsed.error}`
            const event = ChatTurnEvent.cases.ToolCallResult.make({
              id: callId,
              turnId,
              name: call.name,
              summary,
              preview: "invalid arguments",
              ok: false,
              durationMs
            })
            return {
              events: [event],
              result: {
                call,
                effectiveName: permTarget.effectiveName,
                effectiveRawArgs: permTarget.effectiveRawArgs,
                summary,
                deduped: false,
                mutated: false,
                ok: false,
                preview: "invalid arguments",
                durationMs,
                content: errorText
              }
            }
          }

          const parsedInput = effectiveParsed.value
          const validationResult = permTarget.effectiveTool.validateInput
            ? permTarget.effectiveTool.validateInput(parsedInput, callToolContext)
            : validateToolParameters(permTarget.effectiveTool.parameters, parsedInput)
          if (!validationResult.ok) {
            const durationMs = Date.now() - started
            const event = ChatTurnEvent.cases.ToolCallResult.make({
              id: callId,
              turnId,
              name: call.name,
              summary,
              preview: "invalid arguments",
              ok: false,
              durationMs
            })
            return {
              events: [event],
              result: {
                call,
                effectiveName: permTarget.effectiveName,
                effectiveRawArgs: permTarget.effectiveRawArgs,
                summary,
                deduped: false,
                mutated: false,
                ok: false,
                preview: "invalid arguments",
                durationMs,
                content: validationResult.error
              }
            }
          }

          // Step 2: Unified authorization gate (PreToolUse hook + updatedInput re-validation +
          // evaluatePermission + sandbox override + Nemotron safety decision gate + worktree
          // confinement + PermissionRequest/PermissionDenied hooks + interactive approval).
          const authResult = yield* authorizeToolTarget(
            {
              ...permTarget,
              toolCallId: callId,
              parsedInput
            },
            callToolContext
          )
          if (!authResult.allowed) {
            const durationMs = Date.now() - started
            if (authResult.validationFailed) {
              yield* sessionSelf.dispatchHook(
                {
                  ...sessionSelf.buildHookBaseFields(turnId),
                  event: "PostToolUseFailure",
                  toolName: permTarget.effectiveName,
                  toolCallId: callId,
                  rawArgs: authResult.effectiveRawArgs,
                  ...(authResult.parsedInput !== undefined
                    ? { toolInput: authResult.parsedInput }
                    : {}),
                  error: authResult.content,
                  preview: authResult.preview,
                  durationMs
                },
                {
                  endpoint: activeTurnEndpoint,
                  fetchImpl: options.fetchImpl,
                  signal: options.signal
                }
              )
            }
            const event = ChatTurnEvent.cases.ToolCallResult.make({
              id: callId,
              turnId,
              name: call.name,
              summary,
              preview: authResult.preview,
              ok: false,
              durationMs
            })
            return {
              events: [event],
              result: {
                call,
                effectiveName: permTarget.effectiveName,
                effectiveRawArgs: authResult.effectiveRawArgs,
                summary,
                deduped: false,
                mutated: false,
                ok: false,
                preview: authResult.preview,
                durationMs,
                content: authResult.content
              }
            }
          }

          const executedEffectiveRawArgs = authResult.effectiveRawArgs
          const executedEffectiveInput = authResult.parsedInput
          const executedSummary =
            permTarget.effectiveTool === tool ? authResult.effectiveSummary : summary
          const executedCallArgs =
            permTarget.effectiveTool === tool
              ? executedEffectiveRawArgs
              : executedEffectiveRawArgs === permTarget.effectiveRawArgs
                ? call.arguments
                : JSON.stringify({
                    name: permTarget.effectiveName,
                    arguments: executedEffectiveInput
                  })

          let pendingTurnSnapshot: PendingPreEditSnapshot | undefined
          let preEditTextContent: string | undefined
          let preEditExisted = false
          let resolvedMutatedTargetPath: string | undefined
          if (
            sessionSelf.containerBinding === null &&
            (permTarget.effectiveName === "write" ||
              permTarget.effectiveName === "edit" ||
              permTarget.effectiveName === NOTEBOOK_EDIT_TOOL_NAME)
          ) {
            const targetPath = extractToolFilePath(executedEffectiveRawArgs)
            if (targetPath) {
              try {
                const resolvedTarget = resolveToolPath(
                  callToolContext.cwd,
                  targetPath,
                  process.env["OA_AGENT_CONFINE_CWD"] === "1",
                  sessionSelf.additionalDirs
                )
                resolvedMutatedTargetPath = resolvedTarget
                if (sessionSelf.depth === 0) {
                  pendingTurnSnapshot = sessionSelf.turnSnapshots.preparePreEditSnapshot(
                    turnNumber,
                    resolvedTarget
                  )
                }
                if (pendingTurnSnapshot) {
                  preEditExisted = pendingTurnSnapshot.existed
                  const snapBuf = pendingTurnSnapshot.buffer
                  if (
                    snapBuf &&
                    snapBuf.byteLength <= 512 * 1024 &&
                    !snapBuf.subarray(0, Math.min(snapBuf.byteLength, 8_192)).includes(0)
                  ) {
                    preEditTextContent = snapBuf.toString("utf8")
                  }
                } else if (fs.existsSync(resolvedTarget)) {
                  const stat = fs.statSync(resolvedTarget)
                  if (stat.isFile()) {
                    preEditExisted = true
                    if (stat.size <= 512 * 1024) {
                      const rawBuf = fs.readFileSync(resolvedTarget)
                      if (!rawBuf.subarray(0, Math.min(rawBuf.byteLength, 8_192)).includes(0)) {
                        preEditTextContent = rawBuf.toString("utf8")
                      }
                    }
                  }
                }
              } catch {
                // Path errors are reported directly by the tool
              }
            }
          }

          let editStartLine: number | undefined
          if (permTarget.effectiveName === "edit" && preEditTextContent !== undefined) {
            const oldStr =
              typeof executedEffectiveInput["oldString"] === "string"
                ? executedEffectiveInput["oldString"]
                : typeof executedEffectiveInput["old_string"] === "string"
                  ? executedEffectiveInput["old_string"]
                  : undefined
            if (oldStr && oldStr.length > 0) {
              const normalizedPre = preEditTextContent.replace(/\r\n/g, "\n")
              const normalizedOld = oldStr.replace(/\r\n/g, "\n")
              const matchIdx = normalizedPre.indexOf(normalizedOld)
              if (matchIdx >= 0) {
                let lineNum = 1
                for (let idx = 0; idx < matchIdx; idx += 1) {
                  if (normalizedPre.charCodeAt(idx) === 10) lineNum += 1
                }
                editStartLine = lineNum
              }
            }
          }

          const structuredApprovalHandler = options.onApprovalRequest
          const forwardedToolApprovalHandler =
            structuredApprovalHandler as unknown as ToolApprovalHandler | undefined

          // Live streaming Bash output chunks (`ToolCallProgress`) via watchdog output-file tailing
          let bashProgressChunksEmitted = 0
          let bashTailTimer: ReturnType<typeof setInterval> | undefined
          let bashTailFilePath: string | undefined
          let bashTailOffset = 0
          const flushBashOutputTail = (): void => {
            if (!bashTailFilePath) return
            try {
              const stat = fs.statSync(bashTailFilePath)
              if (stat.size <= bashTailOffset) return
              const toRead = Math.min(8_192, stat.size - bashTailOffset)
              const fd = fs.openSync(bashTailFilePath, "r")
              try {
                const buf = Buffer.allocUnsafe(toRead)
                const bytesRead = fs.readSync(fd, buf, 0, toRead, bashTailOffset)
                if (bytesRead > 0) {
                  bashTailOffset += bytesRead
                  const chunkText = buf.subarray(0, bytesRead).toString("utf8")
                  if (chunkText.length > 0) {
                    bashProgressChunksEmitted += 1
                    emitProgress(chunkText)
                  }
                }
              } finally {
                fs.closeSync(fd)
              }
            } catch {
              // File may not exist yet or was cleaned up after command exit
            }
          }
          let executionToolContext: ToolExecutionContext = callToolContext
          if (permTarget.effectiveName === "bash" && callToolContext.sandbox?.watchdog) {
            const realWatchdog = callToolContext.sandbox.watchdog
            const streamingWatchdog = new Proxy(realWatchdog, {
              get(target, prop) {
                if (prop === "registerOutputFile") {
                  return (
                    filePath: string,
                    pid: number | null,
                    onCap?: Parameters<typeof realWatchdog.registerOutputFile>[2]
                  ) => {
                    bashTailFilePath = filePath
                    bashTailOffset = 0
                    if (!bashTailTimer) {
                      bashTailTimer = setInterval(flushBashOutputTail, 75)
                      bashTailTimer.unref?.()
                    }
                    return target.registerOutputFile(filePath, pid, onCap)
                  }
                }
                const val = target[prop as keyof typeof target]
                return typeof val === "function" ? val.bind(target) : val
              }
            })
            executionToolContext = {
              ...callToolContext,
              sandbox: {
                ...callToolContext.sandbox,
                watchdog: streamingWatchdog
              }
            }
          }

          let output: import("../tools/workspaceTools.ts").WorkspaceToolOutput
          try {
            output = isSubagentTool(permTarget.effectiveTool)
              ? yield* permTarget.effectiveTool.executeWithHooks(
                  executedEffectiveRawArgs,
                  executionToolContext,
                  {
                    signal: toolSignal,
                    fetchImpl: options.fetchImpl,
                    onApprovalRequest: structuredApprovalHandler,
                    parentForkSnapshot: roundForkSnapshot,
                    onProgress: (detail) => {
                      emitProgress(detail)
                    }
                  }
                )
              : isSkillTool(permTarget.effectiveTool)
                ? yield* permTarget.effectiveTool.executeWithHooks(
                    executedEffectiveRawArgs,
                    executionToolContext,
                    {
                      signal: toolSignal,
                      fetchImpl: options.fetchImpl,
                      onApprovalRequest: forwardedToolApprovalHandler,
                      onProgress: (detail) => {
                        emitProgress(detail)
                      }
                    }
                  )
                : isSendMessageTool(permTarget.effectiveTool)
                  ? yield* permTarget.effectiveTool.executeWithHooks(
                      executedEffectiveRawArgs,
                      executionToolContext,
                      {
                        signal: toolSignal,
                        fetchImpl: options.fetchImpl,
                        onApprovalRequest: forwardedToolApprovalHandler,
                        onProgress: (detail) => {
                          emitProgress(detail)
                        }
                      }
                    )
                  : isWorkflowTool(permTarget.effectiveTool)
                    ? yield* permTarget.effectiveTool.executeWithHooks(
                        executedEffectiveRawArgs,
                        executionToolContext,
                        {
                          signal: toolSignal,
                          fetchImpl: options.fetchImpl,
                          onApprovalRequest: forwardedToolApprovalHandler,
                          parentForkSnapshot: roundForkSnapshot,
                          onProgress: (detail) => {
                            emitProgress(detail)
                          }
                        }
                      )
                  : isExecuteBatchTool(permTarget.effectiveTool)
                    ? yield* permTarget.effectiveTool.executeWithGate(
                        executedEffectiveRawArgs,
                        executionToolContext,
                        ({ tool: innerTool, rawArgs: innerRawArgs, context: innerCtx }) =>
                          Effect.gen(function* () {
                            const innerSummary = innerTool.summarizeArgs(innerRawArgs)
                            const innerAuth = yield* authorizeToolTarget(
                              {
                                effectiveTool: innerTool,
                                effectiveName: innerTool.name,
                                effectiveSummary: innerSummary,
                                effectiveRawArgs: innerRawArgs
                              },
                              innerCtx
                            )
                            if (!innerAuth.allowed) {
                              return {
                                ok: false,
                                preview: innerAuth.preview,
                                content: innerAuth.content
                              }
                            }
                            return yield* innerTool.executeRaw(innerAuth.effectiveRawArgs, innerCtx)
                          })
                      )
                    : permTarget.effectiveTool !== tool
                      ? yield* permTarget.effectiveTool.executeRaw(
                          executedEffectiveRawArgs,
                          executionToolContext
                        )
                      : yield* tool.executeRaw(executedCallArgs, executionToolContext)
          } finally {
            if (bashTailTimer) {
              clearInterval(bashTailTimer)
              bashTailTimer = undefined
            }
            flushBashOutputTail()
          }

          if (permTarget.effectiveName === "bash" && bashProgressChunksEmitted === 0) {
            const bashPreviewMeta = parseBashToolResultMetadata(
              output.content,
              output.preview,
              output.ok,
              output.rawOutput
            )
            if (bashPreviewMeta.fullOutput && bashPreviewMeta.fullOutput.trim().length > 0) {
              emitProgress(bashPreviewMeta.fullOutput.slice(-4_096))
            }
          }

          if (permTarget.effectiveName === "todowrite" && output.ok) {
            sessionSelf.todoUpdatedSinceLastTurn = true
            sessionSelf.turnAttachmentTracker.recordTodoUpdated()
          }

          if (pendingTurnSnapshot && output.ok && output.mutated) {
            sessionSelf.turnSnapshots.commitPreEditSnapshot(turnNumber, pendingTurnSnapshot)
          }

          if (
            output.ok &&
            output.mutated &&
            resolvedMutatedTargetPath &&
            (permTarget.effectiveName === "write" ||
              permTarget.effectiveName === "edit" ||
              permTarget.effectiveName === NOTEBOOK_EDIT_TOOL_NAME)
          ) {
            sessionSelf.scheduleBackgroundHook({
              ...sessionSelf.buildHookBaseFields(turnId),
              event: "FileChanged",
              filePath: resolvedMutatedTargetPath,
              changeKind:
                permTarget.effectiveName === "write" && !preEditExisted ? "created" : "modified",
              source: permTarget.effectiveName
            })
          }

          const durationMs = Date.now() - started
          let content = output.content
          let effectiveRawOutput = output.rawOutput

          // Reset read/search deduplication caches after any workspace mutation (write/edit/mutating bash/subagent)
          if (output.mutated) {
            executedCalls.clear()
            roundExecutedCalls.clear()
            zeroMatchQueries.clear()
            exhaustiveUnfilteredGreps.clear()
            roundExhaustiveUnfilteredGreps.clear()
            // Only clear repeat-call loop tracking for OTHER commands on true workspace mutations
            // (never for non-mutating piped/chained inspection bash commands, and never for the
            // same dedupeKey itself so identical bash loops cannot reset their own counter).
            const isTrueWorkspaceMutation =
              output.ok &&
              (permTarget.effectiveName !== "bash" ||
                !isNonMutatingInspectionBashCommand(
                  extractBashCommandFromRawArgs(executedEffectiveRawArgs)
                ))
            if (isTrueWorkspaceMutation) {
              for (const existingKey of repeatedToolCalls.keys()) {
                if (existingKey !== dedupeKey) {
                  repeatedToolCalls.delete(existingKey)
                }
              }
            }
          }

          // Conditional `paths:` skill auto-activation & lazy nested instruction / `gotchas.md` injection
          // (once per session per file, appended to tool output so the static prompt prefix stays cache-exact)
          if (
            output.ok &&
            (permTarget.effectiveName === "read" ||
              permTarget.effectiveName === "edit" ||
              permTarget.effectiveName === "write" ||
              permTarget.effectiveName === NOTEBOOK_READ_TOOL_NAME ||
              permTarget.effectiveName === NOTEBOOK_EDIT_TOOL_NAME)
          ) {
            const touchedFilePath = extractToolFilePath(executedEffectiveRawArgs)
            if (touchedFilePath) {
              try {
                const resolvedTouched = resolveToolPath(
                  callToolContext.cwd,
                  touchedFilePath,
                  process.env["OA_AGENT_CONFINE_CWD"] === "1",
                  sessionSelf.additionalDirs
                )
                const rawDisk = fs.readFileSync(resolvedTouched)
                if (
                  rawDisk.byteLength > 0 &&
                  rawDisk.byteLength <= 256 * 1024 &&
                  !rawDisk.subarray(0, Math.min(rawDisk.byteLength, 8_192)).includes(0)
                ) {
                  sessionSelf.recordCachedFileContent(resolvedTouched, rawDisk.toString("utf8"))
                }
              } catch {
                // Non-fatal: ignore unreadable or virtual paths
              }
              const newlyActivated = sessionSelf.activateMatchingPathSkills(
                touchedFilePath,
                callToolContext.cwd
              )
              if (newlyActivated.length > 0) {
                const skillBlocks = newlyActivated.map((a) => a.block).join("\n\n")
                content = `${content}\n\n${skillBlocks}`
                effectiveRawOutput = undefined
              }
              const nestedContext = sessionSelf.nestedInstructionTracker.recordTouchedPath(
                touchedFilePath,
                callToolContext.cwd
              )
              if (nestedContext.instructions.length > 0) {
                sessionSelf.scheduleBackgroundHook({
                  ...sessionSelf.buildHookBaseFields(turnId),
                  event: "InstructionsLoaded",
                  files: nestedContext.instructions.map((f) => f.filePath),
                  totalChars: nestedContext.instructions.reduce(
                    (sum, f) => sum + f.content.length,
                    0
                  ),
                  scopes: [...new Set(nestedContext.instructions.map((f) => f.scope))]
                })
              }
              if (nestedContext.formattedBlock.length > 0) {
                content = `${content}\n\n${nestedContext.formattedBlock}`
                effectiveRawOutput = undefined
              }
            }
          }

          // Passive post-edit LSP diagnostics (host workspace only, lazy & deduplicated)
          if (
            output.ok &&
            (permTarget.effectiveName === "write" || permTarget.effectiveName === "edit") &&
            sessionSelf.containerBinding === null
          ) {
            const mutatedPath = extractToolFilePath(executedEffectiveRawArgs)
            if (mutatedPath && sessionSelf.lspBridge.supportsPassiveDiagnostics(mutatedPath)) {
              const passive = yield* sessionSelf.lspBridge.collectPassivePostEditDiagnostics(
                mutatedPath,
                callToolContext.cwd
              )
              if (passive.formattedBlock) {
                content = `${content}\n\n${passive.formattedBlock}`
                effectiveRawOutput = undefined
              }
            }
          }

          let grepZeroMatchQuery: string | undefined
          if (grepMeta) {
            if (grepMeta.isUnfiltered && output.ok) {
              const matchCount = Number.parseInt(output.preview, 10)
              if (Number.isFinite(matchCount) && matchCount < 20) {
                roundExhaustiveUnfilteredGreps.set(grepMeta.query, output.preview)
              }
            }
            if (output.preview === "0 matches") {
              grepZeroMatchQuery = grepMeta.query
            }
          }

          // PostToolUse / PostToolUseFailure lifecycle hooks
          if (output.ok) {
            const postHookRes = yield* sessionSelf.dispatchHook(
              {
                ...sessionSelf.buildHookBaseFields(turnId),
                event: "PostToolUse",
                toolName: permTarget.effectiveName,
                toolCallId: callId,
                rawArgs: executedEffectiveRawArgs,
                toolInput: executedEffectiveInput,
                output: content,
                preview: output.preview,
                ok: true,
                ...(output.mutated !== undefined ? { mutated: output.mutated } : {}),
                durationMs
              },
              {
                endpoint: activeTurnEndpoint,
                fetchImpl: options.fetchImpl,
                signal: options.signal
              }
            )
            if (postHookRes.composed.updatedToolOutput !== undefined) {
              content = postHookRes.composed.updatedToolOutput
              effectiveRawOutput = undefined
            }
            if (authResult.additionalContext) {
              content = `${content}\n\n${authResult.additionalContext}`
              effectiveRawOutput = undefined
            }
            if (postHookRes.composed.additionalContext) {
              content = `${content}\n\n${postHookRes.composed.additionalContext}`
              effectiveRawOutput = undefined
            }
          } else {
            const postFailRes = yield* sessionSelf.dispatchHook(
              {
                ...sessionSelf.buildHookBaseFields(turnId),
                event: "PostToolUseFailure",
                toolName: permTarget.effectiveName,
                toolCallId: callId,
                rawArgs: executedEffectiveRawArgs,
                toolInput: executedEffectiveInput,
                error: content,
                preview: output.preview,
                durationMs
              },
              {
                endpoint: activeTurnEndpoint,
                fetchImpl: options.fetchImpl,
                signal: options.signal
              }
            )
            if (authResult.approvalFeedback) {
              content = `${content}\n\n${authResult.approvalFeedback}`
              effectiveRawOutput = undefined
            }
            if (postFailRes.composed.additionalContext) {
              content = `${content}\n\n${postFailRes.composed.additionalContext}`
              effectiveRawOutput = undefined
            }
          }
          if (output.ok && authResult.approvalFeedback) {
            content = `${content}\n\n${authResult.approvalFeedback}`
            effectiveRawOutput = undefined
          }

          const persistedDiff =
            output.ok &&
            (permTarget.effectiveName === "edit" || permTarget.effectiveName === "write")
              ? extractPersistedToolDiffMetadata(
                  permTarget.effectiveName,
                  executedEffectiveRawArgs,
                  {
                    ...(editStartLine !== undefined ? { startLine: editStartLine } : {}),
                    ...(permTarget.effectiveName === "write" &&
                    preEditExisted &&
                    preEditTextContent !== undefined
                      ? { oldContent: preEditTextContent }
                      : {})
                  }
                )
              : undefined
          const richMeta: RichToolCallResultMetadata =
            permTarget.effectiveName === "bash"
              ? {
                  ...parseBashToolResultMetadata(
                    output.content,
                    output.preview,
                    output.ok,
                    output.rawOutput
                  )
                }
              : {
                  ...((output.rawOutput ?? output.content).length > 0
                    ? { fullOutput: output.rawOutput ?? output.content }
                    : {}),
                  ...(persistedDiff !== undefined ? { diff: persistedDiff } : {})
                }
          sessionSelf.recordToolCallResultMeta(callId, richMeta)

          const event = attachRichToolResultMetadata(
            ChatTurnEvent.cases.ToolCallResult.make({
              id: callId,
              turnId,
              name: call.name,
              summary: executedSummary,
              preview: output.preview,
              ok: output.ok,
              durationMs,
              mutated: output.mutated === true
            }),
            richMeta
          )

          return {
            events: [event],
            result: {
              call,
              effectiveName: permTarget.effectiveName,
              effectiveRawArgs: executedEffectiveRawArgs,
              summary: executedSummary,
              deduped: false,
              mutated: output.mutated === true,
              ok: output.ok,
              preview: output.preview,
              durationMs,
              content,
              ...(effectiveRawOutput !== undefined ? { rawOutput: effectiveRawOutput } : {}),
              ...(grepZeroMatchQuery !== undefined ? { grepZeroMatchQuery } : {}),
              ...(output.images && output.images.length > 0 ? { images: output.images } : {}),
              ...(persistedDiff !== undefined ? { diff: persistedDiff } : {})
            }
          }
        })
      }

      const roundExecutor = new StreamingToolExecutor<ExecutedToolCallRecord>({
        maxConcurrency: MAX_TOOL_CONCURRENCY,
        turnSignal: options.signal,
        makeStartEvent: ({ call, index, metadata }) =>
          ChatTurnEvent.cases.ToolCallStart.make({
            id:
              metadata.callId ??
              makeToolCallId(
                call.id.trim().length > 0 ? call.id : `call_${turnNumber}_${round + 1}_${index}`
              ),
            turnId,
            name: call.name,
            summary: metadata.summary ?? "",
            rawArgs: call.arguments
          }),
        makeCancelledOutcome: ({ call, index, metadata, reason }) => {
          const callId =
            metadata.callId ??
            makeToolCallId(
              call.id.trim().length > 0 ? call.id : `call_${turnNumber}_${round + 1}_${index}`
            )
          const summary = metadata.summary ?? ""
          const event = ChatTurnEvent.cases.ToolCallResult.make({
            id: callId,
            turnId,
            name: call.name,
            summary,
            preview: "aborted",
            ok: false,
            durationMs: 0
          })
          return {
            events: [event],
            result: {
              call,
              effectiveName: call.name,
              effectiveRawArgs: call.arguments,
              summary,
              deduped: false,
              mutated: false,
              ok: false,
              preview: "aborted",
              durationMs: 0,
              content: `Aborted ${call.name} (${reason}).`
            }
          }
        },
        execute: executeSingleCall
      })

      const earlyFinishedRecords: Array<ExecutedToolCallRecord> = []
      const drainEarlyFinished = (): Array<ChatTurnEvent> => {
        const out: Array<ChatTurnEvent> = []
        for (const finished of roundExecutor.takeFinishedResults()) {
          earlyFinishedRecords.push(finished.result)
          out.push(...finished.events)
        }
        return out
      }

      if (round === 0) {
        const sysMsg = turnMessages[0]?.role === "system" ? turnMessages[0].content : ""
        this.promptCacheTracker.recordTurn({
          model: activeTurnEndpoint.model,
          systemPrompt: typeof sysMsg === "string" ? sysMsg : "",
          tools: wireTools,
          messages: turnMessages
        })
      }

      const effectiveWireTools =
        consecutiveRoundOverflowAttempts >= 3 && wireTools.length > 6
          ? wireTools.filter((t) =>
              ["bash", "read", "edit", "write", "glob", "grep"].includes(t.name)
            )
          : wireTools
      inFlightPartialText = ""
      inFlightPartialReasoning = ""
      inFlightPartialToolCalls = []
      const effectiveRoundSignal: AbortSignal | undefined =
        this.apiTimeoutMs !== undefined && this.apiTimeoutMs > 0
          ? options.signal
            ? AbortSignal.any([options.signal, AbortSignal.timeout(this.apiTimeoutMs)])
            : AbortSignal.timeout(this.apiTimeoutMs)
          : options.signal
      const modelStream = streamChatTurn(activeTurnEndpoint, turnMessages, {
        tools: effectiveWireTools.length > 0 ? effectiveWireTools : wireTools,
        toolChoice,
        decoderHarness: this.decoderHarness,
        reasoningEffort: effectiveEffort,
        workspaceSnippets,
        sessionId: this.transcript?.sessionId ?? this.workspaceSessionId,
        retry: this.getRetryOptionsForEndpoint(activeTurnEndpoint),
        signal: effectiveRoundSignal,
        fetchImpl: options.fetchImpl
      }).pipe(
        Stream.flatMap((event): Stream.Stream<ChatTurnEvent> => {
          if (ChatTurnEvent.guards.Delta(event)) {
            inFlightPartialText += event.text
          } else if (ChatTurnEvent.guards.ReasoningDelta(event)) {
            inFlightPartialReasoning += event.text
          }
          if (ChatTurnEvent.guards.Done(event)) {
            consecutiveRoundOverflowAttempts = 0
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
            return Stream.empty
          }
          if (ChatTurnEvent.guards.ToolCallReady(event)) {
            inFlightPartialToolCalls.push(event.call)
            if (canExecuteToolsThisRound) {
              const meta = classifyToolCallForExecutor(event.call, roundExecutor.size())
              roundExecutor.addTool(event.call, meta)
            }
            const early = drainEarlyFinished()
            return early.length > 0 ? Stream.fromIterable(early) : Stream.empty
          }
          const early = canExecuteToolsThisRound ? drainEarlyFinished() : []
          return early.length > 0 ? Stream.fromIterable([...early, event]) : Stream.make(event)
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
          if (done.usage.inputTokens > 0) {
            lastReportedPromptTokens = done.usage.inputTokens
            charsAtLastUsageReport = estimateHistoryChars(turnMessages)
            this.lastObservedContextTokens =
              done.usage.inputTokens + Math.max(0, done.usage.outputTokens)
            this.lastObservedContextChars = charsAtLastUsageReport
          }
          if (done.usage.cachedInputTokens !== undefined) {
            sawCachedInput = true
            totalCachedInput += done.usage.cachedInputTokens
          }
          const costEntry = this.costLedger.recordUsage({
            model: activeTurnEndpoint.model,
            provider: activeTurnEndpoint.provider,
            inputTokens: done.usage.inputTokens,
            cachedInputTokens: done.usage.cachedInputTokens,
            outputTokens: done.usage.outputTokens
          })
          if (this.otelExporter.enabled) {
            this.otelExporter.recordSpan({
              name: "psionic.model.round",
              status: "ok",
              attributes: {
                "psionic.model": activeTurnEndpoint.model,
                "psionic.provider": activeTurnEndpoint.provider,
                "psionic.turn": turnNumber,
                "psionic.round": round + 1,
                "gen_ai.usage.input_tokens": done.usage.inputTokens,
                "gen_ai.usage.output_tokens": done.usage.outputTokens
              }
            })
            this.otelExporter.recordMetric({
              name: "psionic.tokens.input",
              value: done.usage.inputTokens,
              unit: "tokens",
              attributes: { model: activeTurnEndpoint.model, provider: activeTurnEndpoint.provider }
            })
            this.otelExporter.recordMetric({
              name: "psionic.tokens.output",
              value: done.usage.outputTokens,
              unit: "tokens",
              attributes: { model: activeTurnEndpoint.model, provider: activeTurnEndpoint.provider }
            })
            this.otelExporter.recordMetric({
              name: "psionic.cost.usd",
              value: costEntry.estimatedUsd,
              unit: "USD",
              kind: "gauge",
              attributes: { model: activeTurnEndpoint.model, provider: activeTurnEndpoint.provider }
            })
            void this.otelExporter.flush()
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
          // Malformed / empty post-tool round recovery: when a local model emits a
          // truncated XML tool-call fragment (`</parameter></function></tool_call>`) inside
          // reasoning or text with zero executable tool calls, or returns an empty reply
          // immediately after a tool result, nudge and retry up to 2x instead of ending
          // the turn on stale `lastNonEmptyText`.
          const leakedInReasoning = hasMalformedToolCallLeak(done.reasoning)
          const leakedInText = hasMalformedToolCallLeak(done.text)
          const emptyAfterToolRound =
            done.text.trim().length === 0 && (round > 0 || leakedInReasoning)
          if (
            done.toolCalls.length === 0 &&
            synthesisMode === "normal" &&
            !options.signal?.aborted &&
            emptyOrMalformedRetries < 2 &&
            (emptyAfterToolRound || leakedInText)
          ) {
            emptyOrMalformedRetries += 1
            turnMessages.push({
              role: "user",
              content:
                leakedInReasoning || leakedInText
                  ? "Your previous response emitted a malformed or truncated tool-call fragment with no executable tool call. Do not emit raw XML tool tags in thinking or prose; invoke the next complete tool call immediately to finish the user's request, or give a concise final answer if all requested work is complete."
                  : "Your previous response was empty after the tool result. Continue the user's request by invoking the next needed tool immediately, or provide a clear final summary if the work is complete."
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
            (containerFileWrites > 0 || selftestTelemetry.snapshot().filesEdited.length > 0) &&
            containerVerifyRepairPasses < 2 &&
            tbenchCapabilities.tacticEnablesVerifyRepair(this.containerTacticProfile) &&
            this.decisionSettings.enabled
          ) {
            const activeBinding = this.containerBinding
            const assistantSnapshot = done.text.trim().length > 0 ? done.text : lastNonEmptyText
            const preFinishSnap = selftestTelemetry.snapshot()
            return Stream.unwrap(
              Effect.gen(function* () {
                const evidence = yield* Effect.promise(() =>
                  tbenchCapabilities.collectContainerVerificationEvidence(
                    activeBinding,
                    [...preFinishSnap.filesEdited],
                    preFinishSnap.latestTestOutput
                  )
                )
                const dedupOut = yield* tbenchCapabilities.judgeContainerRequirementsWithDedup(
                  activeDecisionEndpointForTurn,
                  {
                    rawPrompt: userPrompt,
                    assistantFinalText: assistantSnapshot,
                    evidence,
                    repairPass: containerVerifyRepairPasses,
                    maxRepairPasses: 2,
                    roundsSinceLastAppEdit: preFinishSnap.roundsSinceLastAppEdit,
                    suppressSelftestProliferation: preFinishSnap.suppressTmpSelftestUntilAppEdit
                  },
                  verifyJudgeDedupState,
                  sessionSelf.decisionSettings,
                  sessionSelf.decisionStore
                )
                const judge = dedupOut.result
                const remSuffix =
                  effectiveTurnBudgetMs !== undefined
                    ? ` · rem=${Math.round(Math.max(0, effectiveTurnBudgetMs - (Date.now() - turnStartedAtMs)) / 1000)}s`
                    : ""
                const noticeEvent =
                  !dedupOut.skippedDuplicate && !judge.fallback
                    ? ChatTurnEvent.cases.SystemOneNotice.make({
                        component: "verify_judge",
                        summary: judge.allSatisfied
                          ? `Verified ${judge.verdicts.length}/${judge.verdicts.length} container requirements (diff=${dedupOut.diffHash}${remSuffix}).`
                          : `Flagged ${judge.failedRequirements.length}/${judge.verdicts.length} unsatisfied requirements (diff=${dedupOut.diffHash}${remSuffix}) -> repair pass ${containerVerifyRepairPasses + 1}/2.`,
                        latencyMs: judge.latencyMs,
                        fallback: false
                      })
                    : undefined

                if (!dedupOut.skippedDuplicate && judge.shouldRepair && judge.repairPrompt) {
                  containerVerifyRepairPasses += 1
                  selftestTelemetry.markSuppressTmpSelftestUntilAppEdit()
                  let repairContent = judge.repairPrompt

                  // Tactic C (`hybrid-delegate`): if local PQ4A still failed after repair pass 1
                  // (or hit persistent failures across >= 2 requirements with >= 3 rounds since app edit)
                  // and Nemotron flags `shouldEscalateDiagnose`, dispatch ONE read-only Cloud Neon
                  // diagnosis subagent over the container files + failing requirements, then let
                  // local PQ4A execute the edits and verify.
                  const persistentMultiReqFailure =
                    judge.failedRequirements.length >= 2 &&
                    preFinishSnap.roundsSinceLastAppEdit >= 3
                  if (
                    cloudCapabilities.cloudEnabled &&
                    tbenchCapabilities.tacticEnablesHybridDelegate(
                      sessionSelf.containerTacticProfile
                    ) &&
                    (containerVerifyRepairPasses >= 2 || persistentMultiReqFailure) &&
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
                if (sessionSelf.activeTurnMessages === turnMessages) {
                  sessionSelf.activeTurnMessages = undefined
                  sessionSelf.activeTurnUsageReader = undefined
                }
                sessionSelf.turns += 1
                if (sessionSelf.depth === 0) {
                  sessionSelf.turnSnapshots.finishTurn(turnNumber)
                }
                if (sawUsage) {
                  sessionSelf.totalInputTokens += totalInput
                  sessionSelf.totalOutputTokens += totalOutput
                  if (sawCachedInput) {
                    sessionSelf.totalCachedInputTokens += totalCachedInput
                  }
                }
                const finalDone: {
                  turnId: TurnId
                  text: string
                  reasoning: string
                  usage?: ChatUsage
                  metrics?: ChatTurnMetrics
                } = { turnId, text: finalText, reasoning: done.reasoning }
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
                  turnId,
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

          const rawFinalText = done.text.trim().length > 0 ? done.text : lastNonEmptyText
          const finalText = hasMalformedToolCallLeak(rawFinalText)
            ? stripMalformedToolCallTags(rawFinalText)
            : rawFinalText
          const cleanFinalReasoning = hasMalformedToolCallLeak(done.reasoning)
            ? stripMalformedToolCallTags(done.reasoning)
            : done.reasoning
          const finalizeTurnAndEmitDone = (): Stream.Stream<ChatTurnEvent, ChatProviderError> => {
            const assistantEntry: ChatMessage = {
              role: "assistant",
              content: finalText,
              ...(cleanFinalReasoning.length > 0 ? { reasoningContent: cleanFinalReasoning } : {}),
              ...(done.thoughtSignature ? { thoughtSignature: done.thoughtSignature } : {}),
              ...(done.thoughtSignatureModelId
                ? { thoughtSignatureModelId: done.thoughtSignatureModelId }
                : {})
            }
            newHistoryEntries.push(assistantEntry)
            inFlightPartialText = ""
            inFlightPartialReasoning = ""
            inFlightPartialToolCalls = []
            this.history.push(...newHistoryEntries)
            this.microCompactState.markTurnCompleted(Date.now())
            if (this.activeTurnMessages === turnMessages) {
              this.activeTurnMessages = undefined
              this.activeTurnUsageReader = undefined
            }
            this.turns += 1
            if (this.depth === 0) {
              this.turnSnapshots.finishTurn(turnNumber)
            }
            if (this.speculativeCompaction.enabled && this.history.length >= 2) {
              const postTurnWindow =
                this.contextWindowTokensOverride ??
                resolveModelContextWindowTokens(activeTurnEndpoint)
              const postTurnTokens = estimateHistoryTokens([
                { role: "system", content: this.getSystemPrompt() },
                ...this.history
              ])
              const postTurnRatio = postTurnWindow > 0 ? postTurnTokens / postTurnWindow : 0
              if (
                postTurnRatio >= this.speculativeCompaction.startRatio &&
                postTurnRatio < this.speculativeCompaction.persistRatio
              ) {
                this.speculativeCompaction.evaluateStep({
                  sessionId: this.workspaceSessionId,
                  historyMessages: this.history,
                  estimatedPromptTokens: postTurnTokens,
                  contextWindowTokens: postTurnWindow,
                  cwd: this.cwd,
                  pinnedUserGoal: this.goalStore.getGoal()?.objective
                })
              } else {
                this.speculativeCompaction.validatePrefixOrDiscard(
                  this.workspaceSessionId,
                  this.history
                )
              }
            }
            if (sawUsage) {
              this.totalInputTokens += totalInput
              this.totalOutputTokens += totalOutput
              if (sawCachedInput) {
                this.totalCachedInputTokens += totalCachedInput
              }
            }
            interface FinalDoneFields {
              turnId: TurnId
              text: string
              reasoning: string
              usage?: ChatUsage
              metrics?: ChatTurnMetrics
            }
            const finalDone: FinalDoneFields = {
              turnId,
              text: finalText,
              reasoning: cleanFinalReasoning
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
              turnId,
              text: finalText,
              reasoning: cleanFinalReasoning,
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
            const shouldScheduleSystemOneReview =
              this.depth === 0 &&
              this.containerBinding === null &&
              hadMutationThisTurn &&
              (this.enableBackgroundReviews === true ||
                (this.enableBackgroundReviews !== false && this.decisionSettings.enabled))
            if (shouldScheduleSystemOneReview) {
              const changedFiles = [...selftestTelemetry.snapshot().filesEdited]
              const reviewCwd = this.cwd
              const reviewDecisionEndpoint = activeDecisionEndpointForTurn
              const reviewDecisionSettings = this.decisionSettings
              const reviewDecisionStore = this.decisionStore
              const reviewBriefing = this.lastTurnBriefing
              const turnErrorSummary = hadToolErrorThisTurn ? lastToolErrorSummary : ""
              const turnFixSummary = finalText.slice(0, 180) || "Resolved via workspace edits"
              this.taskRuntime.launchEffectTask({
                kind: "systemone_review",
                label: `Diff risk review (${changedFiles.length} file${changedFiles.length === 1 ? "" : "s"})`,
                ownerAgentId: this.agentId,
                run: ({ appendOutput }) =>
                  Effect.gen(function* () {
                    let diffText = ""
                    try {
                      const args =
                        changedFiles.length > 0
                          ? ["diff", "--", ...changedFiles.slice(0, 12)]
                          : ["diff"]
                      diffText = execFileSync("git", args, {
                        cwd: reviewCwd,
                        encoding: "utf8",
                        timeout: 2_000,
                        stdio: ["ignore", "pipe", "ignore"]
                      }).slice(0, 4_000)
                    } catch {
                      // Workspace may not be a git repository; fall back to changed file manifest
                    }
                    if (diffText.trim().length === 0) {
                      diffText = `Changed files: ${changedFiles.join(", ") || "(workspace mutation)"}`
                    }
                    const review = yield* runBackgroundDiffRiskReview(
                      reviewDecisionEndpoint,
                      {
                        diffText,
                        changedFiles,
                        briefing: reviewBriefing
                      },
                      reviewDecisionSettings,
                      reviewDecisionStore
                    )
                    appendOutput(`${review.summary}\n`)
                    const gotcha =
                      turnErrorSummary.length > 0
                        ? harvestGotchaCandidate({
                            failureSummary: turnErrorSummary,
                            fixSummary: turnFixSummary,
                            targetFiles: changedFiles
                          })
                        : undefined
                    if (gotcha) {
                      appendOutput(`Gotcha candidate:\n${gotcha.markdownEntry}\n`)
                    }
                    return {
                      ok: true,
                      suppressNotification: !review.flagged && gotcha === undefined
                    }
                  })
              })
            }
            if (
              this.enableMemoryExtraction &&
              !this.settingsCascade.bareIsolation.skipAutoMemory &&
              !this.taskRuntime.isDisposed()
            ) {
              const turnSummary = {
                userPrompt,
                assistantResponse: finalText,
                sessionId: this.workspaceSessionId,
                turnNumber,
                editedFiles: [...selftestTelemetry.snapshot().filesEdited],
                hadToolError: hadToolErrorThisTurn
              }
              if (this.enableLocalLlmMemory || this.localLlmMemoryCaller !== undefined) {
                scheduleTurnMemoryExtractionWithLocalLlm(this.taskRuntime, turnSummary, {
                  memoryStore: this.memoryStore,
                  ownerAgentId: this.agentId,
                  endpoint: this.localLlmMemoryCaller ? undefined : this.endpoint,
                  callLocalLlm: this.localLlmMemoryCaller,
                  retryOptions: this.getBackgroundRetryOptions()
                })
              } else {
                scheduleTurnMemoryExtraction(this.taskRuntime, turnSummary, {
                  memoryStore: this.memoryStore,
                  ownerAgentId: this.agentId
                })
              }
            }
            if (
              this.enableMemoryConsolidation &&
              !this.settingsCascade.bareIsolation.skipAutoMemory &&
              !this.taskRuntime.isDisposed()
            ) {
              try {
                if (
                  !this.recordedMemorySessionActivity &&
                  this.memoryStore.listActiveFacts().length > 0
                ) {
                  this.recordedMemorySessionActivity = true
                  this.memoryConsolidator.recordSessionActivity(this.workspaceSessionId)
                }
                if (this.memoryConsolidator.isEligibleForConsolidation()) {
                  scheduleBackgroundConsolidation(this.taskRuntime, this.memoryConsolidator, {
                    ownerAgentId: this.agentId
                  })
                }
              } catch {
                // Best-effort non-blocking consolidation scheduling
              }
            }
            return Stream.make(ChatTurnEvent.cases.Done.make(finalDone))
          }

          if (!options.signal?.aborted && this.hookRunner.hasHooksForEvent("Stop")) {
            return Stream.unwrap(
              Effect.gen(function* () {
                const stopHookRes = yield* sessionSelf.dispatchHook(
                  {
                    ...sessionSelf.buildHookBaseFields(turnId),
                    event: "Stop",
                    turn: turnNumber,
                    text: finalText,
                    stopHookActive,
                    rounds: round + 1
                  },
                  {
                    endpoint: activeTurnEndpoint,
                    fetchImpl: options.fetchImpl,
                    signal: options.signal
                  }
                )
                const stopBlocked =
                  stopHookRes.composed.decision === "deny" || !stopHookRes.composed.continue
                if (stopBlocked && !stopHookActive) {
                  stopHookActive = true
                  if (finalText.trim().length > 0) {
                    const prevAssist: ChatMessage = { role: "assistant", content: finalText }
                    turnMessages.push(prevAssist)
                    newHistoryEntries.push(prevAssist)
                  }
                  const continuationPrompt =
                    stopHookRes.composed.reason ??
                    stopHookRes.composed.additionalContext ??
                    "Stop hook requested continuation before finishing."
                  const followUpMsg: ChatMessage = {
                    role: "user",
                    content: continuationPrompt
                  }
                  turnMessages.push(followUpMsg)
                  newHistoryEntries.push(followUpMsg)
                  return Stream.suspend(() => runRound(round + 1, "normal"))
                }
                return finalizeTurnAndEmitDone()
              })
            )
          }

          return finalizeTurnAndEmitDone()
        }

        // Clear one-shot retry effort step-down once a round successfully emits tool calls.
        retryEffortOverride = undefined
        // Only enforce a round ceiling if an explicit finite `maxToolRounds` was configured.
        // By default (`Number.POSITIVE_INFINITY`), both main sessions and subagents run until completion.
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
        inFlightPartialText = ""
        inFlightPartialReasoning = ""
        inFlightPartialToolCalls = []

        let nextSynthesisMode: "normal" | "notice" =
          round + 1 >= effectiveMaxRounds ? "notice" : "normal"
        const transcript = this.transcript
        const workspaceContext = this.workspaceContext
        const workspaceSessionId = this.workspaceSessionId
        const spillSessionId = this.transcript?.sessionId ?? this.spillSessionId
        const spillBaseTmpDir = this.spillBaseTmpDir
        const contentReplacementState = this.contentReplacementState
        const activeEndpoint = this.endpoint
        const cloudApiKey = this.cloudAuth?.accessToken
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
                // Freeze parent prompt + conversation snapshot once per tool batch so all parallel
                // `subagent_type: "fork"` siblings share a 100% byte-identical prefix.
                roundForkSnapshot = {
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
                  const parsed = parseJsonArgsStrict(permTarget.effectiveRawArgs)
                  const inputReadOnly = permTarget.effectiveTool.isReadOnly(
                    parsed.ok ? parsed.value : undefined
                  )
                  return isMutatingToolName(permTarget.effectiveName, inputReadOnly)
                })
                const activeDecisionEndpoint =
                  decisionSettings.enabled && (hasMutatingCall || consecutiveToolErrors >= 1)
                    ? yield* resolveActiveDecisionEndpoint(decisionSettings, {
                        cloudApiKey
                      })
                    : undefined
                if (activeDecisionEndpoint) {
                  roundDecisionEndpoint = activeDecisionEndpoint
                  setLastDecisionEndpoint(activeDecisionEndpoint)
                }

                // Reconcile any tool calls from Done.toolCalls not already dispatched mid-stream,
                // mark the stream complete so deferred mutating/approval/fork tools can start,
                // and drain all remaining buffered events + results in strict arrival order.
                roundExecutor.reconcile(done.toolCalls, classifyToolCallForExecutor)
                roundExecutor.markStreamComplete()

                const remainingRecords: Array<ExecutedToolCallRecord> = []
                yield* Effect.promise(async () => {
                  for await (const finished of roundExecutor.getRemainingResults()) {
                    for (const ev of finished.events) {
                      Queue.offerUnsafe(queue, ev)
                    }
                    remainingRecords.push(finished.result)
                  }
                })

                const results: Array<ExecutedToolCallRecord> = [
                  ...earlyFinishedRecords,
                  ...remainingRecords
                ]
                for (const k of roundExecutedCalls) {
                  executedCalls.add(k)
                }
                for (const [q, prev] of roundExhaustiveUnfilteredGreps) {
                  exhaustiveUnfilteredGreps.set(q, prev)
                }
                roundCommitted = true

                const allDeduped = results.length > 0 && results.every((r) => r.deduped)
                if (allDeduped) {
                  nextSynthesisMode = "notice"
                  if (isLocalPsionicQwen4Endpoint(activeTurnEndpoint)) {
                    loopBreakEffortOverride = "medium"
                  }
                }
                let workspaceDirty = false
                let roundHadReadOrSearch = false
                let roundMutated = false
                let roundBashFailed = false
                let roundRemainingChars = DEFAULT_ROUND_AGGREGATE_OUTPUT_CHARS
                for (let resultIdx = 0; resultIdx < results.length; resultIdx += 1) {
                  const r = results[resultIdx]!
                  let resultContent = r.content
                  if (r.grepZeroMatchQuery !== undefined) {
                    const count = (zeroMatchQueries.get(r.grepZeroMatchQuery) ?? 0) + 1
                    zeroMatchQueries.set(r.grepZeroMatchQuery, count)
                    if (count >= ZERO_MATCH_WARN_THRESHOLD) {
                      resultContent +=
                        `\nNote: '${r.grepZeroMatchQuery}' returned 0 matches across ${count} searches in ${toolContext.cwd}. ` +
                        "Stop repeating this search and report what you found (or that it is absent from this checkout)."
                    }
                  }
                  const isContainerHandledOutput =
                    sessionSelf.containerBinding !== null &&
                    (r.effectiveName === "bash" ||
                      r.effectiveName === "read" ||
                      r.effectiveName === tbenchCapabilities.readImageToolName ||
                      r.effectiveName === tbenchCapabilities.visualCaptureToolName ||
                      r.effectiveName === tbenchCapabilities.visualActionToolName ||
                      r.effectiveName === "grep" ||
                      r.effectiveName === "glob" ||
                      r.effectiveName === "list" ||
                      r.effectiveName === "write" ||
                      r.effectiveName === "edit")
                  const isReadLikeSpillExempt =
                    r.effectiveName === "read" ||
                    r.effectiveName === NOTEBOOK_READ_TOOL_NAME ||
                    r.effectiveName === READ_PDF_TOOL_NAME
                  if (!r.deduped && !isContainerHandledOutput && !isReadLikeSpillExempt) {
                    const spillSource =
                      r.rawOutput !== undefined && resultContent === r.content
                        ? r.rawOutput
                        : resultContent
                    try {
                      const spillRes = spillToolOutputIfNeeded({
                        toolCallId: r.call.id,
                        toolName: r.effectiveName,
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
                  if (!r.deduped && r.call.name !== tbenchCapabilities.visualCaptureToolName) {
                    const repeatKey = `${r.call.name}:${canonicalizeToolArgs(r.call.name, r.call.arguments)}`
                    const outputHash = hashToolResultForLoopDetection(r.content)
                    const prior = repeatedToolCalls.get(repeatKey)
                    if (prior && prior.lastOutputHash === outputHash) {
                      const nextCount = prior.count + 1
                      repeatedToolCalls.set(repeatKey, {
                        count: nextCount,
                        lastOutputHash: outputHash,
                        lastOutputPreview: r.content.slice(0, 420)
                      })
                      resultContent +=
                        `\nNote: Repeated identical tool call detected (${nextCount}× with unchanged output). ` +
                        "Do not run this exact call again — use the output above to take the next concrete action or answer the user."
                      if (isLocalPsionicQwen4Endpoint(activeTurnEndpoint)) {
                        loopBreakEffortOverride = "medium"
                      }
                    } else {
                      repeatedToolCalls.set(repeatKey, {
                        count: 1,
                        lastOutputHash: outputHash,
                        lastOutputPreview: r.content.slice(0, 420)
                      })
                    }
                  }
                  if (
                    r.effectiveName === "read" ||
                    r.effectiveName === NOTEBOOK_READ_TOOL_NAME ||
                    r.effectiveName === READ_PDF_TOOL_NAME ||
                    r.effectiveName === tbenchCapabilities.readImageToolName ||
                    r.effectiveName === tbenchCapabilities.visualCaptureToolName ||
                    r.effectiveName === "grep" ||
                    r.effectiveName === "glob" ||
                    r.effectiveName === "list" ||
                    r.effectiveName === LSP_TOOL_NAME
                  ) {
                    roundHadReadOrSearch = true
                  }
                  if (r.mutated && r.ok) {
                    roundMutated = true
                    hadMutationThisTurn = true
                  }
                  if (r.effectiveName === "bash" && !r.ok) {
                    roundBashFailed = true
                  }
                  if (r.ok) {
                    consecutiveToolErrors = 0
                    if (
                      isLocalPsionicQwen4Endpoint(activeEndpoint) &&
                      (r.effectiveName === "read" ||
                        r.effectiveName === "edit" ||
                        r.effectiveName === "write")
                    ) {
                      let parsedInput: unknown
                      try {
                        parsedInput = JSON.parse(r.effectiveRawArgs)
                      } catch {
                        parsedInput = undefined
                      }
                      if (
                        workspaceContext.recordToolCompletion(workspaceSessionId, {
                          tool: r.effectiveName,
                          input: parsedInput,
                          result: r.content
                        })
                      ) {
                        workspaceDirty = true
                      }
                    }
                  } else {
                    consecutiveToolErrors += 1
                    hadToolErrorThisTurn = true
                    lastToolErrorSummary = `${r.call.name}(${r.summary}): ${r.preview}`.slice(0, 140)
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
                    turnId,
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
                      : {}),
                    ...(r.diff !== undefined ? { diff: r.diff } : {})
                  })
                  transcriptRecordedToolCallIds.add(r.call.id)
                  const toolMsgImages =
                    r.images && r.images.length > 0
                      ? r.images.map((img) => ({
                          mediaType: img.mediaType,
                          dataBase64: img.dataBase64,
                          ...(img.label !== undefined ? { label: img.label } : {})
                        }))
                      : undefined
                  const toolMsg: ChatMessage = {
                    role: "tool",
                    content: resultContent,
                    toolCallId: r.call.id,
                    toolName: r.call.name,
                    ...(toolMsgImages ? { images: toolMsgImages } : {})
                  }
                  turnMessages.push(toolMsg)
                  newHistoryEntries.push(toolMsg)
                }
                if (results.length > 0 && sessionSelf.hookRunner.hasHooksForEvent("PostToolBatch")) {
                  const postBatchRes = yield* sessionSelf.dispatchHook(
                    {
                      ...sessionSelf.buildHookBaseFields(turnId),
                      event: "PostToolBatch",
                      round: round + 1,
                      results: results.map((r) => ({
                        toolName: r.call.name,
                        toolCallId: r.call.id,
                        ok: r.ok,
                        preview: r.preview,
                        mutated: r.mutated,
                        durationMs: r.durationMs
                      })),
                      totalCount: results.length,
                      failureCount: results.filter((r) => !r.ok).length
                    },
                    {
                      endpoint: activeTurnEndpoint,
                      fetchImpl: options.fetchImpl,
                      signal: options.signal
                    }
                  )
                  if (postBatchRes.composed.additionalContext && turnMessages.length > 0) {
                    const lastIdx = turnMessages.length - 1
                    const prevMsg = turnMessages[lastIdx]
                    if (prevMsg && prevMsg.role === "tool") {
                      turnMessages[lastIdx] = {
                        ...prevMsg,
                        content: `${prevMsg.content}\n\n${postBatchRes.composed.additionalContext}`
                      }
                    }
                  }
                }
                lastRoundHadReadOrSearch = roundHadReadOrSearch
                lastRoundMutated = roundMutated
                lastRoundBashFailed = roundBashFailed
                // Track per-file edits, reusable self-tests, elapsed budget, and recent tool labels for Nemotron tactics
                for (const r of results) {
                  totalToolsExecuted += 1
                  recentToolLabels.push(`${r.call.name}(${r.summary.slice(0, 48)})${r.ok ? "" : ":ERR"}`)
                  if (recentToolLabels.length > 16) recentToolLabels.shift()
                }
                const roundTelemetry = selftestTelemetry.recordRound(
                  results.map((r) => ({
                    toolName: r.call.name,
                    rawArgs: r.call.arguments,
                    summary: r.summary,
                    ok: r.ok,
                    mutated: r.mutated,
                    content: r.content
                  }))
                )
                const telemetrySnap = selftestTelemetry.snapshot()
                if (roundMutated) {
                  containerFileWrites += 1
                  consecutiveReadOnlyRounds = 0
                } else {
                  consecutiveReadOnlyRounds += 1
                }
                const elapsedFraction = tbenchCapabilities.computeElapsedFraction({
                  elapsedMs: Date.now() - turnStartedAtMs,
                  turnBudgetMs: effectiveTurnBudgetMs,
                  round: round + 1,
                  effectiveMaxRounds
                })
                const phaseObservation: ContainerPhaseObservation = {
                  taskSummary: taskSummaryForTactics,
                  round: round + 1,
                  stepZeroInlined,
                  filesEdited: telemetrySnap.filesEdited,
                  editCountsByFile: telemetrySnap.editCountsByFile,
                  consecutiveReadOnlyRounds,
                  consecutiveErrors: consecutiveToolErrors,
                  recentTools: recentToolLabels,
                  hasRunSelfTest: telemetrySnap.hasRunSelfTest,
                  lastToolOk: results.every((r) => r.ok),
                  selftestScriptsWritten: telemetrySnap.selftestScriptsWritten,
                  selftestPasses: telemetrySnap.selftestPasses,
                  roundsSinceLastAppEdit: telemetrySnap.roundsSinceLastAppEdit,
                  elapsedFraction,
                  consecutiveIdenticalSelftestFailures:
                    telemetrySnap.consecutiveIdenticalSelftestFailures
                }
                const detWrapUp =
                  tbenchCapabilities.evaluateDeterministicWrapUpSignal(phaseObservation)
                // Tactic A (`phase-effort`): Nemotron-3.5-Decision-8B inflection monitor with strict
                // 4-round cooldown so total overhead stays < 5s and local PQ4A keeps fast `low` throughput.
                const maxSingleFileEdits = Math.max(0, ...Object.values(telemetrySnap.editCountsByFile))
                const cooldownReady = round - lastPhaseTacticRound >= 4
                const wrapUpCooldownReady = detWrapUp.selftestThrash && round - lastPhaseTacticRound >= 2
                const selftestThrashCandidate =
                  telemetrySnap.filesEdited.length > 0 &&
                  (detWrapUp.selftestThrash ||
                    (telemetrySnap.selftestScriptsWritten >= 2 &&
                      telemetrySnap.roundsSinceLastAppEdit >= 3) ||
                    (telemetrySnap.selftestPasses >= 2 &&
                      telemetrySnap.roundsSinceLastAppEdit >= 3) ||
                    (elapsedFraction >= 0.65 && telemetrySnap.hasRunSelfTest))
                const shouldRunPhaseTactic =
                  sessionSelf.containerBinding !== null &&
                  tbenchCapabilities.tacticEnablesPhaseEffort(sessionSelf.containerTacticProfile) &&
                  (wrapUpCooldownReady ||
                    (cooldownReady &&
                      ((containerFileWrites === 0 && consecutiveReadOnlyRounds >= 4) ||
                        (maxSingleFileEdits >= 3 && !telemetrySnap.hasRunSelfTest) ||
                        selftestThrashCandidate ||
                        roundBashFailed ||
                        (round + 1) % 6 === 0)))
                let tacticDecision: ContainerPhaseDecision | undefined
                if (shouldRunPhaseTactic) {
                  lastPhaseTacticRound = round
                  tacticDecision = yield* tbenchCapabilities.evaluateContainerPhaseTactic(
                    activeDecisionEndpointForTurn,
                    phaseObservation,
                    sessionSelf.decisionSettings,
                    sessionSelf.decisionStore
                  )
                  if (tacticDecision.recommendedEffort !== "low") {
                    nemotronEffortOverride = tacticDecision.recommendedEffort
                  }
                  if (!tacticDecision.fallback || tacticDecision.selftestThrash) {
                    Queue.offerUnsafe(
                      queue,
                      ChatTurnEvent.cases.SystemOneNotice.make({
                        component: "monitor_signal",
                        summary: `Nemotron tactic: effort=${tacticDecision.recommendedEffort}${tacticDecision.pivotToEdit ? " · pivot_to_edit" : ""}${tacticDecision.editThrash ? " · break_edit_thrash" : ""}${tacticDecision.needsFullSelftest ? " · write_selftest" : ""}${tacticDecision.selftestThrash ? ` · wrapup(${tacticDecision.wrapUpTrigger}, passes=${telemetrySnap.selftestPasses}, sinceEdit=${telemetrySnap.roundsSinceLastAppEdit}, elapsed=${Math.round(elapsedFraction * 100)}%)` : ""}`,
                        latencyMs: tacticDecision.latencyMs,
                        fallback: tacticDecision.fallback
                      })
                    )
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

                const phaseWrapUpTriggered =
                  tacticDecision?.selftestThrash === true || detWrapUp.selftestThrash
                // In-loop Tactic B + C audit: triggers immediately on selftest thrash / wrap-up
                // signal, at elapsedFraction >= 0.65, or at tool 12 once target files have been edited,
                // opening the pre-finish repair window with clock left and skipping duplicate diffs.
                const inLoopAuditDue =
                  sessionSelf.containerBinding !== null &&
                  telemetrySnap.filesEdited.length > 0 &&
                  tbenchCapabilities.tacticEnablesVerifyRepair(sessionSelf.containerTacticProfile) &&
                  sessionSelf.decisionSettings.enabled &&
                  verifyJudgeDedupState.auditPassesUsed < verifyJudgeDedupState.maxAuditPasses &&
                  containerVerifyRepairPasses < 2 &&
                  turnMessages.length > 0 &&
                  (phaseWrapUpTriggered ||
                    (!midTurnAuditDone && elapsedFraction >= 0.65) ||
                    (!midTurnAuditDone && totalToolsExecuted >= 12))

                if (
                  tacticDecision?.deterministicCue &&
                  !(tacticDecision.selftestThrash && inLoopAuditDue) &&
                  turnMessages.length > 0
                ) {
                  const lastIdx = turnMessages.length - 1
                  const prevMsg = turnMessages[lastIdx]
                  if (prevMsg && prevMsg.role === "tool") {
                    turnMessages[lastIdx] = {
                      ...prevMsg,
                      content: `${prevMsg.content}\n\n${tacticDecision.deterministicCue}`
                    }
                  }
                }

                if (inLoopAuditDue) {
                  midTurnAuditDone = true
                  const activeBinding = sessionSelf.containerBinding
                  if (activeBinding) {
                    const evidence = yield* Effect.promise(() =>
                      tbenchCapabilities.collectContainerVerificationEvidence(
                        activeBinding,
                        [...telemetrySnap.filesEdited],
                        telemetrySnap.latestTestOutput
                      )
                    )
                    const dedupOut = yield* tbenchCapabilities.judgeContainerRequirementsWithDedup(
                      activeDecisionEndpointForTurn,
                      {
                        rawPrompt: userPrompt,
                        assistantFinalText: lastNonEmptyText,
                        evidence,
                        repairPass: containerVerifyRepairPasses,
                        maxRepairPasses: 2,
                        roundsSinceLastAppEdit: telemetrySnap.roundsSinceLastAppEdit,
                        suppressSelftestProliferation:
                          phaseWrapUpTriggered || telemetrySnap.suppressTmpSelftestUntilAppEdit
                      },
                      verifyJudgeDedupState,
                      sessionSelf.decisionSettings,
                      sessionSelf.decisionStore
                    )
                    const judge = dedupOut.result
                    const remSuffix =
                      effectiveTurnBudgetMs !== undefined
                        ? ` · rem=${Math.round(Math.max(0, effectiveTurnBudgetMs - (Date.now() - turnStartedAtMs)) / 1000)}s`
                        : ""
                    const appendToLastToolMsg = (note: string): void => {
                      const lastIdx = turnMessages.length - 1
                      const prevMsg = turnMessages[lastIdx]
                      if (prevMsg && prevMsg.role === "tool") {
                        turnMessages[lastIdx] = {
                          ...prevMsg,
                          content: `${prevMsg.content}\n\n${note}`
                        }
                      }
                    }

                    if (dedupOut.skippedDuplicate) {
                      if (phaseWrapUpTriggered) {
                        if (judge.allSatisfied) {
                          appendToLastToolMsg(tbenchCapabilities.CONTAINER_FINALIZE_CUE)
                        } else if (telemetrySnap.suppressTmpSelftestUntilAppEdit) {
                          appendToLastToolMsg(
                            `[System One Wrap-Up] ${tbenchCapabilities.CONTAINER_SUPPRESS_TMP_SELFTEST_CUE}`
                          )
                        }
                      }
                    } else {
                      if (!judge.fallback) {
                        Queue.offerUnsafe(
                          queue,
                          ChatTurnEvent.cases.SystemOneNotice.make({
                            component: "verify_judge",
                            summary: judge.allSatisfied
                              ? `${phaseWrapUpTriggered ? "Wrap-up" : "Mid-turn"} audit (diff=${dedupOut.diffHash}${remSuffix}): ${judge.verdicts.length}/${judge.verdicts.length} requirements verified${phaseWrapUpTriggered ? " -> finalize cue injected." : "."}`
                              : `${phaseWrapUpTriggered ? "Wrap-up" : "Mid-turn"} audit (diff=${dedupOut.diffHash}${remSuffix}): ${judge.failedRequirements.length}/${judge.verdicts.length} requirements unverified (escalateP=${judge.escalateProbability.toFixed(2)}) -> repair pass ${containerVerifyRepairPasses + 1}/2.`,
                            latencyMs: judge.latencyMs,
                            fallback: false
                          })
                        )
                      }
                      if (!judge.allSatisfied && judge.repairPrompt) {
                        containerVerifyRepairPasses += 1
                        selftestTelemetry.markSuppressTmpSelftestUntilAppEdit()
                        nemotronEffortOverride = "medium"
                        let auditNote = judge.repairPrompt
                        if (
                          cloudCapabilities.cloudEnabled &&
                          tbenchCapabilities.tacticEnablesHybridDelegate(
                            sessionSelf.containerTacticProfile
                          ) &&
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
                        appendToLastToolMsg(auditNote)
                      } else if (
                        judge.allSatisfied &&
                        (phaseWrapUpTriggered ||
                          (elapsedFraction >= 0.65 && telemetrySnap.selftestPasses >= 1))
                      ) {
                        appendToLastToolMsg(
                          judge.fallback && detWrapUp.wrapUpTrigger === "identical_failure_thrash"
                            ? (detWrapUp.deterministicCue ??
                              tbenchCapabilities.CONTAINER_FINALIZE_CUE)
                            : tbenchCapabilities.CONTAINER_FINALIZE_CUE
                        )
                      }
                    }
                  }
                } else if (
                  sessionSelf.containerBinding !== null &&
                  roundTelemetry.roundWroteTmpSelftest &&
                  !roundTelemetry.roundHadAppEdit &&
                  telemetrySnap.suppressTmpSelftestUntilAppEdit &&
                  turnMessages.length > 0
                ) {
                  const lastIdx = turnMessages.length - 1
                  const prevMsg = turnMessages[lastIdx]
                  if (prevMsg && prevMsg.role === "tool") {
                    turnMessages[lastIdx] = {
                      ...prevMsg,
                      content: `${prevMsg.content}\n\n[System One Wrap-Up] ${tbenchCapabilities.CONTAINER_SUPPRESS_TMP_SELFTEST_CUE}`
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
                const midTurnNotifications = sessionSelf.taskRuntime.drainPendingNotifications(
                  sessionSelf.agentId
                )
                const midTurnNotificationBlock =
                  formatTaskNotificationsBlock(midTurnNotifications)
                const midTurnAsyncHookBlock =
                  sessionSelf.hookRunner.drainAsyncHookAttachment() ?? ""
                if (
                  nextSynthesisMode === "notice" ||
                  midTurnNotificationBlock.length > 0 ||
                  midTurnAsyncHookBlock.length > 0
                ) {
                  const userParts: Array<string> = []
                  if (midTurnNotificationBlock.length > 0) {
                    userParts.push(midTurnNotificationBlock)
                  }
                  if (midTurnAsyncHookBlock.length > 0) {
                    userParts.push(midTurnAsyncHookBlock)
                  }
                  if (nextSynthesisMode === "notice") {
                    limitNoticeSent = true
                    userParts.push(
                      allDeduped
                        ? "Duplicate tool call loop detected. Using only the evidence gathered above, write your concise final answer now without calling more tools."
                        : "Configured round limit reached for this turn. Using only the evidence gathered above, write your concise final answer now without calling more tools."
                    )
                  }
                  const injectedMsg: ChatMessage = {
                    role: "user",
                    content: userParts.join("\n\n")
                  }
                  turnMessages.push(injectedMsg)
                  if (midTurnNotificationBlock.length > 0 || midTurnAsyncHookBlock.length > 0) {
                    newHistoryEntries.push(injectedMsg)
                  }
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
        Stream.catch((err) =>
          Stream.unwrap(
            Effect.gen(function* () {
              // Always abort and drain any speculatively started tools before retrying,
              // failing over, or surfacing the stream error (zero leaked child processes).
              yield* Effect.promise(() => roundExecutor.discard("stream_error"))
              if (
                isContextOverflowError(err) &&
                !options.signal?.aborted &&
                consecutiveRoundOverflowAttempts < 4 &&
                totalReactiveCompactionsThisTurn < 24 &&
                sessionSelf.consecutiveCompactionFailures < AUTO_COMPACT_MAX_CONSECUTIVE_FAILURES &&
                turnMessages.length >= 2
              ) {
                consecutiveRoundOverflowAttempts += 1
                totalReactiveCompactionsThisTurn += 1
                // Learn the server's real effective max_ctx/max_seq ceiling so later rounds in this
                // session proactively compact BEFORE hitting max_ctx again.
                const explicitLimit = parseExplicitContextLimitFromError(err.message)
                const observedCeiling =
                  explicitLimit ??
                  Math.max(
                    2_048,
                    Math.floor(Math.min(estimatedTurnTokens, activeMidTurnPromptTokens) * 0.78)
                  )
                sessionSelf.learnedContextWindowTokens =
                  sessionSelf.learnedContextWindowTokens !== undefined
                    ? Math.min(sessionSelf.learnedContextWindowTokens, observedCeiling)
                    : observedCeiling
                const attemptNum = consecutiveRoundOverflowAttempts
                const res = yield* runTurnCompaction("reactive_compact", true, attemptNum)
                const canRetryWithLeanTools = attemptNum === 3 && wireTools.length > 6
                if (!res.compacted && !canRetryWithLeanTools) {
                  return Stream.fail(err)
                }
                const retryStream = Stream.suspend(() => runRound(round, synthesisMode))
                return res.notice
                  ? Stream.concat(Stream.make(res.notice), retryStream)
                  : retryStream
              }
              // Mid-stream SSE failure after speculative tool dispatch (HTTP 200 already
              // opened, so provider-level HTTP retry did not run): retry once cleanly after
              // `roundExecutor.discard()` drained all aborted speculative tools.
              if (
                roundExecutor.size() > 0 &&
                !roundCommitted &&
                !options.signal?.aborted &&
                err.status === undefined &&
                midStreamToolRetries < 1
              ) {
                midStreamToolRetries += 1
                const retryNotice = ChatTurnEvent.cases.SystemOneNotice.make({
                  component: "provider_retry",
                  summary:
                    "Mid-stream SSE failed after speculative tool start; discarded in-flight tools and retrying round.",
                  latencyMs: 0,
                  fallback: false
                })
                return Stream.concat(
                  Stream.make(retryNotice),
                  Stream.suspend(() => runRound(round, synthesisMode))
                )
              }
              return Stream.fail(err)
            })
          )
        ),
        Stream.ensuring(
          Effect.promise(() =>
            roundCommitted ? Promise.resolve() : roundExecutor.discard("stream_ended")
          )
        )
      )
      return rawRoundStream
      }

      if (shouldAttemptMidTurnCompact) {
        return Stream.unwrap(
          Effect.gen(function* () {
            const midRes = yield* runMidTurnCompaction(
              round,
              activeMidTurnPromptTokens,
              midTurnKeepRecentRounds
            )
            if (midRes.compacted) {
              const body = executeRoundBody()
              return midRes.notice ? Stream.concat(Stream.make(midRes.notice), body) : body
            }
            if (
              shouldProactivelyCompact &&
              midTurnCompactsThisTurn === 0 &&
              round > midTurnKeepRecentRounds
            ) {
              sessionSelf.speculativeCompaction.clearSession(sessionSelf.workspaceSessionId)
              autoCompactsThisTurn += 1
              const fallbackRes = yield* runTurnCompaction("auto_compact", false)
              const body = executeRoundBody()
              return fallbackRes.notice
                ? Stream.concat(Stream.make(fallbackRes.notice), body)
                : body
            }
            return executeRoundBody()
          })
        )
      }
      if (pendingSpeculativeCutover && turnMessages[0]) {
        const specOutcome = pendingSpeculativeCutover
        return Stream.unwrap(
          Effect.gen(function* () {
            const systemMsg = turnMessages[0]
            if (!systemMsg) {
              return executeRoundBody()
            }
            const preCompactHook = yield* sessionSelf.dispatchHook(
              {
                ...sessionSelf.buildHookBaseFields(turnId),
                event: "PreCompact",
                kind: "auto_compact",
                beforeMessages: specOutcome.beforeMessages,
                beforeTokens: specOutcome.beforeTokens,
                focus: userPrompt.slice(0, 400)
              },
              {
                endpoint: activeTurnEndpoint,
                fetchImpl: options.fetchImpl,
                signal: options.signal
              }
            )
            if (
              preCompactHook.composed.decision === "deny" ||
              !preCompactHook.composed.continue
            ) {
              return executeRoundBody()
            }

            const restoredSpec = sessionSelf.buildPostCompactionMessages(
              "auto",
              specOutcome.messages
            )
            const nextSpecMessages: ReadonlyArray<ChatMessage> =
              restoredSpec.length > 0
                ? [...specOutcome.messages, ...restoredSpec]
                : specOutcome.messages
            const afterSpecTokens =
              restoredSpec.length > 0
                ? estimateHistoryTokens(nextSpecMessages)
                : specOutcome.afterTokens

            turnMessages.length = 0
            turnMessages.push(systemMsg, ...nextSpecMessages)
            sessionSelf.history = [...nextSpecMessages]
            sessionSelf.microCompactState.clear()
            newHistoryEntries.length = 0
            executedCalls.clear()
            zeroMatchQueries.clear()
            exhaustiveUnfilteredGreps.clear()
            lastReportedPromptTokens = undefined
            charsAtLastUsageReport = 0
            sessionSelf.lastObservedContextTokens = undefined
            sessionSelf.lastObservedContextChars = 0
            sessionSelf.consecutiveCompactionFailures = 0
            if (sessionSelf.turns - sessionSelf.lastCompactedAtTurn <= 1) {
              sessionSelf.rapidCompactionCount += 1
            } else {
              sessionSelf.rapidCompactionCount = 1
            }
            sessionSelf.lastCompactedAtTurn = sessionSelf.turns
            autoCompactsThisTurn += 1
            sessionSelf.transcript?.recordCompaction?.({
              beforeMessages: specOutcome.beforeMessages,
              afterMessages: nextSpecMessages.length,
              beforeTokens: specOutcome.beforeTokens,
              afterTokens: afterSpecTokens,
              summary: specOutcome.summary,
              trigger: "auto",
              afterTurn: sessionSelf.turns
            })
            const cutoverNotice = ChatTurnEvent.cases.SystemOneNotice.make({
              component: "auto_compact",
              summary: `Speculative compaction cutover: ${specOutcome.beforeMessages} → ${nextSpecMessages.length} msgs (~${specOutcome.beforeTokens} → ~${afterSpecTokens} tok, saved ~${Math.round(specOutcome.timeSavedMs)}ms)`,
              latencyMs: specOutcome.cutoverDurationMs,
              fallback: false
            })
            yield* sessionSelf.dispatchHook(
              {
                ...sessionSelf.buildHookBaseFields(turnId),
                event: "PostCompact",
                kind: "auto_compact",
                beforeMessages: specOutcome.beforeMessages,
                afterMessages: nextSpecMessages.length,
                beforeTokens: specOutcome.beforeTokens,
                afterTokens: afterSpecTokens,
                summary: specOutcome.summary
              },
              {
                endpoint: activeTurnEndpoint,
                fetchImpl: options.fetchImpl,
                signal: options.signal
              }
            )
            return Stream.concat(Stream.make(cutoverNotice), executeRoundBody())
          })
        )
      }
      if (shouldProactivelyCompact) {
        this.speculativeCompaction.clearSession(this.workspaceSessionId)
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
              injectBriefingIntoTurn(briefing.briefingBlock)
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

            // PROMPT-CACHE INVARIANT: On local Psionic Qwen4/PQ4A servers, `# Tools` is
            // serialized at the top of the prompt right after the system message. Mutating
            // top-level `wireTools` per-turn (e.g. promoting `list` on Turn 2 after Turn 1
            // sent 6 lean tools) invalidates 100% of the conversation KV cache and forces
            // full re-prefill. Keep `wireTools` byte-identical across prewarm, Turn 1, and
            // all follow-up turns on local PQ4A (`list` is included in the stable local
            // surface, all registered tools remain callable in `toolMap`, and MCP tools
            // remain accessible via deferred proxy tools).
            if (
              !isLocalPsionicQwen4Endpoint(activeTurnEndpoint) &&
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
              // When MCP dynamic tools are registered (`dynamicTools.length > 0`), never
              // mutate top-level `wireTools` on offline lexical fallback; when `dynamicTools`
              // is empty on non-PQ4A endpoints, matched built-in tools (e.g. `lsp`) may attach
              // directly alongside `get_dynamic_tools` + `call_dynamic_tool`.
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

            const discoveredGotchas = sessionSelf.settingsCascade.bareIsolation.skipInstructions
              ? []
              : discoverSubdirectoryGotchas(sessionSelf.cwd, touchedPaths)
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
                sessionSelf.nestedInstructionTracker.markGotchasInjected(
                  sessionSelf.pinnedGotchas.map((g) => g.filePath)
                )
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

    const hookWrappedTurnStream: Stream.Stream<ChatTurnEvent, ChatProviderError> = Stream.unwrap(
      Effect.gen(function* () {
        if (sessionSelf.ideBridgeAttached && sessionSelf.turnAttachmentsEnabled) {
          const ideRes = yield* Effect.promise(() =>
            sessionSelf.ideContextTracker
              .collectTurnAttachments({ poll: true, cwd: sessionSelf.cwd })
              .catch(() => ({ attachments: [], formattedBlock: "" }))
          )
          if (ideRes.formattedBlock.length > 0) {
            const idx = turnMessages.length - 1
            if (idx >= 0 && turnMessages[idx]?.role === "user") {
              const updatedUser: ChatMessage = {
                ...turnMessages[idx]!,
                content: `${ideRes.formattedBlock}\n\n${turnMessages[idx]!.content}`
              }
              turnMessages[idx] = updatedUser
              if (newHistoryEntries.length > 0) {
                newHistoryEntries[0] = updatedUser
              }
            }
          }
        }
        if (!sessionSelf.sessionStartHookFired) {
          sessionSelf.sessionStartHookFired = true
          const sessionStartRes = yield* sessionSelf.dispatchHook(
            {
              ...sessionSelf.buildHookBaseFields(turnId),
              event: "SessionStart",
              mode: sessionSelf.mode,
              model: sessionSelf.endpoint.model,
              permissionMode: sessionSelf.permissionMode,
              hookCount: sessionSelf.hookRunner.getSnapshot().length
            },
            {
              endpoint: activeTurnEndpoint,
              fetchImpl: options.fetchImpl,
              signal: options.signal
            }
          )
          if (sessionStartRes.composed.additionalContext && turnMessages[0]) {
            const currentSystem = turnMessages[0].content
            const separator = currentSystem.includes(PSIONIC_SYSTEM_PROMPT_DYNAMIC_BOUNDARY)
              ? "\n\n"
              : `\n${PSIONIC_SYSTEM_PROMPT_DYNAMIC_BOUNDARY}\n`
            turnMessages[0] = {
              role: "system",
              content: `${currentSystem}${separator}<session_start_hook_context>\n${sessionStartRes.composed.additionalContext}\n</session_start_hook_context>`
            }
          }
        }

        const promptHookRes = yield* sessionSelf.dispatchHook(
          {
            ...sessionSelf.buildHookBaseFields(turnId),
            event: "UserPromptSubmit",
            prompt: userPrompt,
            turn: turnNumber
          },
          {
            endpoint: activeTurnEndpoint,
            fetchImpl: options.fetchImpl,
            signal: options.signal
          }
        )
        if (promptHookRes.composed.decision === "deny" || !promptHookRes.composed.continue) {
          return Stream.fail(
            new ChatProviderError({
              message:
                promptHookRes.composed.reason ?? "Prompt blocked by UserPromptSubmit hook.",
              provider: "hook"
            })
          )
        }
        if (promptHookRes.composed.additionalContext) {
          const hookSuffix = `\n\n<hook_context>\n${promptHookRes.composed.additionalContext}\n</hook_context>`
          const userMsgIdx = turnMessages.length - 1
          if (userMsgIdx >= 0 && turnMessages[userMsgIdx]?.role === "user") {
            turnMessages[userMsgIdx] = {
              ...turnMessages[userMsgIdx]!,
              content: `${turnMessages[userMsgIdx]!.content}${hookSuffix}`
            }
          }
          if (newHistoryEntries[0]?.role === "user") {
            newHistoryEntries[0] = {
              ...newHistoryEntries[0],
              content: `${newHistoryEntries[0].content}${hookSuffix}`
            }
          }
        }

        return turnStream
      })
    )

    const monitoredStream =
      this.depth === 0
        ? attachConcurrentTurnMonitor(hookWrappedTurnStream, {
            userPrompt,
            decisionEndpoint: this.lastDecisionEndpoint,
            settings: this.decisionSettings,
            store: this.decisionStore
          })
        : hookWrappedTurnStream

    return monitoredStream.pipe(
      Stream.tapError((error) =>
        Effect.sync(() => {
          const isAbortErr =
            Boolean(options.signal?.aborted) || /abort|interrupt|cancel/i.test(error.message)
          if (!isAbortErr) {
            turnFailedNonAbort = true
          }
          if (this.depth === 0) {
            this.turnSnapshots.discardIfEmptyAndUncommitted(turnNumber)
          }
          const hadAnyAssistantProgress =
            inFlightPartialText.length > 0 ||
            inFlightPartialReasoning.length > 0 ||
            inFlightPartialToolCalls.length > 0 ||
            newHistoryEntries.some((m) => m.role === "assistant")
          if (!isAbortErr || hadAnyAssistantProgress) {
            this.transcript?.recordError(turnNumber, error.message, turnId)
          }
        })
      ),
      Stream.ensuring(
        Effect.sync(() => {
          this.activeTurnFetchImpl = undefined
          if (this.activeTurnMessages === turnMessages) {
            // Turn ended via abort or provider error before normal commit: build a
            // structurally valid partial commit (preserving completed rounds, streamed
            // partial text, and synthetic `[Request interrupted by user for tool use]`
            // tool_result blocks for every dangling tool_use).
            const abortedCommit = buildAbortedTurnHistoryCommit({
              turnEntries: newHistoryEntries,
              ...(inFlightPartialText.length > 0
                ? { partialAssistantText: inFlightPartialText }
                : {}),
              ...(inFlightPartialReasoning.length > 0
                ? { partialAssistantReasoning: inFlightPartialReasoning }
                : {}),
              ...(inFlightPartialToolCalls.length > 0
                ? { partialToolCalls: inFlightPartialToolCalls }
                : {})
            })
            this.lastAbortedTurnCommit = abortedCommit
            const isAbortTermination = Boolean(options.signal?.aborted) || !turnFailedNonAbort
            const shouldCommitDirectly =
              (this.commitAbortedTurns || options.commitPartialOnAbort === true) &&
              isAbortTermination &&
              abortedCommit.preservedPartialAssistant &&
              abortedCommit.committedMessages.length > 0
            if (shouldCommitDirectly) {
              this.history.push(...abortedCommit.committedMessages)
              this.turns += 1
              if (totalInput > 0 || totalOutput > 0) {
                this.totalInputTokens += totalInput
                this.totalOutputTokens += totalOutput
              }
              this.lastIncompleteTurnMessages = undefined
              this.lastIncompleteTurnUsage = undefined

              if (this.transcript) {
                let committedRound = 0
                let idx = 0
                const committedMsgs = abortedCommit.committedMessages
                while (idx < committedMsgs.length) {
                  const msg = committedMsgs[idx]!
                  if (msg.role !== "assistant") {
                    idx += 1
                    continue
                  }
                  committedRound += 1
                  if (msg.toolCalls && msg.toolCalls.length > 0) {
                    const toolMsgById = new Map<string, ChatMessage>()
                    let scan = idx + 1
                    while (scan < committedMsgs.length && committedMsgs[scan]!.role === "tool") {
                      const tMsg = committedMsgs[scan]!
                      if (tMsg.toolCallId) toolMsgById.set(tMsg.toolCallId, tMsg)
                      scan += 1
                    }
                    let wroteAssistantHeader = msg.toolCalls.some((c) =>
                      transcriptRecordedToolCallIds.has(c.id)
                    )
                    for (const call of msg.toolCalls) {
                      if (transcriptRecordedToolCallIds.has(call.id)) continue
                      const toolMsg = toolMsgById.get(call.id)
                      this.transcript.recordToolCall({
                        turn: turnNumber,
                        turnId,
                        round: committedRound,
                        id: call.id,
                        name: call.name,
                        arguments: call.arguments,
                        summary: "",
                        deduped: false,
                        ok: false,
                        preview: "interrupted",
                        durationMs: 0,
                        content:
                          toolMsg?.content ?? "[Request interrupted by user for tool use]",
                        ...(!wroteAssistantHeader && msg.content.length > 0
                          ? { assistantContent: msg.content }
                          : {}),
                        ...(!wroteAssistantHeader && msg.reasoningContent
                          ? { assistantReasoning: msg.reasoningContent }
                          : {}),
                        ...(!wroteAssistantHeader && msg.thoughtSignature
                          ? { assistantThoughtSignature: msg.thoughtSignature }
                          : {}),
                        ...(!wroteAssistantHeader && msg.thoughtSignatureModelId
                          ? { assistantThoughtSignatureModelId: msg.thoughtSignatureModelId }
                          : {}),
                        ...(call.thoughtSignature
                          ? { callThoughtSignature: call.thoughtSignature }
                          : {}),
                        ...(call.thoughtSignatureModelId
                          ? { callThoughtSignatureModelId: call.thoughtSignatureModelId }
                          : {})
                      })
                      wroteAssistantHeader = true
                      transcriptRecordedToolCallIds.add(call.id)
                    }
                    idx = scan
                    continue
                  }
                  if (
                    msg.content.trim().length > 0 ||
                    (msg.reasoningContent && msg.reasoningContent.trim().length > 0)
                  ) {
                    this.transcript.recordAssistantTurn({
                      turn: turnNumber,
                      turnId,
                      text: msg.content,
                      reasoning: msg.reasoningContent ?? "",
                      rounds: committedRound,
                      forcedSynthesis: false
                    })
                  }
                  idx += 1
                }
                this.transcript.flushSync()
              }
            } else {
              const partial =
                abortedCommit.preservedPartialAssistant &&
                abortedCommit.committedMessages.length > 0
                  ? [...this.history, ...abortedCommit.committedMessages]
                  : turnMessages.filter((m) => m.role !== "system")
              if (partial.length > 0) {
                this.lastIncompleteTurnMessages = partial
              }
              if (totalInput > 0 || totalOutput > 0) {
                this.lastIncompleteTurnUsage = {
                  inputTokens: totalInput,
                  outputTokens: totalOutput
                }
              }
            }
            this.activeTurnMessages = undefined
            this.activeTurnUsageReader = undefined
          }
          memoryPrefetch?.dispose()
        })
      )
    )
  }
}
