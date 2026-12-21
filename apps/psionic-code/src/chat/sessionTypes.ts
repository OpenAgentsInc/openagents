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
import { canonicalizeToolCallInput } from "@openagentsinc/agent/harness/loopBreaker.ts"
import type { DecisionEndpoint } from "@openagentsinc/agent/providers/systemOneDecision.ts"
import type { createQwen4WorkspaceContextTracker } from "@openagentsinc/agent/providers/qwen4WorkspaceContext.ts"
import type { SessionContainerBinding } from "@openagentsinc/agent/sandbox/containerToolRouter.ts"
import type { ShellOutputWatchdog } from "@openagentsinc/agent/sandbox/shellOutputWatchdog.ts"
import type * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import { cloudCapabilities } from "#capabilities/cloud"
import { tbenchCapabilities } from "#capabilities/tbench"
import type { CustomAgentProfile } from "../agents/customProfiles.ts"
import type { ImplicitTeamManager } from "../agents/team.ts"
import type { OpenAgentsStoredAuth } from "../auth/openagentsAuth.ts"
import type { CloudOtelExporterLike } from "../capabilities/cloud.types.ts"
import type { SessionDelegationHost } from "../capabilities/delegates.types.ts"
import type { SessionTraceSellerHost } from "../capabilities/traceSeller.types.ts"
import { makeAgentId, makeSessionId, type AgentId, type SessionId, type TurnId } from "../contracts/ids.ts"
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
import type { MidTurnCompactionOptions } from "./compaction.ts"
import type { CompactionHostState } from "./compactionCoordinator.ts"
import type { EditAutoRepairCaller } from "./editAutoRepair.ts"
import {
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
import { GoalStore, type ThreadGoal } from "./goalMode.ts"
import {
  getCachedPsionicHealthGenerate,
  getCachedPsionicServerInfo,
  type PsionicHealthGenerateResult,
  type PsionicServerInfo
} from "./localPsionic.ts"
import type { NestedInstructionTracker } from "./instructions.ts"
import { PsionicMemoryStore } from "./memoryStore.ts"
import type { MicroCompactResult, MicroCompactState } from "./microCompact.ts"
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
  ChatTurnEvent,
  type AbortedTurnCommitResult,
  type AvailableModelOption,
  type ChatEndpoint,
  type ChatHarnessMetrics,
  type ChatImageAttachment,
  type ChatMessage,
  type ExecutionMode,
  type ProviderRetryNotice,
  type ProviderRetryOptions,
  type ReasoningEffortProfile
} from "./provider.ts"
import { RsiLoopStore, type RsiSessionLoop } from "./rsiMode.ts"
import type { MailboxApprovalConfig, SessionHooksBridge } from "./sessionHooksBridge.ts"
import {
  PsionicSpeculativeCompactionController,
  type PsionicSpeculativeCompactionOptions
} from "./speculativeCompaction.ts"
import { ContentReplacementState } from "./toolOutputSpill.ts"
import type { PersistedToolDiffMetadata, SessionTranscriptWriter } from "./transcript.ts"
import { TurnSnapshotStore, type RewindMode, type RewindSelector, type TurnRewindResult } from "./turnSnapshots.ts"
import type { LiveSteeringChannel, LiveSteeringQueue } from "./liveSteering.ts"

export type Qwen4WorkspaceContextTracker = ReturnType<typeof createQwen4WorkspaceContextTracker>

export interface RichToolCallResultMetadata {
  readonly fullOutput?: string | undefined
  readonly exitCode?: number | undefined
  readonly stderr?: string | undefined
  readonly diff?: PersistedToolDiffMetadata | undefined
}

type ToolCallResultEvent = Extract<ChatTurnEvent, { readonly _tag: "ToolCallResult" }>

interface RichToolCallResultFields {
  readonly fullOutput?: unknown
  readonly exitCode?: unknown
  readonly stderr?: unknown
  readonly diff?: unknown
}

function isPersistedToolDiffMetadata(val: unknown): val is PersistedToolDiffMetadata {
  if (typeof val !== "object" || val === null) return false
  const rec = val as Record<string, unknown>
  return (
    typeof rec["filePath"] === "string" &&
    (rec["toolName"] === "edit" || rec["toolName"] === "write") &&
    typeof rec["addedLines"] === "number" &&
    typeof rec["removedLines"] === "number" &&
    typeof rec["summary"] === "string" &&
    Array.isArray(rec["hunks"])
  )
}

export function parseBashToolResultMetadata(
  content: string,
  preview: string,
  ok: boolean,
  rawOutput?: string | undefined
): RichToolCallResultMetadata {
  if (/^backgrounded \(/i.test(preview.trim()) && rawOutput === undefined) {
    try {
      const parsedBg = JSON.parse(content) as {
        readonly taskId?: string
        readonly prePromotionOutput?: string
      }
      if (typeof parsedBg.taskId === "string" && parsedBg.taskId.length > 0) {
        const settled = `Backgrounded (${parsedBg.taskId} · /tasks to inspect)`
        const pre = parsedBg.prePromotionOutput?.trimEnd() ?? ""
        return {
          fullOutput: pre.length > 0 ? `${pre}\n\n${settled}` : settled
        }
      }
    } catch {
      // Fall through to standard output parsing
    }
  }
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
  const rich: ToolCallResultEvent & RichToolCallResultFields = event
  const fullOutput = typeof rich.fullOutput === "string" ? rich.fullOutput : undefined
  const exitCode = typeof rich.exitCode === "number" ? rich.exitCode : undefined
  const stderr = typeof rich.stderr === "string" ? rich.stderr : undefined
  const diff = isPersistedToolDiffMetadata(rich.diff) ? rich.diff : undefined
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

export function attachRichToolResultMetadata(
  event: ToolCallResultEvent,
  meta: RichToolCallResultMetadata | undefined
): ChatTurnEvent {
  if (!meta) return event
  const extra: Partial<RichToolCallResultMetadata> = {
    ...(meta.fullOutput !== undefined ? { fullOutput: meta.fullOutput } : {}),
    ...(meta.exitCode !== undefined ? { exitCode: meta.exitCode } : {}),
    ...(meta.stderr !== undefined ? { stderr: meta.stderr } : {}),
    ...(meta.diff !== undefined ? { diff: meta.diff } : {})
  }
  if (Object.keys(extra).length === 0) return event
  return Object.assign({}, event, extra)
}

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
  "credits",
  "claim",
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

function splitInspectionShellSegments(command: string): ReadonlyArray<string> | undefined {
  const trimmed = command.trim()
  if (trimmed.length === 0) return undefined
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
  if (bin === "awk") return !/\bsystem\s*\(/.test(segment)
  if (bin === "find") {
    return !tokens.some((t) => t === "-delete" || t === "-exec" || t === "-execdir")
  }
  if (bin === "git") {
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
        return !tokens
          .slice(idx + 1)
          .some((t) => /^-(d|D|m|M|c|C|f)$/.test(t) || t === "--delete" || t === "--move")
      }
      if (sub === "tag") {
        return tokens
          .slice(idx + 1)
          .every((t) => t.startsWith("-l") || t === "--list" || t === "--contains" || t.startsWith("--sort"))
      }
      if (sub === "remote") {
        const rest = tokens.slice(idx + 1)
        return (
          (rest.length === 0 ||
            rest.every(
              (t) =>
                t === "-v" ||
                t === "--verbose" ||
                t === "show" ||
                t === "get-url" ||
                !t.startsWith("-")
            )) &&
          !rest.some(
            (t) =>
              t === "add" ||
              t === "remove" ||
              t === "rm" ||
              t === "rename" ||
              t === "set-url" ||
              t === "prune"
          )
        )
      }
      return true
    }
    if (sub === "stash") {
      const stashSub = tokens[idx + 1]
      return stashSub === "list" || stashSub === "show"
    }
    if (sub === "submodule") return tokens[idx + 1] === "status"
    if (sub === "config") {
      return tokens
        .slice(idx + 1)
        .some((t) => t === "--get" || t === "--get-all" || t === "--list" || t === "-l")
    }
    return false
  }
  return false
}

export function isNonMutatingInspectionBashCommand(command: string): boolean {
  const segments = splitInspectionShellSegments(command)
  if (!segments) return false
  return segments.every((seg) => isNonMutatingInspectionSegment(seg))
}

export function hashToolResultForLoopDetection(content: string): string {
  return crypto.createHash("sha256").update(content.trim()).digest("hex").slice(0, 16)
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

export function extractBashCommandFromRawArgs(rawArgs: string): string {
  const decoded = Schema.decodeOption(JsonRecordSchema)(rawArgs.trim() || "{}")
  if (Option.isNone(decoded)) return ""
  const cmd = decoded.value["command"]
  return typeof cmd === "string" ? cmd : ""
}

export function canonicalizeToolArgs(toolName: string, raw: string): string {
  const trimmed = raw.trim()
  if (trimmed.length === 0) return "{}"
  const decoded = Schema.decodeOption(JsonRecordSchema)(trimmed)
  if (Option.isNone(decoded)) return trimmed
  return canonicalizeToolCallInput(toolName, decoded.value)
}

export interface ParsedGrepMeta {
  readonly query: string
  readonly isUnfiltered: boolean
}

export function parseGrepMeta(raw: string): ParsedGrepMeta | undefined {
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
  // `gdn_min_rank == 0` is the uninitialized sentinel when a short round (< 32 `<think>` tokens)
  // never sampled GDN anatomy; do not let it clobber a real rank (#14785).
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
  /** Optional fraction of wall-clock turn budget elapsed (`0..1+`). */
  readonly elapsedFraction?: number | undefined
}

export function resolveRoundReasoningEffort(state: RoundEffortState): ReasoningEffortProfile {
  const elapsed = state.elapsedFraction
  if (state.baseEffort === "off") {
    return "off"
  }
  // Wall-clock budget pacing: when >= 65% of the turn budget is spent, step heavy
  // reasoning down to "low" so the agent executes & verifies edits instead of timing out mid-<think>.
  if (elapsed !== undefined && Number.isFinite(elapsed) && elapsed >= 0.65) {
    return "low"
  }
  if (state.baseEffort !== "auto") {
    const budgetTight = elapsed !== undefined && Number.isFinite(elapsed) && elapsed >= 0.4
    // On smooth routine execution rounds after mutations, keep IR6 anchor ("medium")
    // instead of burning 2.5K+ "high"/"xhigh" thinking tokens per routine command.
    if (
      (state.baseEffort === "high" || state.baseEffort === "xhigh") &&
      state.round >= 1 &&
      state.consecutiveToolErrors === 0 &&
      !state.lastRoundBashFailed &&
      state.lastRoundMutated
    ) {
      return "medium"
    }
    if (!budgetTight) {
      if (state.consecutiveToolErrors >= 1 && state.baseEffort === "low") {
        return "medium"
      }
      if (state.consecutiveToolErrors >= 2 && state.baseEffort === "medium") {
        return "high"
      }
    }
    return state.baseEffort
  }
  if (state.synthesisMode !== "normal") return "medium"
  if (
    (state.consecutiveToolErrors >= 1 || state.lastRoundBashFailed) &&
    !(elapsed !== undefined && Number.isFinite(elapsed) && elapsed >= 0.4)
  ) {
    return "high"
  }
  return "medium"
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

const ASSISTANT_UNWRAP_TAG_RE =
  /<\/?(?:summary|response|final_answer|answer)(?:\s[^>]*)?>/gi

const ASSISTANT_STRIP_INTERNAL_TAG_GROUP = [
  "think",
  "thinking",
  "thought",
  "antml:thinking",
  "conversation-checkpoint",
  "compacted_context",
  "post_compaction_restoration",
  "mid_turn_compacted_ledger",
  "restored_files",
  "restored_file",
  "restored_todos",
  "restored_plan",
  "restored_subagents",
  "restored_tasks",
  "restored_mcp_instructions",
  "thinking_cap_carry_forward",
  "system-reminder",
  "local-command-caveat",
  "command-name",
  "command-message",
  "command-args",
  "local-command-stdout",
  "invoked_skills",
  "ide_opened_file",
  "ide_selection",
  "ide_diagnostics",
  "task-notification",
  "task_notifications",
  "hook_context",
  "session_start_hook_context",
  "verified-user-turns",
  "untrusted-non-user-turns",
  "active-user-goal",
  "verbatim-user-constraints"
]
  .map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
  .join("|")

const ASSISTANT_STRIP_BLOCK_RE = new RegExp(
  `<{1,2}(${ASSISTANT_STRIP_INTERNAL_TAG_GROUP})(?:\\s[^>]*)?>[\\s\\S]*?<\\/\\1>`,
  "gi"
)
const ASSISTANT_STRIP_ORPHAN_RE = new RegExp(
  `<{1,2}\\/?(?:${ASSISTANT_STRIP_INTERNAL_TAG_GROUP})(?:\\s[^>]*)?>`,
  "gi"
)

function sanitizeAssistantProseSegment(segment: string): string {
  return segment
    .split(/(`[^`\n]+`)/g)
    .map((part, idx) =>
      idx % 2 === 1
        ? part
        : part
            .replace(ASSISTANT_STRIP_BLOCK_RE, "")
            .replace(ASSISTANT_STRIP_ORPHAN_RE, "")
            .replace(ASSISTANT_UNWRAP_TAG_RE, "")
            .replace(/<\/?(?:tool_call|function|parameter)\b[^>]*>/gi, "")
            .replace(/<function=[^\s>]+>/gi, "")
    )
    .join("")
}

/**
 * Sanitizes final user-facing assistant text outside fenced code blocks and inline code:
 * - Unwraps leaked envelope tags (`<summary>`, `<response>`, `<final_answer>`, `<answer>`)
 *   while preserving the useful prose inside.
 * - Removes leaked thinking blocks (`<think>`, `<<think>`, `<thinking>`, `<thought>`),
 *   compaction/restoration harness blocks (`<conversation-checkpoint>`, `<compacted_context>`,
 *   `<post_compaction_restoration>`, `<restored_files>`, etc.), and malformed tool-call XML.
 */
export function sanitizeAssistantOutputText(text: string): string {
  if (text.length === 0 || !text.includes("<")) return text
  const segments: Array<{ readonly code: boolean; readonly text: string }> = []
  let inFence = false
  let fenceChar = ""
  let fenceLen = 0
  let current: Array<string> = []
  const flush = (isCode: boolean): void => {
    if (current.length > 0) {
      segments.push({ code: isCode, text: current.join("\n") })
      current = []
    }
  }
  for (const line of text.split("\n")) {
    const trimmed = line.trimStart()
    if (!inFence) {
      const open = /^(`{3,}|~{3,})/.exec(trimmed)
      if (open?.[1]) {
        flush(false)
        inFence = true
        fenceChar = open[1][0]!
        fenceLen = open[1].length
      }
      current.push(line)
    } else {
      current.push(line)
      if (new RegExp(`^${fenceChar}{${fenceLen},}\\s*$`).test(trimmed)) {
        flush(true)
        inFence = false
      }
    }
  }
  flush(inFence)
  return segments
    .map((seg) => (seg.code ? seg.text : sanitizeAssistantProseSegment(seg.text)))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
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
    | ((request: import("./permissions.ts").ToolApprovalRequest) => Effect.Effect<import("./permissions.ts").ToolApprovalResult>)
    | undefined
  readonly images?: ReadonlyArray<ChatImageAttachment> | undefined
  readonly turnBudgetMs?: number | undefined
  readonly commitPartialOnAbort?: boolean | undefined
  readonly liveSteering?: LiveSteeringQueue | LiveSteeringChannel | undefined
  readonly structuredMentions?: ReadonlyArray<UserSkillMention> | undefined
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
  readonly compactionHost: CompactionHostState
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
  readonly addTokenUsage: (input: number, output: number, cachedInput?: number) => void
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
  readonly getActivePluginSnapshot?: (() => import("../plugins/corePluginContributors.ts").SessionActivePluginSnapshot) | undefined
  readonly isInHistorySelectToolsEnabled?: (() => boolean) | undefined
  readonly beginTurnProvenance?: (() => void) | undefined
  readonly recordCapabilityProvenance?: ((item: CapabilityProvenanceItem) => void) | undefined
  readonly finalizeTurnProvenance?: (() => ReadonlyArray<CapabilityProvenanceItem>) | undefined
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
  recordInvokedSkill(
    skill: DiscoveredSkillEntry,
    body: string,
    source: InvokedSkillSource
  ): void
  formatSavedSessionsList(homeDir?: string): string
  searchTranscript(query: string): string
  getTurnSnapshots(): TurnSnapshotStore
  rewind(options?: {
    readonly selector?: RewindSelector | undefined
    readonly mode?: RewindMode | undefined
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
  readonly onTaskCreated: (task: { readonly id: string; readonly subject: string; readonly owner?: string | undefined }) => void
  readonly onTaskCompleted: (task: { readonly id: string; readonly subject: string; readonly createdAt: string; readonly updatedAt: string }) => void
}) {
  const { cwd, transcript, sessionOptions } = deps
  const depth = sessionOptions?.depth ?? 0
  const homeDir = sessionOptions?.homeDir
  const workspaceSessionId = transcript?.sessionId ?? makeSessionId("psionic-session")
  const spillSessionId =
    transcript?.sessionId ?? makeSessionId(`psionic-${crypto.randomBytes(6).toString("hex")}`)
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
  const memoryStore = new PsionicMemoryStore({
    cwd,
    sessionId: workspaceSessionId,
    memoryDir: sessionOptions?.memoryDir,
    homeDir,
    enabled: depth === 0 && sessionOptions?.enableMemory !== false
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
  const persistGoal = depth === 0 && sessionOptions?.persistGoal !== false && transcript !== undefined
  const goalStore =
    sessionOptions?.goalStore ??
    new GoalStore({ sessionId: workspaceSessionId, homeDir, persist: persistGoal })
  const rsiStore = new RsiLoopStore({ sessionId: workspaceSessionId, homeDir, persist: persistGoal })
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
      Number.POSITIVE_INFINITY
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
