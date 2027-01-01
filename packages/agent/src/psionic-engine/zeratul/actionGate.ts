/**
 * Zeratul Conformal 3-Zone System-One Action Gate (`actionGate.ts`, `#15165`).
 *
 * Replaces static tool-menu dumping with classifier-first closed-enum action selection
 * over `{ANSWER, t_1..t_K}` using the `oa.zealot.action.v1` (`cand_binary`) ZCT1 cartridge:
 *   - Zone 1 (`p(ANSWER) >= tauHigh`): `tools = []`, `toolChoice = "none"` (zero schema tax).
 *   - Zone 2 (`p(t*) >= tauHigh && p(t*) - p(t2) >= marginDelta`): `tools = [t*]`,
 *     `toolChoice = { type: "function", function: { name: t* } }` (`Q4_TC_NAMED_MODE` +
 *     0-step `<tool_call>` jump-forward + optional WorkingMemory path-enum grounding).
 *   - Zone 3 (Conformal abstention): prune `tools` to top-`k` (`2..4`) S1-ranked legal tools
 *     with `strict: true` and `toolChoice = "auto"`.
 *   - Graceful fallback: when `oa.zealot.action.v1` is not mounted or offline, delegates
 *     cleanly to `selectToolsForZeratulPhase` with `toolChoice = "auto"`.
 */
import fs from "node:fs"
import path from "node:path"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import { DecisionSettingsArtifactV1 } from "@openagentsinc/shared/reanchor.ts"
import { isStrictLoopbackUrl } from "../../protocol/loopback.ts"
import type { DecisionEndpoint } from "../../providers/systemOneDecision.ts"
import type { ToolWireDefinition as WireToolDefinition } from "../../tools/workspaceTools.ts"
import { isStrictEligibleLocalToolDefinition } from "../providers/localPsionicWireHelpers.ts"
import type { WireToolChoice } from "../providers/systemPromptAndWireConfig.ts"
import {
  compactWireToolForZeratul,
  compactZeratulToolDescription,
  selectToolsForZeratulPhase
} from "./contextCompiler.ts"
import { resolveMountedCartridgeId, type ZeratulRouteTier } from "./systemOneClient.ts"
import {
  collapseWhitespace,
  extractFilePathsFromText,
  stripLeadingDotSlash,
  stripTrailingSlashes
} from "./textAndShellSyntax.ts"
import { isScratchTempPath, type ZeratulWorkingMemory } from "./workingMemory.ts"

export const ZEALOT_ACTION_CARTRIDGE_ID = "oa.zealot.action.v1" as const
export const ZEALOT_ACTION_ANSWER_SLOT = "ANSWER" as const
export const ZEALOT_ACTION_ANSWER_DESCRIPTION =
  "ANSWER — Synthesize final grounded answer directly from existing evidence (no more tool calls)" as const

export const DEFAULT_ACTION_GATE_TAU_HIGH = 0.85 as const
export const DEFAULT_ACTION_GATE_MARGIN_DELTA = 0.25 as const
export const DEFAULT_ACTION_GATE_ZONE3_MIN_TOOLS = 2 as const
export const DEFAULT_ACTION_GATE_ZONE3_MAX_TOOLS = 4 as const
export const DEFAULT_PATH_ENUM_MAX_CANDIDATES = 24 as const
export const MAX_ACTION_GATE_STATE_QUERY_CHARS = 768 as const
export const MAX_ACTION_GATE_CANDIDATES = 64 as const

export const ZeratulActionZoneSchema = Schema.Literals([
  "zone1_answer",
  "zone2_locked_tool",
  "zone3_pruned_menu",
  "fallback_phase"
])
export type ZeratulActionZone = typeof ZeratulActionZoneSchema.Type

export interface ZeratulActionCandidateScore {
  readonly action: string
  readonly score: number
  readonly logit?: number | undefined
}

export interface ConformalActionGateThresholds {
  readonly tauAnswer?: number | undefined
  readonly tauHigh?: number | undefined
  readonly marginDelta?: number | undefined
  readonly qAlpha?: number | undefined
  readonly zone3MinTools?: number | undefined
  readonly zone3MaxTools?: number | undefined
  readonly artifactDigest?: string | undefined
  readonly source?: "artifact" | "builtin" | undefined
}

/**
 * `$0` `ReAnchor` 5-fold group-CV conformal thresholds calibrated on Ironwood Chip #1 Wave 97
 * (`oa.zealot.action.v1`, SHA-256 `f7dda6d6d58ccb53...`, `evals/zealot-gate/receipts/action-v1-reanchor-settings.json`).
 * Held-out test (`n = 1,174` / `134` unseen tasks): Zone-1 false-ANSWER `0.00%` (`0/382`),
 * Zone-2 wrong-tool lock `0.43%` overall / `1.50%` conditional (`5/333`), combined auto-coverage `60.9%`.
 */
export const ZEALOT_ACTION_V1_REANCHOR_THRESHOLDS = {
  tauAnswer: 0.748888,
  tauHigh: 0.5,
  marginDelta: 0.5,
  qAlpha: 0.869897,
  zone3MinTools: DEFAULT_ACTION_GATE_ZONE3_MIN_TOOLS,
  zone3MaxTools: DEFAULT_ACTION_GATE_ZONE3_MAX_TOOLS,
  artifactDigest: "222a8e8a813e2d181c663e03045f1ddc1bc80dfb49e6f953fd3cb3ea60e3981c",
  source: "builtin" as const
} as const satisfies ConformalActionGateThresholds

export function extractActionThresholdsFromArtifact(
  artifact: DecisionSettingsArtifactV1
): ConformalActionGateThresholds {
  const readUnit = (value: number | undefined, fallback: number): number =>
    value !== undefined && Number.isFinite(value) && value >= 0 && value <= 1 ? value : fallback
  return {
    tauAnswer: readUnit(
      artifact.settings["action.zone1_answer"]?.threshold,
      ZEALOT_ACTION_V1_REANCHOR_THRESHOLDS.tauAnswer
    ),
    tauHigh: readUnit(
      artifact.settings["action.zone2_tool"]?.threshold,
      ZEALOT_ACTION_V1_REANCHOR_THRESHOLDS.tauHigh
    ),
    marginDelta: readUnit(
      artifact.settings["action.zone2_margin"]?.threshold,
      ZEALOT_ACTION_V1_REANCHOR_THRESHOLDS.marginDelta
    ),
    qAlpha: readUnit(
      artifact.settings["action.conformal_q_alpha"]?.threshold,
      ZEALOT_ACTION_V1_REANCHOR_THRESHOLDS.qAlpha
    ),
    zone3MinTools: DEFAULT_ACTION_GATE_ZONE3_MIN_TOOLS,
    zone3MaxTools: DEFAULT_ACTION_GATE_ZONE3_MAX_TOOLS,
    artifactDigest: artifact.artifactDigest,
    source: "artifact"
  }
}

export function loadZealotActionThresholds(
  opts: { readonly artifactPath?: string | undefined } = {}
): ConformalActionGateThresholds {
  const candidates = [
    ...(opts.artifactPath ? [opts.artifactPath] : []),
    path.resolve(process.cwd(), "evals/zealot-gate/receipts/action-v1-reanchor-settings.json"),
    ...(typeof import.meta.dirname === "string"
      ? [
          path.resolve(
            import.meta.dirname,
            "../../../../../evals/zealot-gate/receipts/action-v1-reanchor-settings.json"
          )
        ]
      : [])
  ]
  for (const candidate of candidates) {
    try {
      if (!fs.existsSync(candidate)) continue
      const parsed: unknown = JSON.parse(fs.readFileSync(candidate, "utf8"))
      const decoded = Schema.decodeUnknownOption(DecisionSettingsArtifactV1)(parsed)
      if (Option.isSome(decoded)) {
        return extractActionThresholdsFromArtifact(decoded.value)
      }
    } catch {
      // fall through to builtin calibrated thresholds
    }
  }
  return ZEALOT_ACTION_V1_REANCHOR_THRESHOLDS
}

export interface ConformalActionGateDecision {
  readonly zone: ZeratulActionZone
  readonly tools: ReadonlyArray<WireToolDefinition>
  readonly toolChoice: WireToolChoice
  readonly lockedToolName?: string | undefined
  readonly answerScore?: number | undefined
  readonly topToolScore?: number | undefined
  readonly margin?: number | undefined
  readonly latencyMs: number
  readonly source: "cartridge" | "fallback"
  readonly pathEnumGrounded: boolean
  readonly groundedPaths?: ReadonlyArray<string> | undefined
  readonly scores?: ReadonlyArray<ZeratulActionCandidateScore> | undefined
}

const PATH_GROUNDABLE_TOOLS = new Set(["read", "read_file", "edit", "edit_file"])
const PATH_PROPERTY_KEYS = ["filePath", "file_path", "path"] as const
const OBSERVED_PATH_TOOLS = new Set(["glob", "grep", "rg", "list", "ls", "read", "read_file", "edit", "edit_file", "write", "write_file"])
/**
 * Core workspace tool vocabulary that `oa.zealot.action.v1` was trained on.
 * Unseen companion/MCP plugin tools (`forensics_*`, `issue_*`, `fleet_*`, etc.) can receive
 * uncalibrated OOD logits; prioritizing in-distribution core workspace tools prevents OOD plugin
 * tools from crowding out `read`/`edit`/`grep`/`bash` in Zone-3 conformal abstention menus.
 */
const ACTION_GATE_PRIMARY_WORKSPACE_TOOLS = new Set([
  "read", "read_file", "edit", "edit_file", "grep", "rg", "bash", "shell", "glob", "write", "write_file"
])
const ACTION_GATE_IN_DISTRIBUTION_CORE_TOOLS = new Set([
  ...ACTION_GATE_PRIMARY_WORKSPACE_TOOLS,
  "exec_vm", "list", "ls", "list_dir", "delete", "repo_map", "repo_log", "repo_diff", "js_eval"
])
/**
 * Meta-wrapper / interactive tools that must NEVER be forced via Zone-2 `tool_choice` lock.
 * Locking `call_dynamic_tool` alone prunes `get_dynamic_tools` off the wire, forcing the model
 * to guess deferred tool JSON schemas (e.g. hallucinating flat `ask_user_question` args on `"r u there"`).
 */
const ACTION_GATE_NON_LOCKABLE_TOOLS = new Set([
  "call_dynamic_tool",
  "get_dynamic_tools",
  "manage_plugins"
])

const EXPLICIT_TOOL_EXECUTION_RE =
  /(?:`(?:git|pnpm|npm|yarn|bun|cargo|go|python3?|pytest|vitest|node|ls|cat|rg|grep|find|curl|make|sh|bash|zsh|swift|xcodebuild|docker|kubectl|sqlite3)\b[^`]*`|\b(?:via|using|with|in)\s+(?:bash|shell|terminal)\b|\b(?:run|execute)\s+(?:`[^`]+`|(?:the\s+)?(?:bash|shell|git|test|build|check|command)\b)|\bgit\s+(?:rev-parse|status|diff|log|branch|show|checkout|commit|push|pull|fetch)\b)/i

export function objectiveExplicitlyRequestsToolExecution(objective: string): boolean {
  const clean = objective.trim()
  if (clean.length === 0) return false
  return EXPLICIT_TOOL_EXECUTION_RE.test(clean)
}

const ActionCartridgeListJson = Schema.fromJsonString(
  Schema.Struct({
    cartridges: Schema.optionalKey(
      Schema.Array(
        Schema.Union([
          Schema.String,
          Schema.Struct({
            id: Schema.String
          })
        ])
      )
    )
  })
)

const ActionCartridgeResponseJson = Schema.fromJsonString(
  Schema.Struct({
    ok: Schema.optionalKey(Schema.Boolean),
    cartridge: Schema.optionalKey(Schema.String),
    latency_ms: Schema.optionalKey(Schema.Number),
    scores: Schema.optionalKey(
      Schema.Array(
        Schema.Struct({
          index: Schema.optionalKey(Schema.Int),
          score: Schema.Number,
          logit: Schema.optionalKey(Schema.Number)
        })
      )
    ),
    ranked_indices: Schema.optionalKey(Schema.Array(Schema.Int))
  })
)

const ACTION_CARTRIDGE_CACHE_TTL_MS = 60_000
const ACTION_CARTRIDGE_NEG_TTL_MS = 30_000

const actionCartridgeMountCache = new Map<
  string,
  {
    readonly checkedAtMs: number
    readonly mountedCartridgeId: string | undefined
    readonly definitelyAbsent: boolean
  }
>()

export function clearActionGateCartridgeCacheForTests(): void {
  actionCartridgeMountCache.clear()
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0
  if (value <= 0) return 0
  if (value >= 1) return 1
  return value
}

function normalizeEndpointRoot(baseUrl: string): string {
  let clean = stripTrailingSlashes(baseUrl.trim())
  if (clean.endsWith("/v1")) clean = clean.slice(0, -3)
  return clean
}

function isPlainRecord(val: unknown): val is Record<string, unknown> {
  return typeof val === "object" && val !== null && !Array.isArray(val)
}

function hasControlChars(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i)
    if (code < 0x20 || code === 0x7f) return true
  }
  return false
}

export function formatActionGateCandidates(
  availableTools: ReadonlyArray<WireToolDefinition>
): {
  readonly actions: ReadonlyArray<string>
  readonly candidates: ReadonlyArray<string>
} {
  const cappedTools = availableTools.slice(0, MAX_ACTION_GATE_CANDIDATES - 1)
  const actions: Array<string> = [ZEALOT_ACTION_ANSWER_SLOT]
  const candidates: Array<string> = [ZEALOT_ACTION_ANSWER_DESCRIPTION]
  for (const tool of cappedTools) {
    const desc = compactZeratulToolDescription(tool.description)
    const compactEntry = `${tool.name}: ${desc}`.slice(0, 220)
    actions.push(tool.name)
    candidates.push(compactEntry)
  }
  return { actions, candidates }
}

export function formatActionGateStateQuery(input: {
  readonly objective: string
  readonly roundIndex: number
  readonly route: ZeratulRouteTier
  readonly editEpoch: number
  readonly consecutiveReadOnlyRounds: number
  readonly hasFailedVerification: boolean
  readonly workingMemorySummary: string
  readonly hasPendingVerifyDirective?: boolean | undefined
}): string {
  const goalClean = collapseWhitespace(input.objective).slice(0, 260)
  const wmClean = collapseWhitespace(input.workingMemorySummary).slice(0, 320)
  const stateLine = [
    `round=${Math.max(0, Math.floor(input.roundIndex))}`,
    `route=${input.route}`,
    `editEpoch=${Math.max(0, Math.floor(input.editEpoch))}`,
    `consecReadOnly=${Math.max(0, Math.floor(input.consecutiveReadOnlyRounds))}`,
    `failedVerify=${input.hasFailedVerification ? 1 : 0}`,
    ...(input.hasPendingVerifyDirective ? ["pendingVerify=1"] : [])
  ].join(" ")
  return `[GoalSpec] ${goalClean}\n[RoundState] ${stateLine}\n[WorkingMemory] ${wmClean || "none"}`.slice(
    0,
    MAX_ACTION_GATE_STATE_QUERY_CHARS
  )
}

export function collectVerifiedWorkspacePathsFromMemory(
  memory: ZeratulWorkingMemory,
  maxCandidates: number = DEFAULT_PATH_ENUM_MAX_CANDIDATES
): ReadonlyArray<string> {
  const cap = Math.max(1, Math.min(64, Math.floor(maxCandidates)))
  const out: Array<string> = []
  const seen = new Set<string>()

  const tryAdd = (raw: string | undefined): void => {
    if (!raw || out.length >= cap) return
    const cleaned = stripLeadingDotSlash(raw.trim())
    if (
      cleaned.length === 0 ||
      cleaned.length > 260 ||
      cleaned === "." ||
      cleaned === ".." ||
      hasControlChars(cleaned) ||
      isScratchTempPath(cleaned)
    ) {
      return
    }
    if (!seen.has(cleaned)) {
      seen.add(cleaned)
      out.push(cleaned)
    }
  }

  const goalSpec = memory.getGoalSpec()
  for (const target of goalSpec.targetFiles) {
    tryAdd(target)
  }
  for (const extracted of extractFilePathsFromText(goalSpec.objective, { excludeTmp: true })) {
    tryAdd(extracted)
  }
  for (const ev of memory.getEvidenceScores()) {
    tryAdd(ev.path)
  }
  for (const cached of memory.listCachedFiles()) {
    tryAdd(cached.path)
  }
  for (const edit of memory.getEditHistory()) {
    tryAdd(edit.path)
  }
  for (const rec of memory.getRecentToolOutputs()) {
    if (!OBSERVED_PATH_TOOLS.has(rec.toolName.trim().toLowerCase())) continue
    for (const extracted of extractFilePathsFromText(rec.prunedOutput)) {
      tryAdd(extracted)
    }
  }

  return out
}

function withStrictEligibility(tool: WireToolDefinition): WireToolDefinition {
  const compact = compactWireToolForZeratul(tool)
  if (compact.strict === false) return compact
  if (isStrictEligibleLocalToolDefinition(compact)) {
    return compact.strict === true ? compact : { ...compact, strict: true }
  }
  return compact
}

export function groundToolSchemaWithVerifiedPaths(
  tool: WireToolDefinition,
  candidatePaths: ReadonlyArray<string> | undefined,
  maxCandidates: number = DEFAULT_PATH_ENUM_MAX_CANDIDATES
): {
  readonly tool: WireToolDefinition
  readonly grounded: boolean
  readonly groundedPaths?: ReadonlyArray<string> | undefined
} {
  const compact = withStrictEligibility(tool)
  const lowerName = compact.name.trim().toLowerCase()
  if (!PATH_GROUNDABLE_TOOLS.has(lowerName) || !candidatePaths || candidatePaths.length === 0) {
    return { tool: compact, grounded: false }
  }

  const cap = Math.max(1, Math.min(64, Math.floor(maxCandidates)))
  const cleanPaths: Array<string> = []
  const seen = new Set<string>()
  for (const raw of candidatePaths) {
    if (cleanPaths.length >= cap) break
    const p = stripLeadingDotSlash(raw.trim())
    if (p.length === 0 || p.length > 260 || hasControlChars(p) || seen.has(p)) continue
    seen.add(p)
    cleanPaths.push(p)
  }
  if (cleanPaths.length === 0) {
    return { tool: compact, grounded: false }
  }

  const params = compact.parameters
  if (!isPlainRecord(params) || params["type"] !== "object" || !isPlainRecord(params["properties"])) {
    return { tool: compact, grounded: false }
  }
  const props = params["properties"]
  let matchedKey: string | undefined
  for (const candidateKey of PATH_PROPERTY_KEYS) {
    const propSchema = props[candidateKey]
    if (
      isPlainRecord(propSchema) &&
      propSchema["type"] === "string" &&
      propSchema["enum"] === undefined
    ) {
      matchedKey = candidateKey
      break
    }
  }
  if (!matchedKey) {
    return { tool: compact, grounded: false }
  }

  const existingProp = props[matchedKey]
  if (!existingProp) {
    return { tool: compact, grounded: false }
  }
  const groundedTool: WireToolDefinition = {
    ...compact,
    parameters: {
      ...params,
      properties: {
        ...props,
        [matchedKey]: {
          ...existingProp,
          enum: cleanPaths
        }
      }
    }
  }
  const finalTool = withStrictEligibility(groundedTool)
  return {
    tool: finalTool,
    grounded: true,
    groundedPaths: cleanPaths
  }
}

export interface EvaluateConformalActionGateInput {
  readonly availableTools: ReadonlyArray<WireToolDefinition>
  readonly route: ZeratulRouteTier
  readonly scores?: ReadonlyArray<ZeratulActionCandidateScore> | undefined
  readonly thresholds?: ConformalActionGateThresholds | undefined
  readonly latencyMs?: number | undefined
  readonly source?: "cartridge" | "fallback" | undefined
  readonly allowZone1Answer?: boolean | undefined
  readonly allowPathEnumGrounding?: boolean | undefined
  readonly candidateFilePaths?: ReadonlyArray<string> | undefined
  readonly fallbackMaxTools?: number | undefined
  readonly requiredToolNames?: ReadonlyArray<string> | undefined
}

/**
 * Pure Conformal 3-Zone Action Gate decision law (`#15165`).
 *
 * Given calibrated scores over `{ANSWER, t_1..t_K}` from `oa.zealot.action.v1`:
 *   - Zone 1 (`p(ANSWER) >= tauHigh`, when allowed): `{ zone: "zone1_answer", tools: [], toolChoice: "none" }`
 *   - Zone 2 (`p(t*) >= tauHigh` && `p(t*) - p(t2) >= marginDelta`):
 *     `{ zone: "zone2_locked_tool", lockedToolName: t*, tools: [t*], toolChoice: { type: "function", function: { name: t* } } }`
 *   - Zone 3 (Conformal abstention): prune `tools` to top-`k` (`2..4`) S1-ranked legal tools
 *     with `strict: true` and `toolChoice: "auto"`.
 *   - Absent/unmounted cartridge (`!scores || scores.length === 0`): graceful fallback to
 *     `selectToolsForZeratulPhase` with `zone: "fallback_phase"` and `toolChoice: "auto"`.
 */
export function evaluateConformalActionGate(
  input: EvaluateConformalActionGateInput
): ConformalActionGateDecision {
  const latencyMs = Number(Math.max(0, input.latencyMs ?? 0).toFixed(3))
  if (input.availableTools.length === 0) {
    return {
      zone: "zone1_answer",
      tools: [],
      toolChoice: "none",
      latencyMs,
      source: input.source ?? "fallback",
      pathEnumGrounded: false
    }
  }

  if (!input.scores || input.scores.length === 0) {
    const phaseTools = selectToolsForZeratulPhase(input.availableTools, {
      route: input.route,
      ...(input.fallbackMaxTools !== undefined ? { maxTools: input.fallbackMaxTools } : {})
    })
    return {
      zone: "fallback_phase",
      tools: phaseTools,
      toolChoice: "auto",
      latencyMs,
      source: "fallback",
      pathEnumGrounded: false
    }
  }

  const tauHigh = clamp01(input.thresholds?.tauHigh ?? DEFAULT_ACTION_GATE_TAU_HIGH)
  const marginDelta = clamp01(input.thresholds?.marginDelta ?? DEFAULT_ACTION_GATE_MARGIN_DELTA)
  const zone3Min = Math.max(
    1,
    Math.floor(input.thresholds?.zone3MinTools ?? DEFAULT_ACTION_GATE_ZONE3_MIN_TOOLS)
  )
  const zone3Max = Math.max(
    zone3Min,
    Math.floor(input.thresholds?.zone3MaxTools ?? DEFAULT_ACTION_GATE_ZONE3_MAX_TOOLS)
  )

  const toolByName = new Map<string, { readonly tool: WireToolDefinition; readonly order: number }>()
  input.availableTools.forEach((tool, idx) => {
    if (!toolByName.has(tool.name)) {
      toolByName.set(tool.name, { tool, order: idx })
    }
  })

  let pAnswer = 0
  let sawAnswerSlot = false
  const bestToolScoreByName = new Map<string, ZeratulActionCandidateScore>()

  for (const entry of input.scores) {
    const cleanScore = clamp01(entry.score)
    if (entry.action === ZEALOT_ACTION_ANSWER_SLOT) {
      sawAnswerSlot = true
      pAnswer = Math.max(pAnswer, cleanScore)
      continue
    }
    if (!toolByName.has(entry.action)) continue
    const prev = bestToolScoreByName.get(entry.action)
    if (!prev || cleanScore > prev.score) {
      bestToolScoreByName.set(entry.action, {
        action: entry.action,
        score: cleanScore,
        ...(entry.logit !== undefined ? { logit: entry.logit } : {})
      })
    }
  }

  const rankedToolScores = [...bestToolScoreByName.values()].sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score
    const orderA = toolByName.get(a.action)?.order ?? Number.MAX_SAFE_INTEGER
    const orderB = toolByName.get(b.action)?.order ?? Number.MAX_SAFE_INTEGER
    return orderA - orderB
  })

  if (!sawAnswerSlot && rankedToolScores.length === 0) {
    const phaseTools = selectToolsForZeratulPhase(input.availableTools, {
      route: input.route,
      ...(input.fallbackMaxTools !== undefined ? { maxTools: input.fallbackMaxTools } : {})
    })
    return {
      zone: "fallback_phase",
      tools: phaseTools,
      toolChoice: "auto",
      latencyMs,
      source: "fallback",
      pathEnumGrounded: false
    }
  }

  const top1 = rankedToolScores[0]
  const top2 = rankedToolScores[1]
  const margin = top1 ? Number((top1.score - (top2?.score ?? 0)).toFixed(6)) : undefined
  const decisionSource = input.source ?? "cartridge"

  // Zone 1: high-confidence direct grounded synthesis (0 tool schema token tax)
  const effectiveTauAnswer =
    input.thresholds?.tauAnswer !== undefined
      ? clamp01(input.thresholds.tauAnswer)
      : tauHigh
  if (input.allowZone1Answer !== false && pAnswer >= effectiveTauAnswer) {
    return {
      zone: "zone1_answer",
      tools: [],
      toolChoice: "none",
      answerScore: pAnswer,
      ...(top1 !== undefined ? { topToolScore: top1.score } : {}),
      ...(margin !== undefined ? { margin } : {}),
      latencyMs,
      source: decisionSource,
      pathEnumGrounded: false,
      scores: input.scores
    }
  }

  const requiredLower = new Set(
    (input.requiredToolNames ?? []).map((n) => n.trim().toLowerCase()).filter(Boolean)
  )
  const requiredToolsPresent =
    requiredLower.size > 0 &&
    input.availableTools.some((t) => requiredLower.has(t.name.trim().toLowerCase()))

  // Zone 2: high-confidence single tool lock with conformal margin over runner-up.
  // Never force meta-wrapper / interactive tools (`call_dynamic_tool`, `get_dynamic_tools`, `manage_plugins`)
  // via named `tool_choice`; let them fall through to Zone-3 `toolChoice: "auto"`.
  // When an explicit required tool (e.g. `bash` for a shell command prompt) is present,
  // do not lock a different unrelated tool ahead of it — fall through to Zone-3 so both are available.
  if (
    top1 !== undefined &&
    top1.score >= tauHigh &&
    (margin ?? 0) >= marginDelta &&
    !ACTION_GATE_NON_LOCKABLE_TOOLS.has(top1.action.trim().toLowerCase()) &&
    (!requiredToolsPresent || requiredLower.has(top1.action.trim().toLowerCase()))
  ) {
    const rawTool = toolByName.get(top1.action)!.tool
    const grounded =
      input.allowPathEnumGrounding === true
        ? groundToolSchemaWithVerifiedPaths(rawTool, input.candidateFilePaths)
        : { tool: withStrictEligibility(rawTool), grounded: false, groundedPaths: undefined }
    return {
      zone: "zone2_locked_tool",
      lockedToolName: grounded.tool.name,
      tools: [grounded.tool],
      toolChoice: { type: "function", function: { name: grounded.tool.name } },
      answerScore: pAnswer,
      topToolScore: top1.score,
      margin,
      latencyMs,
      source: decisionSource,
      pathEnumGrounded: grounded.grounded,
      ...(grounded.groundedPaths !== undefined ? { groundedPaths: grounded.groundedPaths } : {}),
      scores: input.scores
    }
  }

  // Zone 3: Conformal abstention — prune to top-k (2..4) S1-ranked legal tools with strict: true.
  // Prioritize phase-legal core tools (`selectToolsForZeratulPhase`) so auxiliary tools cannot crowd
  // out `read`/`edit`/`bash`/`grep`, and when `topScore < tauHigh` (low-confidence abstention),
  // fill up to `effectiveMax` so core edit/read/verify tools stay reachable.
  const effectiveMin = Math.min(zone3Min, input.availableTools.length)
  const effectiveMax = Math.min(zone3Max, input.availableTools.length)
  const phaseCoreTools = selectToolsForZeratulPhase(input.availableTools, {
    route: input.route,
    ...(input.fallbackMaxTools !== undefined ? { maxTools: input.fallbackMaxTools } : {})
  })
  const phaseCoreNames = new Set(phaseCoreTools.map((t) => t.name))
  const pickedNames = new Set<string>()
  const pickedTools: Array<WireToolDefinition> = []

  // Seed any caller-required tools (e.g., `bash` when the user explicitly requests running a shell command)
  // before conformal pruning so Zone-3 never strips the requested tool off the wire.
  if (requiredToolsPresent) {
    for (const tool of input.availableTools) {
      if (pickedTools.length >= effectiveMax) break
      if (requiredLower.has(tool.name.trim().toLowerCase()) && !pickedNames.has(tool.name)) {
        pickedNames.add(tool.name)
        pickedTools.push(withStrictEligibility(tool))
      }
    }
  }

  const topScore = top1?.score ?? 0
  const lowConfidenceAbstention = topScore < tauHigh
  const bandFloor = Math.max(0.15, topScore - marginDelta)
  const isPrimaryWorkspace = (name: string): boolean =>
    ACTION_GATE_PRIMARY_WORKSPACE_TOOLS.has(name.trim().toLowerCase())
  const isInDistCore = (name: string): boolean =>
    ACTION_GATE_IN_DISTRIBUTION_CORE_TOOLS.has(name.trim().toLowerCase())
  const hasAnyInDistCore = input.availableTools.some((t) => isInDistCore(t.name))
  const orderedZone3Scores = hasAnyInDistCore
    ? [
        // High-confidence (>= 0.35) in-distribution core tools (including exec_vm when requested) stay first;
        // under low-confidence abstention, prioritize primary file/shell tools (read/edit/grep/bash)
        // so OOD plugins or unrequested exec_vm cannot crowd out editing or verification.
        ...rankedToolScores.filter((s) => phaseCoreNames.has(s.action) && isInDistCore(s.action) && (!lowConfidenceAbstention || isPrimaryWorkspace(s.action) || s.score >= 0.35)),
        ...rankedToolScores.filter((s) => phaseCoreNames.has(s.action) && isInDistCore(s.action)),
        ...rankedToolScores.filter((s) => !phaseCoreNames.has(s.action) && isInDistCore(s.action)),
        ...rankedToolScores.filter((s) => phaseCoreNames.has(s.action) && !isInDistCore(s.action)),
        ...rankedToolScores.filter((s) => !phaseCoreNames.has(s.action) && !isInDistCore(s.action))
      ]
    : [
        ...rankedToolScores.filter((s) => phaseCoreNames.has(s.action)),
        ...rankedToolScores.filter((s) => !phaseCoreNames.has(s.action))
      ]

  for (const scored of orderedZone3Scores) {
    if (pickedTools.length >= effectiveMax) break
    if (!lowConfidenceAbstention && pickedTools.length >= effectiveMin && scored.score < bandFloor) {
      break
    }
    const entry = toolByName.get(scored.action)
    if (entry && !pickedNames.has(entry.tool.name)) {
      pickedNames.add(entry.tool.name)
      pickedTools.push(withStrictEligibility(entry.tool))
    }
  }

  // Fill up to target count (`effectiveMax` on low-confidence abstention, else `effectiveMin`)
  // from in-distribution core phase tools first, then remaining legal tools.
  const fillTarget = lowConfidenceAbstention ? effectiveMax : effectiveMin
  if (pickedTools.length < fillTarget) {
    const coreFirst = hasAnyInDistCore
      ? [
          ...phaseCoreTools.filter((t) => isInDistCore(t.name)),
          ...input.availableTools.filter((t) => isInDistCore(t.name)),
          ...phaseCoreTools,
          ...input.availableTools
        ]
      : [...phaseCoreTools, ...input.availableTools]
    for (const tool of coreFirst) {
      if (pickedTools.length >= fillTarget) break
      if (!pickedNames.has(tool.name)) {
        pickedNames.add(tool.name)
        pickedTools.push(withStrictEligibility(tool))
      }
    }
  }

  // Preserve canonical `availableTools` declaration order for KV-prefix cache stability across rounds.
  pickedTools.sort(
    (a, b) =>
      (toolByName.get(a.name)?.order ?? Number.MAX_SAFE_INTEGER) -
      (toolByName.get(b.name)?.order ?? Number.MAX_SAFE_INTEGER)
  )

  return {
    zone: "zone3_pruned_menu",
    tools: pickedTools,
    toolChoice: "auto",
    answerScore: pAnswer,
    ...(top1 !== undefined ? { topToolScore: top1.score } : {}),
    ...(margin !== undefined ? { margin } : {}),
    latencyMs,
    source: decisionSource,
    pathEnumGrounded: false,
    scores: input.scores
  }
}

async function resolveMountedActionCartridgeId(
  root: string,
  fetchImpl: typeof fetch,
  timeoutMs: number
): Promise<{ readonly cartridgeId: string | undefined; readonly definitelyAbsent: boolean }> {
  const nowMs = Date.now()
  const cached = actionCartridgeMountCache.get(root)
  if (cached) {
    const ttl = cached.definitelyAbsent ? ACTION_CARTRIDGE_NEG_TTL_MS : ACTION_CARTRIDGE_CACHE_TTL_MS
    if (nowMs - cached.checkedAtMs < ttl) {
      return {
        cartridgeId: cached.mountedCartridgeId,
        definitelyAbsent: cached.definitelyAbsent
      }
    }
  }

  for (const suffix of ["/v1/cartridges", "/health"] as const) {
    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(), Math.min(350, Math.max(100, timeoutMs)))
    timer.unref?.()
    try {
      const res = await fetchImpl(`${root}${suffix}`, { method: "GET", signal: ctrl.signal })
      if (!res.ok) continue
      const text = await res.text()
      const decoded = Schema.decodeUnknownOption(ActionCartridgeListJson)(text)
      if (Option.isSome(decoded) && decoded.value.cartridges) {
        const ids = decoded.value.cartridges.map((c) => (typeof c === "string" ? c : c.id))
        const hasActionFamily = ids.some((id) => id.startsWith("oa.zealot.action."))
        if (!hasActionFamily) {
          actionCartridgeMountCache.set(root, {
            checkedAtMs: Date.now(),
            mountedCartridgeId: undefined,
            definitelyAbsent: true
          })
          return { cartridgeId: undefined, definitelyAbsent: true }
        }
        const resolved = resolveMountedCartridgeId(ZEALOT_ACTION_CARTRIDGE_ID, ids)
        actionCartridgeMountCache.set(root, {
          checkedAtMs: Date.now(),
          mountedCartridgeId: resolved,
          definitelyAbsent: false
        })
        return { cartridgeId: resolved, definitelyAbsent: false }
      }
    } catch {
      // ignore probe failure; fall through to direct POST attempt
    } finally {
      clearTimeout(timer)
    }
  }

  return { cartridgeId: ZEALOT_ACTION_CARTRIDGE_ID, definitelyAbsent: false }
}

/**
 * Scores Slot 0 (`ANSWER`) + Slots `1..K` (`<tool_name>: <compact desc>`) via
 * `oa.zealot.action.v1` (`cand_binary`) on `:8094`. Returns `undefined` cleanly when
 * the daemon or `oa.zealot.action.v1` cartridge is not mounted.
 */
export function scoreActionsWithZealotCartridgeEffect(input: {
  readonly endpoint: DecisionEndpoint | undefined
  readonly stateQuery: string
  readonly availableTools: ReadonlyArray<WireToolDefinition>
  readonly fetchImpl?: typeof fetch | undefined
  readonly timeoutMs?: number | undefined
}): Effect.Effect<
  | {
      readonly scores: ReadonlyArray<ZeratulActionCandidateScore>
      readonly latencyMs: number
      readonly cartridgeId: string
    }
  | undefined
> {
  return Effect.promise(async () => {
    const endpoint = input.endpoint
    if (!endpoint || input.availableTools.length === 0 || input.stateQuery.trim().length === 0) {
      return undefined
    }
    const root = normalizeEndpointRoot(endpoint.baseUrl)
    if (endpoint.source === "local" && !isStrictLoopbackUrl(root)) {
      return undefined
    }
    const fetchImpl = input.fetchImpl ?? fetch
    const timeoutMs = Math.max(100, input.timeoutMs ?? 600)

    const mount = await resolveMountedActionCartridgeId(root, fetchImpl, timeoutMs)
    if (mount.definitelyAbsent || !mount.cartridgeId) {
      return undefined
    }

    const { actions, candidates } = formatActionGateCandidates(input.availableTools)
    const started = performance.now()
    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(), timeoutMs)
    timer.unref?.()
    try {
      const headers: Record<string, string> = { "content-type": "application/json" }
      if (endpoint.apiKey) {
        headers["authorization"] = `Bearer ${endpoint.apiKey}`
      }
      const res = await fetchImpl(`${root}/v1/zealot/cartridge`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          cartridge: mount.cartridgeId,
          cartridge_id: mount.cartridgeId,
          query: input.stateQuery.slice(0, MAX_ACTION_GATE_STATE_QUERY_CHARS),
          candidates
        }),
        signal: ctrl.signal
      })
      const elapsedMs = Number((performance.now() - started).toFixed(3))
      if (res.status === 404 || res.status === 400 || res.status === 405 || res.status === 501) {
        actionCartridgeMountCache.set(root, {
          checkedAtMs: Date.now(),
          mountedCartridgeId: undefined,
          definitelyAbsent: true
        })
        return undefined
      }
      if (!res.ok) return undefined
      const text = await res.text()
      const decoded = Schema.decodeUnknownOption(ActionCartridgeResponseJson)(text)
      if (Option.isNone(decoded) || !decoded.value.scores || decoded.value.scores.length === 0) {
        return undefined
      }

      const mapped: Array<ZeratulActionCandidateScore> = []
      decoded.value.scores.forEach((entry, pos) => {
        const idx = entry.index ?? pos
        const actionName = actions[idx]
        if (actionName !== undefined) {
          mapped.push({
            action: actionName,
            score: clamp01(entry.score),
            ...(entry.logit !== undefined ? { logit: entry.logit } : {})
          })
        }
      })
      if (mapped.length === 0) return undefined

      return {
        scores: mapped,
        latencyMs: decoded.value.latency_ms ?? elapsedMs,
        cartridgeId: decoded.value.cartridge ?? mount.cartridgeId
      }
    } catch {
      return undefined
    } finally {
      clearTimeout(timer)
    }
  })
}

let cachedDefaultActionThresholds: ConformalActionGateThresholds | undefined

export function getDefaultZealotActionThresholds(): ConformalActionGateThresholds {
  if (!cachedDefaultActionThresholds) {
    cachedDefaultActionThresholds = loadZealotActionThresholds()
  }
  return cachedDefaultActionThresholds
}

export function runConformalActionGateForRoundEffect(input: {
  readonly endpoint: DecisionEndpoint | undefined
  readonly memory: ZeratulWorkingMemory
  readonly availableTools: ReadonlyArray<WireToolDefinition>
  readonly route: ZeratulRouteTier
  readonly roundIndex: number
  readonly workingMemorySummary: string
  readonly consecutiveReadOnlyRounds: number
  readonly hasFailedVerification: boolean
  readonly allowPathEnumGrounding: boolean
  readonly thresholds?: ConformalActionGateThresholds | undefined
  readonly fetchImpl?: typeof fetch | undefined
}): Effect.Effect<ConformalActionGateDecision> {
  return Effect.gen(function* () {
    const hasPendingVerifyDirective = input.memory.getPendingVerifyDirective() !== undefined
    const stateQuery = formatActionGateStateQuery({
      objective: input.memory.getGoalSpec().objective,
      roundIndex: input.roundIndex,
      route: input.route,
      editEpoch: input.memory.getEditEpoch(),
      consecutiveReadOnlyRounds: input.consecutiveReadOnlyRounds,
      hasFailedVerification: input.hasFailedVerification,
      workingMemorySummary: input.workingMemorySummary,
      hasPendingVerifyDirective
    })
    const scored = yield* scoreActionsWithZealotCartridgeEffect({
      endpoint: input.endpoint,
      stateQuery,
      availableTools: input.availableTools,
      fetchImpl: input.fetchImpl
    })
    const candidateFilePaths = input.allowPathEnumGrounding
      ? collectVerifiedWorkspacePathsFromMemory(input.memory)
      : undefined
    const effectiveThresholds = input.thresholds ?? getDefaultZealotActionThresholds()

    const goalObjective = input.memory.getGoalSpec().objective
    const hasNoExecutedEvidence =
      input.roundIndex === 0 &&
      input.memory.getEditEpoch() === 0 &&
      input.memory.getRecentToolOutputs().length === 0 &&
      input.memory.listCachedFiles().length === 0
    const objectiveRequestsShell = objectiveExplicitlyRequestsToolExecution(goalObjective)
    const explicitToolRequest = hasNoExecutedEvidence && objectiveRequestsShell
    const requiredToolNames =
      objectiveRequestsShell && input.memory.getRecentToolOutputs().length === 0
        ? ["bash", "shell"]
        : undefined

    return evaluateConformalActionGate({
      availableTools: input.availableTools,
      route: input.route,
      scores: scored?.scores,
      thresholds: effectiveThresholds,
      latencyMs: scored?.latencyMs ?? 0,
      source: scored ? "cartridge" : "fallback",
      allowZone1Answer: !hasPendingVerifyDirective && !explicitToolRequest,
      allowPathEnumGrounding: input.allowPathEnumGrounding,
      candidateFilePaths,
      ...(requiredToolNames ? { requiredToolNames } : {})
    })
  })
}
