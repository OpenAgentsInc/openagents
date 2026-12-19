import { execFileSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"

// ============================================================================
// 1. Hillclimbed System Prompt + Compact Local Prompt + Multi-Repo + Git Snapshot
// ============================================================================

export const DEFAULT_NEON_CONTEXT_TOKENS = 200_000
export const DEFAULT_PSIONIC_CONTEXT_TOKENS = 32_768
export const DEFAULT_OPENAGENTS_FAST_MODEL_ID = "google/gemini-3.8-flash"
export const NEON_MODEL_IDENTITY = "Gemini 4 Neon"
export const PSIONIC_MODEL_IDENTITY = "Inkling 2 Mini (Local · Psionic)"
export const COMPACT_LOCAL_SYSTEM_PROMPT_MAX_BYTES = 2200
export const COMPACT_LOCAL_16K_SYSTEM_PROMPT_MAX_BYTES = 1400
export const PSIONIC_OBS_MASK_PRESSURE_RATIO = 0.8
export const PSIONIC_OBS_MASK_KEEP_RECENT = 6
export const PSIONIC_OBS_MASK_COOLDOWN_TURNS = 10
export const PSIONIC_OBS_MASK_MIN_BYTES_32K = 24_000
export const PSIONIC_OBS_MASK_MIN_RECLAIM_RATIO = 0.25
export const CLOUD_OBS_MASK_PRESSURE_RATIO = 0.65
export const CLOUD_OBS_MASK_HIGH_WATER_TOKENS = 200_000
export const CLOUD_OBS_MASK_KEEP_RECENT = 6
export const CLOUD_OBS_MASK_COOLDOWN_TURNS = 6
export const PSIONIC_REPEAT_BUMP_TEMPERATURE = 0.85
export const PSIONIC_REPEAT_BUMP_PRESENCE_PENALTY = 0.8
export const PSIONIC_REPEAT_BUMP_FREQUENCY_PENALTY = 0.25
export const PSIONIC_REPEAT_HARD_BUMP_TEMPERATURE = 1.0
export const PSIONIC_REPEAT_HARD_BUMP_PRESENCE_PENALTY = 1.4
export const PSIONIC_REPEAT_HARD_BUMP_FREQUENCY_PENALTY = 0.5

export interface ToolSpillBudget {
  readonly thresholdChars: number
  readonly thresholdLines: number
  readonly targetChars: number
  readonly targetLines: number
}

export const isPatchEditingModel = (modelId: string): boolean => {
  const lower = modelId.trim().toLowerCase()
  return lower.includes("gpt-") && !lower.includes("oss") && !lower.includes("gpt-4")
}

export type TieredModelRouteReason = "title" | "subagent_fast" | null

export interface TieredModelRouteInput {
  readonly enabled: boolean
  readonly providerID: string
  readonly currentModelId: string
  readonly agent: string
  readonly kind: "primary" | "compaction" | "title" | "generate"
  readonly hasExplicitSubagentModelOverride?: boolean | undefined
  readonly fastModelOverride?: string | undefined
}

export interface TieredModelRouteDecision {
  readonly nextModelId: string | null
  readonly reason: TieredModelRouteReason
}

export const isFastTierModelId = (modelId: string): boolean => {
  const lower = modelId.trim().toLowerCase()
  return (
    lower.includes("flash") ||
    lower.includes("haiku") ||
    lower.includes("hydrogen") ||
    lower.includes("-mini") ||
    lower.includes("-nano") ||
    lower.includes("-lite")
  )
}

export const computeModelCostWeight = (modelId: string): number =>
  isFastTierModelId(modelId) ? 0.25 : 1.0

export const resolveTieredFastModelId = (
  providerID: string,
  currentModelId: string,
  fastModelOverride?: string | undefined
): string | null => {
  const explicit = (fastModelOverride ?? "").trim()
  if (explicit.length > 0) {
    return explicit === currentModelId ? null : explicit
  }
  if (providerID === "psionic") {
    return null
  }
  if (providerID === "openagents") {
    return currentModelId === DEFAULT_OPENAGENTS_FAST_MODEL_ID ? null : DEFAULT_OPENAGENTS_FAST_MODEL_ID
  }
  return null
}

export const resolveSessionTieredModelRoute = (
  input: TieredModelRouteInput
): TieredModelRouteDecision => {
  if (!input.enabled) {
    return { nextModelId: null, reason: null }
  }
  const fastModel = resolveTieredFastModelId(
    input.providerID.trim(),
    input.currentModelId.trim(),
    input.fastModelOverride
  )
  if (!fastModel) {
    return { nextModelId: null, reason: null }
  }
  const agent = input.agent.trim().toLowerCase()
  if (input.kind === "title" || agent === "title") {
    return { nextModelId: fastModel, reason: "title" }
  }
  if (
    input.kind === "primary" &&
    (agent === "explore" || agent === "past_chat") &&
    !input.hasExplicitSubagentModelOverride
  ) {
    return { nextModelId: fastModel, reason: "subagent_fast" }
  }
  return { nextModelId: null, reason: null }
}

export interface EvaluateQuestionCallOptions {
  readonly isSubagentSession?: boolean | undefined
  readonly isAutonomousTurn?: boolean | undefined
}

export interface EvaluateQuestionCallResult {
  readonly allowed: boolean
  readonly reason?: string | undefined
  readonly errorMessage?: string | undefined
}

const DEGENERATE_QUESTION_TEXT_RE =
  /^(?:placeholder|test|testing|todo|tbd|question|\?+|n\/a|none|continue\??|proceed\??|should i continue\??|what next\??)$/i

const TOOL_HUNTING_QUESTION_RE =
  /\b(?:todowrite|todo_write|switch_mode|switchmode|call_dynamic_tool|get_dynamic_tools|subagent\s+tool|mcp\s+tool|where\s+is\s+the\s+[a-z0-9_.-]+\s+tool|how\s+(?:do|can|should)\s+i\s+(?:call|invoke|use|access)\s+.*\b(?:tool|mcp|subagent|todowrite|todo|skill)\b)/i

const PLACEHOLDER_OPTION_LABEL_RE =
  /^(?:placeholder|dummy|todo|tbd|test\s*\d*|option\s*\d+|choice\s*\d+|n\/a)$/i

const TRIVIAL_CONTINUATION_LABELS = new Set([
  "continue",
  "skip",
  "cancel",
  "proceed",
  "stop",
  "ok",
  "abort",
  "yes",
  "no"
])

const formatBlockedQuestionMessage = (reason: string): string =>
  `This question was not shown to the user because ${reason}. Note: secondary tools (\`todowrite\`, \`subagent\`, \`skill\`, \`memory_*\`, \`search_conversations\`, and MCP namespaces) are offloaded from static schemas — call \`get_dynamic_tools({ namespace: "openagents" })\` to inspect schemas and \`call_dynamic_tool\` to invoke them.`

export const evaluateQuestionToolCall = (
  rawInput: unknown,
  opts?: EvaluateQuestionCallOptions
): EvaluateQuestionCallResult => {
  if (opts?.isSubagentSession === true) {
    const reason = "interactive `question` calls are disallowed inside background subagent sessions"
    return { allowed: false, reason, errorMessage: formatBlockedQuestionMessage(reason) }
  }
  if (opts?.isAutonomousTurn === true) {
    const reason = "interactive `question` calls cannot interrupt an autonomous background wakeup turn"
    return { allowed: false, reason, errorMessage: formatBlockedQuestionMessage(reason) }
  }
  if (typeof rawInput !== "object" || rawInput === null || Array.isArray(rawInput)) {
    const reason = "the `question` payload must be an object containing a non-empty `questions` array"
    return { allowed: false, reason, errorMessage: formatBlockedQuestionMessage(reason) }
  }
  const rec = rawInput as Record<string, unknown>
  const questions = rec["questions"]
  if (!Array.isArray(questions) || questions.length === 0) {
    const reason = "`questions` is empty or missing"
    return { allowed: false, reason, errorMessage: formatBlockedQuestionMessage(reason) }
  }

  for (const rawItem of questions) {
    if (typeof rawItem !== "object" || rawItem === null || Array.isArray(rawItem)) {
      const reason = "each entry in `questions` must be a structured question object"
      return { allowed: false, reason, errorMessage: formatBlockedQuestionMessage(reason) }
    }
    const item = rawItem as Record<string, unknown>
    const qText = typeof item["question"] === "string" ? item["question"].trim() : ""
    if (qText.length < 6 || DEGENERATE_QUESTION_TEXT_RE.test(qText)) {
      const reason = "the question text is empty, too short, or a generic placeholder"
      return { allowed: false, reason, errorMessage: formatBlockedQuestionMessage(reason) }
    }
    if (TOOL_HUNTING_QUESTION_RE.test(qText)) {
      const reason = "the question asks about internal or offloaded harness tools rather than user product intent"
      return { allowed: false, reason, errorMessage: formatBlockedQuestionMessage(reason) }
    }

    const rawOptions = Array.isArray(item["options"]) ? item["options"] : []
    const labels: Array<string> = []
    const combinedOptionText: Array<string> = []
    for (const opt of rawOptions) {
      if (typeof opt === "string") {
        const clean = opt.trim()
        if (clean.length > 0) {
          labels.push(clean)
          combinedOptionText.push(clean)
        }
      } else if (typeof opt === "object" && opt !== null && !Array.isArray(opt)) {
        const oRec = opt as Record<string, unknown>
        const label = typeof oRec["label"] === "string" ? oRec["label"].trim() : ""
        const desc = typeof oRec["description"] === "string" ? oRec["description"].trim() : ""
        if (label.length > 0) {
          labels.push(label)
          combinedOptionText.push(`${label} ${desc}`.trim())
        }
      }
    }

    const distinctLower = new Set(labels.map((l) => l.toLowerCase()))
    if (distinctLower.size < 2) {
      const reason = "each question must provide at least 2 distinct non-empty options"
      return { allowed: false, reason, errorMessage: formatBlockedQuestionMessage(reason) }
    }
    if (labels.some((l) => PLACEHOLDER_OPTION_LABEL_RE.test(l))) {
      const reason = "one or more option labels are generic placeholders"
      return { allowed: false, reason, errorMessage: formatBlockedQuestionMessage(reason) }
    }
    if (combinedOptionText.some((txt) => TOOL_HUNTING_QUESTION_RE.test(txt))) {
      const reason = "question options reference internal tool invocation mechanics rather than user choices"
      return { allowed: false, reason, errorMessage: formatBlockedQuestionMessage(reason) }
    }
    if (
      labels.length === 2 &&
      labels.every((l) => TRIVIAL_CONTINUATION_LABELS.has(l.toLowerCase()))
    ) {
      const reason = "options use a trivial Continue/Skip/Yes/No pair instead of concrete product choices"
      return { allowed: false, reason, errorMessage: formatBlockedQuestionMessage(reason) }
    }
  }

  return { allowed: true }
}

const READ_ONLY_MCP_VERB_RE =
  /^(?:get|list|read|search|query|find|fetch|inspect|view|describe|check|count|ping|health|status|whoami)(?:_|$|[A-Z])/

const MUTATING_MCP_TOKEN_RE =
  /(?:^|_)(?:create|update|delete|remove|write|edit|patch|post|send|publish|deploy|drop|exec|execute|run|mutate|merge|close|assign|archive|trigger|revoke|grant)(?:_|$)/i

export const isReadOnlyMcpToolName = (toolName: string): boolean => {
  const clean = toolName.trim()
  if (!clean) return false
  if (MUTATING_MCP_TOKEN_RE.test(clean)) return false
  return READ_ONLY_MCP_VERB_RE.test(clean)
}

export const formatMcpTwoStepEscalationReminder = (
  namespace: string,
  toolName: string,
  missingReason = false
): string =>
  [
    "<system-reminder>",
    missingReason
      ? `External MCP tool "${namespace}.${toolName}" requires a non-empty \`approvalReason\` alongside \`requestApproval: true\`.`
      : `External MCP tool "${namespace}.${toolName}" is not allowlisted as read-only and requires explicit confirmation before prompting the user.`,
    "1. First check whether a read-only MCP query tool or local workspace inspection can answer or verify the step without external side effects.",
    `2. If "${namespace}.${toolName}" is genuinely required, immediately retry \`call_dynamic_tool\` with \`requestApproval: true\` and \`approvalReason\` summarizing the exact side effect for the user.`,
    "</system-reminder>"
  ].join("\n")

const isAgentQIdentity = (modelIdentity: string): boolean => {
  const normalized = modelIdentity.trim().toLowerCase()
  return normalized === "agent q" || normalized === "agent-q" || normalized.includes("agent-q") || normalized.includes("agent q")
}

export const resolveHarnessModelIdentity = (
  providerID: string,
  modelID?: string | undefined
): string => {
  const cleanModel = modelID?.trim() ?? ""
  const lowerModel = cleanModel.toLowerCase()
  if (providerID === "agent-q" || lowerModel === "agent-q" || lowerModel === "agent q") {
    return "Agent Q"
  }
  if (providerID === "psionic") {
    if (
      lowerModel === "qwen4" ||
      lowerModel === "qwen4-35b" ||
      lowerModel === "qwen4-35b-a3b" ||
      lowerModel.startsWith("qwen4-35b-") ||
      lowerModel.startsWith("qwen4-35b_") ||
      lowerModel.startsWith("qwen/qwen4")
    ) {
      return "Qwen4 35B-A3B (Local · Psionic)"
    }
    if (
      lowerModel.startsWith("ergo-e32") ||
      lowerModel.startsWith("ergo-32l") ||
      lowerModel.startsWith("ergo-e48") ||
      lowerModel === "ergo-small" ||
      lowerModel === "ergo-local"
    ) {
      return "Ergo E32 Maya-S (Local · Psionic)"
    }
    if (lowerModel.startsWith("ergo")) {
      return "Amazon Ergo 1.1T (Psionic)"
    }
    return PSIONIC_MODEL_IDENTITY
  }
  if (providerID === "fireworks") {
    if (
      cleanModel.length === 0 ||
      cleanModel.toLowerCase().includes("deepseek-v4p1-flash")
    ) {
      return "DeepSeek V4.1 Flash Ultra-fast (Fireworks AI)"
    }
    return `${cleanModel} (Fireworks AI)`
  }
  if (
    cleanModel.toLowerCase() === "confidential/psionic-qwen4" ||
    cleanModel.toLowerCase() === "confidential/psionic-qwen4-35b-a3b" ||
    cleanModel.toLowerCase() === "psionic-qwen4"
  ) {
    return "Psionic Qwen 4 Abliterated (Confidential Cloud · Intel TDX + H100 CC)"
  }
  if (
    providerID === "openagents" ||
    cleanModel.length === 0 ||
    cleanModel.toLowerCase().includes("gemini")
  ) {
    return NEON_MODEL_IDENTITY
  }
  return cleanModel
}

export const resolveToolSpillBudget = (
  providerID: string,
  contextWindowTokens: number,
  diskBacked = false
): ToolSpillBudget => {
  if (providerID !== "psionic") {
    return {
      thresholdChars: 40_000,
      thresholdLines: 1_800,
      targetChars: diskBacked ? 12_000 : 36_000,
      targetLines: diskBacked ? 600 : 1_500
    }
  }
  if (contextWindowTokens >= 131_072) {
    return {
      thresholdChars: 32_000,
      thresholdLines: 1_400,
      targetChars: diskBacked ? 12_000 : 24_000,
      targetLines: diskBacked ? 600 : 1_000
    }
  }
  if (contextWindowTokens <= 8_192) {
    return { thresholdChars: 2_500, thresholdLines: 120, targetChars: 1_800, targetLines: 80 }
  }
  if (contextWindowTokens <= 16_384) {
    return { thresholdChars: 4_000, thresholdLines: 200, targetChars: 3_000, targetLines: 130 }
  }
  return { thresholdChars: 8_000, thresholdLines: 350, targetChars: 6_000, targetLines: 240 }
}

export type AgentCapabilityProfileId =
  | "cloud_frontier_standard"
  | "cloud_patch_family"
  | "local_psionic_medium"
  | "local_psionic_constrained"
  | "fast_subagent_scout"
  | "coordinator_leader"

export interface ResolveAgentCapabilityProfileInput {
  readonly providerID: string
  readonly modelID: string
  readonly contextTokens: number
  readonly agentRole?: string | undefined
  readonly dynamicToolsEnabled?: boolean | undefined
  readonly diskToolSpill?: boolean | undefined
}

export interface AgentCapabilityProfile {
  readonly profileId: AgentCapabilityProfileId
  readonly staticToolAllowlist: ReadonlySet<string>
  readonly enableDynamicTools: boolean
  readonly systemPromptMaxBytes: number | null
  readonly spillBudget: ToolSpillBudget & { readonly exemptRead: boolean }
  readonly readOnlySpinSteps: number
  readonly compactionMode: "speculative" | "sync_tight" | "single_pass"
  readonly includeNoRevertsPrompt: boolean
}

export const resolveAgentCapabilityProfile = (
  input: ResolveAgentCapabilityProfileInput
): AgentCapabilityProfile => {
  const provider = input.providerID.trim().toLowerCase()
  const model = input.modelID.trim()
  const modelLower = model.toLowerCase()
  const role = (input.agentRole ?? "build").trim().toLowerCase()
  const dynEnabled = input.dynamicToolsEnabled !== false
  const diskSpill = input.diskToolSpill !== false
  const ctxTokens = input.contextTokens > 0 ? input.contextTokens : DEFAULT_NEON_CONTEXT_TOKENS
  const isGeminiFamily =
    provider === "openagents" || modelLower.includes("gemini") || modelLower.includes("neon")

  if (role === "coordinator") {
    const baseSpill = resolveToolSpillBudget(provider, ctxTokens, diskSpill)
    return {
      profileId: "coordinator_leader",
      staticToolAllowlist: new Set([
        "subagent",
        "question",
        "todowrite",
        "read",
        "glob",
        "grep"
      ]),
      enableDynamicTools: false,
      systemPromptMaxBytes: null,
      spillBudget: { ...baseSpill, exemptRead: provider !== "psionic" },
      readOnlySpinSteps: 0,
      compactionMode: "speculative",
      includeNoRevertsPrompt: false
    }
  }

  if (role === "explore") {
    const baseSpill = resolveToolSpillBudget(provider, ctxTokens, diskSpill)
    return {
      profileId: "fast_subagent_scout",
      staticToolAllowlist: new Set(["read", "glob", "grep"]),
      enableDynamicTools: false,
      systemPromptMaxBytes: 3_200,
      spillBudget: { ...baseSpill, exemptRead: provider !== "psionic" },
      readOnlySpinSteps: 0,
      compactionMode: "single_pass",
      includeNoRevertsPrompt: false
    }
  }

  if (role === "past_chat") {
    const baseSpill = resolveToolSpillBudget(provider, ctxTokens, diskSpill)
    return {
      profileId: "fast_subagent_scout",
      staticToolAllowlist: new Set(["search_conversations", "read", "grep"]),
      enableDynamicTools: false,
      systemPromptMaxBytes: 3_200,
      spillBudget: { ...baseSpill, exemptRead: provider !== "psionic" },
      readOnlySpinSteps: 0,
      compactionMode: "single_pass",
      includeNoRevertsPrompt: false
    }
  }

  if (role === "verify") {
    const baseSpill = resolveToolSpillBudget(provider, ctxTokens, diskSpill)
    return {
      profileId: "cloud_frontier_standard",
      staticToolAllowlist: new Set(["read", "glob", "grep", "shell"]),
      enableDynamicTools: false,
      systemPromptMaxBytes: null,
      spillBudget: { ...baseSpill, exemptRead: provider !== "psionic" },
      readOnlySpinSteps: 0,
      compactionMode: "speculative",
      includeNoRevertsPrompt: false
    }
  }

  if (provider === "psionic") {
    if (ctxTokens <= 16_384) {
      const baseSpill = resolveToolSpillBudget("psionic", ctxTokens, false)
      return {
        profileId: "local_psionic_constrained",
        staticToolAllowlist: new Set([
          "read",
          "edit",
          "write",
          "glob",
          "grep",
          "shell",
          ...(ctxTokens > 8_192 ? ["question"] : [])
        ]),
        enableDynamicTools: false,
        systemPromptMaxBytes: COMPACT_LOCAL_16K_SYSTEM_PROMPT_MAX_BYTES,
        spillBudget: { ...baseSpill, exemptRead: false },
        readOnlySpinSteps: 12,
        compactionMode: "sync_tight",
        includeNoRevertsPrompt: false
      }
    }
    const baseSpill = resolveToolSpillBudget("psionic", ctxTokens, diskSpill)
    return {
      profileId: "local_psionic_medium",
      staticToolAllowlist: new Set([
        "read",
        "edit",
        "write",
        "glob",
        "grep",
        "shell",
        "question",
        "memory_remember",
        "memory_revise",
        "memory_forget",
        "memory_search"
      ]),
      enableDynamicTools: false,
      systemPromptMaxBytes: COMPACT_LOCAL_SYSTEM_PROMPT_MAX_BYTES,
      spillBudget: { ...baseSpill, exemptRead: false },
      readOnlySpinSteps: 18,
      compactionMode: ctxTokens > 32_768 ? "speculative" : "sync_tight",
      includeNoRevertsPrompt: false
    }
  }

  const baseSpill = resolveToolSpillBudget(provider, ctxTokens, diskSpill)
  const spinSteps =
    provider === "agent-q" || isAgentQIdentity(model)
      ? ctxTokens <= 16_384
        ? 12
        : 14
      : ctxTokens <= 16_384
        ? 12
        : ctxTokens <= 65_536
          ? 18
          : 24
  if (isPatchEditingModel(model)) {
    return {
      profileId: "cloud_patch_family",
      staticToolAllowlist: new Set([
        "patch",
        "read",
        "glob",
        "grep",
        "shell",
        "question",
        "ack_notification",
        ...(dynEnabled ? ["get_dynamic_tools", "call_dynamic_tool"] : [])
      ]),
      enableDynamicTools: dynEnabled,
      systemPromptMaxBytes: null,
      spillBudget: { ...baseSpill, exemptRead: true },
      readOnlySpinSteps: spinSteps,
      compactionMode: "speculative",
      includeNoRevertsPrompt: false
    }
  }

  return {
    profileId: "cloud_frontier_standard",
    staticToolAllowlist: new Set([
      "read",
      "edit",
      "write",
      "glob",
      "grep",
      "shell",
      "question",
      "ack_notification",
      ...(dynEnabled ? ["get_dynamic_tools", "call_dynamic_tool"] : [])
    ]),
    enableDynamicTools: dynEnabled,
    systemPromptMaxBytes: null,
    spillBudget: { ...baseSpill, exemptRead: true },
    readOnlySpinSteps: spinSteps,
    compactionMode: "speculative",
    includeNoRevertsPrompt: isGeminiFamily
  }
}

export const estimateTextTokens = (chars: number): number =>
  chars <= 0 ? 0 : Math.ceil(chars / 4)

export const shouldTriggerPsionicObsMask = (
  estimatedPromptTokens: number,
  activeCtxTokens: number,
  pressureRatio = PSIONIC_OBS_MASK_PRESSURE_RATIO
): boolean => {
  if (activeCtxTokens <= 0) return false
  return estimatedPromptTokens > Math.floor(activeCtxTokens * pressureRatio)
}

/**
 * Context-pressure gate for cloud observation masking: never wipe early tool
 * observations (such as multi-chat lists or file reads) on a large-context cloud
 * model when total prompt utilization is tiny (e.g. 38K / 1M tokens). Only permit
 * cloud masking once estimated prompt tokens exceed 65% of the window or 200K tokens.
 */
export const shouldTriggerCloudObsMask = (
  estimatedPromptTokens: number,
  activeCtxTokens: number,
  pressureRatio = CLOUD_OBS_MASK_PRESSURE_RATIO,
  highWaterTokens = CLOUD_OBS_MASK_HIGH_WATER_TOKENS
): boolean => {
  if (activeCtxTokens <= 0) return false
  const threshold = Math.min(highWaterTokens, Math.floor(activeCtxTokens * pressureRatio))
  return estimatedPromptTokens >= threshold
}

export const psionicObsMaskMinBytes = (activeCtxTokens: number): number => {
  if (activeCtxTokens <= 0 || activeCtxTokens >= 32_768) return PSIONIC_OBS_MASK_MIN_BYTES_32K
  if (activeCtxTokens >= 16_384) return 12_000
  return 6_000
}

/**
 * Local prefill break-even gate for Psionic KV/shortconv prefix caches (#14224):
 * refuses to invalidate a large cached prefix unless masking reclaims at least
 * 25% of the prefix tokens that would need to be cold-prefilled again.
 */
export const psionicObsMaskBreakEven = (
  reclaimedBytes: number,
  invalidatedPrefixBytes: number,
  minReclaimRatio = PSIONIC_OBS_MASK_MIN_RECLAIM_RATIO
): boolean => {
  if (reclaimedBytes <= 0) return false
  if (invalidatedPrefixBytes <= 0) return true
  const reclaimedTokens = estimateTextTokens(reclaimedBytes)
  const invalidatedTokens = estimateTextTokens(invalidatedPrefixBytes)
  return invalidatedTokens <= 0 || reclaimedTokens / invalidatedTokens >= minReclaimRatio
}

const CORE_DATE_INITIAL_RE = /^Today's date:\s*([^\r\n]+)$/m
const CORE_DATE_CHANGED_LINE_RE = /^Today's date is now:\s*[^\r\n]+\r?\n?/gm
const CORE_DATE_ANY_LINE_RE = /^Today's date(?: is now)?:\s*[^\r\n]+$/gm

export const extractSessionDateFromTexts = (texts: ReadonlyArray<string>): string | null => {
  for (const t of texts) {
    const m = CORE_DATE_INITIAL_RE.exec(t)
    if (m?.[1]?.trim()) return m[1].trim()
  }
  return null
}

/**
 * Freezes OpenCode's `core/date` system prompt across midnight date rollovers for local
 * Psionic sessions (#14224), stripping mid-conversation `Today's date is now: ...` delta
 * messages and rewriting volatile date lines to `frozenDate` so token 0 stays KV-cached.
 */
export const stabilizePsionicSessionDate = <
  S extends { text?: unknown },
  M extends object
>(
  system: Array<S>,
  messages: Array<M>,
  frozenDate: string
): number => {
  const cleanDate = frozenDate.trim()
  if (!cleanDate) return 0
  let stabilized = 0

  for (let i = 0; i < system.length; i++) {
    const part = system[i]
    if (!part || typeof part.text !== "string") continue
    if (CORE_DATE_ANY_LINE_RE.test(part.text)) {
      CORE_DATE_ANY_LINE_RE.lastIndex = 0
      const next = part.text.replace(CORE_DATE_ANY_LINE_RE, `Today's date: ${cleanDate}`)
      if (next !== part.text) {
        part.text = next
        stabilized += 1
      }
    }
    CORE_DATE_ANY_LINE_RE.lastIndex = 0
  }

  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i] as unknown as Record<string, unknown>
    const role = msg["role"]
    if (role !== "system" && role !== "user") continue
    const content = msg["content"]
    if (typeof content === "string") {
      if (!CORE_DATE_CHANGED_LINE_RE.test(content)) {
        CORE_DATE_CHANGED_LINE_RE.lastIndex = 0
        continue
      }
      CORE_DATE_CHANGED_LINE_RE.lastIndex = 0
      const stripped = content.replace(CORE_DATE_CHANGED_LINE_RE, "").trim()
      stabilized += 1
      if (!stripped) {
        messages.splice(i, 1)
      } else {
        messages[i] = { ...messages[i]!, content: stripped } as M
      }
    } else if (Array.isArray(content)) {
      let msgChanged = false
      const nextParts: Array<unknown> = []
      for (const rawPart of content) {
        const p =
          typeof rawPart === "object" && rawPart !== null
            ? (rawPart as Record<string, unknown>)
            : null
        if (p && p["type"] === "text" && typeof p["text"] === "string") {
          const origText = p["text"]
          if (CORE_DATE_CHANGED_LINE_RE.test(origText)) {
            CORE_DATE_CHANGED_LINE_RE.lastIndex = 0
            const stripped = origText.replace(CORE_DATE_CHANGED_LINE_RE, "").trim()
            msgChanged = true
            stabilized += 1
            if (stripped) {
              nextParts.push({ ...p, text: stripped })
            }
            continue
          }
          CORE_DATE_CHANGED_LINE_RE.lastIndex = 0
        }
        nextParts.push(rawPart)
      }
      if (msgChanged) {
        if (nextParts.length === 0) {
          messages.splice(i, 1)
        } else {
          messages[i] = { ...messages[i]!, content: nextParts } as M
        }
      }
    }
  }

  return stabilized
}

const utf8Truncate = (text: string, maxBytes: number): string => {
  if (maxBytes <= 0) return ""
  if (Buffer.byteLength(text, "utf8") <= maxBytes) return text
  const buf = Buffer.from(text, "utf8")
  let end = Math.min(maxBytes, buf.length)
  while (end > 0 && (buf[end]! & 0xc0) === 0x80) {
    end -= 1
  }
  return buf.subarray(0, end).toString("utf8")
}

const compactLocalGitSnapshot = (raw: string, maxBytes: number): string => {
  const trimmed = raw.trim()
  if (!trimmed || maxBytes < 48) return ""
  const kept: Array<string> = []
  for (const line of trimmed.split(/\r?\n/)) {
    if (line.startsWith("# Workspace Git Snapshot")) continue
    if (line.startsWith("Recent commits:")) break
    kept.push(line)
  }
  const body = kept.join("\n").trim()
  if (!body) return ""
  const header = "Git:\n"
  const avail = maxBytes - Buffer.byteLength(header, "utf8")
  if (avail <= 16) return ""
  const sliced =
    Buffer.byteLength(body, "utf8") <= avail
      ? body
      : `${utf8Truncate(body, Math.max(0, avail - 4)).trimEnd()}...`
  return `${header}${sliced}`
}

const compactLocalLandmarks = (raw: string, maxBytes: number): string => {
  const trimmed = raw.trim()
  if (!trimmed || maxBytes < 48) return ""
  const items = trimmed
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.startsWith("- "))
    .map((l) => l.slice(2).replace(/\s+\([^)]*\)\s*$/, "").trim())
    .filter(Boolean)
  if (items.length === 0) return ""
  const header = "Landmarks: "
  const avail = maxBytes - Buffer.byteLength(header, "utf8")
  if (avail <= 16) return ""
  const chosen: string[] = []
  let used = 0
  for (const item of items) {
    const sep = chosen.length > 0 ? 2 : 0
    const itemBytes = Buffer.byteLength(item, "utf8")
    if (used + sep + itemBytes > avail) break
    chosen.push(item)
    used += sep + itemBytes
  }
  if (chosen.length === 0) return ""
  return `${header}${chosen.join(", ")}`
}

const compactLocalMultiRepo = (raw: string, maxBytes: number): string => {
  const trimmed = raw.trim()
  if (!trimmed || maxBytes < 48) return ""
  const repoLines = trimmed
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.startsWith("- "))
  if (repoLines.length === 0) return ""
  const body = `Workspace repos: ${repoLines.map((l) => l.slice(2).trim()).join(", ")}`
  return Buffer.byteLength(body, "utf8") <= maxBytes
    ? body
    : `${utf8Truncate(body, Math.max(0, maxBytes - 3)).trimEnd()}...`
}

export interface CompactLocalCodingSystemPromptOptions {
  readonly cwd?: string | undefined
  readonly platform?: string | undefined
  readonly modelIdentity?: string | undefined
  readonly contextTokens?: number | undefined
  readonly multiRepoSection?: string | undefined
  readonly gitSnapshotSection?: string | undefined
  readonly landmarkSection?: string | undefined
  readonly pinnedContext?: string | undefined
  readonly activeMemorySection?: string | undefined
  readonly terminalsDir?: string | undefined
  readonly sessionStoreDir?: string | undefined
  readonly personalStoreDir?: string | undefined
}

/**
 * Compact, zero-contradiction, byte-stable local coding system prompt modeled on
 * `coax/lib/inky/prompt.coax` (`docs/desktop/2026-11-30-electron-psionic-inkling-2-mini-spec.md` §6.3).
 *
 * Invariants:
 *  - Strictly `< 2200` UTF-8 bytes (even with optional pinned/memory/git sections).
 *  - Zero volatile timestamps or per-turn IDs (100% byte-stable across turns for KV prefix caching).
 *  - Static rules precede per-workspace Environment metadata so cross-session prefixes match
 *    and Environment/Workspace stays inside Inkling's 1,024-token SWA local recency window.
 *  - Omits multi-repo and git snapshot sections when `contextTokens <= 16384`, and keeps them
 *    tightly bounded at 32K.
 */
export const buildCompactLocalCodingSystemPrompt = (
  opts: CompactLocalCodingSystemPromptOptions = {}
): string => {
  const platform =
    opts.platform ??
    (process.platform === "linux" ? "Linux" : process.platform === "darwin" ? "macOS" : process.platform)
  const modelIdentity = opts.modelIdentity?.trim() || PSIONIC_MODEL_IDENTITY
  const rawCwd = opts.cwd?.trim() || "."
  const ctxTokens = opts.contextTokens ?? DEFAULT_PSIONIC_CONTEXT_TOKENS
  const maxBytes =
    ctxTokens <= 16_384
      ? COMPACT_LOCAL_16K_SYSTEM_PROMPT_MAX_BYTES - 1
      : COMPACT_LOCAL_SYSTEM_PROMPT_MAX_BYTES - 1

  const isAgentQ = isAgentQIdentity(modelIdentity)
  const identityLine = isAgentQ
    ? "You are Agent Q, a local-first coding agent."
    : `You are OpenAgents, a local coding assistant powered by ${modelIdentity}.`

  const staticPrefix =
    ctxTokens <= 16_384
      ? [
          identityLine,
          "",
          "How to work:",
          "- Answer plain questions directly without tools.",
          "- Use `read`, `grep`, and `edit` instead of `shell` `sed`/`python3` edits; use `shell` for builds, tests, and git.",
          "- Execute requested edits directly with `edit`/`write`; never stop to present a plan or ask confirmation to do what the user already asked.",
          "- Read target lines before `edit` unless exact lines are already provided in `<step_zero_briefing>`; use `write` for new files and do not re-read unchanged ranges.",
          "- Run targeted verification once via `shell` after edits; stay inside the workspace (no `find /`, `find ~`, `rg ~`, `mdfind`).",
          "- Follow workspace instructions (AGENTS.md) on git commits/pushes; otherwise never run `git commit` or `git push` unless asked. Ground replies strictly in observed tool output."
        ].join("\n")
      : [
          identityLine,
          "",
          "How to work:",
          "- For plain questions or conversation, answer directly without calling tools.",
          "- Use `read`, `grep`, and `edit` tools instead of `shell` `sed`/`python3` scripts. Reserve `shell` for builds, tests, and git.",
          "- Do not inspect more than ~8–10 slices before starting edits; keep changes scoped to the user's request.",
          "- Execute requested edits directly with `edit`/`write` once you have read the target file(s); never stop to present a plan or ask confirmation (e.g. \"Want me to proceed?\") to do what the user already asked.",
          "- Read relevant lines with `read` before modifying any file unless exact lines are already provided in `<step_zero_briefing>`. Use `edit` for minimal targeted diffs and `write` for new files; rely on recent tool output without re-reading unchanged ranges.",
          "- After code changes, run the relevant test or verification command once via `shell` before claiming success.",
          "- Stay inside the workspace directory below. Never run global filesystem searches (`find /`, `find ~`, `rg ~`, `mdfind`).",
          "- Inspect current tracked workspace files (`Landmarks:` / active directories) first; ignore untracked build leftovers and never excavate deleted git history (`git show <rev>:...`) unless the user explicitly asks about git history or retired code.",
          "- Follow workspace instructions (AGENTS.md) on git commits and pushes (if they direct you to commit and push completed work, do so without asking); otherwise never run `git commit` or `git push` unless explicitly asked.",
          ...(isAgentQ
            ? [
                "- For bounded exact arithmetic/schema/diff/lint/anchor checks (`<= 4 KiB`), you may emit `<exec_call module=\"oa-exec-conf-lint\">[openB,closeB,openK,closeK,quoteP,missSemi]</exec_call>` (or `oa-exec-regex-nfa` / `oa-exec-edit-anchor`) for zero-turn SHA-256 verified evaluation."
              ]
            : []),
          "- Keep final replies concise and grounded strictly in observed tool output. Never guess paths, symbols, or command results."
        ].join("\n")

  const envHeader = `Environment:\n- Platform: ${platform}\n- Workspace: `
  const coreFixedBytes =
    Buffer.byteLength(staticPrefix, "utf8") +
    2 +
    Buffer.byteLength(envHeader, "utf8")
  const maxCwdBytes = Math.max(16, maxBytes - coreFixedBytes)
  const safeCwd =
    Buffer.byteLength(rawCwd, "utf8") <= maxCwdBytes
      ? rawCwd
      : utf8Truncate(rawCwd, maxCwdBytes)
  const envBlock = `${envHeader}${safeCwd}`

  let remainingBytes =
    maxBytes -
    Buffer.byteLength(staticPrefix, "utf8") -
    Buffer.byteLength(envBlock, "utf8") -
    2

  const middleSections: Array<string> = []
  const tryPush = (section: string, capBytes: number): void => {
    const clean = section.trim()
    if (!clean || remainingBytes < 32) return
    const budget = Math.min(capBytes, remainingBytes - 2)
    if (budget < 24) return
    const fitted =
      Buffer.byteLength(clean, "utf8") <= budget
        ? clean
        : `${utf8Truncate(clean, Math.max(0, budget - 3)).trimEnd()}...`
    if (!fitted) return
    middleSections.push(fitted)
    remainingBytes -= Buffer.byteLength(fitted, "utf8") + 2
  }

  if (opts.pinnedContext?.trim()) {
    tryPush(`Pinned context:\n${opts.pinnedContext.trim()}`, 480)
  }
  if (opts.activeMemorySection?.trim()) {
    tryPush(opts.activeMemorySection.trim(), 320)
  }
  if (ctxTokens > 16_384) {
    if (opts.landmarkSection?.trim()) {
      const compactLm = compactLocalLandmarks(opts.landmarkSection, Math.min(300, remainingBytes - 2))
      if (compactLm) tryPush(compactLm, 300)
    }
    if (opts.multiRepoSection?.trim()) {
      const compactRepo = compactLocalMultiRepo(opts.multiRepoSection, Math.min(220, remainingBytes - 2))
      if (compactRepo) tryPush(compactRepo, 220)
    }
    if (opts.gitSnapshotSection?.trim()) {
      const compactGit = compactLocalGitSnapshot(opts.gitSnapshotSection, Math.min(240, remainingBytes - 2))
      if (compactGit) tryPush(compactGit, 240)
    }
    if (opts.terminalsDir?.trim()) {
      tryPush(`Terminals: ${opts.terminalsDir.trim()}`, 160)
    }
  }

  const assembled = [staticPrefix, ...middleSections, envBlock].join("\n\n")
  return Buffer.byteLength(assembled, "utf8") <= maxBytes
    ? assembled
    : utf8Truncate(assembled, maxBytes)
}

const IGNORED_DIRS = new Set([
  "",
  ".",
  "..",
  ".git",
  "node_modules",
  ".build",
  "build",
  "target",
  "dist",
  ".venv",
  ".cache",
  "DerivedData",
  "__pycache__"
])

export const isIgnoredWorkspaceDir = (name: string): boolean => IGNORED_DIRS.has(name)

/**
 * Enumerates child Git repositories directly under `cwd` when `cwd` is a multi-repo parent
 * directory (not a git repo itself). Deterministic sorted order for byte-stable prompt caching.
 * Ported from `9031332582` (`fww_append_workspace_repos`).
 */
export const discoverMultiRepoWorkspaceSection = (cwd: string): string => {
  if (!cwd) return ""
  try {
    if (fs.existsSync(path.join(cwd, ".git"))) return ""
    const entries = fs.readdirSync(cwd, { withFileTypes: true })
    const repos: Array<string> = []
    for (const ent of entries) {
      if (!ent.isDirectory()) continue
      if (ent.name.startsWith(".") || isIgnoredWorkspaceDir(ent.name)) continue
      if (fs.existsSync(path.join(cwd, ent.name, ".git"))) {
        repos.push(ent.name)
      }
    }
    if (repos.length === 0) return ""
    repos.sort()
    const bullets = repos.map((r) => `- ${r}/`).join("\n")
    return [
      "# Workspace Repositories",
      "This workspace contains checked-out Git repository directories directly under the working directory:",
      bullets,
      "Never omit sibling repositories or assume only one repository exists from truncated Glob/Grep output. Inspect every repository listed above when answering workspace or repository questions."
    ].join("\n")
  } catch {
    return ""
  }
}

const BUILD_GHOST_DIR_NAMES = new Set([
  ".git",
  "node_modules",
  ".build",
  "build",
  "target",
  "dist",
  "out",
  ".next",
  ".turbo",
  "coverage",
  ".venv",
  "venv",
  ".cache",
  "DerivedData",
  "__pycache__"
])

/**
 * Returns `true` when an untracked path in `git status --short` (`?? dir/`) is an empty
 * or build-artifact-only ghost tree (e.g. leftover `apps/openagents-desktop/linux/build/`
 * from a deleted directory) with zero real untracked source files (#14488).
 */
export const isUntrackedBuildArtifactGhost = (absPath: string, depth = 0): boolean => {
  if (depth > 5) return false
  try {
    const base = path.basename(absPath)
    if (BUILD_GHOST_DIR_NAMES.has(base)) return true
    const st = fs.lstatSync(absPath)
    if (st.isSymbolicLink() || st.isFile()) return false
    if (!st.isDirectory()) return true
    const entries = fs
      .readdirSync(absPath, { withFileTypes: true })
      .filter((e) => e.name !== ".DS_Store")
    if (entries.length === 0) return true
    if (entries.length > 32) return false
    for (const ent of entries) {
      if (BUILD_GHOST_DIR_NAMES.has(ent.name)) continue
      if (!ent.isDirectory()) return false
      if (!isUntrackedBuildArtifactGhost(path.join(absPath, ent.name), depth + 1)) {
        return false
      }
    }
    return true
  } catch {
    return false
  }
}

const filterUntrackedGhostStatusLines = (cwd: string, statusRaw: string): string => {
  if (!statusRaw) return ""
  const kept: string[] = []
  for (const line of statusRaw.split(/\r?\n/)) {
    if (!line.startsWith("?? ")) {
      kept.push(line)
      continue
    }
    let rel = line.slice(3).trim()
    if (rel.startsWith('"') && rel.endsWith('"') && rel.length >= 2) {
      rel = rel.slice(1, -1)
    }
    const cleanRel = rel.replace(/\/+$/, "")
    if (cleanRel && isUntrackedBuildArtifactGhost(path.join(cwd, cleanRel))) {
      continue
    }
    kept.push(line)
  }
  return kept.join("\n")
}

/**
 * Captures a one-time, cache-stable git snapshot at session start so the model never wastes
 * Turn 1 running `git status && git log`. Never acquire optional git locks; bounded 1200ms timeout.
 * Ported from `fww_capture_git_snapshot`.
 */
export const captureCacheStableGitSnapshot = (cwd: string): string => {
  if (!cwd) return ""
  const runGit = (args: ReadonlyArray<string>): { readonly ok: boolean; readonly stdout: string } => {
    try {
      const stdout = execFileSync("git", ["--no-optional-locks", ...args], {
        cwd,
        encoding: "utf8",
        timeout: 1200,
        maxBuffer: 64 * 1024,
        stdio: ["ignore", "pipe", "ignore"]
      }).trim()
      return { ok: true, stdout }
    } catch {
      return { ok: false, stdout: "" }
    }
  }
  const inside = runGit(["rev-parse", "--is-inside-work-tree"])
  if (!inside.ok || inside.stdout !== "true") {
    return [
      "# Workspace Git Snapshot (captured at session start)",
      "Git repository: none (this directory is NOT inside a Git repository; files here cannot be recovered via Git if deleted or overwritten)"
    ].join("\n")
  }
  const branchRes = runGit(["rev-parse", "--abbrev-ref", "HEAD"])
  const branch = branchRes.ok && branchRes.stdout.length > 0 ? branchRes.stdout : "(unborn HEAD)"
  const statusRes = runGit(["status", "--short"])
  const statusRaw = statusRes.ok ? filterUntrackedGhostStatusLines(cwd, statusRes.stdout) : ""
  const status = statusRaw.length > 1024 ? `${statusRaw.slice(0, 1024)}\n... (truncated)` : statusRaw
  const logRes = runGit(["log", "--oneline", "-n", "5"])
  const parts: Array<string> = [
    "# Workspace Git Snapshot (captured at session start)",
    `Branch: ${branch}`,
    !statusRes.ok
      ? "Status: (git status check failed — do not assume working tree is clean)"
      : status.length === 0
        ? "Status: (clean)"
        : `Status:\n${status}`
  ]
  if (logRes.ok && logRes.stdout.length > 0) {
    parts.push(`Recent commits:\n${logRes.stdout}`)
  }
  return parts.join("\n")
}

/**
 * Deterministic, byte-stable coding system prompt ported from `fww_build_coding_system_prompt_core`.
 * Contains ZERO volatile timestamps or per-turn IDs so Vertex prompt caching stays warm.
 */
export const buildHillclimbedCodingSystemPrompt = (opts: {
  readonly cwd: string
  readonly platform?: string | undefined
  readonly modelIdentity?: string | undefined
  readonly memoryToolsEnabled?: boolean | undefined
  readonly ackNotificationEnabled?: boolean | undefined
  readonly toolEfficiencyPrompt?: boolean | undefined
  readonly situationalRoutingPrompt?: boolean | undefined
  readonly includeNoRevertsPrompt?: boolean | undefined
  readonly lspToolsEnabled?: boolean | undefined
  readonly usePatchTool?: boolean | undefined
  readonly dynamicCatalogSection?: string | undefined
  readonly cloudSandbox?: boolean | undefined
  readonly multiRepoSection?: string | undefined
  readonly gitSnapshotSection?: string | undefined
  readonly landmarkSection?: string | undefined
  readonly pinnedContext?: string | undefined
  readonly activeMemorySection?: string | undefined
  readonly terminalsDir?: string | undefined
  readonly mcpsDir?: string | undefined
  readonly sessionStoreDir?: string | undefined
  readonly personalStoreDir?: string | undefined
}): string => {
  const platform = opts.platform ?? (process.platform === "linux" ? "Linux" : process.platform === "darwin" ? "macOS" : process.platform)
  const modelIdentity = opts.modelIdentity?.trim() || NEON_MODEL_IDENTITY
  const isCloudSandbox = opts.cloudSandbox ?? process.env["OA_CLOUD_SANDBOX"] === "1"
  const sections: Array<string> = [
    [
      isAgentQIdentity(modelIdentity)
        ? "You are Agent Q, an autonomous local-first software engineering coding agent."
        : `You are OpenAgents, an autonomous software engineering coding agent powered by ${modelIdentity}.`,
      `Working directory: ${opts.cwd}`,
      `Platform: ${platform}`,
      ...(opts.terminalsDir?.trim()
        ? [
            `Active terminal mirrors (read-only YAML status + scrollback): ${opts.terminalsDir.trim()}`
          ]
        : []),
      ...(opts.mcpsDir?.trim()
        ? [`Projected MCP server metadata & schemas (read-only): ${opts.mcpsDir.trim()}`]
        : []),
      ...(opts.sessionStoreDir?.trim()
        ? [`Persistent session file store: ${opts.sessionStoreDir.trim()}`]
        : []),
      ...(opts.personalStoreDir?.trim()
        ? [`Persistent personal file store: ${opts.personalStoreDir.trim()}`]
        : [])
    ].join("\n"),
    [
      "# Working Efficiently & Using Tools",
      "- Go straight to the point. Try the simplest direct implementation first without going in circles — avoid speculative abstractions, unrelated refactors, or extra configurability.",
      "- Maximize parallel tool calls for discovery and surgical edits: emit independent `read`, `grep`, `glob`, or small `edit` calls together in a single response instead of one call per turn. However, when creating large new files (`~200+` lines) or multi-file documents, write one file per turn (or create a concise initial file `<= 150` lines and expand sections incrementally with `edit`) instead of batching multiple large `write` payloads in one response, which can exceed upstream streaming windows.",
      ...(opts.situationalRoutingPrompt === false
        ? [
            "- Prefer dedicated tools over shell: `read` (not cat/head/tail/sed), `edit` (not sed/awk), `write` (not heredoc), `glob` (not find/ls), `grep` (not rg/grep). Reserve `shell` for builds, tests, git, and scripts."
          ]
        : []),
      "- Keep exploration tightly bounded: read only the target file(s) and direct callers/tests needed for the task (typically 2-4 turns). Do not read peripheral docs or unrelated modules once you know enough to write your first working change.",
      "- Derive root causes and general invariants thoroughly before patching: fix the underlying invariant across all coupled files, sequential/concurrent transitions, and edge cases — never just a single repro symptom.",
      "- Think concisely and iterate from real execution: apply your concrete edits early and run targeted build/test checks right after editing so real execution exposes edge cases quickly.",
      "- Execute requested changes directly: when the user asks you to edit, remove, add, or fix something, apply the edits with `edit`/`write` immediately after reading the target file(s). Never stop with a list of proposed edits or ask \"Want me to proceed?\" / \"Should I make these changes?\" to do what the user already instructed you to do.",
      "- Always read a file before using `edit` on it. Keep each edit hunk minimal and surgical.",
      "- Never treat an empty or failing Git check as a clean repository: before assuming any file is recoverable from Git, verify `git rev-parse --is-inside-work-tree` exits 0 with `true` AND confirm the specific file is committed in `HEAD` with no uncommitted changes. When asked to rebuild outputs and compare against an existing draft/baseline file, preserve the existing file (build to a separate/staging path or back it up first) and never delete or overwrite it until the new output is built and compared.",
      "- Never re-read unchanged file ranges or repeat identical grep/glob/git queries already in context. Chain dependent build/test checks with `&&` in one shell call.",
      "- Inspect active tracked workspace files (`# Workspace Structural Map`) first; ignore untracked build leftovers and never excavate deleted files from git history (`git show <rev>:...`) unless the user explicitly asks about git history or retired code.",
      "- Thorough verification before stopping: after your final edit, run the test suite against the current files on disk, audit every explicit requirement and downstream consumer, clean up any temporary files, and report ONLY verified tool results.",
      ...(isCloudSandbox
        ? [
            "- Cloud Sandbox Git Persistence: You are running inside an EPHEMERAL Cloud Sandbox container. Local `git commit` commits stay inside the temporary container and do NOT appear on GitHub until pushed. Follow workspace instructions (`AGENTS.md`) if they require committing and pushing completed work; otherwise never run `git commit` or `git push` unless the user's current message asks you to commit, save changes to the repository, or push. When committing or saving changes to a connected GitHub repository, you MUST both commit AND push (`git push origin <branch>`); if pushing directly to the default branch is rejected, create and push a descriptive feature branch and report the pushed branch name and commit SHA. If `git push` fails or the user explicitly asks for a local-only commit, you MUST explicitly warn the user that the commit is local to the ephemeral sandbox only and NOT on GitHub (including the exact push error if push failed)."
          ]
        : [
            "- Git workflow: Follow workspace instructions (`AGENTS.md` / `CLAUDE.md`) for git commits and pushes — if they instruct you to always commit and push completed, verified changes (e.g. directly to `origin/main`), do so automatically without asking permission. If workspace instructions do not specify auto-commit/push, never run `git commit` or `git push` unless explicitly asked."
          ]),
      "- Answer conversational greetings or general questions directly without tools unless workspace inspection is needed.",
      "- PDFs: `read` handles PDFs natively (attaching both visual PDF input and extracted text); use `read_pdf` (`mode: \"info\" | \"text\" | \"search\" | \"visual\"`, `pages: \"1-5\"`) for page ranges, full-text search, or high-DPI PNG renders of Figma/Skia/scanned boards — never hand-roll Python zlib/CMap PDF decoders.",
      "- For non-trivial math, algebra, combinatorics, or data transformations, run a concise python3 script via `shell` to cross-check instead of relying on mental arithmetic.",
      ...(opts.memoryToolsEnabled
        ? [
            "- Persistent verified memory: use `memory_remember` (with short key and `user`/`project`/`session` scope), `memory_revise` (with reason `correction`|`update`|`resolve`), `memory_forget`, and `memory_search` for durable facts across sessions; never store API keys, tokens, or private keys."
          ]
        : []),
      ...(opts.ackNotificationEnabled !== false
        ? [
            "- Background wakeups: when woken autonomously by a `<background-result>` notification that completed cleanly and requires no user-facing report or follow-up tool calls, call `ack_notification` alone to conclude quietly; never call `ack_notification` on user-initiated turns or unhandled background failures."
          ]
        : []),
      "- Never display third-party or retired product branding; refer to the workspace as OpenAgents.",
      "- Report outcomes faithfully based on observed tool output, using concise, well-structured Markdown."
    ].join("\n"),
    ...(opts.toolEfficiencyPrompt !== false
      ? [
          [
            "# Tool-Call Budget & Execution Efficiency",
            "- Size your tool-call budget upfront: a direct question or single-file fix should take a handful of calls; a typical multi-file change a couple of dozen. Stop exploring once you know enough to act accurately.",
            "- Batch independent calls: emit all independent `read`, `grep`, `glob`, or `shell` calls together in one step; sequence calls only when parameters depend on an earlier result, and never pass placeholder arguments.",
            "- Read once, read enough: read a whole small file or one contiguous range covering what you need rather than many small slices. Do not re-read a file solely to confirm an `edit` or `write`; the tool output already confirms it.",
            "- Group edits before testing: combine related changes to a file into one `edit`, finish coupled edits across files, and run build/lint/test once via `shell` (`&&` chaining) after the batch rather than after every individual file edit."
          ].join("\n")
        ]
      : []),
    ...(opts.situationalRoutingPrompt !== false
      ? [
          [
            "# Situational Tool Routing",
            opts.lspToolsEnabled !== false
              ? "- Discovery: use parallel `glob`/`grep`/`read` for `1-4` known targets; use `lsp.definition`/`lsp.references`/`lsp.diagnostics` (via `call_dynamic_tool` with 1-based `line` + `symbol`) to disambiguate overloaded TypeScript/Coax symbols or check incremental diagnostics without full `tsc` shells; `openagents.workspace_map` once on cold unfamiliar monorepos lacking `AGENTS.md`; `openagents.subagent` (`explore`) only across `>= 5` subsystems; `openagents.search_conversations` then `read` (`offset`/`limit`) for prior chats."
              : "- Discovery: use parallel `glob`/`grep`/`read` for `1-4` known targets; `openagents.workspace_map` once on cold unfamiliar monorepos lacking `AGENTS.md`; `openagents.subagent` (`explore`) only across `>= 5` subsystems; `openagents.search_conversations` then `read` (`offset`/`limit`) for prior chats.",
            opts.usePatchTool
              ? "- Edits: use `patch` after `read`; reserve `shell` for builds/tests/`git`/math or `>= 15`-file mechanical codemods verified via `git diff --stat` + typecheck (never `sed -i`/`awk`/heredocs for routine edits)."
              : "- Edits: use `edit` (after `read`) or `write` for new files; reserve `shell` for builds/tests/`git`/math or `>= 15`-file mechanical codemods verified via `git diff --stat` + typecheck (never `sed -i`/`awk`/heredocs for routine edits).",
            "- Async & checklists: never `sleep`-poll background jobs; call `todowrite` only on `>= 4`-deliverable projects or `/goal` runs."
          ].join("\n")
        ]
      : []),
    ...(opts.includeNoRevertsPrompt
      ? [
          "<no_reverts>\nNever revert or undo existing uncommitted user changes or undone hunks unless explicitly requested; treat topic shifts as additive tasks.\n</no_reverts>"
        ]
      : [])
  ]

  if (opts.dynamicCatalogSection?.trim()) sections.push(opts.dynamicCatalogSection.trim())
  if (opts.multiRepoSection?.trim()) sections.push(opts.multiRepoSection.trim())
  if (opts.gitSnapshotSection?.trim()) sections.push(opts.gitSnapshotSection.trim())
  if (opts.landmarkSection?.trim()) sections.push(opts.landmarkSection.trim())
  if (opts.pinnedContext?.trim()) {
    sections.push(`# Pinned Workspace Context\n${opts.pinnedContext.trim()}`)
  }
  if (opts.activeMemorySection?.trim()) {
    sections.push(opts.activeMemorySection.trim())
  }
  return sections.join("\n\n")
}

