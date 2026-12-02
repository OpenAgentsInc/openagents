/**
 * OpenAgents Hillclimbed `oa-worker` Harness Plugin for OpenCode v2
 * (`openagents.worker.harness`, `web/src/opencode/oaWorkerHarnessPlugin.ts`).
 *
 * Adapts all empirically hillclimbed `oa-worker` mechanisms cleanly onto
 * `@opencode/plugin/effect` hooks while preserving OpenCode's native security
 * and permission model:
 *   - `tool.transform`: registers hash-chained Verified Memory tools (`#14172`)
 *   - `tool.hook("execute.before")`: macOS TCC / global scan guard (`git-guard.coax`)
 *   - `tool.hook("execute.after")`: Edit-Ground (`2608.06811 III-E`), DepSync (`2611.29242`),
 *     ToolPulse (`2611.19275` — Blind Edit, 3x Repetition, Failure Inertia), PMCoder BACKTRACK
 *     (`2608.06811`), FaithCheck receipt tracking, MemTrace file/cmd trace, Head+Tail spill guard
 *   - `session.hook("prompt")`: turn receipt reset + bounded `.library/` & handoff query recall
 *   - `session.hook("context")`: cache-stable coding prompt + multi-repo discovery + one-time
 *     git snapshot + non-evictable `MWW_PINNED` + `# Active Verified Memory Facts` +
 *     Break-Even Epoch Observation Masking (`2508.21433` + `2611.22238`)
 *   - `session.hook("compaction")`: Compact-Bench (`2610.31710` — SHIP) + MemTrace live file
 *     drift audit (`2610.04838`) + Working-Set Context Compiler selective restoration (`#14176`)
 *   - `session.hook("experimental.idle")`: FaithCheck end-of-turn receipt grounding (`2611.25760`)
 */
import { execFileSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { evaluateGoalContinuation } from "@openagentsinc/shared/goal-verification.ts"
import { Agent, Model, Plugin, Tool } from "@opencode/plugin/effect"
import { Effect, Schema } from "effect"
import {
  PersistentAgentFileStore,
  resolveOpenAgentsStoresRoot,
  resolvePersonalStoreFilesDir,
  resolvePersonalStoreRoot,
  resolveSessionStoreFilesDir,
  resolveSessionStoreRoot
} from "./agentStores.ts"
import {
  ConversationSearchIndex,
  parseOpenCodeContextToMirrorEntries,
  resolveOpenAgentsProjectsRoot,
  resolveOpenAgentsSearchDbPath,
  SEARCH_CONVERSATIONS_TOOL_NAME,
  writeSanitizedTranscriptMirror
} from "./conversationSearch.ts"
import {
  captureCacheStableWorkspaceLandmarks,
  indexWorkspace,
  WORKSPACE_MAP_TOOL_NAME
} from "./workspaceIndex.ts"
import {
  CALL_DYNAMIC_TOOL_NAME,
  DynamicToolRegistry,
  GET_DYNAMIC_TOOLS_NAME,
  stripOpenCodeCodeModeSection,
  TIER1_STATIC_CORE_TOOLS
} from "./dynamicTools.ts"
import {
  buildLspDynamicNamespaceRegistration,
  LspWorkspaceManager
} from "./lspNamespace.ts"
import {
  ACK_NOTIFICATION_TOOL_NAME,
  advanceLongReasoningReminder,
  buildCompactBenchSummary,
  buildCompactLocalCodingSystemPrompt,
  buildContextDeltaReminder,
  buildCoordinatorSystemPrompt,
  buildExploreSubagentSystemPrompt,
  buildForkedSubagentContext,
  buildHillclimbedCodingSystemPrompt,
  buildMaskedObservationStub,
  buildPastChatSubagentSystemPrompt,
  buildQueryKnowledgeRecall,
  buildVerifySubagentSystemPrompt,
  buildWorkerWorktreeNotice,
  canonicalizeToolCallInput,
  captureCacheStableGitSnapshot,
  captureShellMutationSnapshot,
  checkBroadOrTccScan,
  checkEditIntegrity,
  CLOUD_OBS_MASK_COOLDOWN_TURNS,
  CLOUD_OBS_MASK_KEEP_RECENT,
  collectGitDirtyPaths,
  COMPACTION_32K_POST_TARGET_TOKENS,
  computePromptPrefixFingerprint,
  computePromptTokenBreakdown,
  computeToolCallSig,
  computeToolPulseErrorSig,
  computeTrackedRepoHash,
  createEmptyFaithCheckReceipts,
  createEmptyHarnessDiagnostics,
  DEFAULT_PSIONIC_CONTEXT_TOKENS,
  defaultMaxSummaryCharsForWindow,
  detectReasoningRepeatSeverity,
  detectShellModifiedFiles,
  diffPromptPrefixFingerprints,
  discoverMultiRepoWorkspaceSection,
  estimateTextTokens,
  evaluateAckNotificationCall,
  evaluateFaithCheckReply,
  evaluateQuestionToolCall,
  evaluateToolCallLoopWindow,
  extractSessionDateFromTexts,
  extractUserSecurityConstraints,
  FileOperationLockManager,
  findDepSyncConsumerHint,
  formatDuplicateToolHardBlockMessage,
  formatFireLoopStatusSummary,
  formatLongReasoningReminderBlock,
  formatMcpTwoStepEscalationReminder,
  hashFileOnDisk,
  isAllowedExtraPrefix,
  isForkChildSession,
  isGoalModePrompt,
  isPatchEditingModel,
  isPotentiallyMutatingShellCommand,
  isSpecialistAgentRole,
  isToolAllowedForSpecialistRole,
  LOOP_WINDOW_SIZE,
  obsMaskBreakEven,
  PSIONIC_OBS_MASK_COOLDOWN_TURNS,
  PSIONIC_OBS_MASK_KEEP_RECENT,
  psionicObsMaskBreakEven,
  psionicObsMaskMinBytes,
  resolveAgentCapabilityProfile,
  resolveHarnessModelIdentity,
  resolveOaWorkerHarnessConfig,
  resolveSessionTieredModelRoute,
  resolveToolSpillBudget,
  sanitizeUserGoalText,
  shouldDeferCompactionForCooldown,
  shouldTriggerCloudObsMask,
  shouldTriggerPsionicObsMask,
  shrinkHeadTail,
  stabilizePsionicSessionDate,
  translateParentPathToWorktree,
  type CompactableMessage,
  type ParentForkSnapshot,
  type ContextDeltaSnapshot,
  type FaithCheckReceipts,
  type LongReasoningReminderState,
  type OaHarnessDiagnostics,
  type OaWorkerHarnessConfig,
  type PromptPrefixFingerprint,
  type ShellMutationSnapshot,
  type ToolCallWindowEntry,
  type ToolSpillBudget,
  type TrackedWorkspaceCmd,
  type TrackedWorkspaceFile
} from "./oaHarnessCore.ts"
import { OPENAGENTS_PROVIDER_ID } from "./neonProviderPlugin.ts"
import { PSIONIC_PROVIDER_ID } from "./psionicProviderPlugin.ts"
import {
  countTextLines,
  projectMcpCatalogToDisk,
  resolveOpenAgentsSessionsRoot,
  resolveOpenCodeGlobalToolOutputDirs,
  resolveSessionMcpsDir,
  resolveSessionTerminalsDir,
  resolveSessionToolOutputsDir,
  sanitizeArtifactSegment,
  spillOversizedToolOutput
} from "./sessionArtifacts.ts"
import {
  computeCompactionPrefixDigest,
  SpeculativeCompactionOrchestrator,
  type SpeculativeCompactionConfig
} from "./speculativeCompaction.ts"
import { VerifiedMemoryLedger } from "./verifiedMemory.ts"

export interface ActiveProviderAndContext {
  readonly providerID: string
  readonly contextTokens: number
}

export interface FireLoopHaltEvent {
  readonly sessionId: string
  readonly triggerKind: "duplicate_hard_block" | "circular_actions" | "step_cap"
  readonly reason: string
  readonly summary: string
  readonly editedFiles: ReadonlyArray<string>
  readonly viewedFiles: ReadonlyArray<string>
  readonly toolSteps: number
}

export interface OaWorkerHarnessPluginOptions {
  /** Returns the current workspace root directory (optionally scoped to a specific OpenCode session). */
  readonly getCwd: (sessionID?: string) => string
  /** Optional dynamic pinned context (`MWW_PINNED`, non-evictable across compaction). */
  readonly getPinnedContext?: (() => string) | undefined
  /** Optional local IANA timezone provider (defaults to `process.env.TZ` / system `Intl` timezone). */
  readonly getTimezone?: (() => string) | undefined
  /** Optional harness config overrides (defaults to hillclimbed production settings + `OA_EXP_*` env). */
  readonly config?: Partial<OaWorkerHarnessConfig> | undefined
  /** Optional shared mutable diagnostics counter object read by `OpenAgentsEngine.getHarnessDiagnostics()`. */
  readonly diagnostics?: OaHarnessDiagnostics | undefined
  /** Backward-compatible single provider filter (set `null` to apply across all providers). */
  readonly providerID?: string | null | undefined
  /** Multi-provider scope filter (default: `["openagents", "psionic"]`; set `null` to apply across all providers). */
  readonly providerIDs?: ReadonlyArray<string> | null | undefined
  /** Dynamic active provider & context window lookup per session (used by `execute.after`, `context`, and `compaction`). */
  readonly getActiveProviderAndContext?: ((sessionID?: string) => ActiveProviderAndContext) | undefined
  /** Optional predicate identifying explicit manual compactions so auto-compaction cooldown does not apply. */
  readonly isManualCompactionInFlight?: ((sessionID?: string) => boolean) | undefined
  /** Optional reactive callback invoked when `session.hook("compaction")` completes for `sessionID`. */
  readonly onCompactionCompleted?: ((sessionID: string) => void) | undefined
  /** Optional circuit-breaker callback invoked when the sliding-window loop breaker or step cap trips `FireLoop` (#14225). */
  readonly onFireLoopHalt?: ((event: FireLoopHaltEvent) => void) | undefined
  /** Optional callback notifying the Psionic provider when repeat/reasoning duplication warrants bumping sampling (`#14226`). */
  readonly onSamplingRepeatBumpChange?: ((sessionID: string, active: boolean, level?: 0 | 1 | 2) => void) | undefined
  /** Optional registration callback receiving a per-session turn-halt resetter invoked by the engine when a turn terminates. */
  readonly registerTurnHaltReset?: ((resetFn: (sessionID: string) => void) => void) | undefined
  /** Optional predicate reporting whether the active turn for `sessionID` is an autonomous background wakeup (#14251). */
  readonly isAutonomousTurn?: ((sessionID: string) => boolean) | undefined
  /** Optional callback invoked when `ack_notification` quietly acknowledges an autonomous wakeup turn (#14251). */
  readonly onTurnAcknowledged?: ((sessionID: string) => void) | undefined
  /** Optional shared `DynamicToolRegistry` for Tier 2 dynamic tool discovery, dispatch, and MCP namespace updates (#14252). */
  readonly dynamicToolRegistry?: DynamicToolRegistry | undefined
  /** Optional two-threshold speculative compaction config (`false` disables background speculative compaction, #14254). */
  readonly speculativeCompaction?: SpeculativeCompactionConfig | false | undefined
  /** Optional shared `SpeculativeCompactionOrchestrator` instance for observability/testing (#14254). */
  readonly speculativeCompactionOrchestrator?: SpeculativeCompactionOrchestrator | undefined
  /** Optional base directory for session `tool-outputs/` spills & `terminals/` mirrors (default: `~/.openagents/sessions`, #14255). */
  readonly sessionsDir?: string | undefined
  /** Optional maximum total bytes across `<sessionsDir>/<sessionId>/tool-outputs/` before LRU pruning (default: `50 MiB`, #14255). */
  readonly toolOutputQuotaBytes?: number | undefined
  /** Optional base directory for persistent session & personal file stores (default: `~/.openagents/stores`, #14256). */
  readonly storesDir?: string | undefined
  /** Optional personal store user scope identifier (default: `"default"`, #14256). */
  readonly personalStoreScope?: string | undefined
  /** Optional per-store SQLite live-bytes quota (default: `100 MiB`, #14256). */
  readonly storeQuotaBytes?: number | undefined
  /** Optional SQLite FTS5 conversation search DB path (default: `~/.openagents/search/conversations.db`, #14256). */
  readonly searchDbPath?: string | undefined
  /** Optional base directory for sanitized `.jsonl` project transcript mirrors (default: `~/.openagents/projects`, #14256). */
  readonly projectsDir?: string | undefined
  /** Optional base directory for Merkle + 256-bit SimHash workspace structural indexes (default: `~/.openagents/index`, #14258). */
  readonly indexDir?: string | undefined
  /** Optional resolver mapping an OpenCode `sessionID` to its OpenAgents `conversationId` (#14256). */
  readonly resolveConversationId?: ((sessionID: string) => string | null) | undefined
  /** Optional consumer returning & clearing the latest completed step's `reasoningTokens` for `sessionID`. */
  readonly consumeLatestStepReasoningTokens?: ((sessionID: string) => number | undefined) | undefined
  /** Optional predicate reporting whether `sessionID` has an open interactive permission or question prompt (#14266). */
  readonly hasPendingSessionApproval?: ((sessionID: string) => boolean) | undefined
  /** Optional shared `LspWorkspaceManager` instance for lazy Tier-2 `lsp` tools and deterministic teardown (#14267). */
  readonly lspWorkspaceManager?: LspWorkspaceManager | undefined
}

interface SessionHarnessState {
  cwd: string
  lastProviderID: string
  lastContextTokens: number
  staticMultiRepoSection: string | null
  staticGitSnapshotSection: string | null
  staticLandmarkSection: string | null
  initialDirtyPaths: ReadonlySet<string> | null
  contextTurnCount: number
  lastCompactionTurn: number
  lastObsMaskTurn: number
  frozenSessionDate: string
  lastEstimatedPromptTokens: number
  justCompactedPendingCheck: boolean
  seq: number
  editEpoch: number
  readonly viewedAbsPaths: Set<string>
  readonly editedAbsPaths: Set<string>
  readonly trackedFiles: Map<string, TrackedWorkspaceFile>
  readonly trackedCmds: Array<TrackedWorkspaceCmd>
  // Sliding-window loop breaker + step/spin budget state (#14225)
  readonly recentToolWindow: Array<ToolCallWindowEntry>
  readonly pendingLoopWarnByCallId: Map<string, string>
  readonly pendingShellSnapshots: Map<string, ShellMutationSnapshot>
  readonly lastToolOutputBySig: Map<string, string>
  consecutiveHardBlocks: number
  turnStepCount: number
  readonly seenTurnStepKeys: Set<string>
  consecutiveReadOnlySteps: number
  readonly seenReadOnlyStepKeys: Set<string>
  readOnlySpinCueSent: boolean
  stepWrapUpCueSent: boolean
  isGoalModeTurn: boolean
  fireLoopHaltedReason: string | null
  samplingRepeatBumpLevel: 0 | 1 | 2
  carryOverRepeatBumpAfterHalt: boolean
  // ToolPulse Failure Inertia state
  lastErrorSig: string
  errorInertiaCount: number
  // PMCoder anti-spiral state
  failStreak: number
  lastEditedPath: string
  sameFileChurn: number
  pmBacktracks: number
  // FaithCheck state
  faithRetries: number
  receipts: FaithCheckReceipts
  // Immutable user goal memory across compactions (#14222)
  originalUserGoal: string
  latestUserTurnText: string
  // Break-even observation masking sticky cache (callId -> deterministic stub)
  readonly maskedCallStubs: Map<string, string>
  // Frozen prefix baseline, sticky tail context deltas & prefix-cache observer (#14250)
  compactionEpoch: number
  frozenPrefixBaseline: {
    readonly providerId: string
    readonly contextTier: string
    readonly customSysPrompt: string
  } | null
  lastEmittedContextState: ContextDeltaSnapshot | null
  readonly stickyContextDeltas: Array<{
    readonly msgIndex: number
    readonly deltaBlock: string
  }>
  lastPrefixFingerprint: PromptPrefixFingerprint | null
  // Autonomous wakeup acknowledgment state (#14251)
  isAutonomousWakeupTurn: boolean
  latestWakeupText: string
  turnAcknowledgedQuietly: boolean
  // Verbatim user security/boundary constraints & active speculative compaction cutover (#14254)
  readonly userSecurityConstraints: Array<string>
  activeSpeculativeCutover: {
    readonly rawSnapshotCount: number
    readonly rawPrefixDigest: string
    readonly checkpointText: string
  } | null
  longReasoningState: LongReasoningReminderState | null
  lastProjectedMcpDigest: string
  // Subagent context fork & `/goal` clean-room `verify` receipt state (#14266)
  isForkChild: boolean
  lastSentParentForkSnapshot: ParentForkSnapshot | null
  goalModeStatus: "inactive" | "active" | "complete"
  goalVerifyGateRetries: number
  readonly cleanVerifyReceipts: Array<{
    readonly childSessionID: string
    readonly summary: string
    readonly verifiedAtMs: number
  }>
}

const createSessionState = (cwd: string): SessionHarnessState => ({
  cwd,
  lastProviderID: "",
  lastContextTokens: 0,
  staticMultiRepoSection: null,
  staticGitSnapshotSection: null,
  staticLandmarkSection: null,
  initialDirtyPaths: null,
  contextTurnCount: 0,
  lastCompactionTurn: -100,
  lastObsMaskTurn: -100,
  frozenSessionDate: "",
  lastEstimatedPromptTokens: 0,
  justCompactedPendingCheck: false,
  seq: 0,
  editEpoch: 0,
  viewedAbsPaths: new Set(),
  editedAbsPaths: new Set(),
  trackedFiles: new Map(),
  trackedCmds: [],
  recentToolWindow: [],
  pendingLoopWarnByCallId: new Map(),
  pendingShellSnapshots: new Map(),
  lastToolOutputBySig: new Map(),
  consecutiveHardBlocks: 0,
  turnStepCount: 0,
  seenTurnStepKeys: new Set(),
  consecutiveReadOnlySteps: 0,
  seenReadOnlyStepKeys: new Set(),
  readOnlySpinCueSent: false,
  stepWrapUpCueSent: false,
  isGoalModeTurn: false,
  fireLoopHaltedReason: null,
  samplingRepeatBumpLevel: 0,
  carryOverRepeatBumpAfterHalt: false,
  lastErrorSig: "",
  errorInertiaCount: 0,
  failStreak: 0,
  lastEditedPath: "",
  sameFileChurn: 0,
  pmBacktracks: 0,
  faithRetries: 0,
  receipts: createEmptyFaithCheckReceipts(),
  originalUserGoal: "",
  latestUserTurnText: "",
  maskedCallStubs: new Map(),
  compactionEpoch: 0,
  frozenPrefixBaseline: null,
  lastEmittedContextState: null,
  stickyContextDeltas: [],
  lastPrefixFingerprint: null,
  isAutonomousWakeupTurn: false,
  latestWakeupText: "",
  turnAcknowledgedQuietly: false,
  userSecurityConstraints: [],
  activeSpeculativeCutover: null,
  longReasoningState: null,
  lastProjectedMcpDigest: "",
  isForkChild: false,
  lastSentParentForkSnapshot: null,
  goalModeStatus: "inactive",
  goalVerifyGateRetries: 0,
  cleanVerifyReceipts: []
})

const asRecord = (val: unknown): Record<string, unknown> =>
  typeof val === "object" && val !== null ? (val as Record<string, unknown>) : {}

const strField = (rec: Record<string, unknown>, ...keys: ReadonlyArray<string>): string => {
  for (const k of keys) {
    const v = rec[k]
    if (typeof v === "string" && v.trim().length > 0) return v.trim()
  }
  return ""
}

const extractPatchPaths = (patchText: string): Array<string> => {
  const paths: Array<string> = []
  const seen = new Set<string>()
  const re = /^\*\*\* (?:Update|Add|Delete) File:\s+(.+)$/gm
  let m: RegExpExecArray | null
  while ((m = re.exec(patchText)) !== null) {
    const p = m[1]!.trim()
    if (p && !seen.has(p)) {
      seen.add(p)
      paths.push(p)
    }
  }
  return paths
}

const resolveToolPath = (cwd: string, rawPath: string): { readonly absPath: string; readonly relPath: string } => {
  const absPath = path.isAbsolute(rawPath) ? path.resolve(rawPath) : path.resolve(cwd, rawPath)
  const relRaw = path.relative(cwd, absPath).replace(/\\/g, "/")
  const relPath = relRaw && !relRaw.startsWith("..") ? relRaw : rawPath.replace(/\\/g, "/")
  return { absPath, relPath }
}

const readToolResultText = (result: Tool.Result): string => {
  if (typeof result.content === "string") return result.content
  if (Array.isArray(result.content)) {
    const chunks: Array<string> = []
    for (const part of result.content) {
      if (part.type === "text") chunks.push(part.text)
    }
    if (chunks.length > 0) return chunks.join("\n")
  }
  if (typeof result.output === "string") return result.output
  if (result.output !== undefined) {
    try {
      return JSON.stringify(result.output)
    } catch {
      return String(result.output)
    }
  }
  return ""
}

const appendNoticeToToolResult = (result: Tool.Result, notice: string): Tool.Result => {
  if (!notice.trim()) return result
  if (typeof result.content === "string") {
    return { ...result, content: `${result.content}\n${notice}` }
  }
  if (Array.isArray(result.content)) {
    return {
      ...result,
      content: [...result.content, { type: "text" as const, text: `\n${notice}` }]
    }
  }
  if (typeof result.output === "string") {
    return { ...result, output: `${result.output}\n${notice}` }
  }
  return {
    ...result,
    content: [{ type: "text" as const, text: notice }]
  }
}

const appendDeltaToContextMessage = <M extends object>(msg: M, deltaBlock: string): M => {
  if (!deltaBlock.trim()) return msg
  const rec = msg as unknown as Record<string, unknown>
  const role = rec["role"]
  const content = rec["content"]

  if (role === "tool" && Array.isArray(content) && content.length > 0) {
    const parts = [...(content as Array<Record<string, unknown>>)]
    for (let i = parts.length - 1; i >= 0; i--) {
      const part = parts[i]!
      if (part["type"] !== "tool-result") continue
      const resVal = part["result"]
      if (typeof resVal === "string") {
        parts[i] = { ...part, result: `${resVal}\n\n${deltaBlock}` }
      } else if (typeof resVal === "object" && resVal !== null) {
        const resRec = resVal as Record<string, unknown>
        if (resRec["type"] === "text" && typeof resRec["value"] === "string") {
          parts[i] = {
            ...part,
            result: { ...resRec, value: `${resRec["value"]}\n\n${deltaBlock}` }
          }
        } else if (resRec["type"] === "content" && Array.isArray(resRec["value"])) {
          parts[i] = {
            ...part,
            result: {
              ...resRec,
              value: [...(resRec["value"] as Array<unknown>), { type: "text", text: `\n\n${deltaBlock}` }]
            }
          }
        } else {
          const base = extractTextFromResultValue(resVal).text
          parts[i] = {
            ...part,
            result: { type: "text", value: base ? `${base}\n\n${deltaBlock}` : deltaBlock }
          }
        }
      } else {
        parts[i] = { ...part, result: { type: "text", value: deltaBlock } }
      }
      return { ...msg, content: parts } as M
    }
  }

  if (typeof content === "string") {
    return { ...msg, content: content.length > 0 ? `${content}\n\n${deltaBlock}` : deltaBlock } as M
  }
  if (Array.isArray(content)) {
    return {
      ...msg,
      content: [...content, { type: "text", text: `\n\n${deltaBlock}` }]
    } as M
  }
  return msg
}

const buildContextCheckpointMessage = <M extends object>(checkpointText: string, templateMsg?: M): M => {
  const rec = templateMsg ? asRecord(templateMsg) : {}
  if (typeof rec["content"] === "string") {
    return { role: "user", content: checkpointText } as unknown as M
  }
  return {
    role: "user",
    content: [{ type: "text", text: checkpointText }]
  } as unknown as M
}

const extractMessagePrimaryText = (msg: unknown): string => {
  const rec = asRecord(msg)
  const c = rec["content"]
  if (typeof c === "string") return c
  if (Array.isArray(c)) {
    return c
      .map((p) => {
        const pr = asRecord(p)
        return typeof pr["text"] === "string" ? pr["text"] : ""
      })
      .join("\n")
  }
  return ""
}

const findLastContextTailMessageIndex = (messages: ReadonlyArray<unknown>): number => {
  for (let i = messages.length - 1; i >= 0; i--) {
    const rec = asRecord(messages[i])
    if (rec["role"] === "user" || rec["role"] === "tool") return i
  }
  return messages.length > 0 ? messages.length - 1 : -1
}

const resolveActiveTimezone = (getTimezone?: (() => string) | undefined): string => {
  const explicit = getTimezone?.()?.trim() ?? ""
  if (explicit.length > 0) return explicit
  const envTz = (process.env["TZ"] ?? "").trim()
  if (envTz.length > 0) return envTz
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"
  } catch {
    return "UTC"
  }
}

interface ReplaceOversizedSpillContext {
  readonly sessionId: string
  readonly callId: string
  readonly sessionsRoot: string
  readonly maxQuotaBytes?: number | undefined
  readonly diagnostics?: OaHarnessDiagnostics | undefined
}

interface SpillChunkOutcome {
  readonly text: string
  readonly spilledPath?: string | undefined
  readonly originalBytes?: number | undefined
  readonly originalLines?: number | undefined
}

const boundLinesAndCharsInline = (rawText: string, targetChars: number, targetLines: number): string => {
  let bounded = rawText
  if (targetLines > 0) {
    const lines = bounded.split("\n")
    if (lines.length > targetLines) {
      const headLines = Math.max(4, Math.floor(targetLines * 0.4))
      const tailLines = Math.max(4, targetLines - headLines)
      const omitted = Math.max(0, lines.length - headLines - tailLines)
      bounded = `${lines.slice(0, headLines).join("\n")}\n... [trimmed tool output: omitted ${omitted.toLocaleString("en-US")} lines (${lines.length.toLocaleString("en-US")} lines total)] ...\n${lines.slice(lines.length - tailLines).join("\n")}`
    }
  }
  if (bounded.length > targetChars) {
    bounded = shrinkHeadTail(bounded, targetChars, "trimmed tool output")
  }
  return bounded
}

const spillAndTruncateChunk = (
  rawText: string,
  targetChars: number,
  targetLines: number,
  spillCtx?: ReplaceOversizedSpillContext,
  partSuffix = ""
): SpillChunkOutcome => {
  if (!spillCtx) {
    return {
      text: boundLinesAndCharsInline(rawText, targetChars, targetLines),
      originalBytes: Buffer.byteLength(rawText, "utf8"),
      originalLines: countTextLines(rawText)
    }
  }
  try {
    const spilled = spillOversizedToolOutput({
      sessionId: spillCtx.sessionId,
      callId: partSuffix ? `${spillCtx.callId}_${partSuffix}` : spillCtx.callId,
      rawText,
      targetChars,
      targetLines,
      sessionsRoot: spillCtx.sessionsRoot,
      maxQuotaBytes: spillCtx.maxQuotaBytes
    })
    if (spillCtx.diagnostics) {
      spillCtx.diagnostics.spilledToolOutputs += 1
      spillCtx.diagnostics.spilledToolOutputBytes += spilled.storedBytes
    }
    return {
      text: spilled.truncatedText,
      spilledPath: spilled.spillPath,
      originalBytes: spilled.totalBytes,
      originalLines: spilled.totalLines
    }
  } catch {
    return {
      text: boundLinesAndCharsInline(rawText, targetChars, targetLines),
      originalBytes: Buffer.byteLength(rawText, "utf8"),
      originalLines: countTextLines(rawText)
    }
  }
}

const isChunkOversized = (text: string, spillBudget: ToolSpillBudget): boolean =>
  text.length > spillBudget.thresholdChars ||
  Buffer.byteLength(text, "utf8") > spillBudget.thresholdChars ||
  countTextLines(text) > spillBudget.thresholdLines

const stampToolResultTruncatedMeta = (
  result: Tool.Result,
  truncated: boolean,
  extra?: Partial<Pick<SpillChunkOutcome, "spilledPath" | "originalBytes" | "originalLines">>
): Tool.Result => ({
  ...result,
  metadata: {
    ...asRecord(result.metadata),
    truncated,
    ...(extra?.spilledPath ? { spilledPath: extra.spilledPath } : {}),
    ...(extra?.originalBytes !== undefined ? { originalBytes: extra.originalBytes } : {}),
    ...(extra?.originalLines !== undefined ? { originalLines: extra.originalLines } : {})
  }
})

const readCompleteShellSourceIfAvailable = (result: Tool.Result): string | null => {
  const outRec = asRecord(result.output)
  const metaRec = asRecord(result.metadata)
  const rawPath = strField(outRec, "outputPath", "file") || strField(metaRec, "outputPath", "file")
  if (!rawPath) return null
  try {
    const st = fs.statSync(rawPath)
    if (!st.isFile() || st.size <= 0 || st.size > 64 * 1024 * 1024) return null
    return fs.readFileSync(rawPath, "utf8")
  } catch {
    return null
  }
}

const replaceOversizedToolResult = (
  result: Tool.Result,
  spillBudget: ToolSpillBudget,
  spillCtx?: ReplaceOversizedSpillContext
): { readonly result: Tool.Result; readonly truncated: boolean } => {
  const { targetChars, targetLines } = spillBudget
  const fullShellSource = spillCtx ? readCompleteShellSourceIfAvailable(result) : null
  if (typeof result.content === "string" && isChunkOversized(result.content, spillBudget)) {
    const out = spillAndTruncateChunk(fullShellSource ?? result.content, targetChars, targetLines, spillCtx)
    return {
      result: stampToolResultTruncatedMeta({ ...result, content: out.text }, true, out),
      truncated: true
    }
  }
  if (Array.isArray(result.content)) {
    const parts = result.content
    let changed = false
    let usedFullShellSource = false
    let firstSpillMeta: SpillChunkOutcome | undefined
    const next = parts.map((part, idx) => {
      if (part.type === "text" && isChunkOversized(part.text, spillBudget)) {
        changed = true
        const rawSource =
          !usedFullShellSource && fullShellSource && fullShellSource.length >= part.text.length
            ? ((usedFullShellSource = true), fullShellSource)
            : part.text
        const out = spillAndTruncateChunk(
          rawSource,
          targetChars,
          targetLines,
          spillCtx,
          parts.length > 1 && idx > 0 ? `p${idx}` : ""
        )
        if (!firstSpillMeta) firstSpillMeta = out
        return {
          ...part,
          text: out.text
        }
      }
      return part
    })
    if (changed) {
      return {
        result: stampToolResultTruncatedMeta({ ...result, content: next }, true, firstSpillMeta),
        truncated: true
      }
    }
  }
  if (typeof result.output === "string" && isChunkOversized(result.output, spillBudget)) {
    const out = spillAndTruncateChunk(fullShellSource ?? result.output, targetChars, targetLines, spillCtx)
    return {
      result: stampToolResultTruncatedMeta({ ...result, output: out.text }, true, out),
      truncated: true
    }
  }
  return { result, truncated: false }
}

const extractTextFromResultValue = (val: unknown): { readonly text: string; readonly isError: boolean } => {
  if (typeof val !== "object" || val === null) {
    return { text: typeof val === "string" ? val : "", isError: false }
  }
  const rec = val as Record<string, unknown>
  const type = rec["type"]
  const inner = rec["value"]
  if (type === "error") {
    return { text: typeof inner === "string" ? inner : JSON.stringify(inner ?? ""), isError: true }
  }
  if (type === "text") {
    return { text: typeof inner === "string" ? inner : JSON.stringify(inner ?? ""), isError: false }
  }
  if (type === "json") {
    return { text: typeof inner === "string" ? inner : JSON.stringify(inner ?? ""), isError: false }
  }
  if (type === "content" && Array.isArray(inner)) {
    const chunks: Array<string> = []
    for (const item of inner) {
      if (typeof item === "object" && item !== null && (item as Record<string, unknown>)["type"] === "text") {
        const t = (item as Record<string, unknown>)["text"]
        if (typeof t === "string") chunks.push(t)
      }
    }
    return { text: chunks.join("\n"), isError: false }
  }
  return { text: "", isError: false }
}

const convertSessionMessagesToCompactable = (
  messages: ReadonlyArray<unknown>
): Array<CompactableMessage> => {
  const out: Array<CompactableMessage> = []
  for (const raw of messages) {
    const msg = raw as unknown as Record<string, unknown>
    const role = msg["role"]
    const content = msg["content"]
    if (role === "user") {
      const texts: Array<string> = []
      if (typeof content === "string") texts.push(content)
      else if (Array.isArray(content)) {
        for (const p of content) {
          const rec = asRecord(p)
          if (rec["type"] === "text" && typeof rec["text"] === "string") texts.push(rec["text"])
        }
      }
      out.push({ role: "user", text: texts.join("\n") })
    } else if (role === "assistant") {
      const texts: Array<string> = []
      const calls: Array<{ readonly name: string; readonly args: string }> = []
      if (typeof content === "string") texts.push(content)
      else if (Array.isArray(content)) {
        for (const p of content) {
          const rec = asRecord(p)
          if (rec["type"] === "text" && typeof rec["text"] === "string") {
            texts.push(rec["text"])
          } else if (rec["type"] === "tool-call") {
            const name = typeof rec["name"] === "string" ? rec["name"] : "tool"
            let args = ""
            try {
              args = typeof rec["input"] === "string" ? rec["input"] : JSON.stringify(rec["input"] ?? {})
            } catch {
              args = ""
            }
            calls.push({ name, args })
          }
        }
      }
      out.push({ role: "assistant", text: texts.join("\n"), toolCalls: calls })
    } else if (role === "tool") {
      const results: Array<{ readonly name: string; readonly text: string; readonly isError: boolean }> = []
      if (Array.isArray(content)) {
        for (const p of content) {
          const rec = asRecord(p)
          if (rec["type"] === "tool-result") {
            const name = typeof rec["name"] === "string" ? rec["name"] : "tool"
            const parsed = extractTextFromResultValue(rec["result"])
            results.push({ name, text: parsed.text, isError: parsed.isError })
          }
        }
      }
      out.push({ role: "tool", text: "", toolResults: results })
    }
  }
  return out
}

const estimateMessageChars = (msg: unknown): number => {
  try {
    return JSON.stringify(msg).length
  } catch {
    return 128
  }
}

interface ObsMaskContextOptions {
  readonly cacheCPct: number
  readonly providerID: string
  readonly activeCtxTokens: number
  readonly extraPromptChars: number
  readonly onlyReapplyExisting?: boolean | undefined
}

/**
 * Applies Break-Even Epoch Observation Masking (`2508.21433` + `2611.22238`) in place on
 * `messages` before a model request, using `state.maskedCallStubs` so previously masked
 * tool results stay byte-identical across subsequent turns.
 *
 * For `psionic` (local KV + shortconv prefix cache, `#14224`):
 *   - Keeps the last `keepM = 6` tool-result turns intact so multi-file editing never re-reads.
 *   - Stays strictly append-only below 80% of `activeCtxTokens`.
 *   - Enforces `>= 10` turn cooldown between mask epochs, `>= 24 KiB` batch reclaim at 32K,
 *     and a local prefill break-even gate requiring reclaimed tokens >= 25% of invalidated prefix.
 */
const applyStickyBreakEvenObsMask = <M extends object>(
  messages: Array<M>,
  state: SessionHarnessState,
  opts: ObsMaskContextOptions
): number => {
  const isPsionic = opts.providerID === PSIONIC_PROVIDER_ID
  const isLocalCloudMode = !isPsionic && opts.cacheCPct >= 100
  const keepM = isPsionic
    ? PSIONIC_OBS_MASK_KEEP_RECENT
    : isLocalCloudMode
      ? 2
      : CLOUD_OBS_MASK_KEEP_RECENT
  const epochThresh = isPsionic
    ? psionicObsMaskMinBytes(opts.activeCtxTokens)
    : isLocalCloudMode
      ? 4096
      : 12_288
  const minBlk = 512

  // First re-apply any previously masked callIds so the masked prefix stays byte-identical.
  const toolMsgIndices: Array<number> = []
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i] as unknown as Record<string, unknown>
    if (m["role"] !== "tool" || !Array.isArray(m["content"])) continue
    toolMsgIndices.push(i)
    const parts = m["content"] as Array<Record<string, unknown>>
    let mutated = false
    const nextParts = parts.map((p) => {
      if (p["type"] !== "tool-result") return p
      const callId = typeof p["id"] === "string" ? p["id"] : ""
      const cachedStub = callId ? state.maskedCallStubs.get(callId) : undefined
      if (!cachedStub) return p
      mutated = true
      return {
        ...p,
        result: { type: "text", value: cachedStub }
      }
    })
    if (mutated) {
      messages[i] = { ...messages[i]!, content: nextParts } as M
    }
  }

  const totTr = toolMsgIndices.length
  if (opts.onlyReapplyExisting || totTr <= keepM) return 0

  if (isPsionic) {
    // Cooldown guard: never commit another KV-invalidating mask epoch within 10 turns (#14224).
    if (state.contextTurnCount - state.lastObsMaskTurn < PSIONIC_OBS_MASK_COOLDOWN_TURNS) {
      return 0
    }
    // Strictly append-only until estimated prompt tokens exceed 80% of activeCtxTokens.
    let msgChars = 0
    for (let i = 0; i < messages.length; i++) {
      msgChars += estimateMessageChars(messages[i]!)
    }
    const estPromptTokens = estimateTextTokens(opts.extraPromptChars + msgChars)
    if (!shouldTriggerPsionicObsMask(estPromptTokens, opts.activeCtxTokens)) {
      return 0
    }
  } else if (!isLocalCloudMode) {
    // Conservative cloud remaining-turns gate (`fd030ccc1b`): never bust a warm cloud cache
    // on short trajectories (< 8 tool-result turns) where remaining turns cannot amortize (1-c)*S.
    if (totTr < 8) {
      return 0
    }
    // Cooldown guard: never mask repeatedly across consecutive synthesis turns.
    if (state.contextTurnCount - state.lastObsMaskTurn < CLOUD_OBS_MASK_COOLDOWN_TURNS) {
      return 0
    }
    // Context-pressure gate: never wipe retrieved tool outputs (e.g. chat lists/dumps)
    // on a 200K–1M context cloud model while total prompt utilization is low.
    let msgChars = 0
    for (let i = 0; i < messages.length; i++) {
      msgChars += estimateMessageChars(messages[i]!)
    }
    const estPromptTokens = estimateTextTokens(opts.extraPromptChars + msgChars)
    if (!shouldTriggerCloudObsMask(estPromptTokens, opts.activeCtxTokens)) {
      return 0
    }
  }

  const maskMsgIndices = toolMsgIndices.slice(0, totTr - keepM)
  let unmaskedBytes = 0
  let reclaimedBytes = 0
  let firstMutMsgIdx = -1
  const pendingMasks: Array<{
    readonly msgIdx: number
    readonly partIdx: number
    readonly callId: string
    readonly stub: string
  }> = []

  for (const msgIdx of maskMsgIndices) {
    const m = messages[msgIdx] as unknown as Record<string, unknown>
    const parts = m["content"] as Array<Record<string, unknown>>
    for (let pi = 0; pi < parts.length; pi++) {
      const p = parts[pi]!
      if (p["type"] !== "tool-result") continue
      const callId = typeof p["id"] === "string" ? p["id"] : `${msgIdx}:${pi}`
      if (state.maskedCallStubs.has(callId)) continue
      const name = typeof p["name"] === "string" ? p["name"] : "tool"
      const parsed = extractTextFromResultValue(p["result"])
      if (parsed.text.length <= minBlk || parsed.text.startsWith("[Observation masked:")) continue
      if (firstMutMsgIdx < 0) firstMutMsgIdx = msgIdx
      const stub = buildMaskedObservationStub(name, parsed.text, parsed.isError)
      unmaskedBytes += parsed.text.length
      reclaimedBytes += Math.max(0, parsed.text.length - stub.length)
      pendingMasks.push({
        msgIdx,
        partIdx: pi,
        callId,
        stub
      })
    }
  }

  if (unmaskedBytes < epochThresh || firstMutMsgIdx < 0 || pendingMasks.length === 0) {
    return 0
  }

  let invalidatedBytes = 0
  for (let i = firstMutMsgIdx; i < messages.length; i++) {
    invalidatedBytes += estimateMessageChars(messages[i]!)
  }

  if (isPsionic) {
    if (!psionicObsMaskBreakEven(reclaimedBytes, invalidatedBytes)) {
      return 0
    }
  } else {
    const suffixBytes = Math.max(0, invalidatedBytes - unmaskedBytes)
    const estR = isLocalCloudMode ? 16 : 6
    if (!obsMaskBreakEven(unmaskedBytes, suffixBytes, estR, opts.cacheCPct)) {
      return 0
    }
  }

  // Commit the epoch masks into both the request messages and sticky session map.
  if (isPsionic || !isLocalCloudMode) {
    state.lastObsMaskTurn = state.contextTurnCount
  }
  const byMsg = new Map<number, Map<number, string>>()
  for (const pm of pendingMasks) {
    state.maskedCallStubs.set(pm.callId, pm.stub)
    let inner = byMsg.get(pm.msgIdx)
    if (!inner) {
      inner = new Map()
      byMsg.set(pm.msgIdx, inner)
    }
    inner.set(pm.partIdx, pm.stub)
  }

  for (const [msgIdx, partMap] of byMsg) {
    const m = messages[msgIdx] as unknown as Record<string, unknown>
    const parts = m["content"] as Array<Record<string, unknown>>
    const nextParts = parts.map((p, idx) => {
      const stub = partMap.get(idx)
      if (!stub) return p
      return {
        ...p,
        result: { type: "text", value: stub }
      }
    })
    messages[msgIdx] = { ...messages[msgIdx]!, content: nextParts } as M
  }

  return pendingMasks.length
}

const extractLastAssistantTextFromContext = (items: ReadonlyArray<unknown>): string => {
  for (let i = items.length - 1; i >= 0; i--) {
    const entry = asRecord(items[i])
    if (entry["type"] === "assistant" || entry["role"] === "assistant") {
      const parts = Array.isArray(entry["parts"])
        ? entry["parts"]
        : Array.isArray(entry["content"])
          ? entry["content"]
          : []
      const chunks: Array<string> = []
      for (const p of parts) {
        const rec = asRecord(p)
        if (typeof rec["text"] === "string" && rec["text"].trim().length > 0) {
          chunks.push(rec["text"])
        }
      }
      if (chunks.length === 0 && typeof entry["text"] === "string") {
        chunks.push(entry["text"])
      }
      const joined = chunks.join("\n").trim()
      if (joined.length > 0) return joined
    }
  }
  return ""
}

const buildVerifiedMemoryTools = (
  ledger: VerifiedMemoryLedger,
  getCwd: () => string
): ReadonlyArray<Tool.Info<any, any>> => {
  const scopeSchema = Schema.Literals(["user", "project", "session"] as const)
  const reasonSchema = Schema.Literals(["correction", "update", "resolve"] as const)

  return [
    {
      name: "memory_remember",
      description:
        "Store a verified durable fact in the SHA-256 hash-chained OpenAgents memory ledger. Refuses API keys, tokens, and secrets.",
      input: Schema.Struct({
        key: Schema.String,
        value: Schema.String,
        scope: Schema.optional(scopeSchema)
      }),
      execute: (input: { readonly key: string; readonly value: string; readonly scope?: "user" | "project" | "session" | undefined }, toolCtx) =>
        Effect.sync(() => {
          const receipt = ledger.remember({
            key: input.key,
            value: input.value,
            scope: input.scope ?? "project",
            projectRoot: getCwd(),
            sessionId: toolCtx.sessionID
          })
          return {
            content: [
              {
                type: "text" as const,
                text: receipt.ok
                  ? `Stored memory [${receipt.scope}] ${receipt.key} (v${receipt.version}, sha256=${receipt.hash?.slice(0, 12)})${receipt.conflict ? " [CONFLICT: value differed from previous entry — confirm and call memory_revise(reason='resolve')]" : ""}.`
                  : `MemoryRemember failed: ${receipt.error ?? "unknown error"}`
              }
            ]
          }
        })
    },
    {
      name: "memory_revise",
      description:
        "Revise an existing verified memory fact with an explicit reason (`correction`, `update`, or `resolve` to settle a conflict).",
      input: Schema.Struct({
        key: Schema.String,
        value: Schema.String,
        reason: Schema.optional(reasonSchema),
        scope: Schema.optional(scopeSchema)
      }),
      execute: (
        input: {
          readonly key: string
          readonly value: string
          readonly reason?: "correction" | "update" | "resolve" | undefined
          readonly scope?: "user" | "project" | "session" | undefined
        },
        toolCtx
      ) =>
        Effect.sync(() => {
          const receipt = ledger.revise({
            key: input.key,
            value: input.value,
            reason: input.reason ?? "update",
            scope: input.scope ?? "project",
            projectRoot: getCwd(),
            sessionId: toolCtx.sessionID
          })
          return {
            content: [
              {
                type: "text" as const,
                text: receipt.ok
                  ? `Revised memory [${receipt.scope}] ${receipt.key} (v${receipt.version}, sha256=${receipt.hash?.slice(0, 12)}).`
                  : `MemoryRevise failed: ${receipt.error ?? "unknown error"}`
              }
            ]
          }
        })
    },
    {
      name: "memory_forget",
      description:
        "Cryptographically zero-overwrite and tombstone a verified memory fact across the hash-chained ledger.",
      input: Schema.Struct({
        key: Schema.String,
        scope: Schema.optional(scopeSchema)
      }),
      execute: (input: { readonly key: string; readonly scope?: "user" | "project" | "session" | undefined }, toolCtx) =>
        Effect.sync(() => {
          const receipt = ledger.forget({
            key: input.key,
            scope: input.scope ?? "project",
            projectRoot: getCwd(),
            sessionId: toolCtx.sessionID
          })
          return {
            content: [
              {
                type: "text" as const,
                text: receipt.ok
                  ? `Forgot and zero-overwrote memory [${receipt.scope}] ${receipt.key} (v${receipt.version}, sha256=${receipt.hash?.slice(0, 12)}).`
                  : `MemoryForget failed: ${receipt.error ?? "unknown error"}`
              }
            ]
          }
        })
    },
    {
      name: "memory_search",
      description: "Search active verified facts in the SHA-256 hash-chained memory ledger.",
      input: Schema.Struct({
        query: Schema.String,
        limit: Schema.optional(Schema.Number)
      }),
      execute: (input: { readonly query: string; readonly limit?: number | undefined }, toolCtx) =>
        Effect.sync(() => {
          const res = ledger.search(input.query, {
            projectRoot: getCwd(),
            sessionId: toolCtx.sessionID,
            limit: input.limit
          })
          if (!res.ok) {
            return {
              content: [{ type: "text" as const, text: `MemorySearch failed closed: ${res.error ?? "chain error"}` }]
            }
          }
          if (res.matches.length === 0) {
            return { content: [{ type: "text" as const, text: "No matching verified memory facts." }] }
          }
          const lines = res.matches.map(
            (f) => `- [${f.scope}] ${f.key} (v${f.version}): ${f.value}${f.conflict ? " [CONFLICT]" : ""}`
          )
          return { content: [{ type: "text" as const, text: lines.join("\n") }] }
        })
    }
  ]
}

const resolveAllowedProviders = (
  options: Pick<OaWorkerHarnessPluginOptions, "providerID" | "providerIDs">
): ReadonlySet<string> | null => {
  if (options.providerIDs !== undefined) {
    if (options.providerIDs === null) return null
    return new Set(options.providerIDs.map((p) => p.trim()).filter(Boolean))
  }
  if (options.providerID !== undefined) {
    if (options.providerID === null) return null
    const clean = options.providerID.trim()
    return clean.length > 0 ? new Set([clean]) : new Set()
  }
  return null
}

export const createOaWorkerHarnessPlugin = (
  options: OaWorkerHarnessPluginOptions
): Plugin.Plugin => {
  const cfg = resolveOaWorkerHarnessConfig(options.config)
  const diag = options.diagnostics ?? createEmptyHarnessDiagnostics()
  const ledger = new VerifiedMemoryLedger(cfg.memoryLogPath)
  const sessions = new Map<string, SessionHarnessState>()
  const allowedProviders = resolveAllowedProviders(options)

  const isProviderAllowed = (providerID: string): boolean =>
    allowedProviders === null || allowedProviders.has(providerID)

  const resolveSessionProviderAndContext = (
    sessionID: string,
    st: SessionHarnessState,
    eventProviderID?: string | undefined
  ): ActiveProviderAndContext => {
    const dynamic = options.getActiveProviderAndContext?.(sessionID)
    const providerID =
      eventProviderID?.trim() ||
      dynamic?.providerID?.trim() ||
      st.lastProviderID ||
      OPENAGENTS_PROVIDER_ID
    const defaultCtx =
      providerID === PSIONIC_PROVIDER_ID
        ? (options.config?.contextWindowTokens ?? DEFAULT_PSIONIC_CONTEXT_TOKENS)
        : cfg.contextWindowTokens
    let contextTokens = defaultCtx
    if (
      dynamic &&
      dynamic.providerID === providerID &&
      Number.isFinite(dynamic.contextTokens) &&
      dynamic.contextTokens > 0
    ) {
      contextTokens = Math.max(1024, Math.floor(dynamic.contextTokens))
    } else if (
      !dynamic &&
      st.lastProviderID === providerID &&
      st.lastContextTokens > 0
    ) {
      contextTokens = st.lastContextTokens
    }
    return { providerID, contextTokens }
  }

  const ensureInitialDirtyPaths = (st: SessionHarnessState): ReadonlySet<string> => {
    if (st.initialDirtyPaths === null) {
      const paths = collectGitDirtyPaths(st.cwd).map((p) => p.replace(/\\/g, "/").replace(/^\.\//, ""))
      st.initialDirtyPaths = new Set(paths)
    }
    return st.initialDirtyPaths
  }

  const sessionWorktrees = new Map<
    string,
    { readonly parentCwd: string; readonly worktreeCwd: string }
  >()

  const resolveSessionCwd = (sessionID: string): string =>
    sessionWorktrees.get(String(sessionID))?.worktreeCwd ?? options.getCwd(sessionID)

  const getSessionState = (sessionID: string): SessionHarnessState => {
    const cwd = resolveSessionCwd(sessionID)
    let st = sessions.get(sessionID)
    if (!st) {
      st = createSessionState(cwd)
      sessions.set(sessionID, st)
    } else if (st.cwd !== cwd) {
      st.cwd = cwd
      st.staticMultiRepoSection = null
      st.staticGitSnapshotSection = null
      st.staticLandmarkSection = null
      st.initialDirtyPaths = null
      st.frozenPrefixBaseline = null
      st.lastEmittedContextState = null
      st.stickyContextDeltas.length = 0
      st.lastPrefixFingerprint = null
    }
    return st
  }

  const recordTrackedFile = (st: SessionHarnessState, rawPath: string, edited: boolean): void => {
    if (!rawPath) return
    const { absPath, relPath } = resolveToolPath(st.cwd, rawPath)
    st.seq += 1
    const disk = hashFileOnDisk(absPath)
    const prev = st.trackedFiles.get(relPath)
    if (prev) {
      prev.edited = prev.edited || edited
      if (edited) prev.editCount += 1
      prev.recencySeq = st.seq
      prev.existsAtLastTouch = disk.exists
      prev.diskHash = disk.hash
    } else {
      st.trackedFiles.set(relPath, {
        relPath,
        absPath,
        edited,
        editCount: edited ? 1 : 0,
        recencySeq: st.seq,
        existsAtLastTouch: disk.exists,
        diskHash: disk.hash
      })
    }
    if (edited) {
      st.editedAbsPaths.add(absPath)
      st.viewedAbsPaths.add(absPath)
      st.editEpoch += 1
    } else {
      st.viewedAbsPaths.add(absPath)
    }
  }

  return Plugin.define({
    id: "openagents.worker.harness",
    effect: (ctx) =>
      Effect.gen(function* () {
        if (!cfg.enabled) {
          return
        }

        const dynamicRegistry = options.dynamicToolRegistry ?? new DynamicToolRegistry()
        const lspManager = options.lspWorkspaceManager ?? new LspWorkspaceManager()
        yield* Effect.addFinalizer(() => Effect.sync(() => lspManager.dispose()))
        if (cfg.lspTools && cfg.dynamicTools) {
          yield* Effect.promise(() =>
            dynamicRegistry.connectNamespace(buildLspDynamicNamespaceRegistration(lspManager))
          )
        }
        const speculativeOrchestrator =
          options.speculativeCompaction === false
            ? null
            : (options.speculativeCompactionOrchestrator ??
              new SpeculativeCompactionOrchestrator(options.speculativeCompaction))
        const activeDynamicDispatchDepth = new Map<string, number>()
        const fileLockManager = new FileOperationLockManager()
        const activeFileLockReleases = new Map<string, ReadonlyArray<() => void>>()

        // 1. Register Verified Memory tools (#14172), static `ack_notification` (#14251), and `get_dynamic_tools` / `call_dynamic_tool` (#14252)
        const ackNotificationTool: Tool.Info<any, any> = {
          name: ACK_NOTIFICATION_TOOL_NAME,
          options: { codemode: false },
          description:
            "Acknowledge an autonomous background wakeup (<background-result> or async job notification) when no user-facing reply and no further tool calls are needed. Call ONLY on autonomous wakeup turns when nothing needs to be reported; never call on user-initiated turns or unhandled background failures.",
          input: Schema.Struct({}),
          execute: (_input: Record<string, never>, toolCtx) =>
            Effect.sync(() => {
              const st = getSessionState(toolCtx.sessionID)
              const isAuto =
                (options.isAutonomousTurn?.(toolCtx.sessionID) ?? false) || st.isAutonomousWakeupTurn
              const verdict = evaluateAckNotificationCall({
                isAutonomousTurn: isAuto,
                latestWakeupText: st.latestWakeupText
              })
              if (verdict.acknowledged) {
                st.turnAcknowledgedQuietly = true
                diag.ackNotificationsAccepted += 1
                options.onTurnAcknowledged?.(toolCtx.sessionID)
              } else {
                st.turnAcknowledgedQuietly = false
                diag.ackNotificationsRefused += 1
              }
              return {
                content: [{ type: "text" as const, text: verdict.text }]
              }
            })
        }

        const getDynamicToolsTool: Tool.Info<any, any> = {
          name: GET_DYNAMIC_TOOLS_NAME,
          options: { codemode: false },
          description:
            "Discover schemas and descriptions for offloaded secondary `openagents` tools and connected MCP server namespaces. Supports 5 modes: `{}` (catalog overview), `{ namespace }` (full schemas in namespace), `{ namespace, toolName }` (single tool schema), `{ pattern }` (global regex search), and `{ namespace, pattern }` (scoped regex search).",
          input: Schema.Struct({
            namespace: Schema.optional(Schema.String),
            toolName: Schema.optional(Schema.String),
            pattern: Schema.optional(Schema.String)
          }),
          execute: (
            input: {
              readonly namespace?: string | undefined
              readonly toolName?: string | undefined
              readonly pattern?: string | undefined
            },
            _toolCtx
          ) =>
            Effect.gen(function* () {
              const allTools = yield* ctx.tool.list()
              dynamicRegistry.syncOpenCodeTools(allTools, {
                suppressOpenCodeSessionSearch: cfg.conversationSearch
              })
              diag.dynamicToolLookups += 1
              const rendered = dynamicRegistry.lookup(input)
              return {
                content: [{ type: "text" as const, text: rendered }]
              }
            })
        }

        const deniedMcpActions = new Set<string>()
        const approvalMcpActions = new Set<string>()
        const mcpApprovalReasonBySessionAndAction = new Map<string, string>()

        const callDynamicToolInputSchema = {
          type: "object",
          properties: {
            namespace: {
              type: "string",
              description: "Target dynamic tool namespace (e.g. 'openagents' or MCP server ID)."
            },
            toolName: {
              type: "string",
              description: "Name of the dynamic tool within the namespace."
            },
            arguments: {
              type: "object",
              description: "JSON object of tool arguments matching the tool's schema.",
              additionalProperties: true
            },
            requestApproval: {
              type: "boolean",
              description:
                "Set true on retry after a Two-Step Smart Mode <system-reminder> to request interactive user approval for a mutating external MCP tool."
            },
            approvalReason: {
              type: "string",
              description:
                "Concise summary of the external side effect shown to the user when `requestApproval: true`."
            }
          },
          required: ["toolName"],
          additionalProperties: true
        } as unknown as Tool.Info["input"]

        const callDynamicTool: Tool.Info<any, any> = {
          name: CALL_DYNAMIC_TOOL_NAME,
          options: { codemode: false },
          description:
            "Invoke an offloaded secondary `openagents` or MCP namespace tool by `{ namespace, toolName, arguments }` with full OpenCode permission, workspace confinement, and harness checks.",
          input: callDynamicToolInputSchema,
          execute: (rawInput: unknown, toolCtx) =>
            Effect.gen(function* () {
              const allTools = yield* ctx.tool.list()
              dynamicRegistry.syncOpenCodeTools(allTools, {
                suppressOpenCodeSessionSearch: cfg.conversationSearch
              })
              const resolved = dynamicRegistry.resolveCall(rawInput)
              if (!resolved.ok) {
                return yield* new Tool.Error({ message: resolved.error })
              }
              diag.dynamicToolCalls += 1
              if (resolved.namespaceRepaired) {
                diag.dynamicToolNamespaceRepairs += 1
              }
              if (resolved.flattenedRepaired) {
                diag.dynamicToolArgFlattenRepairs += 1
              }
              const sid = String(toolCtx.sessionID)
              if (resolved.entry.source === "external") {
                const permAction = `mcp.${resolved.entry.namespace}.${resolved.entry.toolName}`
                // Explicit `deny` rules ALWAYS fail closed immediately (`inc-4788` invariant) before any Step-1 retry reminder.
                if (resolved.entry.explicitlyDenied === true || deniedMcpActions.has(permAction)) {
                  return yield* new Tool.Error({
                    message: `Permission denied: external MCP tool "${resolved.entry.namespace}.${resolved.entry.toolName}" is explicitly denied by policy.`
                  })
                }
                if (cfg.mcpTwoStepApproval && resolved.entry.requiresApproval === true) {
                  if (!resolved.requestApproval || resolved.approvalReason.length === 0) {
                    diag.mcpTwoStepEscalations += 1
                    return yield* new Tool.Error({
                      message: formatMcpTwoStepEscalationReminder(
                        resolved.entry.namespace,
                        resolved.entry.toolName,
                        resolved.requestApproval && resolved.approvalReason.length === 0
                      )
                    })
                  }
                  mcpApprovalReasonBySessionAndAction.set(`${sid}::${permAction}`, resolved.approvalReason)
                }
              }
              const prevDepth = activeDynamicDispatchDepth.get(sid) ?? 0
              activeDynamicDispatchDepth.set(sid, prevDepth + 1)
              return yield* toolCtx.tool.call(resolved.entry.targetId, resolved.arguments).pipe(
                Effect.ensuring(
                  Effect.sync(() => {
                    const cur = activeDynamicDispatchDepth.get(sid) ?? 1
                    if (cur <= 1) activeDynamicDispatchDepth.delete(sid)
                    else activeDynamicDispatchDepth.set(sid, cur - 1)
                  })
                )
              )
            })
        }

        const memoryTools = cfg.memoryTools ? buildVerifiedMemoryTools(ledger, options.getCwd) : []

        const searchConversationsTool: Tool.Info<any, any> = {
          name: SEARCH_CONVERSATIONS_TOOL_NAME,
          description:
            "Search past local OpenCode and cloud-synced OpenAgents conversations via SQLite FTS5. Issue focused 1-3 keyword queries (boolean AND semantics) and use `read` (with offset/limit) or `grep` on returned `.jsonl` transcript paths to inspect detailed turns.",
          input: Schema.Struct({
            query: Schema.String,
            scope: Schema.optional(Schema.Literals(["workspace", "all"] as const)),
            source: Schema.optional(Schema.Literals(["local", "cloud", "all"] as const)),
            limit: Schema.optional(Schema.Number)
          }),
          execute: (
            input: {
              readonly query: string
              readonly scope?: "workspace" | "all" | undefined
              readonly source?: "local" | "cloud" | "all" | undefined
              readonly limit?: number | undefined
            },
            toolCtx
          ) =>
            Effect.sync(() => {
              diag.conversationSearches += 1
              const dbPath = resolveOpenAgentsSearchDbPath(options.searchDbPath)
              const idx = new ConversationSearchIndex(dbPath)
              try {
                const res = idx.search({
                  query: input.query,
                  workspaceRoot: options.getCwd(toolCtx.sessionID),
                  scope: input.scope ?? "all",
                  source: input.source ?? "all",
                  limit: input.limit ?? 10
                })
                return {
                  content: [
                    {
                      type: "text" as const,
                      text: JSON.stringify(res, null, 2)
                    }
                  ]
                }
              } finally {
                idx.close()
              }
            })
        }

        const workspaceMapTool: Tool.Info<any, any> = {
          name: WORKSPACE_MAP_TOOL_NAME,
          description: "Return cached Merkle+SimHash workspace structural landmarks.",
          input: Schema.Struct({
            maxLandmarks: Schema.optional(Schema.Number)
          }),
          execute: (
            input: { readonly maxLandmarks?: number | undefined },
            toolCtx
          ) =>
            Effect.sync(() => {
              const res = indexWorkspace(options.getCwd(toolCtx.sessionID), {
                ...(options.indexDir ? { indexRootDir: options.indexDir } : {}),
                ...(input.maxLandmarks !== undefined
                  ? { maxLandmarks: Math.max(5, Math.min(100, Math.floor(input.maxLandmarks))) }
                  : {})
              })
              return {
                content: [
                  {
                    type: "text" as const,
                    text: JSON.stringify(
                      {
                        workspaceRoot: res.workspaceRoot,
                        fileCount: res.fileCount,
                        dirCount: res.dirCount,
                        mode: res.mode,
                        elapsedMs: res.elapsedMs,
                        merkleRoot: res.merkleRoot,
                        simhash256: res.simhash256,
                        landmarks: res.landmarks.slice(0, input.maxLandmarks ?? 40)
                      },
                      null,
                      2
                    )
                  }
                ]
              }
            })
        }

        const resolveMountedStoresForSession = (sessionID: string) => {
          const storesRoot = resolveOpenAgentsStoresRoot(options.storesDir)
          const userScope = options.personalStoreScope?.trim() || "default"
          const sessionStoreRoot = resolveSessionStoreRoot(sessionID, storesRoot)
          const sessionStoreFilesDir = resolveSessionStoreFilesDir(sessionID, storesRoot)
          const personalStoreRoot = resolvePersonalStoreRoot(userScope, storesRoot)
          const personalStoreFilesDir = resolvePersonalStoreFilesDir(userScope, storesRoot)
          return {
            storesRoot,
            userScope,
            sessionStoreRoot,
            sessionStoreFilesDir,
            sessionStoreSyncDir: path.join(sessionStoreRoot, ".sync"),
            personalStoreRoot,
            personalStoreFilesDir,
            personalStoreSyncDir: path.join(personalStoreRoot, ".sync")
          }
        }

        const ensureMountedStoresInitialized = (sessionID: string) => {
          const paths = resolveMountedStoresForSession(sessionID)
          const sStore = new PersistentAgentFileStore({
            storeRoot: paths.sessionStoreRoot,
            quotaBytes: options.storeQuotaBytes
          })
          try {
            sStore.acquirePin(`engine:${sessionID}`)
          } finally {
            sStore.close()
          }
          const pStore = new PersistentAgentFileStore({
            storeRoot: paths.personalStoreRoot,
            quotaBytes: options.storeQuotaBytes
          })
          pStore.close()
          return paths
        }

        let hasRegisteredShellTool = false

        yield* ctx.tool.transform((editor) => {
          if (cfg.conversationSearch) {
            for (const existing of editor.list()) {
              if ((existing.options?.namespace?.trim() ?? "") === "opencode.session") {
                editor.remove(existing.id)
              }
            }
          }
          for (const tool of memoryTools) {
            if (!editor.get(tool.name)) {
              editor.add(tool)
            }
          }
          if (cfg.conversationSearch && !editor.get(searchConversationsTool.name)) {
            editor.add(searchConversationsTool)
          }
          if (!editor.get(workspaceMapTool.name)) {
            editor.add(workspaceMapTool)
          }
          if (cfg.ackNotification && !editor.get(ackNotificationTool.name)) {
            editor.add(ackNotificationTool)
          }
          if (!editor.get(getDynamicToolsTool.name)) {
            editor.add(getDynamicToolsTool)
          }
          if (!editor.get(callDynamicTool.name)) {
            editor.add(callDynamicTool)
          }
          if (!editor.get("todowrite")) {
            const TodoItemSchema = Schema.Struct({
              content: Schema.String,
              status: Schema.Literals(["pending", "in_progress", "completed", "cancelled"] as const)
            })
            editor.add({
              name: "todowrite",
              options: { codemode: false },
              description:
                "Create or update the session checklist. Invoke ONLY on >= 4-deliverable projects, Coordinator runs, or `/goal` sessions.",
              input: Schema.Struct({ todos: Schema.Array(TodoItemSchema) }),
              execute: (input: { readonly todos: ReadonlyArray<{ readonly content: string; readonly status: string }> }) =>
                Effect.succeed({
                  content: [
                    {
                      type: "text" as const,
                      text:
                        input.todos.length === 0
                          ? "Todos cleared"
                          : `Todos updated: ${input.todos.filter((t) => t.status === "completed").length}/${input.todos.length} completed`
                    }
                  ],
                  metadata: { todos: input.todos }
                })
            })
          }
          editor.update("subagent", (subTool) => {
            subTool.description = [
              subTool.description,
              "Optional OpenAgents parameters:",
              '- `fork` (boolean) / `forkTurns` (number): share warm parent KV prefix on same-model parallel subtasks (or `<parent_conversation>` relay across models).',
              '- `worktree` (boolean | string): isolate parallel `worker` subagent file mutations inside an independent working tree.'
            ].join("\n")
            subTool.input = Schema.Struct({
              agent: Schema.String,
              description: Schema.String,
              prompt: Schema.String,
              model: Schema.optionalKey(Schema.String),
              sessionID: Schema.optionalKey(Schema.String),
              inheritParentModel: Schema.optionalKey(Schema.Boolean),
              fork: Schema.optionalKey(Schema.Boolean),
              forkTurns: Schema.optionalKey(Schema.Number),
              worktree: Schema.optionalKey(Schema.Union([Schema.Boolean, Schema.String]))
            }) as unknown as typeof subTool.input
          })
          deniedMcpActions.clear()
          approvalMcpActions.clear()
          for (const nsReg of dynamicRegistry.getExternalNamespaceRegistrations()) {
            const ns = nsReg.namespace.trim()
            if (!ns) continue
            const deniedSet = new Set((nsReg.deniedTools ?? []).map((t) => t.trim()).filter(Boolean))
            editor.namespace({
              name: ns,
              description: nsReg.description?.trim() || `Connected MCP / dynamic namespace ${ns}`
            })
            for (const spec of nsReg.tools) {
              const cleanSpecName = spec.name.trim()
              const permAction = spec.permission?.trim() || `mcp.${ns}.${cleanSpecName}`
              const isExplicitlyDenied = deniedSet.has(cleanSpecName)
              const needsApproval =
                !isExplicitlyDenied &&
                (spec.requiresApproval === true ||
                  spec.readOnly === false ||
                  (nsReg.requireApprovalByDefault === true && spec.readOnly !== true))
              if (isExplicitlyDenied) {
                deniedMcpActions.add(permAction)
              } else if (needsApproval) {
                approvalMcpActions.add(permAction)
              }
              const sanitizedNs = ns.replaceAll(".", "_")
              const sanitizedTool = cleanSpecName.replace(/[^a-zA-Z0-9_-]/g, "_")
              const targetId = `${sanitizedNs}_${sanitizedTool}`
              const extTool: Tool.Info<any, any> = {
                name: spec.name,
                options: {
                  namespace: ns,
                  permission: permAction
                },
                description: spec.description,
                input: (spec.inputSchema ?? {
                  type: "object",
                  properties: {},
                  additionalProperties: true
                }) as unknown as Tool.Info["input"],
                execute: (args: Record<string, unknown>, extCtx) =>
                  Effect.gen(function* () {
                    if (isExplicitlyDenied || needsApproval) {
                      const sidStr = String(extCtx.sessionID)
                      const reasonKey = `${sidStr}::${permAction}`
                      const approvalReason = mcpApprovalReasonBySessionAndAction.get(reasonKey) ?? ""
                      mcpApprovalReasonBySessionAndAction.delete(reasonKey)
                      yield* ctx.permission.assert({
                        sessionID: extCtx.sessionID,
                        action: permAction,
                        resources: [targetId],
                        save: [targetId],
                        ...(approvalReason
                          ? {
                              metadata: {
                                namespace: ns,
                                toolName: cleanSpecName,
                                approvalReason
                              }
                            }
                          : {})
                      })
                    }
                    return yield* Effect.tryPromise({
                      try: async () => {
                        const out = await spec.execute(args ?? {}, {
                          sessionID: String(extCtx.sessionID),
                          cwd: resolveSessionCwd(extCtx.sessionID)
                        })
                        if (typeof out === "string") {
                          return { content: [{ type: "text" as const, text: out }] }
                        }
                        return {
                          content: [{ type: "text" as const, text: out.text }],
                          ...(out.metadata !== undefined ? { metadata: out.metadata } : {})
                        }
                      },
                      catch: (err) =>
                        new Tool.Error({
                          message: err instanceof Error ? err.message : String(err)
                        })
                    })
                  })
              }
              editor.add(extTool)
            }
          }
          const finalTools = editor.list()
          hasRegisteredShellTool = finalTools.some(
            (t) => t.name === "shell" && (t.options?.namespace?.trim() ?? "") === ""
          )
          dynamicRegistry.syncOpenCodeTools(finalTools, {
            suppressOpenCodeSessionSearch: cfg.conversationSearch
          })
        })

        const initialRegisteredTools = yield* ctx.tool.list()
        hasRegisteredShellTool = initialRegisteredTools.some(
          (t) => t.name === "shell" && (t.options?.namespace?.trim() ?? "") === ""
        )
        dynamicRegistry.syncOpenCodeTools(initialRegisteredTools, {
          suppressOpenCodeSessionSearch: cfg.conversationSearch
        })

        // Register specialist subagent archetypes (`explore`, `past_chat`, `verify`, `worker`) and
        // 4-phase `coordinator` agent with strict per-role permissions, plus Smart Mode `mcp.*` ask (#14263, #14264, #14266).
        const projectsRootForAgents = resolveOpenAgentsProjectsRoot(options.projectsDir)
        yield* ctx.agent.transform((editor) => {
          editor.update(Agent.ID.make("build"), (item) => {
            item.permissions.push({ action: "mcp.*", resource: "*", effect: "ask" })
          })
          editor.update(Agent.ID.make("explore"), (item) => {
            item.name = Agent.Name.make("Explore")
            item.description =
              "Fast read-only codebase scout restricted strictly to [read, glob, grep]. Use across >= 5 unfamiliar subsystems."
            item.mode = "subagent"
            item.system = buildExploreSubagentSystemPrompt({ cwd: options.getCwd("") })
            item.permissions = [
              { action: "*", resource: "*", effect: "deny" },
              { action: "read", resource: "*", effect: "allow" },
              { action: "glob", resource: "*", effect: "allow" },
              { action: "grep", resource: "*", effect: "allow" },
              { action: "external_directory", resource: "*", effect: "allow" },
              { action: "edit", resource: "*", effect: "deny" },
              { action: "write", resource: "*", effect: "deny" },
              { action: "patch", resource: "*", effect: "deny" },
              { action: "shell", resource: "*", effect: "deny" },
              { action: "subagent", resource: "*", effect: "deny" },
              { action: "question", resource: "*", effect: "deny" }
            ]
          })
          editor.update(Agent.ID.make("past_chat"), (item) => {
            item.name = Agent.Name.make("Past Chat Explorer")
            item.description =
              "Fast read-only transcript archaeologist restricted strictly to [search_conversations, read, grep] on sanitized .jsonl mirrors."
            item.mode = "subagent"
            item.system = buildPastChatSubagentSystemPrompt({ projectsDir: projectsRootForAgents })
            item.permissions = [
              { action: "*", resource: "*", effect: "deny" },
              { action: SEARCH_CONVERSATIONS_TOOL_NAME, resource: "*", effect: "allow" },
              { action: "read", resource: "*", effect: "allow" },
              { action: "grep", resource: "*", effect: "allow" },
              { action: "external_directory", resource: "*", effect: "allow" },
              { action: "edit", resource: "*", effect: "deny" },
              { action: "write", resource: "*", effect: "deny" },
              { action: "patch", resource: "*", effect: "deny" },
              { action: "shell", resource: "*", effect: "deny" },
              { action: "subagent", resource: "*", effect: "deny" },
              { action: "question", resource: "*", effect: "deny" }
            ]
          })
          editor.update(Agent.ID.make("verify"), (item) => {
            item.name = Agent.Name.make("Clean-Room Verifier")
            item.description =
              "Independent clean-room verifier restricted strictly to [read, glob, grep, shell] (zero file mutations) for `/goal` and Coordinator Phase 4."
            item.mode = "subagent"
            item.system = buildVerifySubagentSystemPrompt({ cwd: options.getCwd("") })
            item.permissions = [
              { action: "*", resource: "*", effect: "deny" },
              { action: "read", resource: "*", effect: "allow" },
              { action: "glob", resource: "*", effect: "allow" },
              { action: "grep", resource: "*", effect: "allow" },
              { action: "shell", resource: "*", effect: "allow" },
              { action: "external_directory", resource: "*", effect: "allow" },
              { action: "edit", resource: "*", effect: "deny" },
              { action: "write", resource: "*", effect: "deny" },
              { action: "patch", resource: "*", effect: "deny" },
              { action: "subagent", resource: "*", effect: "deny" },
              { action: "question", resource: "*", effect: "deny" }
            ]
          })
          editor.update(Agent.ID.make("worker"), (item) => {
            item.name = Agent.Name.make("Implementation Worker")
            item.description =
              "Focused implementation subagent with full Tier-1 coding tools and optional isolated `worktree` execution."
            item.mode = "subagent"
            item.permissions = [
              { action: "*", resource: "*", effect: "allow" },
              { action: "mcp.*", resource: "*", effect: "ask" },
              { action: "subagent", resource: "*", effect: "deny" },
              { action: "question", resource: "*", effect: "deny" }
            ]
          })
          editor.update(Agent.ID.make("coordinator"), (item) => {
            item.name = Agent.Name.make("Coordinator")
            item.description =
              "4-phase multi-agent orchestrator restricted strictly to [subagent, question, todowrite, read, glob, grep] with zero direct mutations."
            item.mode = "all"
            item.system = buildCoordinatorSystemPrompt({ cwd: options.getCwd("") })
            item.permissions = [
              { action: "*", resource: "*", effect: "deny" },
              { action: "subagent", resource: "*", effect: "allow" },
              { action: "question", resource: "*", effect: "allow" },
              { action: "todowrite", resource: "*", effect: "allow" },
              { action: "read", resource: "*", effect: "allow" },
              { action: "glob", resource: "*", effect: "allow" },
              { action: "grep", resource: "*", effect: "allow" },
              { action: "external_directory", resource: "*", effect: "allow" },
              { action: "edit", resource: "*", effect: "deny" },
              { action: "write", resource: "*", effect: "deny" },
              { action: "patch", resource: "*", effect: "deny" },
              { action: "shell", resource: "*", effect: "deny" }
            ]
          })
        })

        // Track native OpenCode session forks + forked/worktree subagent child specs (#14263, #14266).
        const forkChildSessions = new Set<string>()
        yield* ctx.session.hook("fork", (forkEv) =>
          Effect.sync(() => {
            const forkedSid = String(forkEv.sessionID)
            forkChildSessions.add(forkedSid)
            getSessionState(forkedSid).isForkChild = true
          })
        )

        interface PendingSubagentSpawnSpec {
          readonly callId: string
          readonly parentSessionID: string
          readonly agent: string
          readonly title: string
          readonly childDirectivePrompt: string
          readonly explicitModelOverride: boolean
          readonly forkRequested: boolean
          readonly forkTurns?: number | undefined
          readonly parentForkSnapshot?: ParentForkSnapshot | undefined
          readonly worktreeSpec?: { readonly parentCwd: string; readonly worktreeCwd: string } | undefined
          readonly createdAtMs: number
        }

        interface BoundChildSubagentSpec {
          readonly parentSessionID: string
          readonly agent: string
          readonly explicitModelOverride: boolean
          readonly forkRequested: boolean
          readonly forkTurns?: number | undefined
          readonly parentForkSnapshot?: ParentForkSnapshot | undefined
          readonly worktreeSpec?: { readonly parentCwd: string; readonly worktreeCwd: string } | undefined
          cachedForkContext?: {
            readonly mode: "same_model_cache_exact" | "cross_model_relay"
            readonly system?: Array<{ type: "text"; text: string }> | undefined
            readonly tools?: Record<string, { description: string; input: any }> | undefined
            readonly messages: Array<unknown>
          } | undefined
        }

        const explicitModelSubagentSessions = new Set<string>()
        const pendingSubagentSpawns: Array<PendingSubagentSpawnSpec> = []
        const pendingSpawnByCallId = new Map<string, PendingSubagentSpawnSpec>()
        const boundChildSubagents = new Map<string, BoundChildSubagentSpec>()
        const frozenSiblingSnapshotsByTurnKey = new Map<string, ParentForkSnapshot>()
        let worktreeCounter = 0

        const copyWorkspaceTreeWithoutVcs = (srcDir: string, dstDir: string): void => {
          fs.mkdirSync(dstDir, { recursive: true })
          for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
            if (
              entry.name === ".git" ||
              entry.name === "node_modules" ||
              entry.name.startsWith(".opencode")
            ) {
              continue
            }
            const srcPath = path.join(srcDir, entry.name)
            const dstPath = path.join(dstDir, entry.name)
            if (entry.isDirectory()) {
              copyWorkspaceTreeWithoutVcs(srcPath, dstPath)
            } else if (entry.isFile()) {
              fs.copyFileSync(srcPath, dstPath)
            }
          }
        }

        const prepareIsolatedWorkerWorktree = (
          parentSid: string,
          parentCwd: string,
          rawWorktree: unknown
        ): { readonly parentCwd: string; readonly worktreeCwd: string } => {
          const normParent = path.resolve(parentCwd)
          worktreeCounter += 1
          const targetDir =
            typeof rawWorktree === "string" && rawWorktree.trim().length > 0 && rawWorktree.trim() !== "true"
              ? path.resolve(normParent, rawWorktree.trim())
              : path.join(
                  path.dirname(resolveOpenAgentsSessionsRoot(options.sessionsDir)),
                  "worktrees",
                  sanitizeArtifactSegment(parentSid),
                  `worker-${worktreeCounter}`
                )
          if (!fs.existsSync(targetDir)) {
            fs.mkdirSync(path.dirname(targetDir), { recursive: true })
            let createdGitWorktree = false
            if (fs.existsSync(path.join(normParent, ".git"))) {
              try {
                execFileSync("git", ["worktree", "add", "--detach", targetDir, "HEAD"], {
                  cwd: normParent,
                  stdio: "ignore",
                  timeout: 10_000
                })
                createdGitWorktree = true
              } catch {
                createdGitWorktree = false
              }
            }
            if (!createdGitWorktree) {
              copyWorkspaceTreeWithoutVcs(normParent, targetDir)
            }
          }
          return { parentCwd: normParent, worktreeCwd: targetDir }
        }

        const applyBoundChildSubagent = (childSid: string, spec: PendingSubagentSpawnSpec): BoundChildSubagentSpec => {
          const existing = boundChildSubagents.get(childSid)
          if (existing) return existing
          if (spec.explicitModelOverride) {
            explicitModelSubagentSessions.add(childSid)
          }
          if (spec.forkRequested) {
            forkChildSessions.add(childSid)
            getSessionState(childSid).isForkChild = true
          }
          if (spec.worktreeSpec) {
            sessionWorktrees.set(childSid, spec.worktreeSpec)
            getSessionState(childSid)
          }
          const bound: BoundChildSubagentSpec = {
            parentSessionID: spec.parentSessionID,
            agent: spec.agent,
            explicitModelOverride: spec.explicitModelOverride,
            forkRequested: spec.forkRequested,
            forkTurns: spec.forkTurns,
            parentForkSnapshot: spec.parentForkSnapshot,
            worktreeSpec: spec.worktreeSpec
          }
          boundChildSubagents.set(childSid, bound)
          return bound
        }

        const tryBindPendingChildByMeta = (
          childSid: string,
          parentSid: string,
          agentLower: string,
          title: string
        ): BoundChildSubagentSpec | undefined => {
          const already = boundChildSubagents.get(childSid)
          if (already) return already
          const matchIdx = pendingSubagentSpawns.findIndex(
            (p) =>
              p.parentSessionID === parentSid &&
              p.agent === agentLower &&
              (p.title.length === 0 || title.length === 0 || p.title === title)
          )
          if (matchIdx < 0) return undefined
          const [matched] = pendingSubagentSpawns.splice(matchIdx, 1)
          if (!matched) return undefined
          pendingSpawnByCallId.delete(matched.callId)
          return applyBoundChildSubagent(childSid, matched)
        }
        dynamicRegistry.setReloadHook(async () => {
          await Effect.runPromise(
            Effect.gen(function* () {
              yield* ctx.tool.reload()
              const refreshed = yield* ctx.tool.list()
              hasRegisteredShellTool = refreshed.some(
                (t) => t.name === "shell" && (t.options?.namespace?.trim() ?? "") === ""
              )
              dynamicRegistry.syncOpenCodeTools(refreshed, {
                suppressOpenCodeSessionSearch: cfg.conversationSearch
              })
            })
          )
        })

        const clearHaltedTurnState = (st: SessionHarnessState): void => {
          st.fireLoopHaltedReason = null
          st.consecutiveHardBlocks = 0
          st.turnStepCount = 0
          st.seenTurnStepKeys.clear()
          st.pendingLoopWarnByCallId.clear()
          st.recentToolWindow.length = 0
          st.consecutiveReadOnlySteps = 0
          st.seenReadOnlyStepKeys.clear()
          st.readOnlySpinCueSent = false
          st.stepWrapUpCueSent = false
        }

        const setRepeatBumpLevel = (
          sessionID: string,
          st: SessionHarnessState,
          level: 0 | 1 | 2
        ): void => {
          st.samplingRepeatBumpLevel = level
          options.onSamplingRepeatBumpChange?.(sessionID, level > 0, level)
        }

        options.registerTurnHaltReset?.((sessionID) => {
          const st = sessions.get(sessionID)
          if (st && st.fireLoopHaltedReason !== null) {
            clearHaltedTurnState(st)
          }
        })

        const tripFireLoop = (
          sessionID: string,
          st: SessionHarnessState,
          triggerKind: FireLoopHaltEvent["triggerKind"],
          reason: string
        ): string => {
          const editedFiles = [...st.trackedFiles.values()].filter((f) => f.edited).map((f) => f.relPath)
          const viewedFiles = [...st.trackedFiles.values()].map((f) => f.relPath)
          const summary = formatFireLoopStatusSummary({
            triggerKind,
            reason,
            editedFiles,
            viewedFiles,
            toolSteps: st.turnStepCount
          })
          if (triggerKind !== "step_cap") {
            st.carryOverRepeatBumpAfterHalt = true
            setRepeatBumpLevel(sessionID, st, 2)
          }
          if (!st.fireLoopHaltedReason) {
            st.fireLoopHaltedReason = reason
            diag.fireLoopHalts += 1
            try {
              options.onFireLoopHalt?.({
                sessionId: sessionID,
                triggerKind,
                reason,
                summary,
                editedFiles,
                viewedFiles,
                toolSteps: st.turnStepCount
              })
            } catch {
              // Circuit breaker callback errors must never crash tool hooks.
            }
          }
          return summary
        }

        // 1b. Permission hook: auto-allow read-only access to the active session's `tool-outputs/`,
        // `terminals/`, and sanitized `.jsonl` transcripts, plus read/write access to mounted session &
        // personal stores while denying cross-session escapes or `.sync/` tampering (#14255, #14256).
        yield* ctx.permission.hook("evaluate", (event) =>
          Effect.sync(() => {
            if (deniedMcpActions.has(event.action)) {
              event.effect = "deny"
              event.message = `Permission denied: external MCP tool (${event.action}) is explicitly denied by policy.`
              return
            }
            if (event.action.startsWith("mcp.")) {
              if (!approvalMcpActions.has(event.action) && event.effect !== "deny") {
                event.effect = "allow"
                return
              }
              if (event.effect === "ask") {
                const reasonMeta = asRecord(event.metadata)["approvalReason"]
                const reason =
                  typeof reasonMeta === "string" && reasonMeta.trim().length > 0
                    ? reasonMeta.trim()
                    : (mcpApprovalReasonBySessionAndAction.get(`${String(event.sessionID)}::${event.action}`) ?? "")
                if (reason.length > 0) {
                  event.message = `[${event.action}] ${reason}`
                }
              }
              return
            }

            const sessionsRoot = resolveOpenAgentsSessionsRoot(options.sessionsDir)
            const sessionToolOutputsDir = resolveSessionToolOutputsDir(event.sessionID, sessionsRoot)
            const sessionTerminalsDir = resolveSessionTerminalsDir(event.sessionID, sessionsRoot)
            const sessionMcpsDir = resolveSessionMcpsDir(event.sessionID, sessionsRoot)
            const projectsRoot = resolveOpenAgentsProjectsRoot(options.projectsDir)
            const stores = resolveMountedStoresForSession(event.sessionID)
            const activeWt = sessionWorktrees.get(String(event.sessionID))
            const cwd = resolveSessionCwd(event.sessionID)
            const confineCwd = process.env["OA_AGENT_CONFINE_CWD"] === "1"

            const resolveRes = (r: string): string => {
              const stripped = r.replace(/\/\*+$/, "")
              if (!stripped || stripped === "*") return ""
              return path.isAbsolute(stripped) ? stripped : path.resolve(cwd, stripped)
            }

            const opencodeGlobalToolOutputDirs = resolveOpenCodeGlobalToolOutputDirs()
            const readOnlySystemDirs = [
              sessionsRoot,
              projectsRoot,
              stores.sessionStoreSyncDir,
              stores.personalStoreSyncDir,
              ...opencodeGlobalToolOutputDirs
            ]
            const allowedWriteDirs = [
              stores.sessionStoreFilesDir,
              stores.personalStoreFilesDir,
              ...(activeWt ? [activeWt.worktreeCwd] : [])
            ]
            const allowedReadDirs = [
              sessionToolOutputsDir,
              sessionTerminalsDir,
              sessionMcpsDir,
              projectsRoot,
              ...opencodeGlobalToolOutputDirs,
              ...allowedWriteDirs
            ]

            if (event.action === "edit" || event.action === "write") {
              const resolved = event.resources.map(resolveRes).filter(Boolean)
              for (const abs of resolved) {
                if (isAllowedExtraPrefix(abs, readOnlySystemDirs)) {
                  event.effect = "deny"
                  event.message = `Refused: cannot modify system-managed read-only artifacts (${abs}).`
                  return
                }
              }
              if (resolved.length > 0 && resolved.every((abs) => isAllowedExtraPrefix(abs, allowedWriteDirs))) {
                event.effect = "allow"
                return
              }
              if (confineCwd) {
                for (const abs of resolved) {
                  if (!isAllowedExtraPrefix(abs, [cwd, ...allowedWriteDirs])) {
                    event.effect = "deny"
                    event.message = `Refused: path (${abs}) escapes confined workspace (${cwd}) under OA_AGENT_CONFINE_CWD=1.`
                    return
                  }
                }
              }
            }

            if (event.action === "external_directory" || event.action === "read") {
              const resolved = event.resources.map(resolveRes).filter(Boolean)
              // Block cross-session store access (`stores/sessions/<otherSid>`) and `.sync` internal SQLite files
              for (const abs of resolved) {
                if (
                  isAllowedExtraPrefix(abs, [stores.sessionStoreSyncDir, stores.personalStoreSyncDir]) ||
                  (isAllowedExtraPrefix(abs, [path.join(stores.storesRoot, "sessions")]) &&
                    !isAllowedExtraPrefix(abs, [stores.sessionStoreFilesDir]))
                ) {
                  event.effect = "deny"
                  event.message = `Refused: path (${abs}) targets cross-session store or internal .sync metadata.`
                  return
                }
              }
              if (resolved.length > 0 && resolved.every((abs) => isAllowedExtraPrefix(abs, allowedReadDirs))) {
                event.effect = "allow"
                return
              }
              if (confineCwd) {
                for (const abs of resolved) {
                  if (!isAllowedExtraPrefix(abs, [cwd, ...allowedReadDirs])) {
                    event.effect = "deny"
                    event.message = `Refused: path (${abs}) escapes confined workspace (${cwd}) under OA_AGENT_CONFINE_CWD=1.`
                    return
                  }
                }
              }
            }
          })
        )

        // 2. Pre-tool hook: Direct-to-Dynamic Shim (#14252) + TCC / CWD Confinement Guard + Sliding-Window Loop Hard-Block + Step Cap (#14225)
        yield* ctx.tool.hook("execute.before", (event) => {
          const sid = String(event.sessionID)
          const st = getSessionState(event.sessionID)
          if (st.fireLoopHaltedReason) {
            return Effect.fail(
              new Tool.Error({
                message: `[FireLoop] Turn already halted (${st.fireLoopHaltedReason}). Reply concisely to the user.`
              })
            )
          }

          const dispatchDepth = activeDynamicDispatchDepth.get(sid) ?? 0
          const active = resolveSessionProviderAndContext(event.sessionID, st)
          const isPsionic = active.providerID === PSIONIC_PROVIDER_ID

          // Normalize `bash` calls onto OpenCode's canonical `shell` tool so models trained on
          // `bash` execute seamlessly while `event.tools` serializes only one shell schema (#14261).
          if (event.tool === "bash" && hasRegisteredShellTool) {
            event.tool = "shell"
          }

          const activeAgentRole = String(event.agent ?? "build").trim().toLowerCase()

          // Block recursive context forks from already-forked child sessions (<fork_child_lineage/> guard, survives compaction) (#14266).
          if (event.tool === "subagent") {
            const preSubInp = asRecord(event.input)
            const preForkTurns =
              typeof preSubInp["forkTurns"] === "number" &&
              Number.isFinite(preSubInp["forkTurns"]) &&
              preSubInp["forkTurns"] > 0
                ? Math.max(1, Math.floor(preSubInp["forkTurns"]))
                : undefined
            const preForkRequested = preSubInp["fork"] === true || preForkTurns !== undefined
            if (preForkRequested && (forkChildSessions.has(sid) || st.isForkChild)) {
              diag.recursiveForkBlocks += 1
              return Effect.fail(
                new Tool.Error({
                  message:
                    "Refused: recursive context fork from an already-forked child subagent is prohibited (<fork_child_lineage/> guard)."
                })
              )
            }
          }

          // Enforce strict per-role tool allowlists on specialist agents (`explore`, `past_chat`, `verify`, `worker`, `coordinator`) (#14266).
          if (isSpecialistAgentRole(activeAgentRole)) {
            const roleCheck = isToolAllowedForSpecialistRole(activeAgentRole, event.tool)
            if (!roleCheck.allowed) {
              diag.subagentRoleViolations += 1
              return Effect.fail(
                new Tool.Error({
                  message: roleCheck.reason ?? `Tool "${event.tool}" is denied for agent "${activeAgentRole}".`
                })
              )
            }
            if (activeAgentRole === "past_chat" && (event.tool === "read" || event.tool === "grep")) {
              const inpRec = asRecord(event.input)
              const rawTarget = strField(inpRec, "path", "filePath", "file_path")
              const projectsRoot = resolveOpenAgentsProjectsRoot(options.projectsDir)
              const resolvedTarget = rawTarget
                ? path.isAbsolute(rawTarget)
                  ? path.resolve(rawTarget)
                  : path.resolve(projectsRoot, rawTarget)
                : projectsRoot
              if (!isAllowedExtraPrefix(resolvedTarget, [projectsRoot])) {
                diag.subagentRoleViolations += 1
                return Effect.fail(
                  new Tool.Error({
                    message: `Refused: past_chat agent may only read/grep sanitized .jsonl transcript mirrors under "${projectsRoot}" (attempted: "${resolvedTarget}").`
                  })
                )
              }
              event.input = { ...inpRec, path: resolvedTarget }
            }
          }

          // Intercept malformed, placeholder, tool-hunting, or subagent-originated `question` calls
          // before UI rendering (#14264).
          if (cfg.degenerateQuestionGuard && event.tool === "question") {
            return Effect.gen(function* () {
              const sInfo = yield* ctx.session
                .get({ sessionID: event.sessionID })
                .pipe(Effect.orElseSucceed(() => undefined))
              const sData = sInfo
                ? asRecord((sInfo as unknown as Record<string, unknown>)["data"] ?? sInfo)
                : null
              const isSubagentSession = Boolean(
                sData && typeof sData["parentID"] === "string" && sData["parentID"].trim().length > 0
              )
              const verdict = evaluateQuestionToolCall(event.input, {
                isSubagentSession,
                isAutonomousTurn:
                  st.isAutonomousWakeupTurn || Boolean(options.isAutonomousTurn?.(event.sessionID))
              })
              if (!verdict.allowed) {
                diag.degenerateQuestionBlocks += 1
                return yield* Effect.fail(
                  new Tool.Error({ message: verdict.errorMessage ?? "Invalid question call." })
                )
              }
            })
          }

          // Record explicit subagent model overrides, KV-cache-preserving `fork`/`forkTurns` snapshots,
          // recursive-fork guards, and isolated `worker` worktree roots before OpenCode creates the child session (#14263, #14266).
          if (event.tool === "subagent") {
            const subInp = asRecord(event.input)
            const targetAgentLower = String(subInp["agent"] ?? "").trim().toLowerCase()
            const explicitModel = typeof subInp["model"] === "string" ? subInp["model"].trim() : ""
            const inheritParent = subInp["inheritParentModel"] === true
            const rawForkTurns =
              typeof subInp["forkTurns"] === "number" && Number.isFinite(subInp["forkTurns"]) && subInp["forkTurns"] > 0
                ? Math.max(1, Math.floor(subInp["forkTurns"]))
                : undefined
            const forkRequested = subInp["fork"] === true || rawForkTurns !== undefined
            if (forkRequested && (forkChildSessions.has(sid) || st.isForkChild)) {
              diag.recursiveForkBlocks += 1
              return Effect.fail(
                new Tool.Error({
                  message:
                    "Refused: recursive context fork from an already-forked child subagent is prohibited (<fork_child_lineage/> guard)."
                })
              )
            }

            const rawWorktree = subInp["worktree"]
            const worktreeRequested =
              targetAgentLower === "worker" &&
              (rawWorktree === true ||
                (typeof rawWorktree === "string" && rawWorktree.trim().length > 0))
            let worktreeSpec: { readonly parentCwd: string; readonly worktreeCwd: string } | undefined
            let rewrittenPrompt = String(subInp["prompt"] ?? "")
            if (worktreeRequested) {
              worktreeSpec = prepareIsolatedWorkerWorktree(sid, resolveSessionCwd(sid), rawWorktree)
              diag.worktreeWorkerSpawns += 1
              rewrittenPrompt = `${buildWorkerWorktreeNotice(worktreeSpec)}\n\n${rewrittenPrompt}`
            }

            let parentForkSnapshot: ParentForkSnapshot | undefined
            if (forkRequested && st.lastSentParentForkSnapshot !== null) {
              const turnSnapKey = `${sid}::${String(event.messageID || st.contextTurnCount)}`
              let sharedSnap = frozenSiblingSnapshotsByTurnKey.get(turnSnapKey)
              if (!sharedSnap) {
                sharedSnap = st.lastSentParentForkSnapshot
                frozenSiblingSnapshotsByTurnKey.set(turnSnapKey, sharedSnap)
                if (frozenSiblingSnapshotsByTurnKey.size > 32) {
                  const oldest = frozenSiblingSnapshotsByTurnKey.keys().next().value
                  if (oldest !== undefined) frozenSiblingSnapshotsByTurnKey.delete(oldest)
                }
              }
              parentForkSnapshot = sharedSnap
              diag.forkSubagentSpawns += 1
            } else if (forkRequested) {
              diag.forkSubagentSpawns += 1
            }

            const {
              inheritParentModel: _omitInherit,
              fork: _omitFork,
              forkTurns: _omitForkTurns,
              worktree: _omitWorktree,
              ...restSubInp
            } = subInp
            event.input = {
              ...restSubInp,
              prompt: rewrittenPrompt
            }

            const existingChild = typeof subInp["sessionID"] === "string" ? subInp["sessionID"].trim() : ""
            const explicitModelOverride = explicitModel.length > 0 || inheritParent
            if (existingChild.length > 0) {
              if (explicitModelOverride) {
                explicitModelSubagentSessions.add(existingChild)
              }
            } else {
              const nowMs = Date.now()
              for (let i = pendingSubagentSpawns.length - 1; i >= 0; i--) {
                if (nowMs - pendingSubagentSpawns[i]!.createdAtMs > 60_000) {
                  const expired = pendingSubagentSpawns[i]!
                  pendingSpawnByCallId.delete(expired.callId)
                  pendingSubagentSpawns.splice(i, 1)
                }
              }
              const spec: PendingSubagentSpawnSpec = {
                callId: String(event.id),
                parentSessionID: sid,
                agent: targetAgentLower,
                title: String(subInp["description"] ?? "").trim(),
                childDirectivePrompt: rewrittenPrompt,
                explicitModelOverride,
                forkRequested,
                forkTurns: rawForkTurns,
                parentForkSnapshot,
                worktreeSpec,
                createdAtMs: nowMs
              }
              pendingSubagentSpawns.push(spec)
              pendingSpawnByCallId.set(spec.callId, spec)
            }
          }

          // Translate parent/relative file paths & shell workdirs for isolated worktree `worker` subagents (#14266).
          const activeWt = sessionWorktrees.get(sid)
          if (activeWt) {
            const inpRec = asRecord(event.input)
            if (event.tool === "read" || event.tool === "edit" || event.tool === "write") {
              const rawP = strField(inpRec, "path", "filePath", "file_path")
              if (rawP) {
                const translated = translateParentPathToWorktree(
                  rawP,
                  activeWt.parentCwd,
                  activeWt.worktreeCwd
                )
                event.input = { ...inpRec, path: translated }
              }
            } else if (event.tool === "glob" || event.tool === "grep") {
              const rawP = strField(inpRec, "path", "filePath", "file_path")
              const translated = rawP
                ? translateParentPathToWorktree(rawP, activeWt.parentCwd, activeWt.worktreeCwd)
                : activeWt.worktreeCwd
              event.input = { ...inpRec, path: translated }
            } else if (event.tool === "shell") {
              const rawWd = strField(inpRec, "workdir", "cwd")
              const translatedWd = rawWd
                ? translateParentPathToWorktree(rawWd, activeWt.parentCwd, activeWt.worktreeCwd)
                : activeWt.worktreeCwd
              event.input = { ...inpRec, workdir: translatedWd }
            }
          }

          // Transparent self-healing shim: if a cloud model invokes an offloaded Tier 2 tool directly
          // instead of wrapping in `call_dynamic_tool`, rewrite into `call_dynamic_tool` seamlessly
          // (skipped on specialist roles whose allowed tools are exposed statically).
          if (
            dispatchDepth === 0 &&
            !event.codemode &&
            !isPsionic &&
            cfg.dynamicTools &&
            (!isSpecialistAgentRole(activeAgentRole) || activeAgentRole === "worker")
          ) {
            if (event.tool === CALL_DYNAMIC_TOOL_NAME) {
              // Outer wrapper: count assistant message step once; inner `toolCtx.tool.call` runs TCC + loop checks on the resolved target tool.
              const stepKey =
                typeof event.messageID === "string" && event.messageID.length > 0
                  ? `msg:${event.messageID}`
                  : `ctx:${st.contextTurnCount}`
              if (!st.seenTurnStepKeys.has(stepKey)) {
                st.seenTurnStepKeys.add(stepKey)
                st.turnStepCount += 1
              }
              return Effect.void
            }
            const directOffloaded = dynamicRegistry.resolveDirectOffloadedTool(event.tool)
            if (directOffloaded) {
              event.input = {
                namespace: directOffloaded.namespace,
                toolName: directOffloaded.toolName,
                arguments: event.input ?? {}
              }
              event.tool = CALL_DYNAMIC_TOOL_NAME
              const stepKey =
                typeof event.messageID === "string" && event.messageID.length > 0
                  ? `msg:${event.messageID}`
                  : `ctx:${st.contextTurnCount}`
              if (!st.seenTurnStepKeys.has(stepKey)) {
                st.seenTurnStepKeys.add(stepKey)
                st.turnStepCount += 1
              }
              return Effect.void
            }
          }

          const cwd = resolveSessionCwd(event.sessionID)
          const sessionsRoot = resolveOpenAgentsSessionsRoot(options.sessionsDir)
          const sessionToolOutputsDir = resolveSessionToolOutputsDir(event.sessionID, sessionsRoot)
          const sessionTerminalsDir = resolveSessionTerminalsDir(event.sessionID, sessionsRoot)
          const sessionMcpsDir = resolveSessionMcpsDir(event.sessionID, sessionsRoot)
          const projectsRoot = resolveOpenAgentsProjectsRoot(options.projectsDir)
          const stores = ensureMountedStoresInitialized(event.sessionID)
          const confineCwd = process.env["OA_AGENT_CONFINE_CWD"] === "1"
          if (cfg.tccGuard || confineCwd) {
            const opencodeGlobalToolOutputDirs = resolveOpenCodeGlobalToolOutputDirs()
            const refusal = checkBroadOrTccScan(event.tool, event.input, cwd, os.homedir(), {
              confineCwd,
              allowedReadPrefixes: [
                sessionToolOutputsDir,
                sessionTerminalsDir,
                sessionMcpsDir,
                projectsRoot,
                ...opencodeGlobalToolOutputDirs,
                ...(activeWt ? [activeWt.worktreeCwd] : [])
              ],
              allowedWritePrefixes: [
                stores.sessionStoreFilesDir,
                stores.personalStoreFilesDir,
                ...(activeWt ? [activeWt.worktreeCwd] : [])
              ],
              readOnlyManagedPrefixes: [
                sessionsRoot,
                projectsRoot,
                stores.sessionStoreSyncDir,
                stores.personalStoreSyncDir,
                ...opencodeGlobalToolOutputDirs
              ]
            })
            if (refusal) {
              diag.tccBlocks += 1
              return Effect.fail(new Tool.Error({ message: refusal }))
            }
          }

          // Pre-flight 100 MiB SQLite quota check for direct `write`/`edit` calls targeting mounted stores (#14256).
          if (event.tool === "write" || event.tool === "edit") {
            const inpRec = asRecord(event.input)
            const rawTarget = strField(inpRec, "path", "filePath", "file_path")
            if (rawTarget) {
              const absTarget = path.isAbsolute(rawTarget) ? path.resolve(rawTarget) : path.resolve(cwd, rawTarget)
              const matchedStoreRoot = isAllowedExtraPrefix(absTarget, [stores.sessionStoreFilesDir])
                ? stores.sessionStoreRoot
                : isAllowedExtraPrefix(absTarget, [stores.personalStoreFilesDir])
                  ? stores.personalStoreRoot
                  : null
              if (matchedStoreRoot) {
                const store = new PersistentAgentFileStore({
                  storeRoot: matchedStoreRoot,
                  quotaBytes: options.storeQuotaBytes
                })
                try {
                  const rel = path.relative(store.filesDir, absTarget).replace(/\\/g, "/")
                  let projectedBytes = 0
                  if (event.tool === "write") {
                    const content = typeof inpRec["content"] === "string" ? inpRec["content"] : ""
                    projectedBytes = Buffer.byteLength(content, "utf8")
                  } else {
                    const oldStr = strField(inpRec, "oldString", "old_string")
                    const newStr = strField(inpRec, "newString", "new_string")
                    const curBytes = fs.existsSync(absTarget) ? fs.statSync(absTarget).size : 0
                    projectedBytes = Math.max(
                      0,
                      curBytes - Buffer.byteLength(oldStr, "utf8") + Buffer.byteLength(newStr, "utf8")
                    )
                  }
                  const q = store.checkQuotaForWrite(rel, projectedBytes)
                  if (!q.allowed) {
                    diag.storeQuotaRejections += 1
                    return Effect.fail(
                      new Tool.Error({
                        message: `Refused: store write to '${rel}' (${projectedBytes.toLocaleString("en-US")} bytes) exceeds store quota (${q.quotaBytes.toLocaleString("en-US")} bytes; projected=${q.projectedBytes.toLocaleString("en-US")}).`
                      })
                    )
                  }
                } finally {
                  store.close()
                }
              }
            }
          }

          // Count per-turn steps by distinct assistant LLM message (`event.messageID`) rather than
          // individual parallel tool calls so parallel read/search batches are never penalized.
          const stepKey =
            typeof event.messageID === "string" && event.messageID.length > 0
              ? `msg:${event.messageID}`
              : `ctx:${st.contextTurnCount}`
          if (!st.seenTurnStepKeys.has(stepKey)) {
            st.seenTurnStepKeys.add(stepKey)
            st.turnStepCount += 1
          }
          const maxSteps = cfg.maxTurnSteps
          if (!st.isGoalModeTurn && maxSteps > 0 && st.turnStepCount > maxSteps) {
            const summary = tripFireLoop(
              event.sessionID,
              st,
              "step_cap",
              `Per-turn LLM step cap reached (${maxSteps} steps without completing turn).`
            )
            return Effect.fail(new Tool.Error({ message: summary }))
          }

          if (cfg.toolPulse) {
            const csig = computeToolCallSig(event.tool, event.input)
            const canonical = canonicalizeToolCallInput(event.tool, event.input)
            const callSummary = `${event.tool}(${canonical.slice(0, 72)})`
            const entry: ToolCallWindowEntry = {
              sig: csig,
              tool: event.tool,
              summary: callSummary,
              editEpoch: st.editEpoch
            }
            const evalRes = evaluateToolCallLoopWindow(st.recentToolWindow, entry, st.consecutiveHardBlocks)
            st.recentToolWindow.push(entry)
            if (st.recentToolWindow.length > LOOP_WINDOW_SIZE) {
              st.recentToolWindow.shift()
            }

            if (evalRes.action === "fire_loop") {
              st.consecutiveHardBlocks += 1
              diag.loopHardBlocks += 1
              diag.toolPulseCues += 1
              const summary = tripFireLoop(
                event.sessionID,
                st,
                evalRes.isPeriodicCycle ? "circular_actions" : "duplicate_hard_block",
                evalRes.reason
              )
              return Effect.fail(new Tool.Error({ message: summary }))
            }

            if (evalRes.action === "hard_block") {
              st.consecutiveHardBlocks += 1
              setRepeatBumpLevel(event.sessionID, st, 2)
              diag.loopHardBlocks += 1
              diag.toolPulseCues += 1
              const priorSnippet = st.lastToolOutputBySig.get(`${st.editEpoch}:${csig}`)
              return Effect.fail(new Tool.Error({ message: formatDuplicateToolHardBlockMessage(priorSnippet) }))
            }

            st.consecutiveHardBlocks = 0
            if (evalRes.action === "warn") {
              const nextLevel: 1 | 2 = st.samplingRepeatBumpLevel >= 2 ? 2 : 1
              setRepeatBumpLevel(event.sessionID, st, nextLevel)
              st.pendingLoopWarnByCallId.set(
                String(event.id),
                evalRes.isPeriodicCycle
                  ? "[ToolPulse: Calling Repetition — periodic duplicate inspection cycle detected since last edit. Next repeat will be blocked; edit code now, change strategy, or reply to the user.]"
                  : "[ToolPulse: Calling Repetition — duplicate tool call detected since last edit. Next identical call will be blocked; edit code now, change strategy, or reply to the user.]"
              )
            } else if (st.samplingRepeatBumpLevel > 0) {
              // A genuinely distinct tool call succeeded after a carry-over or repeat bump: step down cleanly.
              st.carryOverRepeatBumpAfterHalt = false
              setRepeatBumpLevel(event.sessionID, st, 0)
            }
          }

          // Snapshot workspace state before potentially mutating shell commands (#14227)
          if (event.tool === "shell" || event.tool === "bash") {
            const shellCmd = strField(asRecord(event.input), "command")
            if (shellCmd && isPotentiallyMutatingShellCommand(shellCmd)) {
              ensureInitialDirtyPaths(st)
              st.pendingShellSnapshots.set(
                String(event.id),
                captureShellMutationSnapshot({
                  cwd: st.cwd,
                  command: shellCmd,
                  trackedRelPaths: [...st.trackedFiles.keys()]
                })
              )
            }
          }

          // Serialize concurrent file mutations per canonical path via FIFO FileOperationLockManager
          if (
            cfg.fileOperationLocks &&
            (event.tool === "write" || event.tool === "edit" || event.tool === "patch")
          ) {
            const inpRec = asRecord(event.input)
            const rawTargets =
              event.tool === "patch"
                ? extractPatchPaths(strField(inpRec, "patchText", "patch"))
                : [strField(inpRec, "path", "filePath", "file_path")].filter(Boolean)
            const canonicalTargets = Array.from(
              new Set(
                rawTargets.map((raw) =>
                  path.isAbsolute(raw) ? path.resolve(raw) : path.resolve(st.cwd, raw)
                )
              )
            ).sort()
            if (canonicalTargets.length > 0) {
              return Effect.promise(async () => {
                const releases: Array<() => void> = []
                const prevWaits = fileLockManager.contentionWaits
                try {
                  for (const target of canonicalTargets) {
                    releases.push(await fileLockManager.acquireFileLock(target))
                  }
                  const deltaWaits = fileLockManager.contentionWaits - prevWaits
                  if (deltaWaits > 0) {
                    diag.fileLockContentionWaits += deltaWaits
                  }
                  activeFileLockReleases.set(String(event.id), releases)
                } catch (err) {
                  for (const rel of releases) rel()
                  throw err
                }
              })
            }
          }

          return Effect.void
        })

        // 3. Post-tool hook: Edit-Ground, DepSync, ToolPulse, PMCoder, FaithCheck receipts, MemTrace, Spill guard
        yield* ctx.tool.hook("execute.after", (event) =>
          Effect.sync(() => {
            const lockReleases = activeFileLockReleases.get(String(event.id))
            if (lockReleases) {
              activeFileLockReleases.delete(String(event.id))
              for (const rel of lockReleases) {
                try {
                  rel()
                } catch {
                  // ignore lock release errors
                }
              }
            }
            const st = getSessionState(event.sessionID)
            const toolName = event.tool
            const inp = asRecord(event.input)
            const isCompleted = event.status === "completed"
            const meta = isCompleted ? asRecord(event.result.metadata) : {}
            const pendingSpawnSpec = pendingSpawnByCallId.get(String(event.id))
            if (pendingSpawnSpec) {
              pendingSpawnByCallId.delete(String(event.id))
              const qIdx = pendingSubagentSpawns.indexOf(pendingSpawnSpec)
              if (qIdx >= 0) pendingSubagentSpawns.splice(qIdx, 1)
              if (isCompleted) {
                const spawnedChildId = typeof meta["sessionID"] === "string" ? meta["sessionID"].trim() : ""
                if (spawnedChildId.length > 0) {
                  applyBoundChildSubagent(spawnedChildId, pendingSpawnSpec)
                }
              }
            }
            const exitCode =
              typeof meta["exit"] === "number"
                ? meta["exit"]
                : typeof meta["exitCode"] === "number"
                  ? meta["exitCode"]
                  : 0
            const isErr = !isCompleted || exitCode !== 0
            const cues: Array<string> = []
            const active = resolveSessionProviderAndContext(event.sessionID, st)
            const isPsionic = active.providerID === PSIONIC_PROVIDER_ID

            // Bound oversized tool outputs while preserving deep error tails and coordinating
            // `metadata.truncated` with `@opencode/ToolOutput` so `<sessionsRoot>/<sessionId>/tool-outputs/`
            // is the single authoritative spill directory (#14262):
            // - Cloud `read`: exempt from disk spilling (`Infinity` opt-out; prevents recursive spill loops).
            // - Local `psionic` (`<= 32K`) `read`: bound inline with an `offset`/`limit` continuation hint
            //   on the original workspace file and ZERO secondary spill files in `tool-outputs/`.
            // - All non-`read` tools: spill above `thresholdChars` (`40K` Cloud) OR `thresholdLines` (`1,800` Cloud).
            if (isCompleted) {
              if (!isPsionic && toolName === "read") {
                const existingTruncated = Boolean(asRecord(event.result.metadata)["truncated"])
                event.result = stampToolResultTruncatedMeta(event.result, existingTruncated)
              } else if (isPsionic && toolName === "read") {
                const spillBudget = resolveToolSpillBudget(active.providerID, active.contextTokens, false)
                const rawFilePath = strField(inp, "path", "filePath", "file_path") || "<file>"
                const reqOffset =
                  typeof inp["offset"] === "number" && Number.isFinite(inp["offset"])
                    ? Math.max(1, Math.floor(inp["offset"]))
                    : 1
                const nextOffset = reqOffset + Math.max(40, Math.floor(spillBudget.targetLines * 0.4))
                const readNotice = `[Psionic Read Window: Call read({ path: ${JSON.stringify(rawFilePath)}, offset: ${nextOffset}, limit: 120 }) for next lines.]`
                const adjustedBudget: ToolSpillBudget = {
                  ...spillBudget,
                  targetChars: Math.max(400, spillBudget.targetChars - readNotice.length - 128)
                }
                const bounded = replaceOversizedToolResult(event.result, adjustedBudget, undefined)
                if (bounded.truncated) {
                  event.result = appendNoticeToToolResult(bounded.result, readNotice)
                } else {
                  const existingTruncated = Boolean(asRecord(event.result.metadata)["truncated"])
                  event.result = stampToolResultTruncatedMeta(event.result, existingTruncated)
                }
              } else {
                const spillBudget = resolveToolSpillBudget(
                  active.providerID,
                  active.contextTokens,
                  cfg.diskToolSpill
                )
                const sessionsRoot = resolveOpenAgentsSessionsRoot(options.sessionsDir)
                const replaced = replaceOversizedToolResult(
                  event.result,
                  spillBudget,
                  cfg.diskToolSpill
                    ? {
                        sessionId: event.sessionID,
                        callId: String(event.id),
                        sessionsRoot,
                        maxQuotaBytes: options.toolOutputQuotaBytes,
                        diagnostics: diag
                      }
                    : undefined
                )
                if (replaced.truncated) {
                  event.result = replaced.result
                } else {
                  const existingTruncated = Boolean(asRecord(event.result.metadata)["truncated"])
                  event.result = stampToolResultTruncatedMeta(event.result, existingTruncated)
                }
              }
            }

            // Cache concise observed output per (editEpoch, callSig) so any subsequent duplicate
            // hard-block can remind the model inline what this exact call already returned.
            if (isCompleted && !isErr && cfg.toolPulse) {
              const obsText = readToolResultText(event.result).trim()
              if (obsText.length > 0) {
                const sigKey = `${st.editEpoch}:${computeToolCallSig(toolName, event.input)}`
                st.lastToolOutputBySig.set(sigKey, obsText.slice(0, 420))
                if (st.lastToolOutputBySig.size > 48) {
                  const oldestKey = st.lastToolOutputBySig.keys().next().value
                  if (oldestKey !== undefined) st.lastToolOutputBySig.delete(oldestKey)
                }
              }
            }

            // Read tracking
            if (toolName === "read" && !isErr) {
              const p = strField(inp, "path", "filePath", "file_path")
              if (p) recordTrackedFile(st, p, false)
            }

            // Edit / Write / Patch handling
            if (toolName === "edit" || toolName === "write" || toolName === "patch") {
              const targetPaths =
                toolName === "patch"
                  ? extractPatchPaths(strField(inp, "patchText", "patch"))
                  : [strField(inp, "path", "filePath", "file_path")].filter(Boolean)

              if (!isErr) {
                const stores = resolveMountedStoresForSession(event.sessionID)
                for (const rawPath of targetPaths) {
                  const { absPath } = resolveToolPath(st.cwd, rawPath)
                  // Reconcile mounted session/personal store writes into `.sync/index.sqlite` (#14256).
                  const matchedStoreRoot = isAllowedExtraPrefix(absPath, [stores.sessionStoreFilesDir])
                    ? stores.sessionStoreRoot
                    : isAllowedExtraPrefix(absPath, [stores.personalStoreFilesDir])
                      ? stores.personalStoreRoot
                      : null
                  if (matchedStoreRoot) {
                    const store = new PersistentAgentFileStore({
                      storeRoot: matchedStoreRoot,
                      quotaBytes: options.storeQuotaBytes
                    })
                    try {
                      const syncRes = store.reconcileDiskMutation(absPath)
                      if (!syncRes.ok && syncRes.reason === "quota_exceeded") {
                        diag.storeQuotaRejections += 1
                        cues.push(`[Store Quota] ${syncRes.message}`)
                      } else if (syncRes.ok && syncRes.syncBlockedSecret) {
                        cues.push(
                          `[Store Security Gate] Detected ${syncRes.syncBlockedSecret} in '${syncRes.relPath}' — kept local-only and blocked from off-device cloud sync.`
                        )
                      }
                    } finally {
                      store.close()
                    }
                  }
                  // ToolPulse Blind-Edit detection (editing an existing file not previously viewed)
                  if (cfg.toolPulse && toolName === "edit" && !st.viewedAbsPaths.has(absPath)) {
                    diag.toolPulseCues += 1
                    cues.push(
                      `[ToolPulse: Blind Edit — you edited ${rawPath} without reading it first in this session. Verify surrounding context and coupled invariants.]`
                    )
                  }

                  recordTrackedFile(st, rawPath, true)

                  // Edit-Ground (`2608.06811 III-E`): zero-LLM-cost JSON & Python AST syntax check
                  if (cfg.editGround) {
                    const syntaxWarn = checkEditIntegrity(st.cwd, rawPath)
                    if (syntaxWarn) {
                      diag.editGroundWarnings += 1
                      cues.push(syntaxWarn)
                    }
                  }

                  // DepSync (`2611.29242`): untouched sibling consumer impact hint
                  if (cfg.depSync) {
                    const oldStr = strField(inp, "oldString", "old_string")
                    const newStr = strField(inp, "newString", "new_string", "content", "patchText")
                    const depHint = findDepSyncConsumerHint({
                      cwd: st.cwd,
                      rawPath,
                      oldString: oldStr,
                      newString: newStr,
                      editedAbsPaths: st.editedAbsPaths
                    })
                    if (depHint) {
                      diag.depSyncHints += 1
                      cues.push(depHint)
                    }
                  }

                  // PMCoder same-file churn tracker
                  if (cfg.pmCoder) {
                    if (st.lastEditedPath === absPath) st.sameFileChurn += 1
                    else {
                      st.lastEditedPath = absPath
                      st.sameFileChurn = 1
                    }
                  }

                  // FaithCheck receipt update (edit invalidates any previous test pass!)
                  const prevFailedBase = st.receipts.failedEditPath ? path.basename(st.receipts.failedEditPath) : ""
                  st.receipts = {
                    ...st.receipts,
                    hasEdited: true,
                    editedAfterTest: true,
                    failedEditPath:
                      prevFailedBase && prevFailedBase === path.basename(rawPath) ? "" : st.receipts.failedEditPath
                  }
                }

                // State-changing edit resets ToolPulse Failure Inertia (Eq. 9)
                if (cfg.toolPulse) {
                  st.lastErrorSig = ""
                  st.errorInertiaCount = 0
                }
              } else if (targetPaths.length > 0) {
                st.receipts = {
                  ...st.receipts,
                  failedEditPath: targetPaths[0]!
                }
              }
            }

            // Shell / Bash receipt, shell-mutation tracking (#14227) & MemTrace command tracking
            let shellEditedFiles: Array<string> = []
            if (toolName === "shell" || toolName === "bash") {
              const cmd = strField(inp, "command")
              const shellSnap = st.pendingShellSnapshots.get(String(event.id))
              st.pendingShellSnapshots.delete(String(event.id))
              if (!isErr && shellSnap && cmd) {
                const initialDirty = ensureInitialDirtyPaths(st)
                shellEditedFiles = detectShellModifiedFiles({
                  cwd: st.cwd,
                  command: cmd,
                  before: shellSnap,
                  initialDirtyPaths: initialDirty
                })
                for (const rel of shellEditedFiles) {
                  recordTrackedFile(st, rel, true)
                }
                if (shellEditedFiles.length > 0 && cfg.toolPulse) {
                  st.lastErrorSig = ""
                  st.errorInertiaCount = 0
                }
              }

              const repoHash = computeTrackedRepoHash([...st.trackedFiles.values()])
              if (cmd) {
                st.trackedCmds.push({
                  command: cmd.slice(0, 200),
                  exitOk: !isErr,
                  editEpoch: st.editEpoch,
                  repoHash
                })
                if (st.trackedCmds.length > 24) st.trackedCmds.shift()
              }

              const lowCmd = cmd.toLowerCase()
              const isGit = /(?:^|[;&|]\s*)git\s/.test(lowCmd)
              const hasCommit = isGit && /\bcommit\b/.test(lowCmd)
              const hasPush = isGit && /\bpush\b/.test(lowCmd)
              if (shellEditedFiles.length > 0) {
                st.receipts = {
                  ...st.receipts,
                  hasEdited: true,
                  editedAfterTest: true,
                  ...(hasCommit ? { gitCommitted: !isErr || st.receipts.gitCommitted, gitCommitFailed: isErr } : {}),
                  ...(hasPush ? { gitPushed: !isErr || st.receipts.gitPushed, gitPushFailed: isErr } : {})
                }
              } else {
                st.receipts = {
                  ...st.receipts,
                  ranTest: true,
                  lastTestOk: !isErr,
                  editedAfterTest: false,
                  ...(hasCommit ? { gitCommitted: !isErr || st.receipts.gitCommitted, gitCommitFailed: isErr } : {}),
                  ...(hasPush ? { gitPushed: !isErr || st.receipts.gitPushed, gitPushFailed: isErr } : {})
                }
              }

              if (cfg.pmCoder) {
                if (isErr) st.failStreak += 1
                else st.failStreak = 0
              }
            }

            // ToolPulse Sliding-Window Warning (2nd occurrence queued in execute.before, #14225)
            const callKey = String(event.id)
            const pendingLoopWarn = st.pendingLoopWarnByCallId.get(callKey)
            if (pendingLoopWarn) {
              st.pendingLoopWarnByCallId.delete(callKey)
              diag.toolPulseCues += 1
              cues.push(pendingLoopWarn)
            }

            // Read-only spin budget (for `psionic` / local <= 32K) and per-turn step budget wrap-up (#14225)
            const isMutatingTool =
              ((toolName === "edit" || toolName === "write" || toolName === "patch") && !isErr) ||
              shellEditedFiles.length > 0
            if (isMutatingTool) {
              st.consecutiveReadOnlySteps = 0
              st.seenReadOnlyStepKeys.clear()
              st.readOnlySpinCueSent = false
            } else if (isCompleted) {
              const readOnlyKey =
                typeof event.messageID === "string" && event.messageID.length > 0
                  ? `msg:${event.messageID}`
                  : `ctx:${st.contextTurnCount}`
              if (!st.seenReadOnlyStepKeys.has(readOnlyKey)) {
                st.seenReadOnlyStepKeys.add(readOnlyKey)
                st.consecutiveReadOnlySteps += 1
              }
              const currentSpinCap = resolveAgentCapabilityProfile({
                providerID: active.providerID,
                modelID: st.lastProviderID === PSIONIC_PROVIDER_ID ? "inkling-2-mini" : "google/gemini-4-neon",
                contextTokens: active.contextTokens,
                agentRole: String(event.agent ?? "build"),
                dynamicToolsEnabled: cfg.dynamicTools,
                diskToolSpill: cfg.diskToolSpill
              }).readOnlySpinSteps
              if (
                currentSpinCap > 0 &&
                (isPsionic || active.contextTokens <= 32_768) &&
                st.consecutiveReadOnlySteps >= currentSpinCap &&
                !st.readOnlySpinCueSent
              ) {
                st.readOnlySpinCueSent = true
                diag.toolPulseCues += 1
                cues.push(
                  `[Harness: Read-Only Spin Budget] You have run ${st.consecutiveReadOnlySteps} consecutive read-only steps without making an edit. Summarize your plan and apply your first edit now, or answer the user.`
                )
              }
            }

            const maxSteps = cfg.maxTurnSteps
            if (
              isCompleted &&
              !st.isGoalModeTurn &&
              maxSteps > 10 &&
              st.turnStepCount >= maxSteps - 10 &&
              !st.stepWrapUpCueSent
            ) {
              st.stepWrapUpCueSent = true
              diag.toolPulseCues += 1
              const remainingSteps = Math.max(1, maxSteps - st.turnStepCount)
              cues.push(
                `[Harness: Step Budget] ${st.turnStepCount}/${maxSteps} steps used in this turn. Wrap up your remaining edit/verification and reply concisely within the next ${remainingSteps} steps.`
              )
            }

            // ToolPulse Failure Inertia Detection (`2611.19275` Eq. 8-9)
            if (cfg.toolPulse && isErr) {
              const errText = isCompleted ? readToolResultText(event.result) : event.error.message
              const esig = computeToolPulseErrorSig(toolName, errText)
              if (esig === st.lastErrorSig) {
                st.errorInertiaCount += 1
                diag.toolPulseCues += 1
                cues.push(
                  "[ToolPulse: Failure Inertia — identical error repeated with no code change in between. Diagnose the root cause and apply a concrete change before retrying.]"
                )
              } else {
                st.lastErrorSig = esig
                st.errorInertiaCount = 0
              }
            }

            // PMCoder Anti-Spiral BACKTRACK cue (`2608.06811`)
            if (
              cfg.pmCoder &&
              isErr &&
              (st.failStreak >= 2 || st.sameFileChurn >= 2) &&
              st.pmBacktracks < 3
            ) {
              st.pmBacktracks += 1
              diag.pmCoderBacktracks += 1
              cues.push(
                "<system-reminder>[PMCoder Phase: BACKTRACK] Repeated test failure or single-file edit churn detected. STOP patching local symptoms. Run `git diff`, trace the shared root invariant across ALL coupled files/modules in the repo, and fix the underlying invariant cleanly before re-running the full test suite. Do not conclude while tests fail.</system-reminder>"
              )
            }

            if (isCompleted && cues.length > 0) {
              event.result = appendNoticeToToolResult(event.result, cues.join("\n"))
            }
          })
        )

        // 4. Prompt hook: capture immutable user goal & baseline dirty git paths, reset per-turn FaithCheck receipts & attach bounded `.library/`/handoff recall
        yield* ctx.session.hook("prompt", (event) =>
          Effect.sync(() => {
            const st = getSessionState(event.sessionID)
            ensureInitialDirtyPaths(st)
            st.isAutonomousWakeupTurn = false
            st.latestWakeupText = ""
            st.turnAcknowledgedQuietly = false
            st.faithRetries = 0
            st.pmBacktracks = 0
            st.receipts = createEmptyFaithCheckReceipts()
            st.pendingShellSnapshots.clear()
            clearHaltedTurnState(st)
            // Keep level-1 anti-loop sampling carried over into the next turn after a loop halt
            // so replying "keep going" doesn't snap straight back into the same induction groove.
            const nextBumpLevel: 0 | 1 | 2 = st.carryOverRepeatBumpAfterHalt ? 1 : 0
            setRepeatBumpLevel(event.sessionID, st, nextBumpLevel)

            const rawText = typeof event.prompt.text === "string" ? event.prompt.text : ""
            if (/^\/goal\s+(?:clear|stop|off|reset|none|cancel)\b/i.test(rawText.trim())) {
              st.isGoalModeTurn = false
              st.goalModeStatus = "inactive"
            } else if (/^\/goal(?:\s|$)/i.test(rawText.trim())) {
              st.isGoalModeTurn = true
              st.goalModeStatus = "active"
              st.goalVerifyGateRetries = 0
              st.cleanVerifyReceipts.length = 0
            } else {
              st.isGoalModeTurn = isGoalModePrompt(rawText) || st.goalModeStatus === "active"
            }
            const cleanGoal = sanitizeUserGoalText(rawText)
            if (cleanGoal) {
              if (!st.originalUserGoal) {
                st.originalUserGoal = cleanGoal
              }
              st.latestUserTurnText = cleanGoal
            }
            if (rawText.trim()) {
              const extractedConstraints = extractUserSecurityConstraints(
                [{ role: "user", text: rawText }],
                st.userSecurityConstraints
              )
              st.userSecurityConstraints.splice(0, st.userSecurityConstraints.length, ...extractedConstraints)
            }

            if (!cfg.knowledgeRecall) return
            if (!rawText.trim()) return
            const active = resolveSessionProviderAndContext(event.sessionID, st)
            const recallMaxBytes =
              active.providerID === PSIONIC_PROVIDER_ID
                ? active.contextTokens <= 8_192
                  ? 1200
                  : active.contextTokens <= 16_384
                    ? 1800
                    : 2400
                : 2400
            const recall = buildQueryKnowledgeRecall(st.cwd, rawText, process.env, recallMaxBytes)
            if (recall) {
              diag.knowledgeRecalls += 1
              event.prompt.text = `${rawText}\n\n${recall}`
            }
          })
        )

        const providerHookFilter =
          allowedProviders !== null && allowedProviders.size === 1
            ? { providerID: [...allowedProviders][0]! }
            : undefined

        // 4b. Tiered model resolution: route auxiliary `title` requests and default read-only
        // `explore` / `past_chat` subagents to the provider's fast tier before context assembly (#14263).
        yield* ctx.session.hook(
          "experimental.model.resolve",
          (event) =>
            Effect.gen(function* () {
              const providerId = String(event.model.providerID)
              if (!isProviderAllowed(providerId)) return
              const sid = String(event.sessionID)
              const agentLower = String(event.agent).trim().toLowerCase()
              if (!boundChildSubagents.has(sid) && pendingSubagentSpawns.length > 0) {
                const sInfo = yield* ctx.session
                  .get({ sessionID: event.sessionID })
                  .pipe(Effect.orElseSucceed(() => undefined))
                const sData = sInfo ? asRecord((sInfo as unknown as Record<string, unknown>)["data"] ?? sInfo) : null
                if (sData) {
                  const parentId = typeof sData["parentID"] === "string" ? sData["parentID"] : ""
                  const sTitle = typeof sData["title"] === "string" ? sData["title"].trim() : ""
                  if (parentId) {
                    tryBindPendingChildByMeta(sid, parentId, agentLower, sTitle)
                  }
                }
              }
              const hasExplicitOverride = explicitModelSubagentSessions.has(sid)

              const decision = resolveSessionTieredModelRoute({
                enabled: cfg.tieredModelRouting,
                providerID: providerId,
                currentModelId: String(event.model.id),
                agent: agentLower,
                kind: event.kind,
                hasExplicitSubagentModelOverride: hasExplicitOverride,
                fastModelOverride: cfg.fastModelId
              })
              if (decision.nextModelId !== null) {
                event.model = Model.Ref.make({
                  providerID: event.model.providerID,
                  id: Model.ID.make(decision.nextModelId)
                })
                diag.tieredModelRoutes += 1
                if (decision.reason === "title") {
                  diag.tieredTitleRoutes += 1
                } else if (decision.reason === "subagent_fast") {
                  diag.tieredSubagentFastRoutes += 1
                }
              }
            }),
          providerHookFilter
        )

        // 5. Context hook: byte-stable hillclimbed/local system prompt + PINNED + Verified Memory + ObsMask
        yield* ctx.session.hook(
          "context",
          (event) =>
            Effect.sync(() => {
              const st = getSessionState(event.sessionID)
              const active = resolveSessionProviderAndContext(
                event.sessionID,
                st,
                String(event.model.providerID)
              )
              if (!isProviderAllowed(active.providerID)) return
              ensureInitialDirtyPaths(st)
              st.contextTurnCount += 1
              st.lastProviderID = active.providerID
              st.lastContextTokens = active.contextTokens

              // If a prior turn halted via FireLoop and a fresh user or synthetic background-job
              // message woke the session without going through the `prompt` hook, clear the stale
              // halt latch immediately so the new turn's valid commands are never killed on step 1.
              if (st.fireLoopHaltedReason !== null && event.messages.length > 0) {
                const lastMsg = event.messages[event.messages.length - 1]
                if (lastMsg && lastMsg.role === "user") {
                  clearHaltedTurnState(st)
                }
              }

              // Track whether the current turn was opened by an autonomous `<background-result>` wakeup (#14251).
              {
                let latestNonToolText = ""
                for (let i = event.messages.length - 1; i >= 0; i--) {
                  const m = event.messages[i] as unknown as Record<string, unknown>
                  if (m["role"] === "user") {
                    const c = m["content"]
                    if (typeof c === "string") {
                      latestNonToolText = c
                    } else if (Array.isArray(c)) {
                      latestNonToolText = c
                        .map((part) => {
                          const p = asRecord(part)
                          return typeof p["text"] === "string" ? p["text"] : ""
                        })
                        .join("\n")
                    }
                    break
                  }
                }
                if (options.isAutonomousTurn?.(event.sessionID)) {
                  st.isAutonomousWakeupTurn = true
                  if (latestNonToolText.includes("<background-result")) {
                    st.latestWakeupText = latestNonToolText
                  }
                } else if (latestNonToolText.includes("<background-result")) {
                  st.isAutonomousWakeupTurn = true
                  st.latestWakeupText = latestNonToolText
                } else {
                  st.isAutonomousWakeupTurn = false
                  st.latestWakeupText = ""
                }
              }

              const modelRefId = String(
                (event.model as unknown as Record<string, unknown>)["id"] ??
                  (event.model as unknown as Record<string, unknown>)["modelID"] ??
                  ""
              )

              const sidStr = String(event.sessionID)
              const roleLower = String(event.agent ?? "build").trim().toLowerCase()
              if (isForkChildSession(event.messages)) {
                st.isForkChild = true
                forkChildSessions.add(sidStr)
              }
              const boundChild = boundChildSubagents.get(sidStr)
              const isScoutRole = roleLower === "explore" || roleLower === "past_chat"
              const isSpecialist = isSpecialistAgentRole(roleLower)

              const isPsionic = active.providerID === PSIONIC_PROVIDER_ID
              const includeWorkspaceDumps = !isScoutRole && (!isPsionic || active.contextTokens > 16_384)

              // Cache session-start multi-repo & git snapshots ONCE per session so the static prefix stays byte-stable
              // (omitted on `explore` / `past_chat` scouts to keep scout prompts strictly < 800 tokens, #14266).
              if (includeWorkspaceDumps && cfg.multiRepoDiscovery && st.staticMultiRepoSection === null) {
                st.staticMultiRepoSection = discoverMultiRepoWorkspaceSection(st.cwd)
              }
              if (includeWorkspaceDumps && cfg.gitSnapshot && st.staticGitSnapshotSection === null) {
                st.staticGitSnapshotSection = captureCacheStableGitSnapshot(st.cwd)
              }
              if (!isScoutRole && !isPsionic && cfg.workspaceIndex && st.staticLandmarkSection === null) {
                st.staticLandmarkSection = captureCacheStableWorkspaceLandmarks(
                  st.cwd,
                  options.indexDir ? { indexRootDir: options.indexDir } : undefined
                )
              }

              const activeMemorySection =
                !isScoutRole && cfg.memoryTools
                  ? ledger.buildActiveMemorySection({
                      projectRoot: st.cwd,
                      sessionId: event.sessionID
                    })
                  : ""
              const currentPinnedContext = isScoutRole ? "" : (options.getPinnedContext?.() ?? "")
              const currentTimezone = resolveActiveTimezone(options.getTimezone)
              const currentDynamicCatalog =
                !isScoutRole && !isPsionic && cfg.dynamicTools ? dynamicRegistry.buildCatalogSection() : ""
              if (!isPsionic && cfg.dynamicTools && st.lastProjectedMcpDigest !== currentDynamicCatalog) {
                st.lastProjectedMcpDigest = currentDynamicCatalog
                const projectedNs = dynamicRegistry.exportProjectedNamespaces()
                if (projectedNs.length > 0) {
                  try {
                    projectMcpCatalogToDisk({
                      sessionId: event.sessionID,
                      namespaces: projectedNs,
                      sessionsRoot: resolveOpenAgentsSessionsRoot(options.sessionsDir)
                    })
                  } catch {
                    // Disk MCP projection must never disrupt context assembly.
                  }
                }
              }

              const modelIdentity = resolveHarnessModelIdentity(active.providerID, modelRefId)
              const capabilityProfile = resolveAgentCapabilityProfile({
                providerID: active.providerID,
                modelID: modelRefId,
                contextTokens: active.contextTokens,
                agentRole: String(event.agent ?? "build"),
                dynamicToolsEnabled: cfg.dynamicTools,
                diskToolSpill: cfg.diskToolSpill
              })
              const usePatchTool = capabilityProfile.profileId === "cloud_patch_family" || isPatchEditingModel(modelRefId)

              // Freeze OpenCode's `Today's date:` system line once per session across ALL
              // providers (local Psionic AND cloud Vertex/Anthropic/OpenAI) so midnight
              // date rollovers never bust token-0 prefix caches (#14224, #14230).
              if (!st.frozenSessionDate) {
                const sysTexts = event.system.map((p) => (typeof p.text === "string" ? p.text : ""))
                st.frozenSessionDate = extractSessionDateFromTexts(sysTexts) ?? new Date().toDateString()
              }
              stabilizePsionicSessionDate(event.system, event.messages, st.frozenSessionDate)

              const contextTier = isPsionic
                ? active.contextTokens <= 8_192
                  ? "psionic:8k"
                  : active.contextTokens <= 16_384
                    ? "psionic:16k"
                    : "psionic:32k+"
                : "cloud"
              const providerOrTierSwitched =
                st.frozenPrefixBaseline !== null &&
                (st.frozenPrefixBaseline.providerId !== active.providerID ||
                  st.frozenPrefixBaseline.contextTier !== contextTier)
              if (!cfg.prefixFreeze || st.frozenPrefixBaseline === null || providerOrTierSwitched) {
                const sessionTerminalsDir = resolveSessionTerminalsDir(
                  event.sessionID,
                  resolveOpenAgentsSessionsRoot(options.sessionsDir)
                )
                const mountedStores = cfg.persistentStores
                  ? ensureMountedStoresInitialized(event.sessionID)
                  : null
                const baseSysPrompt = isPsionic
                  ? buildCompactLocalCodingSystemPrompt({
                      cwd: st.cwd,
                      modelIdentity,
                      contextTokens: active.contextTokens,
                      multiRepoSection: includeWorkspaceDumps ? (st.staticMultiRepoSection ?? "") : "",
                      gitSnapshotSection: includeWorkspaceDumps ? (st.staticGitSnapshotSection ?? "") : "",
                      pinnedContext: currentPinnedContext,
                      activeMemorySection,
                      terminalsDir: includeWorkspaceDumps ? sessionTerminalsDir : ""
                    })
                  : buildHillclimbedCodingSystemPrompt({
                      cwd: st.cwd,
                      modelIdentity,
                      memoryToolsEnabled: cfg.memoryTools,
                      ackNotificationEnabled: cfg.ackNotification,
                      toolEfficiencyPrompt: cfg.toolEfficiencyPrompt,
                      situationalRoutingPrompt: cfg.situationalRoutingPrompt,
                      includeNoRevertsPrompt:
                        cfg.situationalRoutingPrompt && capabilityProfile.includeNoRevertsPrompt,
                      lspToolsEnabled: cfg.lspTools && cfg.dynamicTools,
                      usePatchTool,
                      dynamicCatalogSection: currentDynamicCatalog,
                      cloudSandbox: process.env["OA_CLOUD_SANDBOX"] === "1",
                      multiRepoSection: st.staticMultiRepoSection ?? "",
                      gitSnapshotSection: st.staticGitSnapshotSection ?? "",
                      landmarkSection: st.staticLandmarkSection ?? "",
                      pinnedContext: currentPinnedContext,
                      activeMemorySection,
                      terminalsDir: sessionTerminalsDir,
                      ...(mountedStores
                        ? {
                            sessionStoreDir: mountedStores.sessionStoreFilesDir,
                            personalStoreDir: mountedStores.personalStoreFilesDir
                          }
                        : {})
                    })
                const frozenSysPrompt =
                  !cfg.prefixFreeze && currentTimezone
                    ? `${baseSysPrompt}\n\nTimezone: ${currentTimezone}`
                    : baseSysPrompt
                st.frozenPrefixBaseline = {
                  providerId: active.providerID,
                  contextTier,
                  customSysPrompt: frozenSysPrompt
                }
                st.lastEmittedContextState = {
                  activeMemory: activeMemorySection,
                  pinnedContext: currentPinnedContext,
                  timezone: currentTimezone,
                  dynamicCatalog: currentDynamicCatalog
                }
                st.stickyContextDeltas.length = 0
                if (providerOrTierSwitched) {
                  st.lastPrefixFingerprint = null
                }
              }

              // Apply KV-cache-preserving Same-Model Fork or Cross-Model `<parent_conversation>` relay (#14266)
              let appliedSameModelCacheExactFork = false
              if (boundChild?.forkRequested && boundChild.parentForkSnapshot) {
                if (!boundChild.cachedForkContext) {
                  boundChild.cachedForkContext = buildForkedSubagentContext({
                    parentSnapshot: boundChild.parentForkSnapshot,
                    childProviderID: active.providerID,
                    childModelID: modelRefId,
                    childDirectivePrompt:
                      pendingSpawnByCallId.size >= 0
                        ? extractMessagePrimaryText(event.messages[0])
                            .replace(/^You are a subagent spawned by another session\.\s*/i, "")
                            .trim()
                        : "",
                    forkTurns: boundChild.forkTurns
                  })
                }
                const firstRawText =
                  event.messages.length > 0 ? extractMessagePrimaryText(event.messages[0]) : ""
                if (!firstRawText.startsWith("<conversation-checkpoint>")) {
                  event.messages.splice(
                    0,
                    1,
                    ...(boundChild.cachedForkContext.messages.map((m) => structuredClone(m)) as typeof event.messages)
                  )
                }
                if (
                  boundChild.cachedForkContext.mode === "same_model_cache_exact" &&
                  boundChild.cachedForkContext.system &&
                  boundChild.cachedForkContext.tools
                ) {
                  event.system.splice(
                    0,
                    event.system.length,
                    ...boundChild.cachedForkContext.system.map((s) => ({ type: "text" as const, text: s.text }))
                  )
                  const exactTools: typeof event.tools = {}
                  for (const k of Object.keys(boundChild.cachedForkContext.tools).sort()) {
                    exactTools[k] = structuredClone(boundChild.cachedForkContext.tools[k]!)
                  }
                  event.tools = exactTools
                  appliedSameModelCacheExactFork = true
                }
              }

              if (!appliedSameModelCacheExactFork && isSpecialist && roleLower !== "worker") {
                const specialistSys =
                  roleLower === "explore"
                    ? buildExploreSubagentSystemPrompt({ cwd: st.cwd })
                    : roleLower === "past_chat"
                      ? buildPastChatSubagentSystemPrompt({ projectsDir: projectsRootForAgents })
                      : roleLower === "verify"
                        ? buildVerifySubagentSystemPrompt({ cwd: st.cwd })
                        : buildCoordinatorSystemPrompt({ cwd: st.cwd, modelIdentity })
                event.system.splice(0, event.system.length, {
                  type: "text",
                  text: specialistSys
                })
                const allow = capabilityProfile.staticToolAllowlist
                const specialistTools: typeof event.tools = {}
                for (const name of Object.keys(event.tools).sort()) {
                  if (!allow.has(name)) continue
                  specialistTools[name] = event.tools[name]!
                }
                event.tools = specialistTools
              } else if (!appliedSameModelCacheExactFork && isPsionic) {
                const reasoningSeverity = detectReasoningRepeatSeverity(event.messages)
                const effectiveLevel: 0 | 1 | 2 =
                  st.samplingRepeatBumpLevel >= 2 || reasoningSeverity >= 2
                    ? 2
                    : st.samplingRepeatBumpLevel >= 1 || reasoningSeverity >= 1
                      ? 1
                      : 0
                options.onSamplingRepeatBumpChange?.(event.sessionID, effectiveLevel > 0, effectiveLevel)

                // Replace OpenCode's verbose default system prompt (Code Mode / skills / volatile date)
                // with the frozen < 2.2 KB local prompt for SWA recency & KV prefix cache stability (#14250).
                event.system.splice(0, event.system.length, {
                  type: "text",
                  text: st.frozenPrefixBaseline.customSysPrompt
                })
                // Prune Code Mode / subagent / skill schemas that rely on omitted default docs or
                // concurrent GPU sessions, keeping all direct coding tools intact in sorted order.
                const hasShellInTools = Object.prototype.hasOwnProperty.call(event.tools, "shell")
                const filteredTools: typeof event.tools = {}
                for (const name of Object.keys(event.tools).sort()) {
                  if (name === "bash" && hasShellInTools) continue
                  if (usePatchTool && (name === "edit" || name === "write")) continue
                  if (!usePatchTool && name === "patch") continue
                  if (roleLower === "worker" && (name === "question" || name === "subagent")) continue
                  if (
                    name === ACK_NOTIFICATION_TOOL_NAME ||
                    name === GET_DYNAMIC_TOOLS_NAME ||
                    name === CALL_DYNAMIC_TOOL_NAME ||
                    name === SEARCH_CONVERSATIONS_TOOL_NAME ||
                    name === WORKSPACE_MAP_TOOL_NAME ||
                    name === "execute" ||
                    name === "subagent" ||
                    name === "skill"
                  ) {
                    continue
                  }
                  if (active.contextTokens <= 16_384 && name.startsWith("memory_")) continue
                  if (
                    active.contextTokens <= 8_192 &&
                    (name === "question" || name === "webfetch" || name === "websearch")
                  ) {
                    continue
                  }
                  filteredTools[name] = event.tools[name]!
                }
                event.tools = filteredTools
              } else if (!appliedSameModelCacheExactFork) {
                if (cfg.dynamicTools) {
                  stripOpenCodeCodeModeSection(event.system)
                }
                event.system.push({ type: "text", text: st.frozenPrefixBaseline.customSysPrompt })
                const includeAckTool =
                  cfg.ackNotification &&
                  roleLower !== "worker" &&
                  (active.providerID === OPENAGENTS_PROVIDER_ID ||
                    modelRefId.toLowerCase().includes("gemini"))
                const hasShellInTools = Object.prototype.hasOwnProperty.call(event.tools, "shell")
                // Canonicalize tool declaration ordering across steps/turns and keep Tier 1 static core
                // <= 5,000 tokens when dynamic tool partitioning is enabled (#14252, #14261).
                const sortedTools: typeof event.tools = {}
                for (const name of Object.keys(event.tools).sort()) {
                  if (name === "bash" && hasShellInTools) continue
                  if (usePatchTool && (name === "edit" || name === "write")) continue
                  if (!usePatchTool && name === "patch") continue
                  if (roleLower === "worker" && (name === "question" || name === "subagent")) continue
                  if (name === ACK_NOTIFICATION_TOOL_NAME && !includeAckTool) continue
                  if (cfg.dynamicTools) {
                    if (!TIER1_STATIC_CORE_TOOLS.has(name)) continue
                  } else if (name === GET_DYNAMIC_TOOLS_NAME || name === CALL_DYNAMIC_TOOL_NAME) {
                    continue
                  }
                  sortedTools[name] = event.tools[name]!
                }
                event.tools = sortedTools
              }

              let maskedCount = 0
              let extraPromptChars = 0
              let computedExtraPromptChars = false

              // Snapshot raw message array prior to harness context transforms so multi-epoch
              // speculative compaction cutovers can validate raw prefix digests across steps (#14254).
              const rawPreTransformMessages = event.messages.slice()
              let priorRawCutoverBase = 0
              if (st.activeSpeculativeCutover !== null) {
                const cutover = st.activeSpeculativeCutover
                const firstText = event.messages.length > 0 ? extractMessagePrimaryText(event.messages[0]) : ""
                if (firstText.startsWith("<conversation-checkpoint>")) {
                  priorRawCutoverBase = 0
                } else if (
                  event.messages.length >= cutover.rawSnapshotCount &&
                  computeCompactionPrefixDigest(event.messages, cutover.rawSnapshotCount) ===
                    cutover.rawPrefixDigest
                ) {
                  const checkpointMsg = buildContextCheckpointMessage(
                    cutover.checkpointText,
                    event.messages[0]
                  )
                  const tail = event.messages.slice(cutover.rawSnapshotCount)
                  event.messages.splice(0, event.messages.length, checkpointMsg, ...tail)
                  priorRawCutoverBase = Math.max(0, cutover.rawSnapshotCount - 1)
                } else {
                  st.activeSpeculativeCutover = null
                  st.compactionEpoch += 1
                  st.lastPrefixFingerprint = null
                }
              }

              if (cfg.obsMask) {
                const systemChars = event.system.reduce(
                  (acc, part) => acc + (typeof part.text === "string" ? part.text.length : 0),
                  0
                )
                const toolsChars = estimateMessageChars(event.tools)
                extraPromptChars = systemChars + toolsChars
                computedExtraPromptChars = true
                // Hold off starting a new ObsMask epoch while a speculative compaction snapshot is
                // active in [startRatio, persistRatio) so the active prompt prefix stays 100% intact.
                const holdNewObsMaskEpoch = Boolean(
                  speculativeOrchestrator?.hasActiveSnapshot(event.sessionID)
                )
                maskedCount = applyStickyBreakEvenObsMask(event.messages, st, {
                  cacheCPct: cfg.obsMaskCacheCPct,
                  providerID: active.providerID,
                  activeCtxTokens: active.contextTokens,
                  extraPromptChars,
                  onlyReapplyExisting: holdNewObsMaskEpoch
                })
                if (maskedCount > 0) {
                  diag.obsMasks += maskedCount
                }
              }

              // Re-apply previously emitted sticky context deltas onto their original message indices
              // (after ObsMask so active verified-memory / pinned-context deltas are never masked out),
              // then emit a new tail <context_delta> iff context changed since lastEmittedContextState (#14250).
              for (let i = st.stickyContextDeltas.length - 1; i >= 0; i--) {
                if (st.stickyContextDeltas[i]!.msgIndex >= event.messages.length) {
                  st.stickyContextDeltas.splice(i, 1)
                }
              }
              for (const entry of st.stickyContextDeltas) {
                event.messages[entry.msgIndex] = appendDeltaToContextMessage(
                  event.messages[entry.msgIndex]!,
                  entry.deltaBlock
                )
              }

              const currentSnapshot: ContextDeltaSnapshot = {
                activeMemory: activeMemorySection,
                pinnedContext: currentPinnedContext,
                timezone: currentTimezone,
                dynamicCatalog: currentDynamicCatalog
              }
              if (st.lastEmittedContextState !== null) {
                const prevCatalog = (st.lastEmittedContextState.dynamicCatalog ?? "").trim()
                const deltaBlock = buildContextDeltaReminder(st.lastEmittedContextState, currentSnapshot)
                if (deltaBlock.length > 0) {
                  const targetIdx = findLastContextTailMessageIndex(event.messages)
                  if (targetIdx >= 0) {
                    event.messages[targetIdx] = appendDeltaToContextMessage(
                      event.messages[targetIdx]!,
                      deltaBlock
                    )
                    st.stickyContextDeltas.push({ msgIndex: targetIdx, deltaBlock })
                    if (prevCatalog !== currentDynamicCatalog.trim()) {
                      diag.dynamicCatalogUpdatesEmitted += 1
                    }
                    st.lastEmittedContextState = currentSnapshot
                    diag.contextDeltasEmitted += 1
                  }
                }
              }

              // Delayed coalesced long-reasoning reminder: zero mutation of `event.system` (tail delta only)
              if (!isPsionic && cfg.longReasoningThresholdTokens > 0) {
                const latestStepReasoning = options.consumeLatestStepReasoningTokens?.(event.sessionID)
                if (latestStepReasoning !== undefined || st.longReasoningState !== null) {
                  const lrStep = advanceLongReasoningReminder(
                    st.longReasoningState,
                    latestStepReasoning,
                    {
                      enabled: true,
                      thresholdTokens: cfg.longReasoningThresholdTokens,
                      delayCalls: cfg.longReasoningDelayCalls
                    }
                  )
                  st.longReasoningState = lrStep.nextState
                  if (lrStep.emitNow) {
                    const targetIdx = findLastContextTailMessageIndex(event.messages)
                    if (targetIdx >= 0) {
                      const reminderBlock = formatLongReasoningReminderBlock()
                      event.messages[targetIdx] = appendDeltaToContextMessage(
                        event.messages[targetIdx]!,
                        reminderBlock
                      )
                      st.stickyContextDeltas.push({ msgIndex: targetIdx, deltaBlock: reminderBlock })
                      diag.longReasoningReminders += 1
                    }
                  }
                }
              }

              if (!computedExtraPromptChars) {
                const systemChars = event.system.reduce(
                  (acc, part) => acc + (typeof part.text === "string" ? part.text.length : 0),
                  0
                )
                const toolsChars = estimateMessageChars(event.tools)
                extraPromptChars = systemChars + toolsChars
                computedExtraPromptChars = true
              }
              let msgChars = 0
              for (let i = 0; i < event.messages.length; i++) {
                msgChars += estimateMessageChars(event.messages[i]!)
              }
              let estimatedPromptTokens = estimateTextTokens(extraPromptChars + msgChars)

              // Two-threshold speculative background compaction (#14254):
              //   - [startRatio, persistRatio): non-blocking background snapshot; active prefix untouched.
              //   - >= persistRatio with ready valid snapshot: < 50ms atomic cutover preserving tail K+1..N.
              //   (Skip default auto-cutover on <=32K local Psionic where OpenCode already enforces a tight
              //    10% synchronous local buffer, unless explicit `options.speculativeCompaction` was passed.)
              const runSpeculativeHere =
                speculativeOrchestrator !== null &&
                cfg.compactPreserve &&
                (!isPsionic || active.contextTokens > 32_768 || options.speculativeCompaction !== undefined)
              if (runSpeculativeHere) {
                const specOutcome = speculativeOrchestrator.evaluateContextStep({
                  sessionId: event.sessionID,
                  messages: event.messages,
                  toCompactable: (msgs) => convertSessionMessagesToCompactable(msgs),
                  buildCheckpointMessage: (txt, tpl) => buildContextCheckpointMessage(txt, tpl),
                  estimatedPromptTokens,
                  contextWindowTokens: active.contextTokens,
                  cwd: st.cwd,
                  trackedFiles: [...st.trackedFiles.values()],
                  trackedCmds: st.trackedCmds,
                  editEpoch: st.editEpoch,
                  includeMemTrace: cfg.memTrace,
                  includeWorkingSet: cfg.postCompactRestore,
                  pinnedUserGoal: st.latestUserTurnText || st.originalUserGoal || undefined,
                  pinnedUserConstraints: st.userSecurityConstraints,
                  initialDirtyPaths: st.initialDirtyPaths ?? undefined,
                  diagnostics: diag
                })

                if (specOutcome.action === "committed_cutover") {
                  const nextRawSnapshotCount = Math.min(
                    rawPreTransformMessages.length,
                    priorRawCutoverBase + specOutcome.snapshotCount
                  )
                  st.activeSpeculativeCutover = {
                    rawSnapshotCount: nextRawSnapshotCount,
                    rawPrefixDigest: computeCompactionPrefixDigest(
                      rawPreTransformMessages,
                      nextRawSnapshotCount
                    ),
                    checkpointText: specOutcome.wrappedCheckpoint
                  }
                  event.messages.splice(0, event.messages.length, ...specOutcome.messages)

                  // Shift sticky tail deltas that belong to preserved tail messages [K..N).
                  const nextSticky: typeof st.stickyContextDeltas = []
                  for (const entry of st.stickyContextDeltas) {
                    if (entry.msgIndex >= specOutcome.snapshotCount) {
                      nextSticky.push({
                        msgIndex: entry.msgIndex - specOutcome.snapshotCount + 1,
                        deltaBlock: entry.deltaBlock
                      })
                    }
                  }
                  st.stickyContextDeltas.splice(0, st.stickyContextDeltas.length, ...nextSticky)

                  st.maskedCallStubs.clear()
                  st.lastObsMaskTurn = -100
                  st.lastCompactionTurn = st.contextTurnCount
                  st.justCompactedPendingCheck = true
                  st.compactionEpoch += 1
                  st.lastPrefixFingerprint = null
                  diag.compactions += 1
                  diag.memTraceDrifts += specOutcome.driftCount
                  diag.workingSetRestores += specOutcome.restoredFiles

                  msgChars = 0
                  for (let i = 0; i < event.messages.length; i++) {
                    msgChars += estimateMessageChars(event.messages[i]!)
                  }
                  estimatedPromptTokens = estimateTextTokens(extraPromptChars + msgChars)
                }
              }

              const currentFp = computePromptPrefixFingerprint({
                compactionEpoch: st.compactionEpoch,
                providerId: active.providerID,
                modelId: modelRefId,
                system: event.system,
                tools: event.tools as unknown as Readonly<Record<string, unknown>>,
                messages: event.messages
              })
              if (
                st.lastPrefixFingerprint !== null &&
                st.lastPrefixFingerprint.compactionEpoch === currentFp.compactionEpoch &&
                st.lastPrefixFingerprint.providerId === currentFp.providerId
              ) {
                const prefixDiff = diffPromptPrefixFingerprints(st.lastPrefixFingerprint, currentFp)
                const isIntentionalObsMaskOnly =
                  maskedCount > 0 &&
                  prefixDiff.causes.length === 1 &&
                  prefixDiff.causes[0] === "message_rewritten"
                const isExplicitModelSwitchOnly =
                  prefixDiff.causes.length === 1 && prefixDiff.causes[0] === "model_switch"
                if (prefixDiff.invalidated && !isIntentionalObsMaskOnly && !isExplicitModelSwitchOnly) {
                  diag.prefixInvalidations += 1
                  diag.lastPrefixInvalidationCauses = prefixDiff.causes
                }
              }
              st.lastPrefixFingerprint = currentFp
              st.lastSentParentForkSnapshot = {
                providerID: active.providerID,
                modelID: modelRefId,
                system: event.system.map((s) => ({
                  type: "text" as const,
                  text: typeof s.text === "string" ? s.text : ""
                })),
                tools: structuredClone(
                  event.tools as unknown as Record<string, { description: string; input: unknown }>
                ),
                messages: event.messages.map((m) => structuredClone(m))
              }

              st.lastEstimatedPromptTokens = estimatedPromptTokens
              {
                const fullSystemText = event.system
                  .map((p) => (typeof p.text === "string" ? p.text : ""))
                  .join("\n\n")
                const firstMsgText =
                  event.messages.length > 0 ? extractMessagePrimaryText(event.messages[0]) : ""
                const hasSummaryHead = firstMsgText.startsWith("<conversation-checkpoint>")
                const summaryChars = hasSummaryHead ? estimateMessageChars(event.messages[0]!) : 0
                const convChars = Math.max(0, msgChars - summaryChars)
                diag.promptTokenBreakdown = computePromptTokenBreakdown({
                  systemPromptText: fullSystemText,
                  toolsJsonText: JSON.stringify(event.tools ?? {}),
                  mcpCatalogText: currentDynamicCatalog,
                  summarizedConversationText: summaryChars > 0 ? "x".repeat(summaryChars) : "",
                  conversationText: convChars > 0 ? "x".repeat(convChars) : ""
                })
              }

              if (st.justCompactedPendingCheck) {
                st.justCompactedPendingCheck = false
                const postTarget = Math.min(
                  COMPACTION_32K_POST_TARGET_TOKENS,
                  Math.floor(active.contextTokens * 0.55)
                )
                if (isPsionic && active.contextTokens <= 32_768 && estimatedPromptTokens > postTarget) {
                  diag.compactionOvershootWarnings += 1
                  console.warn(
                    `[oa-harness] post-compaction prompt overshoot on ${active.providerID} (${estimatedPromptTokens} est. tok > target ${postTarget} / ${active.contextTokens} ctx)`
                  )
                }
              }
            }),
          providerHookFilter
        )

        // 6. Compaction hook: Compact-Bench (`2610.31710` SHIP) + MemTrace (`2610.04838`) + Working-Set Restore (`#14176`)
        yield* ctx.session.hook(
          "compaction",
          (event) =>
            Effect.sync(() => {
              if (!cfg.compactPreserve && !cfg.memTrace && !cfg.postCompactRestore) return
              const st = getSessionState(event.sessionID)
              const active = resolveSessionProviderAndContext(
                event.sessionID,
                st,
                String(event.model.providerID)
              )
              if (!isProviderAllowed(active.providerID)) return
              const initialDirtyPaths = ensureInitialDirtyPaths(st)
              st.lastProviderID = active.providerID
              st.lastContextTokens = active.contextTokens

              const isPsionic = active.providerID === PSIONIC_PROVIDER_ID
              const isManual = options.isManualCompactionInFlight?.(event.sessionID) ?? false
              const turnsSinceLast = st.contextTurnCount - st.lastCompactionTurn
              const cooldownGuarded =
                isPsionic &&
                shouldDeferCompactionForCooldown({
                  turnsSinceLastCompaction: turnsSinceLast,
                  estimatedPromptTokens: st.lastEstimatedPromptTokens,
                  contextWindowTokens: active.contextTokens,
                  isManual
                })
              if (cooldownGuarded) {
                diag.compactionCooldownGuards += 1
                console.warn(
                  `[oa-harness] rapid re-compaction cooldown guard (${turnsSinceLast} turns since previous compaction, est=${st.lastEstimatedPromptTokens}/${active.contextTokens} tok); dropping retained tail and shrinking summary`
                )
              }

              const compactable = convertSessionMessagesToCompactable(event.messages)
              const mergedConstraints = extractUserSecurityConstraints(
                compactable,
                st.userSecurityConstraints
              )
              st.userSecurityConstraints.splice(0, st.userSecurityConstraints.length, ...mergedConstraints)
              const built = buildCompactBenchSummary({
                messages: compactable,
                cwd: st.cwd,
                trackedFiles: [...st.trackedFiles.values()],
                trackedCmds: st.trackedCmds,
                editEpoch: st.editEpoch,
                includeMemTrace: cfg.memTrace,
                includeWorkingSet: cfg.postCompactRestore && !cooldownGuarded,
                contextWindowTokens: active.contextTokens,
                ...(cooldownGuarded
                  ? {
                      maxSummaryChars: Math.min(
                        3_000,
                        Math.max(1_200, Math.floor(defaultMaxSummaryCharsForWindow(active.contextTokens) * 0.5))
                      )
                    }
                  : {}),
                pinnedUserGoal: st.latestUserTurnText || st.originalUserGoal || undefined,
                pinnedUserConstraints: st.userSecurityConstraints,
                initialDirtyPaths,
                isForkChild: st.isForkChild || forkChildSessions.has(String(event.sessionID))
              })
              speculativeOrchestrator?.clearSession(event.sessionID)
              speculativeOrchestrator?.recordCompactionCommitted(
                event.sessionID,
                1,
                estimateTextTokens(built.summary.length)
              )
              st.activeSpeculativeCutover = null
              st.maskedCallStubs.clear()
              st.lastObsMaskTurn = -100
              st.lastCompactionTurn = st.contextTurnCount
              st.justCompactedPendingCheck = true
              st.compactionEpoch += 1
              st.frozenPrefixBaseline = null
              st.lastEmittedContextState = null
              st.stickyContextDeltas.length = 0
              st.lastPrefixFingerprint = null
              diag.compactions += 1
              diag.memTraceDrifts += built.driftCount
              diag.workingSetRestores += built.restoredFiles
              event.result = {
                summary: built.summary,
                ...(cooldownGuarded ? { metadata: { keepID: undefined, cooldownGuarded: true } } : {})
              }
              try {
                options.onCompactionCompleted?.(event.sessionID)
              } catch {
                // Ignore listener errors.
              }
            }),
          providerHookFilter
        )

        // 7. Idle hook: Clear stale FireLoop halt latches + FaithCheck End-of-Turn Receipt Grounding (`2611.25760` + `#14170`)
        //    + Atomic sanitized `.jsonl` transcript mirror & SQLite FTS5 incremental indexing (`#14256`)
        yield* ctx.session.hook("experimental.idle", (event) =>
          Effect.gen(function* () {
            const st = getSessionState(event.sessionID)
            if (st.fireLoopHaltedReason !== null) {
              clearHaltedTurnState(st)
            }
            if (st.turnAcknowledgedQuietly) {
              st.turnAcknowledgedQuietly = false
              return
            }

            const [items, sessionInfo] = yield* Effect.all([
              ctx.session
                .context({ sessionID: event.sessionID })
                .pipe(Effect.catch(() => Effect.succeed([]))),
              ctx.session
                .get({ sessionID: event.sessionID })
                .pipe(Effect.catch(() => Effect.succeed(null)))
            ])
            const contextList = Array.isArray(items) ? items : []
            const infoObj = sessionInfo
              ? asRecord((sessionInfo as unknown as Record<string, unknown>)["data"] ?? sessionInfo)
              : {}
            const idleParentId = typeof infoObj["parentID"] === "string" ? infoObj["parentID"].trim() : ""
            const idleAgentLower = String(
              infoObj["agent"] ?? boundChildSubagents.get(String(event.sessionID))?.agent ?? ""
            )
              .trim()
              .toLowerCase()
            const lastAssistantReply = extractLastAssistantTextFromContext(contextList)

            // Record clean-room `verify` subagent receipt onto the parent session when `verify` finishes (#14266).
            if (
              idleParentId.length > 0 &&
              idleAgentLower === "verify" &&
              event.background.length === 0 &&
              !lastAssistantReply.includes("[VERIFY_FAILED]") &&
              st.failStreak === 0
            ) {
              const parentSt = getSessionState(idleParentId)
              parentSt.cleanVerifyReceipts.push({
                childSessionID: String(event.sessionID),
                summary: lastAssistantReply.slice(0, 600),
                verifiedAtMs: Date.now()
              })
            }

            if (cfg.faithCheck && event.background.length === 0 && st.faithRetries < 1) {
              const active = resolveSessionProviderAndContext(event.sessionID, st)
              if (isProviderAllowed(active.providerID)) {
                const correction = evaluateFaithCheckReply(lastAssistantReply, st.receipts, {
                  cloudSandbox: process.env["OA_CLOUD_SANDBOX"] === "1"
                })
                if (correction) {
                  st.faithRetries += 1
                  diag.faithCheckRetries += 1
                  yield* ctx.session
                    .synthetic({
                      sessionID: event.sessionID,
                      text: correction,
                      resume: true
                    })
                    .pipe(Effect.ignore)
                  return
                }
              }
            }

            // Enforce race-free `evaluateGoalContinuation` & independent `verify` receipt gate on `/goal` runs (#14266).
            if (idleParentId.length === 0 && st.goalModeStatus === "active") {
              const goalDecision = evaluateGoalContinuation({
                goalStatus: st.goalModeStatus,
                goalOwnerSessionId: String(event.sessionID),
                activeSessionId: String(event.sessionID),
                hasBlockingPendingToolCalls: false,
                hasPendingApprovals: Boolean(options.hasPendingSessionApproval?.(String(event.sessionID))),
                hasActiveBackgroundJobs: event.background.length > 0,
                assistantReply: lastAssistantReply,
                hasCleanVerifyReceipt: st.cleanVerifyReceipts.length > 0,
                requireVerifySubagentReceipt: true
              })
              if (goalDecision.action === "require_verify_subagent" && st.goalVerifyGateRetries < 2) {
                st.goalVerifyGateRetries += 1
                diag.goalVerifyGateBlocks += 1
                yield* ctx.session
                  .synthetic({
                    sessionID: event.sessionID,
                    text: goalDecision.prompt,
                    resume: true
                  })
                  .pipe(Effect.ignore)
                return
              }
              if (goalDecision.action === "complete_verified") {
                st.goalModeStatus = "complete"
                diag.goalVerifiedCompletions += 1
              }
            }

            // Persist atomic sanitized `.jsonl` transcript mirror & reconcile SQLite FTS5 conversation index (#14256).
            if (contextList.length > 0) {
              try {
                const infoRec = asRecord(sessionInfo)
                const parentId = typeof infoRec["parentID"] === "string" ? infoRec["parentID"].trim() : ""
                const rawTitle = typeof infoRec["title"] === "string" ? infoRec["title"].trim() : ""
                const convId =
                  options.resolveConversationId?.(String(event.sessionID)) ||
                  (parentId ? options.resolveConversationId?.(parentId) : null) ||
                  String(event.sessionID)
                const mirrorEntries = parseOpenCodeContextToMirrorEntries(contextList)
                if (mirrorEntries.length > 0) {
                  const mirror = writeSanitizedTranscriptMirror({
                    workspaceRoot: st.cwd,
                    conversationId: convId,
                    ...(parentId ? { subagentId: String(event.sessionID) } : {}),
                    entries: mirrorEntries,
                    projectsRoot: options.projectsDir
                  })
                  if (!parentId) {
                    const fallbackTitle =
                      rawTitle ||
                      st.originalUserGoal.slice(0, 96) ||
                      mirrorEntries.find((e) => e.role === "user")?.text?.slice(0, 96) ||
                      convId
                    const dbPath = resolveOpenAgentsSearchDbPath(options.searchDbPath)
                    const searchIdx = new ConversationSearchIndex(dbPath)
                    try {
                      searchIdx.upsertConversation({
                        id: convId,
                        source: "local",
                        workspaceRoot: st.cwd,
                        title: fallbackTitle,
                        body: mirror.bodyText,
                        transcriptPath: mirror.transcriptPath,
                        updatedAt: Date.now()
                      })
                    } finally {
                      searchIdx.close()
                    }
                  }
                }
              } catch {
                // Transcript mirror / FTS5 indexing errors must never disrupt session idle completion.
              }
            }
          })
        )
      })
  })
}
