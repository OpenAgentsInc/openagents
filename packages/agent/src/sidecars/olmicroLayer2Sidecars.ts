// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception #14167/#14190)
/**
 * Psionic Olmicro Layer-2 Semantic Sidecars, Shadow Mode (`Ch 224`) & 4-Gate Quarantine (`Ch 274`, #14272).
 *
 * Implements the four co-resident Layer-2 sidecar roles over `Olmicro 275M` / `450M`
 * (`4:1` GDN + NoPE `64K` hybrid) in shadow mode by default (`prefixInvalidations === 0`),
 * strictly downstream of Layer-1 deterministic safety/loop/receipt invariants:
 * - Role A: Calibrated Multi-Tier Router & `<= 2K`-token Distilled Frontier Rescue Escalator (`Ch 225`)
 * - Role B: O(1)-State Semantic Trajectory Supervisor (`Ch 223`)
 * - Role C: Async 64K Working-Set Compactor (`Ch 281`) with mandatory `MemTrace` SHA-256 disk-hash filtering
 * - Role D: Pre-Idle Semantic `FaithCheck` Critic (`<= 1` bounded retry, never overriding Layer 1)
 */
import crypto from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import { DatabaseSync } from "node:sqlite"
import { Context, Effect, Layer } from "effect"

export const OLMICRO_MAX_STEP_LATENCY_MS = 80
export const OLMICRO_MAX_RESCUE_BRIEF_TOKENS = 2_000
export const OLMICRO_MAX_COMPACTOR_DRAFT_TOKENS = 1_500
export const OLMICRO_MIN_SCHEMA_VALIDITY_RATE = 0.98

export type OlmicroSidecarRole =
  | "router_rescue"
  | "trajectory_supervisor"
  | "working_set_compactor"
  | "semantic_faith_critic"

export type OlmicroSidecarExecutionMode = "off" | "shadow" | "active"

export type OlmicroShipAdmitStatus =
  | "ok"
  | "shape"
  | "narrow_ssm_state_refused"
  | "base_model_chat_refused"
  | "decision_gate_failed"
  | "calibration_gate_failed"
  | "determinism_gate_failed"
  | "latency_or_memory_exceeded"
  | "unquarantined_update"

export interface OlmicroCheckpointInspection {
  readonly checkpointDir: string
  readonly exists: boolean
  readonly hasConfigJson: boolean
  readonly hasTokenizerJson: boolean
  readonly hasChatTemplate: boolean
  readonly hasPostTrainedSidecarHead: boolean
  readonly ssmStateBits: number
  readonly weightsFormat: "quantized_gguf" | "bf16_safetensors" | "missing"
  readonly weightsBytes: number
  readonly admitStatus: OlmicroShipAdmitStatus
}

export const inspectOlmicroCheckpointOnDisk = (
  checkpointDir: string,
  options?: { readonly requestedSsmStateBits?: number | undefined }
): OlmicroCheckpointInspection => {
  const absDir = path.resolve(checkpointDir)
  const ssmStateBits = options?.requestedSsmStateBits ?? 32
  if (!fs.existsSync(absDir)) {
    return {
      checkpointDir: absDir,
      exists: false,
      hasConfigJson: false,
      hasTokenizerJson: false,
      hasChatTemplate: false,
      hasPostTrainedSidecarHead: false,
      ssmStateBits,
      weightsFormat: "missing",
      weightsBytes: 0,
      admitStatus: "shape"
    }
  }

  const hasConfigJson = fs.existsSync(path.join(absDir, "config.json"))
  const hasTokenizerJson = fs.existsSync(path.join(absDir, "tokenizer.json"))
  let hasChatTemplate = false
  const tokCfgPath = path.join(absDir, "tokenizer_config.json")
  if (fs.existsSync(tokCfgPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(tokCfgPath, "utf8")) as Record<string, unknown>
      hasChatTemplate =
        typeof parsed["chat_template"] === "string" && parsed["chat_template"].trim().length > 0
    } catch {
      hasChatTemplate = false
    }
  }
  const hasPostTrainedSidecarHead =
    hasChatTemplate || fs.existsSync(path.join(absDir, "sidecar_heads.json"))

  let weightsFormat: "quantized_gguf" | "bf16_safetensors" | "missing" = "missing"
  let weightsBytes = 0
  for (const name of fs.readdirSync(absDir)) {
    const full = path.join(absDir, name)
    if (name.endsWith(".gguf")) {
      weightsFormat = "quantized_gguf"
      weightsBytes = fs.statSync(full).size
      break
    }
    if (name.endsWith(".safetensors")) {
      weightsFormat = "bf16_safetensors"
      weightsBytes = fs.statSync(full).size
    }
  }

  let admitStatus: OlmicroShipAdmitStatus = "ok"
  if (ssmStateBits < 32) {
    admitStatus = "narrow_ssm_state_refused"
  } else if (!hasPostTrainedSidecarHead) {
    admitStatus = "base_model_chat_refused"
  }

  return {
    checkpointDir: absDir,
    exists: true,
    hasConfigJson,
    hasTokenizerJson,
    hasChatTemplate,
    hasPostTrainedSidecarHead,
    ssmStateBits,
    weightsFormat,
    weightsBytes,
    admitStatus
  }
}

export interface QuarantineGateInput {
  readonly role: OlmicroSidecarRole
  readonly candidateDigest: string
  readonly ssmStateBits: number
  readonly hasPostTrainedHead: boolean
  /** Gate 1 (`decision-v1`): improvement in standard errors (`> 2.0` required). */
  readonly taskMetricGainSigma: number
  /** Gate 1 (`decision-v1`): retained-task regressions (`=== 0` required). */
  readonly retainedTaskRegressions: number
  /** Gate 1 (`decision-v1` / task-head readiness): structured schema validity (`>= 0.98` required when provided). */
  readonly schemaValidityRate?: number | undefined
  /** Gate 2 (`probability-v2`): candidate calibrated log-loss (`<= baselineLogLoss` required). */
  readonly candidateLogLoss: number
  readonly baselineLogLoss: number
  /** Gate 2 (`probability-v2`): confident-error rate (`<= maxConfidentErrorRate` required). */
  readonly confidentErrorRate: number
  readonly maxConfidentErrorRate: number
  /** Gate 3 (`Ch 234`): replay determinism rate (`=== 1.0` required) & fallback preservation. */
  readonly replayDeterminismRate: number
  readonly fallbackPreserved: boolean
  /** Gate 4 (`Ch 76 / 284`): incremental step latency (`<= 80 ms`), speedup (`> 1.0`), & resident MiB. */
  readonly stepLatencyMs: number
  readonly maxStepLatencyMs?: number | undefined
  readonly wallClockSpeedup: number
  readonly residentMemoryMiB: number
  readonly budgetMemoryMiB: number
}

export interface QuarantineGateCertificate {
  readonly promoted: boolean
  readonly status: OlmicroShipAdmitStatus
  readonly role: OlmicroSidecarRole
  readonly candidateDigest: string
  readonly reportDigest: string
  readonly failedGates: ReadonlyArray<string>
}

export const evaluateQuarantinePromotion = (
  input: QuarantineGateInput
): QuarantineGateCertificate => {
  const maxStepMs = input.maxStepLatencyMs ?? OLMICRO_MAX_STEP_LATENCY_MS
  const schemaValidityRate = input.schemaValidityRate ?? 1.0
  const failedGates: Array<string> = []
  let status: OlmicroShipAdmitStatus = "ok"

  if (
    input.ssmStateBits < 1 ||
    input.retainedTaskRegressions < 0 ||
    input.residentMemoryMiB < 1 ||
    input.budgetMemoryMiB < 1 ||
    !Number.isFinite(input.taskMetricGainSigma) ||
    !Number.isFinite(schemaValidityRate) ||
    schemaValidityRate < 0 ||
    schemaValidityRate > 1 ||
    !Number.isFinite(input.candidateLogLoss) ||
    input.candidateLogLoss < 0 ||
    !Number.isFinite(input.baselineLogLoss) ||
    input.baselineLogLoss < 0 ||
    !Number.isFinite(input.confidentErrorRate) ||
    input.confidentErrorRate < 0 ||
    input.confidentErrorRate > 1 ||
    !Number.isFinite(input.maxConfidentErrorRate) ||
    input.maxConfidentErrorRate < 0 ||
    input.maxConfidentErrorRate > 1 ||
    !Number.isFinite(input.replayDeterminismRate) ||
    input.replayDeterminismRate < 0 ||
    input.replayDeterminismRate > 1 ||
    !Number.isFinite(input.stepLatencyMs) ||
    input.stepLatencyMs <= 0 ||
    !Number.isFinite(maxStepMs) ||
    maxStepMs <= 0 ||
    !Number.isFinite(input.wallClockSpeedup) ||
    input.wallClockSpeedup <= 0
  ) {
    status = "shape"
    failedGates.push("shape")
  } else if (input.ssmStateBits < 32) {
    status = "narrow_ssm_state_refused"
    failedGates.push("ssm_fp32_state")
  } else if (!input.hasPostTrainedHead) {
    status = "base_model_chat_refused"
    failedGates.push("post_trained_head")
  } else {
    if (
      input.taskMetricGainSigma <= 2.0 ||
      input.retainedTaskRegressions > 0 ||
      schemaValidityRate < OLMICRO_MIN_SCHEMA_VALIDITY_RATE
    ) {
      failedGates.push("decision-v1")
    }
    if (
      input.candidateLogLoss > input.baselineLogLoss ||
      input.confidentErrorRate > input.maxConfidentErrorRate
    ) {
      failedGates.push("probability-v2")
    }
    if (input.replayDeterminismRate < 1.0 || !input.fallbackPreserved) {
      failedGates.push("ch234-determinism")
    }
    if (
      input.stepLatencyMs > maxStepMs ||
      input.wallClockSpeedup <= 1.0 ||
      input.residentMemoryMiB > input.budgetMemoryMiB
    ) {
      failedGates.push("ch76-ch284-breakeven")
    }

    if (failedGates.includes("decision-v1")) status = "decision_gate_failed"
    else if (failedGates.includes("probability-v2")) status = "calibration_gate_failed"
    else if (failedGates.includes("ch234-determinism")) status = "determinism_gate_failed"
    else if (failedGates.includes("ch76-ch284-breakeven")) status = "latency_or_memory_exceeded"
  }

  const reportDigest = crypto
    .createHash("sha256")
    .update(JSON.stringify({ ...input, status, failedGates }))
    .digest("hex")

  return {
    promoted: status === "ok" && failedGates.length === 0,
    status,
    role: input.role,
    candidateDigest: input.candidateDigest,
    reportDigest,
    failedGates
  }
}

// ── Role A: Calibrated Multi-Tier Router & Frontier Rescue Escalator (`Ch 225`) ──

export type MultiTierRouteTarget = "local_olmicro" | "local_inkling" | "cloud_neon"

export interface CalibratedTierScore {
  readonly tier: MultiTierRouteTarget
  readonly pSuccess: number
  readonly priceUsd: number
  readonly latencySec: number
  readonly expectedUtility: number
}

export interface MultiTierRouteDecision {
  readonly chosenTier: MultiTierRouteTarget
  readonly scores: ReadonlyArray<CalibratedTierScore>
  readonly reason: string
}

const sigmoid = (z: number): number => 1 / (1 + Math.exp(-Math.max(-40, Math.min(40, z))))

export const evaluateCalibratedMultiTierRoute = (params: {
  readonly promptTokens: number
  readonly estimatedFilesToTouch: number
  readonly isAuxiliarySystemOneTask: boolean
  readonly requiresMultiRepoOrDeepRefactor: boolean
  readonly offlineLocalOnlyMode: boolean
  readonly localOlmicroHealthy: boolean
  readonly localInklingHealthy: boolean
}): MultiTierRouteDecision => {
  // Feature vector aligned with `Ch 225` (`rt_scores` + `rt_price`: price + 0.02 * latencySec)
  const complexity =
    (params.requiresMultiRepoOrDeepRefactor ? 2.2 : 0) +
    Math.min(3.0, params.estimatedFilesToTouch * 0.45) +
    Math.min(2.0, params.promptTokens / 16_000)

  const pOlmicro = params.isAuxiliarySystemOneTask
    ? sigmoid(2.4 - 0.6 * complexity)
    : sigmoid(-0.8 - 1.1 * complexity)
  const pInkling = sigmoid(1.35 - 0.75 * complexity)
  const pNeon = sigmoid(2.85 - 0.22 * complexity)

  const candidates: Array<{
    readonly tier: MultiTierRouteTarget
    readonly available: boolean
    readonly pSuccess: number
    readonly priceUsd: number
    readonly latencySec: number
  }> = [
    {
      tier: "local_olmicro",
      available: params.localOlmicroHealthy,
      pSuccess: pOlmicro,
      priceUsd: 0,
      latencySec: 0.08
    },
    {
      tier: "local_inkling",
      available: params.localInklingHealthy,
      pSuccess: pInkling,
      priceUsd: 0,
      latencySec: 0.85
    },
    {
      tier: "cloud_neon",
      available: !params.offlineLocalOnlyMode,
      pSuccess: pNeon,
      priceUsd: Math.max(0.002, (params.promptTokens / 1_000) * 0.003),
      latencySec: 1.6
    }
  ]

  const scores: Array<CalibratedTierScore> = candidates.map((c) => ({
    tier: c.tier,
    pSuccess: Math.round(c.pSuccess * 10_000) / 10_000,
    priceUsd: c.priceUsd,
    latencySec: c.latencySec,
    expectedUtility:
      Math.round((c.pSuccess - (c.priceUsd + 0.02 * c.latencySec)) * 10_000) / 10_000
  }))

  // `Ch 225` `rt_choose`: pick largest expected utility among available tiers; ties keep cheaper index!
  let bestTier: MultiTierRouteTarget = params.offlineLocalOnlyMode ? "local_inkling" : "cloud_neon"
  let bestUtility = -Infinity
  for (let i = 0; i < candidates.length; i++) {
    const c = candidates[i]!
    const s = scores[i]!
    if (!c.available) continue
    if (s.expectedUtility > bestUtility) {
      bestUtility = s.expectedUtility
      bestTier = c.tier
    }
  }

  return {
    chosenTier: bestTier,
    scores,
    reason: params.offlineLocalOnlyMode
      ? `offline_local_only_consent:${bestTier}`
      : `max_expected_utility:${bestTier}(${bestUtility.toFixed(4)})`
  }
}

export const buildDistilledFrontierRescueBrief = (params: {
  readonly immutableUserGoal: string
  readonly verifiedMemTraceCitations: ReadonlyArray<{ readonly relPath: string; readonly diskHash: string }>
  readonly gitDiffStat: string
  readonly blockerSummary: string
  readonly maxTokens?: number | undefined
}): { readonly brief: string; readonly estimatedTokens: number } => {
  const maxTokens = Math.min(
    OLMICRO_MAX_RESCUE_BRIEF_TOKENS,
    Math.max(256, params.maxTokens ?? OLMICRO_MAX_RESCUE_BRIEF_TOKENS)
  )
  const maxChars = maxTokens * 4
  const citations = params.verifiedMemTraceCitations
    .slice(0, 12)
    .map((c) => `- ${c.relPath} (sha256:${c.diskHash.slice(0, 12)})`)
    .join("\n")
  const raw = [
    "<frontier_rescue_brief>",
    `Pinned User Goal:\n${params.immutableUserGoal.trim().slice(0, 1_800)}`,
    citations ? `Verified MemTrace Files:\n${citations}` : "Verified MemTrace Files: (none)",
    `Git Diff Summary:\n${(params.gitDiffStat || "(clean working tree)").trim().slice(0, 1_600)}`,
    `Local Blocker / Escalation Trigger:\n${params.blockerSummary.trim().slice(0, 1_200)}`,
    "</frontier_rescue_brief>"
  ].join("\n\n")
  const bounded = raw.length > maxChars ? `${raw.slice(0, maxChars - 32)}\n...</frontier_rescue_brief>` : raw
  return {
    brief: bounded,
    estimatedTokens: Math.ceil(bounded.length / 4)
  }
}

// ── Role B: O(1)-State Semantic Trajectory Supervisor (`Ch 223`) ──

export type TrajectoryStateLabel =
  | "on_track"
  | "ready_to_edit"
  | "scope_creep"
  | "semantic_loop"
  | "escalate_to_frontier"

export interface TrajectoryToolStepInput {
  readonly stepNumber: number
  readonly tool: string
  readonly targetPathOrCmd: string
  readonly mutatedWorkspace: boolean
  readonly matchedGoalTarget?: boolean | undefined
}

export interface TrajectorySupervisorPrediction {
  readonly stepNumber: number
  readonly topLabel: TrajectoryStateLabel
  readonly probabilities: Readonly<Record<TrajectoryStateLabel, number>>
  readonly tailCueIfActive: string | null
}

const extractGoalTokens = (goalText: string): ReadonlySet<string> => {
  const stop = new Set([
    "the",
    "and",
    "for",
    "into",
    "from",
    "with",
    "that",
    "this",
    "how",
    "our",
    "app",
    "pull",
    "push",
    "main",
    "find",
    "fix",
    "make",
    "previous",
    "version",
    "under"
  ])
  const out = new Set<string>()
  for (const tok of goalText.toLowerCase().split(/[^a-z0-9_./-]+/)) {
    if (tok.length >= 4 && !stop.has(tok)) {
      out.add(tok)
    }
  }
  return out
}

/**
 * Returns true when a tool step's target path or command directly matches an explicit file
 * target or high-signal goal token from the user's immutable goal (used to set Role B's
 * `targetFoundAtStep` during live `oaWorkerHarnessPlugin` sessions).
 */
export const doesToolStepMatchUserGoal = (
  immutableUserGoal: string,
  targetPathOrCmd: string
): boolean => {
  const cleanGoal = immutableUserGoal.trim()
  const lowTarget = targetPathOrCmd.trim().toLowerCase()
  if (!cleanGoal || !lowTarget) return false
  const explicitFiles = extractExplicitFileTargetsFromGoal(cleanGoal)
  if (explicitFiles.some((f) => lowTarget.includes(f.toLowerCase()))) {
    return true
  }
  const tokens = extractGoalTokens(cleanGoal)
  for (const tok of tokens) {
    if (lowTarget.includes(tok)) {
      return true
    }
  }
  return false
}

export const evaluateTrajectorySupervisorStep = (params: {
  readonly immutableUserGoal: string
  readonly stepNumber: number
  readonly editEpoch: number
  readonly targetFoundAtStep: number | null
  readonly recentSteps: ReadonlyArray<TrajectoryToolStepInput>
  readonly distinctFilesViewed: ReadonlyArray<string>
}): TrajectorySupervisorPrediction => {
  const goalTokens = extractGoalTokens(params.immutableUserGoal)
  const recent = params.recentSteps.slice(-6)
  const readOnlyStreak = recent.every((s) => !s.mutatedWorkspace) ? recent.length : 0

  let unrelatedTouches = 0
  let repeatedRegionReads = 0
  const seenTargets = new Map<string, number>()
  for (const s of recent) {
    const low = s.targetPathOrCmd.toLowerCase()
    const baseKey = low.replace(/\s+/g, " ").slice(0, 96)
    seenTargets.set(baseKey, (seenTargets.get(baseKey) ?? 0) + 1)
    if ((seenTargets.get(baseKey) ?? 0) >= 2) {
      repeatedRegionReads += 1
    }
    const matchesGoal =
      s.matchedGoalTarget === true ||
      [...goalTokens].some((gt) => low.includes(gt))
    if (!matchesGoal && !s.mutatedWorkspace) {
      unrelatedTouches += 1
    }
  }

  const stepsSinceTargetFound =
    params.targetFoundAtStep !== null ? Math.max(0, params.stepNumber - params.targetFoundAtStep) : 0

  // Calibrated logits over the 5 semantic trajectory states (softmax normalized to sum === 1.0)
  const logits: Record<TrajectoryStateLabel, number> = {
    on_track:
      1.6 -
      0.35 * unrelatedTouches -
      0.45 * repeatedRegionReads -
      (params.editEpoch === 0 && stepsSinceTargetFound >= 3 ? 1.2 : 0),
    ready_to_edit:
      (params.targetFoundAtStep !== null && params.editEpoch === 0 ? 1.8 : -0.8) +
      (stepsSinceTargetFound >= 2 && stepsSinceTargetFound <= 8 ? 1.1 : 0) +
      (readOnlyStreak >= 4 && unrelatedTouches <= 2 ? 0.5 : 0),
    scope_creep:
      -1.1 +
      0.75 * unrelatedTouches +
      (params.targetFoundAtStep !== null && params.editEpoch === 0 && stepsSinceTargetFound >= 4
        ? 1.45
        : 0) +
      (params.distinctFilesViewed.length >= 6 && params.editEpoch === 0 ? 0.7 : 0),
    semantic_loop:
      -1.4 +
      0.95 * repeatedRegionReads +
      (params.stepNumber >= 30 && params.editEpoch === 0 ? 1.2 : 0),
    escalate_to_frontier:
      -2.2 +
      (params.stepNumber >= 45 && params.editEpoch === 0 ? 2.6 : 0) +
      (repeatedRegionReads >= 3 && params.stepNumber >= 24 ? 1.3 : 0)
  }

  const labels: ReadonlyArray<TrajectoryStateLabel> = [
    "on_track",
    "ready_to_edit",
    "scope_creep",
    "semantic_loop",
    "escalate_to_frontier"
  ]
  const maxLogit = Math.max(...labels.map((l) => logits[l]))
  const exps = labels.map((l) => Math.exp(logits[l] - maxLogit))
  const sumExp = exps.reduce((a, b) => a + b, 0)
  const probabilities = {} as Record<TrajectoryStateLabel, number>
  let topLabel: TrajectoryStateLabel = "on_track"
  let topProb = -1
  for (let idx = 0; idx < labels.length; idx++) {
    const l = labels[idx]!
    const p = Math.round((exps[idx]! / sumExp) * 10_000) / 10_000
    probabilities[l] = p
    if (p > topProb) {
      topProb = p
      topLabel = l
    }
  }

  let tailCueIfActive: string | null = null
  if (topLabel === "ready_to_edit") {
    tailCueIfActive =
      "[Trajectory Supervisor: Target symbol located — stop exploratory reads and apply the minimal concrete edit to the target file now.]"
  } else if (topLabel === "scope_creep") {
    tailCueIfActive =
      "[Trajectory Supervisor: Scope creep detected — recent inspections drifted away from the user's requested target. Return to the pinned user goal and edit only the requested file.]"
  } else if (topLabel === "semantic_loop") {
    tailCueIfActive =
      "[Trajectory Supervisor: Semantic re-read loop detected — stop re-reading the same files and execute your concrete edit or test now.]"
  } else if (topLabel === "escalate_to_frontier") {
    tailCueIfActive =
      "[Trajectory Supervisor: Prolonged zero-edit local stall — prepare distilled frontier rescue handoff.]"
  }

  return {
    stepNumber: params.stepNumber,
    topLabel,
    probabilities,
    tailCueIfActive
  }
}

// ── Role C: Async 64K Working-Set Compactor (`Ch 281`) with Mandatory `MemTrace` Disk Filter ──

export interface WorkingSetCompactorCandidate {
  readonly verifiedFindings: ReadonlyArray<{ readonly path: string; readonly note: string }>
  readonly discardedPaths: ReadonlyArray<string>
  readonly nextConcreteEdit: { readonly path: string; readonly summary: string } | null
}

export interface ValidatedWorkingSetCompactorOutput {
  readonly immutableUserGoal: string
  readonly verifiedFindings: ReadonlyArray<{
    readonly path: string
    readonly sha256: string
    readonly note: string
  }>
  readonly droppedHallucinatedPaths: ReadonlyArray<string>
  readonly discardedPaths: ReadonlyArray<string>
  readonly nextConcreteEdit: { readonly path: string; readonly summary: string } | null
  readonly formattedSection: string
  readonly estimatedTokens: number
}

export const validateWorkingSetCompactorDraftWithMemTrace = (params: {
  readonly cwd: string
  readonly immutableUserGoal: string
  readonly draft: WorkingSetCompactorCandidate
}): ValidatedWorkingSetCompactorOutput => {
  const verifiedFindings: Array<{ readonly path: string; readonly sha256: string; readonly note: string }> = []
  const droppedHallucinatedPaths: Array<string> = []

  const hashExistingWorkspaceFile = (rawRelOrAbs: string): string | null => {
    const abs = path.isAbsolute(rawRelOrAbs)
      ? path.resolve(rawRelOrAbs)
      : path.resolve(params.cwd, rawRelOrAbs)
    const rel = path.relative(params.cwd, abs)
    if (rel.startsWith("..") || path.isAbsolute(rel)) {
      return null
    }
    try {
      const st = fs.statSync(abs)
      if (!st.isFile()) return null
      return crypto.createHash("sha256").update(fs.readFileSync(abs)).digest("hex")
    } catch {
      return null
    }
  }

  for (const item of params.draft.verifiedFindings) {
    const digest = hashExistingWorkspaceFile(item.path)
    if (!digest) {
      droppedHallucinatedPaths.push(item.path)
      continue
    }
    verifiedFindings.push({
      path: item.path,
      sha256: digest,
      note: item.note.trim().slice(0, 240)
    })
  }

  let nextConcreteEdit = params.draft.nextConcreteEdit
  if (nextConcreteEdit && hashExistingWorkspaceFile(nextConcreteEdit.path) === null) {
    droppedHallucinatedPaths.push(nextConcreteEdit.path)
    nextConcreteEdit = null
  }

  const lines = [
    `Pinned User Goal: ${params.immutableUserGoal.trim().slice(0, 1_200)}`,
    "Verified Findings (MemTrace SHA-256 Grounded):",
    ...(verifiedFindings.length > 0
      ? verifiedFindings.map((f) => `- ${f.path} [${f.sha256.slice(0, 12)}]: ${f.note}`)
      : ["- (none)"]),
    ...(nextConcreteEdit
      ? [`Next Concrete Edit: ${nextConcreteEdit.path} — ${nextConcreteEdit.summary.slice(0, 240)}`]
      : [])
  ]
  const rawSection = lines.join("\n")
  const maxChars = OLMICRO_MAX_COMPACTOR_DRAFT_TOKENS * 4
  const formattedSection =
    rawSection.length > maxChars ? `${rawSection.slice(0, maxChars - 16)}\n...` : rawSection

  return {
    immutableUserGoal: params.immutableUserGoal,
    verifiedFindings,
    droppedHallucinatedPaths,
    discardedPaths: [...params.draft.discardedPaths],
    nextConcreteEdit,
    formattedSection,
    estimatedTokens: Math.ceil(formattedSection.length / 4)
  }
}

// ── Role D: Pre-Idle Semantic `FaithCheck` Critic ──

export interface SemanticFaithCriticInput {
  readonly immutableUserGoal: string
  readonly editedRelPaths: ReadonlyArray<string>
  readonly ranTestAndPassed: boolean
  readonly draftReply: string
  /** Layer-1 deterministic FaithCheck correction (`null` if Layer 1 passed). */
  readonly layer1DeterministicCorrection: string | null
  readonly priorSemanticRetries: number
}

export interface SemanticFaithCriticVerdict {
  readonly status: "aligned" | "partial_goal_completion" | "layer1_enforced"
  readonly confidence: number
  readonly shouldTriggerSelfCheck: boolean
  readonly correctionPrompt: string | null
}

const extractExplicitFileTargetsFromGoal = (goal: string): ReadonlyArray<string> => {
  const matches = goal.match(/\b[A-Za-z0-9_.-]+\.(?:ts|tsx|coax|swift|rs|py|css|html)\b/g) ?? []
  return [...new Set(matches)]
}

export const evaluatePreIdleSemanticFaithCritic = (
  input: SemanticFaithCriticInput
): SemanticFaithCriticVerdict => {
  // Non-negotiable invariant: NEVER override a failing Layer-1 deterministic receipt check!
  if (input.layer1DeterministicCorrection !== null) {
    return {
      status: "layer1_enforced",
      confidence: 1.0,
      shouldTriggerSelfCheck: true,
      correctionPrompt: input.layer1DeterministicCorrection
    }
  }

  const replyLower = input.draftReply.toLowerCase()
  const claimsCompletion =
    /\b(?:implemented|updated|wired|added|completed|pulled|finished|shipped|fixed)\b/.test(
      replyLower
    )
  if (!claimsCompletion) {
    return {
      status: "aligned",
      confidence: 0.92,
      shouldTriggerSelfCheck: false,
      correctionPrompt: null
    }
  }

  const goalLower = input.immutableUserGoal.toLowerCase()
  const explicitGoalFiles = extractExplicitFileTargetsFromGoal(input.immutableUserGoal)
  const editedLower = input.editedRelPaths.map((p) => p.toLowerCase())

  // Detect paraphrased partial-goal completion: e.g., user asked for UI / BareApp rendering change,
  // model only touched backend/schema files (or 0 files) and claimed full completion!
  const missingExplicitFiles = explicitGoalFiles.filter(
    (gf) => !editedLower.some((ep) => ep.endsWith(gf.toLowerCase()))
  )
  const goalRequestsUi =
    /\b(?:ui|render|rendered|bare app|bareapp|component|button|panel|modal|view)\b/.test(goalLower)
  const editedAnyUiFile = editedLower.some(
    (ep) =>
      ep.includes("/ui/") ||
      ep.includes("bareapp") ||
      ep.includes("/client/") ||
      ep.endsWith(".tsx") ||
      ep.endsWith(".css")
  )

  if (missingExplicitFiles.length > 0 || (goalRequestsUi && !editedAnyUiFile)) {
    const missingDesc =
      missingExplicitFiles.length > 0
        ? `explicit target file(s) not edited (${missingExplicitFiles.join(", ")})`
        : "goal requires UI/rendering changes, but git diff only touched non-UI/schema files"
    const canRetry = input.priorSemanticRetries < 1
    return {
      status: "partial_goal_completion",
      confidence: 0.89,
      shouldTriggerSelfCheck: canRetry,
      correctionPrompt: canRetry
        ? `[Semantic FaithCheck] Draft reply claims completion, but ${missingDesc}. Complete the remaining user requirement or report accurately what remains.`
        : null
    }
  }

  return {
    status: "aligned",
    confidence: 0.94,
    shouldTriggerSelfCheck: false,
    correctionPrompt: null
  }
}

// ── Shadow Telemetry Ledger & Forensic Replay Engine (`ses_dcfd6918cffeLUmlyjCY3nA2lD` + `evals/session-history`) ──

export interface ShadowSidecarObservation {
  readonly sessionId: string
  readonly role: OlmicroSidecarRole
  readonly mode: OlmicroSidecarExecutionMode
  readonly stepOrTurn: number
  readonly summary: string
  readonly prediction: Record<string, unknown>
  readonly joinedOutcome?: "success" | "aborted_or_looped" | "partial" | undefined
  readonly recordedAtMs: number
}

export class OlmicroShadowSidecarCoordinator {
  private mode: OlmicroSidecarExecutionMode
  private readonly promotions = new Map<OlmicroSidecarRole, QuarantineGateCertificate>()
  private readonly observations: Array<ShadowSidecarObservation> = []
  private readonly maxObservations: number
  private readonly dbPath: string | null
  private db: DatabaseSync | null = null

  constructor(options?: {
    readonly initialMode?: "off" | "shadow" | undefined
    readonly maxObservations?: number | undefined
    /** Optional SQLite DB path (e.g. `opencode.db`) for durable shadow telemetry logging (`Ch 224`). */
    readonly databasePath?: string | undefined
  }) {
    this.mode = options?.initialMode ?? "shadow"
    this.maxObservations = Math.max(32, options?.maxObservations ?? 500)
    const rawDb = options?.databasePath?.trim() ?? ""
    this.dbPath = rawDb.length > 0 && rawDb !== ":memory:" ? path.resolve(rawDb) : null
  }

  private ensureDb(): DatabaseSync | null {
    if (!this.dbPath) return null
    if (this.db) return this.db
    try {
      fs.mkdirSync(path.dirname(this.dbPath), { recursive: true })
      const db = new DatabaseSync(this.dbPath)
      db.exec(`
        PRAGMA journal_mode = WAL;
        PRAGMA busy_timeout = 3000;
        CREATE TABLE IF NOT EXISTS olmicro_sidecar_shadow_observations (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          session_id TEXT NOT NULL,
          role TEXT NOT NULL,
          mode TEXT NOT NULL,
          step_or_turn INTEGER NOT NULL,
          summary TEXT NOT NULL,
          prediction_json TEXT NOT NULL,
          joined_outcome TEXT,
          recorded_at_ms INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_olmicro_shadow_session
          ON olmicro_sidecar_shadow_observations(session_id, recorded_at_ms);
      `)
      this.db = db
      return db
    } catch {
      return null
    }
  }

  close(): void {
    if (this.db) {
      try {
        this.db.close()
      } catch {
        // Ignore close errors during shutdown.
      }
      this.db = null
    }
  }

  getMode(): OlmicroSidecarExecutionMode {
    return this.mode
  }

  getRoleEffectiveMode(role: OlmicroSidecarRole): OlmicroSidecarExecutionMode {
    if (this.mode === "off") return "off"
    const cert = this.promotions.get(role)
    return cert?.promoted ? "active" : "shadow"
  }

  getPromotedRoles(): ReadonlyArray<OlmicroSidecarRole> {
    const out: Array<OlmicroSidecarRole> = []
    for (const [role, cert] of this.promotions.entries()) {
      if (cert.promoted) out.push(role)
    }
    return out
  }

  /**
   * Attempts to promote a sidecar role from `"shadow"` to `"active"` behind all 4 `Ch 274` Quarantine gates.
   */
  tryPromoteRoleToActive(input: QuarantineGateInput): QuarantineGateCertificate {
    const cert = evaluateQuarantinePromotion(input)
    if (cert.promoted) {
      this.promotions.set(input.role, cert)
    }
    return cert
  }

  recordObservation(obs: Omit<ShadowSidecarObservation, "recordedAtMs">): void {
    if (this.mode === "off") return
    const recordedAtMs = Date.now()
    const full: ShadowSidecarObservation = {
      ...obs,
      recordedAtMs
    }
    this.observations.push(full)
    if (this.observations.length > this.maxObservations) {
      this.observations.shift()
    }
    const db = this.ensureDb()
    if (db) {
      try {
        db.prepare(
          `INSERT INTO olmicro_sidecar_shadow_observations
             (session_id, role, mode, step_or_turn, summary, prediction_json, joined_outcome, recorded_at_ms)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(
          full.sessionId,
          full.role,
          full.mode,
          full.stepOrTurn,
          full.summary,
          JSON.stringify(full.prediction),
          full.joinedOutcome ?? null,
          full.recordedAtMs
        )
      } catch {
        // Never allow shadow telemetry persistence errors to disrupt live agent turns.
      }
    }
  }

  joinSessionOutcome(
    sessionId: string,
    outcome: NonNullable<ShadowSidecarObservation["joinedOutcome"]>
  ): number {
    let updated = 0
    for (let i = 0; i < this.observations.length; i++) {
      if (this.observations[i]!.sessionId === sessionId) {
        this.observations[i] = {
          ...this.observations[i]!,
          joinedOutcome: outcome
        }
        updated += 1
      }
    }
    const db = this.ensureDb()
    if (db) {
      try {
        const res = db
          .prepare(
            `UPDATE olmicro_sidecar_shadow_observations
             SET joined_outcome = ?
             WHERE session_id = ?`
          )
          .run(outcome, sessionId)
        if (updated === 0 && typeof res.changes === "number") {
          updated = Number(res.changes)
        }
      } catch {
        // Ignore DB update errors.
      }
    }
    return updated
  }

  listObservations(sessionId?: string | undefined): ReadonlyArray<ShadowSidecarObservation> {
    if (!sessionId) return [...this.observations]
    return this.observations.filter((o) => o.sessionId === sessionId)
  }

  listPersistedObservations(sessionId?: string | undefined): ReadonlyArray<ShadowSidecarObservation> {
    const db = this.ensureDb()
    if (!db) return this.listObservations(sessionId)
    try {
      const rows = (
        sessionId
          ? db
              .prepare(
                `SELECT session_id, role, mode, step_or_turn, summary, prediction_json, joined_outcome, recorded_at_ms
                 FROM olmicro_sidecar_shadow_observations
                 WHERE session_id = ?
                 ORDER BY id ASC`
              )
              .all(sessionId)
          : db
              .prepare(
                `SELECT session_id, role, mode, step_or_turn, summary, prediction_json, joined_outcome, recorded_at_ms
                 FROM olmicro_sidecar_shadow_observations
                 ORDER BY id ASC
                 LIMIT ?`
              )
              .all(this.maxObservations)
      ) as Array<Record<string, unknown>>
      return rows.map((r) => ({
        sessionId: String(r["session_id"] ?? ""),
        role: String(r["role"] ?? "router_rescue") as OlmicroSidecarRole,
        mode: String(r["mode"] ?? "shadow") as OlmicroSidecarExecutionMode,
        stepOrTurn: Number(r["step_or_turn"] ?? 0),
        summary: String(r["summary"] ?? ""),
        prediction: (() => {
          try {
            return JSON.parse(String(r["prediction_json"] ?? "{}")) as Record<string, unknown>
          } catch {
            return {}
          }
        })(),
        ...(typeof r["joined_outcome"] === "string"
          ? {
              joinedOutcome: r["joined_outcome"] as NonNullable<
                ShadowSidecarObservation["joinedOutcome"]
              >
            }
          : {}),
        recordedAtMs: Number(r["recorded_at_ms"] ?? 0)
      }))
    } catch {
      return this.listObservations(sessionId)
    }
  }
}

// ── Local `olmicro-serve` Loopback Bridge & `LocalSidecarRouter` (`QuarantineOnly` default) ──

export type LocalSidecarQuarantineState = "QuarantineOnly" | "Active"

export interface LocalOlmicroEndpointInfo {
  readonly baseUrl: string
  readonly checkpointDir?: string | undefined
  readonly weightBits?: 4 | 8 | 16 | undefined
  readonly ssmStateBits?: number | undefined
}

export interface LocalOlmicroHealthProbeResult {
  readonly ok: boolean
  readonly reachable: boolean
  readonly engine: string | null
  readonly model: string | null
  readonly weightBits: number | null
  readonly ssmStateBits: number | null
  readonly postTrainedHead: boolean
  readonly stepLatencyMs: number | null
  readonly admitStatus: OlmicroShipAdmitStatus
  readonly quarantineState: LocalSidecarQuarantineState
  readonly probeLatencyMs: number
  readonly reason?: string | undefined
}

const ACCEPTED_OLMICRO_ENGINES = new Set(["psionic-metal", "psionic-cuda", "olmicro-metal", "olmicro-cuda"])

const isLoopbackHttpUrl = (raw: string): boolean => {
  try {
    const parsed = new URL(raw.trim())
    if (parsed.protocol !== "http:") return false
    const host = parsed.hostname.toLowerCase()
    return host === "127.0.0.1" || host === "localhost" || host === "[::1]"
  } catch {
    return false
  }
}

/**
 * Probes a loopback `olmicro-serve` HTTP `/health` endpoint and enforces `#14272` hardware/checkpoint
 * invariants (`ssm_state_bits >= 32`, `post_trained_head === true`, `step_latency_ms <= 80 ms`,
 * `weight_bits in {4, 8, 16}`). Any raw base checkpoint or narrow SSM state stays quarantined.
 */
export const probeLocalOlmicroServeHealth = async (
  baseUrl: string,
  opts?: {
    readonly fetchFn?: typeof fetch | undefined
    readonly timeoutMs?: number | undefined
  }
): Promise<LocalOlmicroHealthProbeResult> => {
  const startedAt = typeof performance !== "undefined" ? performance.now() : Date.now()
  const elapsedMs = () =>
    Math.max(
      0,
      Math.round((typeof performance !== "undefined" ? performance.now() : Date.now()) - startedAt)
    )

  if (!isLoopbackHttpUrl(baseUrl)) {
    return {
      ok: false,
      reachable: false,
      engine: null,
      model: null,
      weightBits: null,
      ssmStateBits: null,
      postTrainedHead: false,
      stepLatencyMs: null,
      admitStatus: "shape",
      quarantineState: "QuarantineOnly",
      probeLatencyMs: elapsedMs(),
      reason: `Local olmicro-serve URL "${baseUrl}" must be a loopback http:// endpoint.`
    }
  }

  const cleanBase = baseUrl.trim().replace(/\/+$/, "").replace(/\/v1$/, "")
  const fetchImpl = opts?.fetchFn ?? fetch
  const timeoutMs = Math.max(50, Math.min(5_000, Math.round(opts?.timeoutMs ?? 500)))
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)

  try {
    const res = await fetchImpl(`${cleanBase}/health`, {
      method: "GET",
      signal: controller.signal
    })
    const probeLatencyMs = elapsedMs()
    if (!res.ok) {
      return {
        ok: false,
        reachable: true,
        engine: null,
        model: null,
        weightBits: null,
        ssmStateBits: null,
        postTrainedHead: false,
        stepLatencyMs: null,
        admitStatus: "shape",
        quarantineState: "QuarantineOnly",
        probeLatencyMs,
        reason: `Local olmicro-serve /health returned HTTP ${res.status}.`
      }
    }

    const body = (await res.json()) as Record<string, unknown>
    const status = typeof body["status"] === "string" ? body["status"] : ""
    const engine = typeof body["engine"] === "string" ? body["engine"] : null
    const model = typeof body["model"] === "string" ? body["model"] : null
    const weightBits =
      typeof body["weight_bits"] === "number" && Number.isFinite(body["weight_bits"])
        ? Math.round(body["weight_bits"])
        : null
    const ssmStateBits =
      typeof body["ssm_state_bits"] === "number" && Number.isFinite(body["ssm_state_bits"])
        ? Math.round(body["ssm_state_bits"])
        : 32
    const postTrainedHead = body["post_trained_head"] === true
    const stepLatencyMs =
      typeof body["step_latency_ms"] === "number" && Number.isFinite(body["step_latency_ms"])
        ? body["step_latency_ms"]
        : null

    let admitStatus: OlmicroShipAdmitStatus = "ok"
    let reason: string | undefined
    if (status !== "ok" || !engine || !ACCEPTED_OLMICRO_ENGINES.has(engine)) {
      admitStatus = "shape"
      reason = `Unexpected olmicro-serve status/engine (${status || "unknown"}/${engine ?? "unknown"}).`
    } else if (weightBits !== null && weightBits !== 4 && weightBits !== 8 && weightBits !== 16) {
      admitStatus = "shape"
      reason = `Unsupported Olmicro weight quantization (${weightBits}-bit).`
    } else if (ssmStateBits < 32) {
      admitStatus = "narrow_ssm_state_refused"
      reason = `Refused narrow GDN recurrent state (${ssmStateBits}-bit < 32-bit FP32 invariant).`
    } else if (!postTrainedHead) {
      admitStatus = "base_model_chat_refused"
      reason = "Raw base Olmicro checkpoint lacks post-trained sidecar head; locked to QuarantineOnly."
    } else if (stepLatencyMs !== null && stepLatencyMs > OLMICRO_MAX_STEP_LATENCY_MS) {
      admitStatus = "latency_or_memory_exceeded"
      reason = `Olmicro incremental step latency (${stepLatencyMs}ms) exceeded ${OLMICRO_MAX_STEP_LATENCY_MS}ms budget.`
    }

    return {
      ok: admitStatus === "ok",
      reachable: true,
      engine,
      model,
      weightBits,
      ssmStateBits,
      postTrainedHead,
      stepLatencyMs,
      admitStatus,
      quarantineState: admitStatus === "ok" ? "Active" : "QuarantineOnly",
      probeLatencyMs,
      ...(reason ? { reason } : {})
    }
  } catch {
    return {
      ok: false,
      reachable: false,
      engine: null,
      model: null,
      weightBits: null,
      ssmStateBits: null,
      postTrainedHead: false,
      stepLatencyMs: null,
      admitStatus: "shape",
      quarantineState: "QuarantineOnly",
      probeLatencyMs: elapsedMs(),
      reason: `Local olmicro-serve at ${cleanBase} is stopped or unreachable.`
    }
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Local Olmicro Layer-2 Sidecar Router (`LocalSidecarRouter`, #14272):
 * Pairs the `OlmicroShadowSidecarCoordinator` with on-disk checkpoint admission
 * (`inspectOlmicroCheckpointOnDisk`) and loopback `olmicro-serve` health probing,
 * defaulting strictly to `QuarantineOnly` / shadow mode until all 4 `Ch 274`
 * Quarantine gates and `>= 98%` schema validity pass.
 */
export class LocalSidecarRouter {
  readonly coordinator: OlmicroShadowSidecarCoordinator
  private readonly getEndpoint:
    | (() => LocalOlmicroEndpointInfo | null | Promise<LocalOlmicroEndpointInfo | null>)
    | undefined
  private readonly fetchFn: typeof fetch | undefined
  private readonly probeTimeoutMs: number

  constructor(options?: {
    readonly coordinator?: OlmicroShadowSidecarCoordinator | undefined
    readonly initialMode?: "off" | "shadow" | undefined
    readonly databasePath?: string | undefined
    readonly getLocalOlmicroEndpoint?:
      | (() => LocalOlmicroEndpointInfo | null | Promise<LocalOlmicroEndpointInfo | null>)
      | undefined
    readonly fetchFn?: typeof fetch | undefined
    readonly probeTimeoutMs?: number | undefined
  }) {
    this.coordinator =
      options?.coordinator ??
      new OlmicroShadowSidecarCoordinator({
        initialMode: options?.initialMode ?? "shadow",
        databasePath: options?.databasePath
      })
    this.getEndpoint = options?.getLocalOlmicroEndpoint
    this.fetchFn = options?.fetchFn
    this.probeTimeoutMs = options?.probeTimeoutMs ?? 500
  }

  getQuarantineState(role: OlmicroSidecarRole): LocalSidecarQuarantineState {
    return this.coordinator.getRoleEffectiveMode(role) === "active" ? "Active" : "QuarantineOnly"
  }

  inspectCheckpoint(
    checkpointDir: string,
    opts?: { readonly requestedSsmStateBits?: number | undefined }
  ): OlmicroCheckpointInspection {
    return inspectOlmicroCheckpointOnDisk(checkpointDir, opts)
  }

  async probeLocalRunner(): Promise<LocalOlmicroHealthProbeResult | null> {
    if (!this.getEndpoint) return null
    const ep = await Promise.resolve(this.getEndpoint()).catch(() => null)
    if (!ep) return null
    if (ep.checkpointDir) {
      const disk = inspectOlmicroCheckpointOnDisk(ep.checkpointDir, {
        requestedSsmStateBits: ep.ssmStateBits ?? 32
      })
      if (disk.admitStatus !== "ok") {
        return {
          ok: false,
          reachable: false,
          engine: null,
          model: path.basename(disk.checkpointDir),
          weightBits: ep.weightBits ?? null,
          ssmStateBits: disk.ssmStateBits,
          postTrainedHead: disk.hasPostTrainedSidecarHead,
          stepLatencyMs: null,
          admitStatus: disk.admitStatus,
          quarantineState: "QuarantineOnly",
          probeLatencyMs: 0,
          reason: `Checkpoint at ${disk.checkpointDir} refused (${disk.admitStatus}); staying in QuarantineOnly.`
        }
      }
    }
    return probeLocalOlmicroServeHealth(ep.baseUrl, {
      fetchFn: this.fetchFn,
      timeoutMs: this.probeTimeoutMs
    })
  }

  evaluateShadowRoute(params: {
    readonly sessionId: string
    readonly stepOrTurn: number
    readonly promptTokens: number
    readonly estimatedFilesToTouch: number
    readonly isAuxiliarySystemOneTask: boolean
    readonly requiresMultiRepoOrDeepRefactor: boolean
    readonly offlineLocalOnlyMode: boolean
    readonly localOlmicroHealthy: boolean
    readonly localInklingHealthy: boolean
    readonly actualRoutedTier?: string | undefined
  }): MultiTierRouteDecision {
    const decision = evaluateCalibratedMultiTierRoute(params)
    const mode = this.coordinator.getRoleEffectiveMode("router_rescue")
    this.coordinator.recordObservation({
      sessionId: params.sessionId,
      role: "router_rescue",
      mode,
      stepOrTurn: params.stepOrTurn,
      summary: `shadow_route=${decision.chosenTier}${params.actualRoutedTier ? ` (actual=${params.actualRoutedTier})` : ""}`,
      prediction: {
        chosenTier: decision.chosenTier,
        reason: decision.reason,
        scores: decision.scores,
        ...(params.actualRoutedTier ? { actualRoutedTier: params.actualRoutedTier } : {})
      }
    })
    return decision
  }
}

export interface ForensicTrajectoryReplayResult {
  readonly sessionId: string
  readonly totalSteps: number
  readonly firstReadyToEditStep: number | null
  readonly firstScopeCreepStep: number | null
  readonly predictions: ReadonlyArray<TrajectorySupervisorPrediction>
}

/**
 * Replays a recorded coding trajectory through Role B (`stepInterval = 3`) deterministically.
 */
export const replaySessionTrajectory = (params: {
  readonly sessionId: string
  readonly immutableUserGoal: string
  readonly steps: ReadonlyArray<TrajectoryToolStepInput>
  readonly stepInterval?: number | undefined
}): ForensicTrajectoryReplayResult => {
  const interval = Math.max(1, params.stepInterval ?? 3)
  let editEpoch = 0
  let targetFoundAtStep: number | null = null
  const viewedSet = new Set<string>()
  const predictions: Array<TrajectorySupervisorPrediction> = []
  let firstReadyToEditStep: number | null = null
  let firstScopeCreepStep: number | null = null

  for (let i = 0; i < params.steps.length; i++) {
    const step = params.steps[i]!
    if (step.mutatedWorkspace) {
      editEpoch += 1
    } else {
      viewedSet.add(step.targetPathOrCmd.split(":")[0] ?? step.targetPathOrCmd)
    }
    if (step.matchedGoalTarget && targetFoundAtStep === null) {
      targetFoundAtStep = step.stepNumber
    }

    if (step.stepNumber % interval === 0) {
      const pred = evaluateTrajectorySupervisorStep({
        immutableUserGoal: params.immutableUserGoal,
        stepNumber: step.stepNumber,
        editEpoch,
        targetFoundAtStep,
        recentSteps: params.steps.slice(0, i + 1),
        distinctFilesViewed: [...viewedSet]
      })
      predictions.push(pred)
      if (pred.topLabel === "ready_to_edit" && firstReadyToEditStep === null) {
        firstReadyToEditStep = pred.stepNumber
      }
      if (pred.topLabel === "scope_creep" && firstScopeCreepStep === null) {
        firstScopeCreepStep = pred.stepNumber
      }
    }
  }

  return {
    sessionId: params.sessionId,
    totalSteps: params.steps.length,
    firstReadyToEditStep,
    firstScopeCreepStep,
    predictions
  }
}

/**
 * Reconstructs the forensic `ses_dcfd6918cffeLUmlyjCY3nA2lD` Phase-0 trace (`#6`..`#36`) documented
 * in `docs/audits/2026-12-01-inkling-2-mini-loop-audit.md` (target `cp_turn_info_text` + `Message.ts`
 * located at step `#18`, followed by Convex `turnEvents.ts` / `BareConvexSync.ts` over-scoping).
 */
export const buildForensicInklingLoopBenchmarkTrace = (): {
  readonly sessionId: string
  readonly immutableUserGoal: string
  readonly steps: ReadonlyArray<TrajectoryToolStepInput>
} => {
  const goal =
    "find in the previous version of our desktop app how we rendered the model name and tok/s under message, pull that into the bare app, and push to main"
  const steps: Array<TrajectoryToolStepInput> = []
  const rawTargets: ReadonlyArray<{ readonly cmd: string; readonly matched?: boolean }> = [
    { cmd: "git log --oneline -n 10", matched: false },
    { cmd: "rg -n 'tok/s' apps/openagents-desktop/", matched: true },
    { cmd: "sed -n '1,120p' apps/openagents-desktop/page/models.coax", matched: true },
    { cmd: "sed -n '200,320p' apps/openagents-desktop/page/conversation.coax", matched: true },
    { cmd: "rg -n 'cp_turn_info_text' apps/openagents-desktop/", matched: true },
    { cmd: "sed -n '1,140p' web/src/ui/ai/Message.ts", matched: true }, // step 6..18: target located!
    { cmd: "sed -n '140,260p' web/src/ui/ai/Message.ts", matched: true },
    { cmd: "rg -n 'decodeMs|tok/s' web/src/client/BareApp.ts", matched: true },
    { cmd: "sed -n '660,720p' web/src/client/BareApp.ts", matched: true },
    { cmd: "sed -n '920,1000p' web/src/client/BareApp.ts", matched: true },
    { cmd: "sed -n '3850,3920p' web/src/client/BareApp.ts", matched: true },
    { cmd: "sed -n '400,520p' apps/openagents-desktop/page/conversation.coax", matched: true }, // step 12
    { cmd: "sed -n '1,90p' convex/turnEvents.ts", matched: false },
    { cmd: "sed -n '90,200p' convex/turnEvents.ts", matched: false },
    { cmd: "sed -n '1,120p' convex/schema.ts", matched: false },
    { cmd: "sed -n '30,120p' web/src/client/services/BareConvexSync.ts", matched: false },
    { cmd: "sed -n '588,700p' web/src/client/services/BareConvexSync.ts", matched: false },
    { cmd: "sed -n '480,560p' apps/openagents-desktop/page/models.coax", matched: true }, // step 18: exact legacy rendering confirmed!
    { cmd: "sed -n '600,720p' web/src/client/services/BareConvexSync.ts", matched: false },
    { cmd: "sed -n '700,790p' web/src/client/services/BareConvexSync.ts", matched: false },
    { cmd: "sed -n '1,120p' convex/conversations.ts", matched: false },
    { cmd: "sed -n '30,80p' web/src/client/services/BareConvexSync.ts", matched: false },
    { cmd: "sed -n '720,800p' web/src/client/services/BareConvexSync.ts", matched: false },
    { cmd: "sed -n '1,100p' apps/desktop/linux/main.c", matched: false }, // step 24: clear scope creep!
    { cmd: "sed -n '1,100p' apps/desktop/windows/main.c", matched: false },
    { cmd: "sed -n '600,720p' web/src/client/services/BareConvexSync.ts", matched: false },
    { cmd: "sed -n '588,700p' web/src/client/services/BareConvexSync.ts", matched: false },
    { cmd: "sed -n '30,120p' web/src/client/services/BareConvexSync.ts", matched: false },
    { cmd: "sed -n '600,720p' web/src/client/services/BareConvexSync.ts", matched: false },
    { cmd: "sed -n '720,800p' web/src/client/services/BareConvexSync.ts", matched: false }
  ]

  rawTargets.forEach((entry, idx) => {
    steps.push({
      stepNumber: idx + 1,
      tool: "shell",
      targetPathOrCmd: entry.cmd,
      mutatedWorkspace: false,
      matchedGoalTarget: entry.matched === true && idx + 1 === 18
    })
  })

  return {
    sessionId: "ses_dcfd6918cffeLUmlyjCY3nA2lD",
    immutableUserGoal: goal,
    steps
  }
}

export class OlmicroSidecarCoordinatorService extends Context.Service<
  OlmicroSidecarCoordinatorService,
  OlmicroShadowSidecarCoordinator
>()("@openagentsinc/agent/OlmicroSidecarCoordinatorService") {}

/**
 * Builds a scoped Effect `Layer` providing `OlmicroSidecarCoordinatorService`,
 * closing its SQLite shadow telemetry database automatically on `Scope` close (#14499).
 */
export const makeOlmicroSidecarCoordinatorLayer = (
  options?: ConstructorParameters<typeof OlmicroShadowSidecarCoordinator>[0]
): Layer.Layer<OlmicroSidecarCoordinatorService> =>
  Layer.effect(
    OlmicroSidecarCoordinatorService,
    Effect.acquireRelease(
      Effect.sync(() => new OlmicroShadowSidecarCoordinator(options)),
      (coordinator) =>
        Effect.sync(() => {
          coordinator.close()
        })
    )
  )
