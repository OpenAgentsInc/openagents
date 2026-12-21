import path from "node:path"
import { Tool } from "../engine/pluginContract.ts"
import { type DynamicToolRegistry } from "../dynamicTools.ts"
import { type LspWorkspaceManager } from "../lspNamespace.ts"
import {
  createEmptyFaithCheckReceipts,
  type ContextDeltaSnapshot,
  type FaithCheckReceipts,
  type FileOperationLockManager,
  type LongReasoningReminderState,
  type OaHarnessDiagnostics,
  type OaWorkerHarnessConfig,
  type ParentForkSnapshot,
  type PromptPrefixFingerprint,
  type ShellMutationSnapshot,
  type ToolCallWindowEntry,
  type TrackedWorkspaceCmd,
  type TrackedWorkspaceFile
} from "../oaHarnessCore.ts"
import {
  type SpeculativeCompactionConfig,
  type SpeculativeCompactionOrchestrator
} from "../speculativeCompaction.ts"
import { type BareGitPreSnapshot } from "../sandbox/hostShellSandbox.ts"
import { type ShellOutputWatchdog } from "../sandbox/shellOutputWatchdog.ts"
import {
  type OlmicroShadowSidecarCoordinator,
  type TrajectoryToolStepInput
} from "../sidecars/olmicroLayer2Sidecars.ts"
import type { GitHubToolsAuthConfig } from "../tools/githubTools.ts"
import type {
  BatchActiveHookDescriptor,
  BatchConsolidatedPreflightApprover,
  BatchInnerPostToolUseCallback,
  BatchInnerPostToolUseFailureCallback
} from "../tools/executeBatch.ts"
import type { ModWorkerSupervisor } from "./modWorker.ts"
import type { RollbackToolRegistry } from "./rollbackRegistry.ts"
import { type VerifiedMemoryLedger } from "../verifiedMemory.ts"

export interface ActiveProviderAndContext {
  readonly providerID: string
  readonly contextTokens: number
}

export interface OaWorkerHarnessPluginOptions {
  /** Returns the current workspace root directory (optionally scoped to a specific OpenCode session). */
  readonly getCwd: (sessionID?: string) => string
  /** Optional first-party plugin enablement controls (`ZC-03` `#14970`). */
  readonly enabledPlugins?: ReadonlyArray<string> | undefined
  readonly disabledPlugins?: ReadonlyArray<string> | undefined
  readonly disableAllDefaults?: boolean | undefined
  readonly bareModel?: boolean | undefined
  readonly getActiveCorePluginIds?: (() => ReadonlySet<string>) | undefined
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
  /** Optional callback notifying the Psionic provider when repeat/reasoning duplication warrants bumping sampling (`#14226`). */
  readonly onSamplingRepeatBumpChange?: ((sessionID: string, active: boolean, level?: 0 | 1 | 2) => void) | undefined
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
  /** Optional 32-byte Layer 1 at-rest key for `VerifiedMemoryLedger` (`memory/events.jsonl`). */
  readonly localMemoryEncryptionKey?: Uint8Array | undefined
  /** Optional 32-byte Layer 1 at-rest key for sanitized `.jsonl` transcript mirrors. */
  readonly localTranscriptEncryptionKey?: Uint8Array | undefined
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
  /** Optional shared `ShellOutputWatchdog` instance for background `.out` disk-size capping (#14270). */
  readonly shellOutputWatchdog?: ShellOutputWatchdog | undefined
  /** Optional platform/executable overrides for host shell sandboxing (#14270). */
  readonly shellSandboxOptions?: {
    readonly platform?: NodeJS.Platform | undefined
    readonly sandboxExecPath?: string | undefined
    readonly bwrapPath?: string | undefined
  } | undefined
  /** Optional shared `OlmicroShadowSidecarCoordinator` for Layer-2 shadow telemetry & Quarantine gating (#14272). */
  readonly sidecarCoordinator?: OlmicroShadowSidecarCoordinator | undefined
  /** Optional resolver returning an active Docker container binding for `sessionID` (Terminal-Bench practice). */
  readonly getSessionContainer?:
    | ((sessionID: string) => import("../sandbox/containerToolRouter.ts").SessionContainerBinding | null)
    | undefined
  /** Optional getter returning user-configured GitHub token auth for conditional `github_*` tool activation. */
  readonly getGitHubAuth?: ((sessionID?: string) => GitHubToolsAuthConfig | null) | undefined
  /** Optional custom `fetch` implementation for GitHub tools (used in deterministic tests). */
  readonly githubFetchImpl?: typeof fetch | undefined
  /** Optional out-of-main-thread `ModWorkerSupervisor` (`256 MiB` Code Mode & Tier-2 mod hooks, `#14945`). */
  readonly modWorker?: ModWorkerSupervisor | undefined
  /** Optional live active-hook provider for `execute_batch` Tier >= 3 routing / top-level de-optimization (`#14945`). */
  readonly getActiveHooks?: (() => ReadonlyArray<BatchActiveHookDescriptor>) | undefined
  /** Optional consolidated `V.Taint` speculative preflight toggle for `execute_batch` (default: `true`, `#14945`). */
  readonly enableConsolidatedPreflight?: boolean | undefined
  /** Optional consolidated preflight approval callback for `execute_batch`. */
  readonly consolidatedPreflightApprover?: BatchConsolidatedPreflightApprover | undefined
  /** Optional preflight live-call scope enforcement override for `execute_batch`. */
  readonly enforcePreflightScopeBounds?: boolean | undefined
  /** Optional shared `RollbackToolRegistry` for LIFO compensating rollback on `execute_batch` failure (`#14945`). */
  readonly rollbackRegistry?: RollbackToolRegistry | undefined
  /** Optional inner `PostToolUse` callback invoked after each successful `execute_batch` inner tool call (`#14945`). */
  readonly onBatchInnerPostToolUse?: BatchInnerPostToolUseCallback | undefined
  /** Optional inner `PostToolUseFailure` callback invoked after each failed `execute_batch` inner tool call (`#14945`). */
  readonly onBatchInnerPostToolUseFailure?: BatchInnerPostToolUseFailureCallback | undefined
  /** Optional registration hook exposing the exact Turn-1 static `Snapshot A` `{ systemPrompt, tools }` builder (#14645). */
  readonly registerLocalQwenPrewarmBuilder?:
    | ((
        builder: (input: {
          readonly providerID: string
          readonly modelID?: string | undefined
          readonly cwd?: string | undefined
          readonly contextTokens?: number | undefined
        }) => Promise<{
          readonly systemPrompt: string
          readonly tools: ReadonlyArray<import("../harness/prefixStability.ts").CanonicalOpenAiFunctionTool>
        }>
      ) => void)
    | undefined
}

export interface InFlightShellCallSpec {
  readonly callId: string
  readonly sessionID: string
  readonly command: string
  readonly cwd: string
  readonly createdAtMs: number
}

export interface SessionHarnessState {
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
  turnStepCount: number
  readonly seenTurnStepKeys: Set<string>
  consecutiveReadOnlySteps: number
  readonly seenReadOnlyStepKeys: Set<string>
  readOnlySpinCueSent: boolean
  stepWrapUpCueSent: boolean
  isGoalModeTurn: boolean
  samplingRepeatBumpLevel: 0 | 1 | 2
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
    readonly includeDelegateAgentTool?: boolean | undefined
    readonly includeGitHubTools?: boolean | undefined
    readonly frozenToolNames?: ReadonlySet<string> | undefined
    readonly frozenInitialSessionContextBlock?: string | undefined
  } | null
  lastEmittedContextState: ContextDeltaSnapshot | null
  lastEmittedDelegatesKey: string | null
  lastEmittedGitHubKey: string | null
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
  // Layer-2 Olmicro shadow trajectory tracking (#14272)
  readonly sidecarTrajectorySteps: Array<TrajectoryToolStepInput>
  sidecarTargetFoundAtStep: number | null
  sidecarSemanticFaithRetries: number
  sidecarLastAsyncCompactorEpoch: number
  // Truncated write/edit SSE stream recovery tracking (#14374)
  checkStoredTruncationNextContext: boolean
  pendingBufferedTruncationCue: boolean
  readonly emittedTruncationRecoveryKeys: Set<string>
}

export const createSessionState = (cwd: string): SessionHarnessState => ({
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
  turnStepCount: 0,
  seenTurnStepKeys: new Set(),
  consecutiveReadOnlySteps: 0,
  seenReadOnlyStepKeys: new Set(),
  readOnlySpinCueSent: false,
  stepWrapUpCueSent: false,
  isGoalModeTurn: false,
  samplingRepeatBumpLevel: 0,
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
  lastEmittedDelegatesKey: null,
  lastEmittedGitHubKey: null,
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
  cleanVerifyReceipts: [],
  sidecarTrajectorySteps: [],
  sidecarTargetFoundAtStep: null,
  sidecarSemanticFaithRetries: 0,
  sidecarLastAsyncCompactorEpoch: -1,
  checkStoredTruncationNextContext: true,
  pendingBufferedTruncationCue: false,
  emittedTruncationRecoveryKeys: new Set()
})

export const asRecord = (val: unknown): Record<string, unknown> =>
  typeof val === "object" && val !== null ? (val as Record<string, unknown>) : {}

export const strField = (rec: Record<string, unknown>, ...keys: ReadonlyArray<string>): string => {
  for (const k of keys) {
    const v = rec[k]
    if (typeof v === "string" && v.trim().length > 0) return v.trim()
  }
  return ""
}

export const extractPatchPaths = (patchText: string): Array<string> => {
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

export const resolveToolPath = (cwd: string, rawPath: string): { readonly absPath: string; readonly relPath: string } => {
  const absPath = path.isAbsolute(rawPath) ? path.resolve(rawPath) : path.resolve(cwd, rawPath)
  const relRaw = path.relative(cwd, absPath).replace(/\\/g, "/")
  const relPath = relRaw && !relRaw.startsWith("..") ? relRaw : rawPath.replace(/\\/g, "/")
  return { absPath, relPath }
}

export const readToolResultText = (result: Tool.Result): string => {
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

export const appendNoticeToToolResult = (result: Tool.Result, notice: string): Tool.Result => {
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

export const resolveActiveTimezone = (getTimezone?: (() => string) | undefined): string => {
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

export const resolveAllowedProviders = (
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

export interface MountedStoresPaths {
  readonly storesRoot: string
  readonly userScope: string
  readonly sessionStoreRoot: string
  readonly sessionStoreFilesDir: string
  readonly sessionStoreSyncDir: string
  readonly personalStoreRoot: string
  readonly personalStoreFilesDir: string
  readonly personalStoreSyncDir: string
}

export interface PendingSubagentSpawnSpec {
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

export interface BoundChildSubagentSpec {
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

export interface HarnessPluginRuntime {
  readonly options: OaWorkerHarnessPluginOptions
  readonly cfg: OaWorkerHarnessConfig
  readonly diag: OaHarnessDiagnostics
  readonly ledger: VerifiedMemoryLedger
  readonly sessions: Map<string, SessionHarnessState>
  readonly allowedProviders: ReadonlySet<string> | null
  readonly projectsRootForAgents: string
  readonly dynamicRegistry: DynamicToolRegistry
  readonly lspManager: LspWorkspaceManager
  readonly speculativeOrchestrator: SpeculativeCompactionOrchestrator | null
  readonly activeDynamicDispatchDepth: Map<string, number>
  readonly fileLockManager: FileOperationLockManager
  readonly activeFileLockReleases: Map<string, ReadonlyArray<() => void>>
  readonly deniedMcpActions: Set<string>
  readonly approvalMcpActions: Set<string>
  readonly mcpApprovalReasonBySessionAndAction: Map<string, string>
  readonly sessionWorktrees: Map<string, { readonly parentCwd: string; readonly worktreeCwd: string }>
  readonly forkChildSessions: Set<string>
  readonly explicitModelSubagentSessions: Set<string>
  readonly pendingSubagentSpawns: Array<PendingSubagentSpawnSpec>
  readonly pendingSpawnByCallId: Map<string, PendingSubagentSpawnSpec>
  readonly boundChildSubagents: Map<string, BoundChildSubagentSpec>
  readonly frozenSiblingSnapshotsByTurnKey: Map<string, ParentForkSnapshot>
  readonly shellOutputWatchdog: ShellOutputWatchdog
  readonly inFlightShellCalls: Array<InFlightShellCallSpec>
  readonly pendingBareGitSnapshots: Map<string, BareGitPreSnapshot>
  readonly sidecarCoordinator: OlmicroShadowSidecarCoordinator
  readonly isProviderAllowed: (providerID: string) => boolean
  readonly resolveSessionProviderAndContext: (
    sessionID: string,
    st: SessionHarnessState,
    eventProviderID?: string | undefined
  ) => ActiveProviderAndContext
  readonly ensureInitialDirtyPaths: (st: SessionHarnessState) => ReadonlySet<string>
  readonly resolveSessionCwd: (sessionID: string) => string
  readonly getSessionState: (sessionID: string) => SessionHarnessState
  readonly recordTrackedFile: (st: SessionHarnessState, rawPath: string, edited: boolean) => void
  readonly resolveMountedStoresForSession: (sessionID: string) => MountedStoresPaths
  readonly ensureMountedStoresInitialized: (sessionID: string) => MountedStoresPaths
  readonly getHasRegisteredShellTool: () => boolean
  readonly setHasRegisteredShellTool: (v: boolean) => void
  readonly prepareIsolatedWorkerWorktree: (
    parentSid: string,
    parentCwd: string,
    rawWorktree: unknown
  ) => { readonly parentCwd: string; readonly worktreeCwd: string }
  readonly applyBoundChildSubagent: (childSid: string, spec: PendingSubagentSpawnSpec) => BoundChildSubagentSpec
  readonly tryBindPendingChildByMeta: (
    childSid: string,
    parentSid: string,
    agentLower: string,
    title: string
  ) => BoundChildSubagentSpec | undefined
  readonly resetTurnStepState: (st: SessionHarnessState) => void
  readonly setRepeatBumpLevel: (
    sessionID: string,
    st: SessionHarnessState,
    level: 0 | 1 | 2
  ) => void
}
