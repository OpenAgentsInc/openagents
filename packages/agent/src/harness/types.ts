import type { PromptTokenBreakdownSnapshot } from "./locksAndBudget.ts"
import {
  TURN_STEP_HARD_CAP
} from "./loopBreaker.ts"
import {
  DEFAULT_MAX_SHELL_OUTPUT_BYTES
} from "../sandbox/hostShellSandbox.ts"
import {
  DEFAULT_NEON_CONTEXT_TOKENS
} from "./systemPrompt.ts"

export interface OaWorkerHarnessConfig {
  /** Master kill-switch (false = pure baseline OpenCode, used for A/B evals). */
  readonly enabled: boolean
  /** Compact-Bench entity/state/error-tail preserving compaction (default: true). */
  readonly compactPreserve: boolean
  /** MemTrace live disk re-hash & invalidated verdict reporting at compaction (default: true). */
  readonly memTrace: boolean
  /** Selective post-compact working-set disk restoration (#14176, default: true). */
  readonly postCompactRestore: boolean
  /** Query-scoped `.library/` & predecessor handoff recall on turn start (default: true). */
  readonly knowledgeRecall: boolean
  /** Break-even epoch observation masking (R*c*B > (1-c)*S, default: true). */
  readonly obsMask: boolean
  /** Cached-token price ratio percent (10 = cloud 0.1x cache discount, 100 = local no-discount). */
  readonly obsMaskCacheCPct: number
  /** Zero-LLM-cost post-edit syntax grounding for `.json` and `.py` (default: true). */
  readonly editGround: boolean
  /** Post-edit untouched sibling consumer impact hint (default: true). */
  readonly depSync: boolean
  /** ToolPulse deterministic cueing: Blind Edit, 3x Calling Repetition, Failure Inertia (default: true). */
  readonly toolPulse: boolean
  /** PMCoder anti-spiral BACKTRACK cue on fail streak / same-file churn (default: true). */
  readonly pmCoder: boolean
  /** End-of-turn receipt grounding for test/commit/push/edit claims (default: true). */
  readonly faithCheck: boolean
  /** Hash-chained verified memory tools & non-evictable facts injection (default: true). */
  readonly memoryTools: boolean
  /** Optional explicit path for hash-chained memory JSONL ledger. */
  readonly memoryLogPath?: string | undefined
  /** Lightweight macOS TCC & global root/home scan blocker (default: true). */
  readonly tccGuard: boolean
  /** Enumerate sibling child git repos in static system prompt when cwd is multi-repo parent (default: true). */
  readonly multiRepoDiscovery: boolean
  /** Capture a one-time cache-stable git snapshot at session start (default: true). */
  readonly gitSnapshot: boolean
  /** Inject one-time structural landmark map (`<= 1.5 KiB`) into session-start system prompt (opt-in via `OA_WORKSPACE_INDEX=1`; on-demand `openagents.workspace_map` dynamic tool is available at zero per-turn token cost, #14258, default: false). */
  readonly workspaceIndex: boolean
  /** Effective context window for working-set restoration budget scaling (default: 200_000). */
  readonly contextWindowTokens: number
  /** Hard per-turn LLM tool-calling step cap unless `/goal` mode is active (parallel tool calls in one assistant message count as 1 step; default: 80; 0 disables). */
  readonly maxTurnSteps: number
  /** Partition cloud tools into lean Tier 1 static core (`<= 5,500` tok) + lazy `get_dynamic_tools` / `call_dynamic_tool` (#14252, default: true). */
  readonly dynamicTools: boolean
  /** Freeze session-start `event.system` prefix and emit mid-session memory/pinned/timezone/catalog updates as `<context_delta>` tail blocks (#14250, default: true). */
  readonly prefixFreeze: boolean
  /** Expose static `ack_notification` tool for quiet autonomous `<background-result>` wakeup turns (#14251, default: true). */
  readonly ackNotification: boolean
  /** Spill oversized tool outputs (`> thresholdChars`) to short sequential session files (`tool-outputs/out-NNNN[-<tool>].txt`) instead of dropping the middle inline (#14255, #14375, default: true). */
  readonly diskToolSpill: boolean
  /** Mount quota-enforced persistent session & personal file stores (#14256, default: true). */
  readonly persistentStores: boolean
  /** Expose SQLite FTS5 `search_conversations` tool across local & cloud sessions (#14256, default: true). */
  readonly conversationSearch: boolean
  /** Inject explicit task-sized call budgets, one-shot contiguous reads, no post-edit confirmation re-reads, and batch-edit-before-test guidance (default: true). */
  readonly toolEfficiencyPrompt: boolean
  /** Abort degenerate repeating SSE completions and JSON tool-argument loops mid-stream (default: true). */
  readonly streamLoopGuard: boolean
  /** Reasoning token threshold above which a delayed concise-thinking reminder is scheduled (0 disables; default: 8_000). */
  readonly longReasoningThresholdTokens: number
  /** Number of subsequent model calls to delay a scheduled long-reasoning reminder while coalescing consecutive spikes (default: 1). */
  readonly longReasoningDelayCalls: number
  /** Serialize concurrent file mutations per canonical path via FIFO FileOperationLockManager (default: true). */
  readonly fileOperationLocks: boolean
  /** Route auxiliary title requests and read-only explore / past_chat subagents to fast tier via experimental.model.resolve (#14263, default: true). */
  readonly tieredModelRouting: boolean
  /** Optional explicit fast-tier model slug override within the active provider (env OA_FAST_MODEL_ID; defaults to google/gemini-3.8-flash on openagents). */
  readonly fastModelId?: string | undefined
  /** Intercept malformed, placeholder, tool-hunting, or subagent-originated `question` calls before UI rendering (#14264, default: true). */
  readonly degenerateQuestionGuard: boolean
  /** Enforce Two-Step Smart Mode `<system-reminder>` escalation on non-allowlisted mutating external MCP calls before modal prompts (#14264, default: true). */
  readonly mcpTwoStepApproval: boolean
  /** Inject explicit situational tool-routing thresholds and Gemini `<no_reverts>` discipline (#14265, default: true). */
  readonly situationalRoutingPrompt: boolean
  /** Expose lazy Tier-2 `lsp` dynamic tool namespace (`diagnostics`, `definition`, `references`, `symbols`, #14267, default: true). */
  readonly lspTools: boolean
  /** Gate Tier-2 programmatic batch tool (`openagents.execute_batch` / `@opencode/codemode` runner) for >= 8 fan-out MCP/read-only workflows (#14268, env OA_PROGRAMMATIC_BATCH_TOOL, default: true after passing Paper-Lab ablation gate). */
  readonly programmaticBatchTool: boolean
  /** Wrap local Code Mode `shell` commands in OS kernel sandboxing (`sandbox-exec` on macOS, `bwrap` on Linux) via `ctx.shell.hook("create.before")` (#14270, #14330, env OA_HOST_SHELL_SANDBOX, default: false — opt-in so local Desktop/CLI shells retain macOS Keychain, SSH, cache, and sibling worktree access). */
  readonly hostShellSandbox: boolean
  /** Hard disk-size ceiling in bytes for backgrounded shell `.out` files before `ShellOutputWatchdog` terminates runaway processes (#14270, env OA_MAX_SHELL_OUTPUT_BYTES, default: 2 GiB). */
  readonly maxShellOutputBytes: number
  /** Execution mode for Psionic Olmicro Layer-2 semantic sidecars (#14272, env OA_OLMICRO_SIDECAR_MODE, default: "shadow" — zero control interventions or mid-prefix mutations until 4-gate Quarantine promotion). */
  readonly olmicroSidecarMode: "off" | "shadow"
  /** Context pressure ratio `[0.05..0.95]` triggering Agent Q Epoch-Compiled Context recompile (#14376, default: 0.75). */
  readonly qEpochPressureRatio: number
  /** Enable Agent Q Turn-1 `q.probe.step-zero` deterministic briefing (#14377, env OA_Q_STEP_ZERO, default: true). */
  readonly qStepZeroProbes: boolean
}

export type PromptPrefixInvalidationCause =
  | "system_content"
  | "model_switch"
  | "tool_added"
  | "tool_removed"
  | "tool_schema_changed"
  | "message_rewritten"

export interface OaHarnessDiagnostics {
  compactions: number
  compactionCooldownGuards: number
  compactionOvershootWarnings: number
  obsMasks: number
  editGroundWarnings: number
  depSyncHints: number
  toolPulseCues: number
  loopHardBlocks: number
  pmCoderBacktracks: number
  faithCheckRetries: number
  memTraceDrifts: number
  workingSetRestores: number
  knowledgeRecalls: number
  tccBlocks: number
  prefixInvalidations: number
  contextDeltasEmitted: number
  lastPrefixInvalidationCauses: ReadonlyArray<PromptPrefixInvalidationCause>
  ackNotificationsAccepted: number
  ackNotificationsRefused: number
  dynamicToolLookups: number
  dynamicToolCalls: number
  dynamicToolNamespaceRepairs: number
  dynamicToolArgFlattenRepairs: number
  dynamicCatalogUpdatesEmitted: number
  speculativeCompactionsStarted: number
  speculativeCompactionsCommitted: number
  speculativeCompactionsDiscarded: number
  speculativeCompactionTimeSavedMs: number
  spilledToolOutputs: number
  spilledToolOutputBytes: number
  conversationSearches: number
  storeQuotaRejections: number
  longReasoningReminders: number
  streamLoopsAborted: number
  compactionGrowthGuardSkips: number
  steerPreemptions: number
  fileLockContentionWaits: number
  tieredModelRoutes: number
  tieredTitleRoutes: number
  tieredSubagentFastRoutes: number
  degenerateQuestionBlocks: number
  mcpTwoStepEscalations: number
  subagentRoleViolations: number
  forkSubagentSpawns: number
  recursiveForkBlocks: number
  worktreeWorkerSpawns: number
  goalVerifyGateBlocks: number
  goalVerifiedCompletions: number
  programmaticBatchCalls: number
  programmaticBatchInnerCalls: number
  shellSandboxWraps: number
  bareGitEscapesScrubbed: number
  shellOutputWatchdogKills: number
  sidecarShadowEvaluations: number
  sidecarQuarantineBlocks: number
  qEpochRecompiles: number
  qZeroLlmToolPrunes: number
  qStepZeroBriefings: number
  qCounterexampleBlocks: number
  qDistinguishingProbeBlocks: number
  qLandmarkRegressions: number
  qTaintNarrowingAsks: number
  qPredictionChecksTotal: number
  qPredictionChecksMatched: number
  qPredictionCalibrationPct: number
  qClassEExecCalls: number
  qClassEExecRefusals: number
  promptTokenBreakdown: PromptTokenBreakdownSnapshot | null
}

export const createEmptyHarnessDiagnostics = (): OaHarnessDiagnostics => ({
  compactions: 0,
  compactionCooldownGuards: 0,
  compactionOvershootWarnings: 0,
  obsMasks: 0,
  editGroundWarnings: 0,
  depSyncHints: 0,
  toolPulseCues: 0,
  loopHardBlocks: 0,
  pmCoderBacktracks: 0,
  faithCheckRetries: 0,
  memTraceDrifts: 0,
  workingSetRestores: 0,
  knowledgeRecalls: 0,
  tccBlocks: 0,
  prefixInvalidations: 0,
  contextDeltasEmitted: 0,
  lastPrefixInvalidationCauses: [],
  ackNotificationsAccepted: 0,
  ackNotificationsRefused: 0,
  dynamicToolLookups: 0,
  dynamicToolCalls: 0,
  dynamicToolNamespaceRepairs: 0,
  dynamicToolArgFlattenRepairs: 0,
  dynamicCatalogUpdatesEmitted: 0,
  speculativeCompactionsStarted: 0,
  speculativeCompactionsCommitted: 0,
  speculativeCompactionsDiscarded: 0,
  speculativeCompactionTimeSavedMs: 0,
  spilledToolOutputs: 0,
  spilledToolOutputBytes: 0,
  conversationSearches: 0,
  storeQuotaRejections: 0,
  longReasoningReminders: 0,
  streamLoopsAborted: 0,
  compactionGrowthGuardSkips: 0,
  steerPreemptions: 0,
  fileLockContentionWaits: 0,
  tieredModelRoutes: 0,
  tieredTitleRoutes: 0,
  tieredSubagentFastRoutes: 0,
  degenerateQuestionBlocks: 0,
  mcpTwoStepEscalations: 0,
  subagentRoleViolations: 0,
  forkSubagentSpawns: 0,
  recursiveForkBlocks: 0,
  worktreeWorkerSpawns: 0,
  goalVerifyGateBlocks: 0,
  goalVerifiedCompletions: 0,
  programmaticBatchCalls: 0,
  programmaticBatchInnerCalls: 0,
  shellSandboxWraps: 0,
  bareGitEscapesScrubbed: 0,
  shellOutputWatchdogKills: 0,
  sidecarShadowEvaluations: 0,
  sidecarQuarantineBlocks: 0,
  qEpochRecompiles: 0,
  qZeroLlmToolPrunes: 0,
  qStepZeroBriefings: 0,
  qCounterexampleBlocks: 0,
  qDistinguishingProbeBlocks: 0,
  qLandmarkRegressions: 0,
  qTaintNarrowingAsks: 0,
  qPredictionChecksTotal: 0,
  qPredictionChecksMatched: 0,
  qPredictionCalibrationPct: 100,
  qClassEExecCalls: 0,
  qClassEExecRefusals: 0,
  promptTokenBreakdown: null
})

const envBool = (
  env: Readonly<Record<string, string | undefined>>,
  key: string,
  fallback: boolean
): boolean => {
  const raw = (env[key] ?? "").trim().toLowerCase()
  if (raw === "1" || raw === "true" || raw === "yes" || raw === "on") return true
  if (raw === "0" || raw === "false" || raw === "no" || raw === "off") return false
  return fallback
}

const envInt = (
  env: Readonly<Record<string, string | undefined>>,
  key: string,
  fallback: number
): number => {
  const raw = (env[key] ?? "").trim()
  if (!raw) return fallback
  const n = Number.parseInt(raw, 10)
  return Number.isFinite(n) ? n : fallback
}

export const resolveOaWorkerHarnessConfig = (
  override?: Partial<OaWorkerHarnessConfig> | undefined,
  env: Readonly<Record<string, string | undefined>> = process.env
): OaWorkerHarnessConfig => {
  const disableAll = envBool(env, "OA_HARNESS_DISABLE_ALL", false)
  const enabled = override?.enabled ?? !disableAll
  return {
    enabled,
    compactPreserve: override?.compactPreserve ?? envBool(env, "OA_EXP_COMPACT_PRESERVE", true),
    memTrace: override?.memTrace ?? envBool(env, "OA_EXP_MEMTRACE", true),
    postCompactRestore: override?.postCompactRestore ?? envBool(env, "OA_POST_COMPACT_RESTORE", true),
    knowledgeRecall: override?.knowledgeRecall ?? envBool(env, "OA_KNOWLEDGE_RECALL", true),
    obsMask: override?.obsMask ?? envBool(env, "OA_EXP_OBS_MASK", true),
    obsMaskCacheCPct: override?.obsMaskCacheCPct ?? envInt(env, "OA_EXP_OBS_MASK_C_PCT", 10),
    editGround: override?.editGround ?? envBool(env, "OA_EXP_EDIT_GROUND", true),
    depSync: override?.depSync ?? envBool(env, "OA_EXP_DEP_SYNC", true),
    toolPulse: override?.toolPulse ?? envBool(env, "OA_EXP_TOOLPULSE", true),
    pmCoder: override?.pmCoder ?? envBool(env, "OA_EXP_PMCODER", true),
    faithCheck: override?.faithCheck ?? envBool(env, "OA_EXP_FAITH_CHECK", true),
    memoryTools: override?.memoryTools ?? envBool(env, "OA_MEMORY_TOOLS", true),
    ...(override?.memoryLogPath !== undefined ? { memoryLogPath: override.memoryLogPath } : {}),
    tccGuard: override?.tccGuard ?? envBool(env, "OA_TCC_GUARD", true),
    multiRepoDiscovery: override?.multiRepoDiscovery ?? true,
    gitSnapshot: override?.gitSnapshot ?? true,
    workspaceIndex: override?.workspaceIndex ?? envBool(env, "OA_WORKSPACE_INDEX", false),
    contextWindowTokens: override?.contextWindowTokens ?? DEFAULT_NEON_CONTEXT_TOKENS,
    maxTurnSteps: override?.maxTurnSteps ?? envInt(env, "OA_HARNESS_MAX_TURN_STEPS", TURN_STEP_HARD_CAP),
    dynamicTools: override?.dynamicTools ?? envBool(env, "OA_DYNAMIC_TOOLS", true),
    prefixFreeze: override?.prefixFreeze ?? envBool(env, "OA_PREFIX_FREEZE", true),
    ackNotification: override?.ackNotification ?? envBool(env, "OA_ACK_NOTIFICATION", true),
    diskToolSpill: override?.diskToolSpill ?? envBool(env, "OA_DISK_TOOL_SPILL", true),
    persistentStores: override?.persistentStores ?? envBool(env, "OA_PERSISTENT_STORES", true),
    conversationSearch: override?.conversationSearch ?? envBool(env, "OA_CONVERSATION_SEARCH", true),
    toolEfficiencyPrompt: override?.toolEfficiencyPrompt ?? envBool(env, "OA_TOOL_EFFICIENCY_PROMPT", true),
    streamLoopGuard: override?.streamLoopGuard ?? envBool(env, "OA_STREAM_LOOP_GUARD", true),
    longReasoningThresholdTokens:
      override?.longReasoningThresholdTokens ?? envInt(env, "OA_LONG_REASONING_THRESHOLD_TOKENS", 8_000),
    longReasoningDelayCalls:
      override?.longReasoningDelayCalls ?? envInt(env, "OA_LONG_REASONING_DELAY_CALLS", 1),
    fileOperationLocks: override?.fileOperationLocks ?? envBool(env, "OA_FILE_OPERATION_LOCKS", true),
    tieredModelRouting: override?.tieredModelRouting ?? envBool(env, "OA_TIERED_MODEL_ROUTING", true),
    ...(override?.fastModelId !== undefined
      ? { fastModelId: override.fastModelId }
      : (env["OA_FAST_MODEL_ID"] ?? "").trim().length > 0
        ? { fastModelId: (env["OA_FAST_MODEL_ID"] ?? "").trim() }
        : {}),
    degenerateQuestionGuard:
      override?.degenerateQuestionGuard ?? envBool(env, "OA_DEGENERATE_QUESTION_GUARD", true),
    mcpTwoStepApproval: override?.mcpTwoStepApproval ?? envBool(env, "OA_MCP_TWO_STEP_APPROVAL", true),
    situationalRoutingPrompt:
      override?.situationalRoutingPrompt ?? envBool(env, "OA_SITUATIONAL_ROUTING_PROMPT", true),
    lspTools: override?.lspTools ?? envBool(env, "OA_LSP_TOOLS", true),
    programmaticBatchTool:
      override?.programmaticBatchTool ?? envBool(env, "OA_PROGRAMMATIC_BATCH_TOOL", true),
    hostShellSandbox:
      override?.hostShellSandbox ?? envBool(env, "OA_HOST_SHELL_SANDBOX", false),
    maxShellOutputBytes:
      override?.maxShellOutputBytes ??
      envInt(env, "OA_MAX_SHELL_OUTPUT_BYTES", DEFAULT_MAX_SHELL_OUTPUT_BYTES),
    olmicroSidecarMode:
      override?.olmicroSidecarMode ??
      ((env["OA_OLMICRO_SIDECAR_MODE"] ?? "").trim().toLowerCase() === "off" ? "off" : "shadow"),
    qEpochPressureRatio:
      override?.qEpochPressureRatio !== undefined &&
      Number.isFinite(override.qEpochPressureRatio) &&
      override.qEpochPressureRatio >= 0.05 &&
      override.qEpochPressureRatio <= 0.95
        ? override.qEpochPressureRatio
        : 0.75,
    qStepZeroProbes: override?.qStepZeroProbes ?? envBool(env, "OA_Q_STEP_ZERO", true)
  }
}

