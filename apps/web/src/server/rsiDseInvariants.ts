/**
 * OpenAgents RSI D6 (#14610) — DSE 6 Acceptance Invariants, L-A Bounded Reflection
 * (`bounded_reflection.v1`), L-D ReAnchor Numeric Policy Tuning (`reanchor_coord_cv.v1`),
 * and Automatic Plateau Escalation (`L-A`/`L-D` -> `L-C` -> `L-E` -> `L-F`).
 *
 * Pure Effect v4.2.0 module (`0` `Date.now()`, `0` `JSON.parse`, `0` `*Unsafe`, `0` `process.env`).
 */
import type { CutoffDecisionKind } from "@openagentsinc/shared/autonomous-substrate.ts"
import type { AssistantHabitFlag } from "@openagentsinc/shared/colleague-communication.ts"
import {
  admitRsiDseInvariants,
  computeRsiExpectedLossMicros,
  escalateRsiPlateauLever,
  isValidRsiLowerSha256,
  RSI_TEXT_POLICY_PLATEAU_LIMIT,
  type RsiDseInvariantsPolicyDecision,
  type RsiFailureCode,
  type RsiLeverKind,
  type RsiOptimizerKind,
  type RsiRungVerdict,
  selectNextRsiLever
} from "@openagentsinc/shared/rsi-service.ts"
import { canonicalJsonString, sha256Hex } from "./RsiBenchmarkSynthesizer.ts"
import {
  parseFailureCode,
  pickBoolean,
  pickNumber,
  pickString,
  type RsiBoundedReflectionCandidate,
  type RsiReanchorDecisionSettings,
  type RsiReanchorPolicyCandidate,
  type StoredRsiDseEvidence,
  type StoredRsiExperimentState,
  type StoredRsiLoopRecord
} from "./rsiLoopState.ts"

const VALID_ASSISTANT_HABIT_FLAGS: ReadonlySet<AssistantHabitFlag> = new Set([
  "recap",
  "group_decision",
  "reflexive_holdoff"
])

const asObj = (value: unknown): Readonly<Record<string, unknown>> =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Readonly<Record<string, unknown>>)
    : {}

export const parseAssistantHabitFlags = (raw: unknown): ReadonlyArray<AssistantHabitFlag> => {
  if (!Array.isArray(raw)) return []
  const out: Array<AssistantHabitFlag> = []
  for (const item of raw) {
    if (
      typeof item === "string" &&
      VALID_ASSISTANT_HABIT_FLAGS.has(item as AssistantHabitFlag) &&
      !out.includes(item as AssistantHabitFlag)
    ) {
      out.push(item as AssistantHabitFlag)
    }
  }
  return out
}

export const resolveHonestOptimizerForLever = (
  lever: RsiLeverKind,
  requested?: unknown
): RsiOptimizerKind => {
  switch (lever) {
    case "L-A_prompt_context":
      return "bounded_reflection.v1"
    case "L-B_skill_tool_recipe":
      return requested === "code_patch.v1" || requested === "code_patch_v1"
        ? "code_patch.v1"
        : "bounded_reflection.v1"
    case "L-C_repo_code_harness":
      return "code_patch.v1"
    case "L-D_operator_policy":
      return "reanchor_coord_cv.v1"
    case "L-E_exact_authority_core":
      return "classe.v1"
    case "L-F_sovereign_lora":
      return "lora.v1"
  }
}

const isPresentArtifactComponent = (value: unknown): boolean => {
  if (value === null || value === undefined) return false
  if (typeof value === "string") return value.trim().length > 0
  if (Array.isArray(value)) return value.length > 0
  if (typeof value === "object") return Object.keys(value as Record<string, unknown>).length > 0
  return true
}

export const computeFullCompiledArtifactId = (manifest: {
  readonly signatures: unknown
  readonly promptOrRubric: unknown
  readonly decisionSettings: unknown
  readonly calibrationMap: unknown
}): { readonly compiledArtifactId: string; readonly coversFullArtifact: boolean } => {
  if (
    !isPresentArtifactComponent(manifest.signatures) ||
    !isPresentArtifactComponent(manifest.promptOrRubric) ||
    !isPresentArtifactComponent(manifest.decisionSettings) ||
    !isPresentArtifactComponent(manifest.calibrationMap)
  ) {
    return { compiledArtifactId: "", coversFullArtifact: false }
  }
  const digest = sha256Hex(
    canonicalJsonString({
      signatures: manifest.signatures,
      promptOrRubric: manifest.promptOrRubric,
      decisionSettings: manifest.decisionSettings,
      calibrationMap: manifest.calibrationMap
    })
  )
  return {
    compiledArtifactId: `dse_art_${digest.slice(0, 32)}`,
    coversFullArtifact: true
  }
}

const MAX_BOUNDED_REFLECTION_PATCH_CHARS = 2048
const MAX_BOUNDED_REFLECTION_ROUNDS = 5

const buildReflectionDirectives = (
  firstBadSeq: number,
  failureCode: RsiFailureCode | null,
  habitFlags: ReadonlyArray<AssistantHabitFlag>
): ReadonlyArray<string> => {
  const directives: Array<string> = []
  if (failureCode !== null) {
    directives.push(`anchor_before_seq_${firstBadSeq}:mitigate_${failureCode.toLowerCase()}`)
  }
  for (const flag of habitFlags) {
    if (flag === "recap") {
      directives.push("suppress_redundant_recap_preamble")
    } else if (flag === "group_decision") {
      directives.push("avoid_committee_deferral_when_actionable")
    } else if (flag === "reflexive_holdoff") {
      directives.push("respond_directly_without_reflexive_holdoff")
    }
  }
  return directives
}

export const buildBoundedReflectionCandidate = (
  raw: Readonly<Record<string, unknown>>,
  fallbackFailureCode: RsiFailureCode | null,
  fallbackDatasetRev: string
):
  | { readonly ok: true; readonly candidate: RsiBoundedReflectionCandidate }
  | { readonly ok: false; readonly message: string } => {
  const firstBadSeq = Math.trunc(pickNumber(raw, "first_bad_seq", "firstBadSeq") ?? 0)
  if (firstBadSeq < 0) {
    return { ok: false, message: "Bounded reflection requires non-negative 'first_bad_seq'." }
  }
  const failureCode =
    parseFailureCode(raw["failure_code"] ?? raw["failureCode"]) ?? fallbackFailureCode
  const assistantHabitFlags = parseAssistantHabitFlags(
    raw["assistant_habit_flags"] ?? raw["assistantHabitFlags"]
  )
  if (failureCode === null && assistantHabitFlags.length === 0) {
    return {
      ok: false,
      message:
        "L-A bounded reflection requires structured diagnostics (F1-F10 failure_code and/or assistant_habit_flags)."
    }
  }

  const rawSigs = raw["target_signatures"] ?? raw["targetSignatures"] ?? raw["signatures"]
  const targetSignatures = Array.isArray(rawSigs)
    ? rawSigs.filter((s): s is string => typeof s === "string" && s.trim().length > 0).map((s) => s.trim())
    : []
  if (targetSignatures.length === 0) {
    return { ok: false, message: "L-A bounded reflection requires non-empty 'target_signatures'." }
  }

  const promptOrRubricPatch =
    pickString(raw, "prompt_or_rubric_patch", "promptOrRubricPatch", "prompt_or_rubric") ?? ""
  if (
    promptOrRubricPatch.length === 0 ||
    promptOrRubricPatch.length > MAX_BOUNDED_REFLECTION_PATCH_CHARS
  ) {
    return {
      ok: false,
      message: `L-A bounded reflection 'prompt_or_rubric_patch' must be 1..${MAX_BOUNDED_REFLECTION_PATCH_CHARS} chars.`
    }
  }

  const maxReflectionRounds = Math.min(
    MAX_BOUNDED_REFLECTION_ROUNDS,
    Math.max(1, Math.trunc(pickNumber(raw, "max_reflection_rounds", "maxReflectionRounds") ?? 3))
  )
  const reflectionRound = Math.trunc(pickNumber(raw, "reflection_round", "reflectionRound") ?? 1)
  if (reflectionRound < 1 || reflectionRound > maxReflectionRounds) {
    return {
      ok: false,
      message: `L-A bounded reflection 'reflection_round' (${reflectionRound}) exceeds bounded budget 1..${maxReflectionRounds}.`
    }
  }

  const decisionSettings =
    raw["decision_settings"] ??
    raw["decisionSettings"] ??
    pickString(raw, "decision_settings_digest", "decisionSettingsDigest")
  const calibrationMap =
    raw["calibration_map"] ??
    raw["calibrationMap"] ??
    pickString(raw, "calibration_map_digest", "calibrationMapDigest")

  const compiled = computeFullCompiledArtifactId({
    signatures: targetSignatures,
    promptOrRubric: promptOrRubricPatch,
    decisionSettings,
    calibrationMap
  })
  if (!compiled.coversFullArtifact) {
    return {
      ok: false,
      message:
        "L-A bounded reflection compiled artifact must cover signatures, prompt/rubric, decision_settings, and calibration_map."
    }
  }

  const datasetRev = pickString(raw, "dataset_rev", "datasetRev") ?? fallbackDatasetRev

  return {
    ok: true,
    candidate: {
      optimizerKind: "bounded_reflection.v1",
      firstBadSeq,
      failureCode,
      assistantHabitFlags,
      targetSignatures,
      promptOrRubricPatch,
      directives: buildReflectionDirectives(firstBadSeq, failureCode, assistantHabitFlags),
      reflectionRound,
      maxReflectionRounds,
      compiledArtifactId: compiled.compiledArtifactId,
      coversFullArtifact: true,
      datasetRev
    }
  }
}

export const buildReanchorPolicyCandidate = (
  raw: Readonly<Record<string, unknown>>,
  fallbackDatasetRev: string
):
  | { readonly ok: true; readonly candidate: RsiReanchorPolicyCandidate }
  | { readonly ok: false; readonly message: string } => {
  const rawSigs = raw["target_signatures"] ?? raw["targetSignatures"] ?? raw["signatures"]
  const targetSignatures = Array.isArray(rawSigs)
    ? rawSigs.filter((s): s is string => typeof s === "string" && s.trim().length > 0).map((s) => s.trim())
    : []
  if (targetSignatures.length === 0) {
    return { ok: false, message: "L-D ReAnchor requires non-empty 'target_signatures'." }
  }

  const promptOrRubricDigest =
    pickString(raw, "prompt_or_rubric_digest", "promptOrRubricDigest", "prompt_or_rubric") ?? ""
  if (promptOrRubricDigest.length === 0) {
    return {
      ok: false,
      message:
        "L-D ReAnchor requires pinned 'prompt_or_rubric_digest' (thresholds tune without mutating wording)."
    }
  }

  const rawSettings = raw["decision_settings"] ?? raw["decisionSettings"]
  if (!rawSettings || typeof rawSettings !== "object" || Array.isArray(rawSettings)) {
    return { ok: false, message: "L-D ReAnchor requires structured numeric 'decision_settings'." }
  }
  const settingsObj = rawSettings as Record<string, unknown>
  const rawThresholds = settingsObj["thresholds"]
  const thresholds: Record<string, number> = {}
  if (rawThresholds && typeof rawThresholds === "object" && !Array.isArray(rawThresholds)) {
    for (const [k, v] of Object.entries(rawThresholds as Record<string, unknown>)) {
      if (typeof v !== "number" || !Number.isFinite(v) || v < 0 || v > 1) {
        return {
          ok: false,
          message: `L-D ReAnchor threshold '${k}' must be a finite probability in [0, 1].`
        }
      }
      thresholds[k] = v
    }
  }

  let cuts: Record<string, ReadonlyArray<number>> | undefined
  const rawCuts = settingsObj["cuts"]
  if (rawCuts && typeof rawCuts === "object" && !Array.isArray(rawCuts)) {
    cuts = {}
    for (const [k, v] of Object.entries(rawCuts as Record<string, unknown>)) {
      if (!Array.isArray(v) || v.length === 0) {
        return { ok: false, message: `L-D ReAnchor cuts '${k}' must be a non-empty ascending array.` }
      }
      const parsedCuts: Array<number> = []
      let prev = -1
      for (const c of v) {
        if (typeof c !== "number" || !Number.isFinite(c) || c < 0 || c > 1 || c <= prev) {
          return {
            ok: false,
            message: `L-D ReAnchor cuts '${k}' must be strictly ascending within [0, 1].`
          }
        }
        parsedCuts.push(c)
        prev = c
      }
      cuts[k] = parsedCuts
    }
  }

  const silenceBackoffMultiplier = pickNumber(
    settingsObj,
    "silence_backoff_multiplier",
    "silenceBackoffMultiplier"
  )
  if (silenceBackoffMultiplier !== undefined && silenceBackoffMultiplier < 1) {
    return { ok: false, message: "L-D ReAnchor 'silence_backoff_multiplier' must be >= 1.0." }
  }

  let choiceWeights: Record<string, number> | undefined
  const rawWeights = settingsObj["choice_weights"] ?? settingsObj["choiceWeights"]
  if (rawWeights && typeof rawWeights === "object" && !Array.isArray(rawWeights)) {
    choiceWeights = {}
    for (const [k, v] of Object.entries(rawWeights as Record<string, unknown>)) {
      if (typeof v !== "number" || !Number.isFinite(v) || v <= 0) {
        return { ok: false, message: `L-D ReAnchor choice weight '${k}' must be > 0.` }
      }
      choiceWeights[k] = v
    }
  }

  if (
    Object.keys(thresholds).length === 0 &&
    (!cuts || Object.keys(cuts).length === 0) &&
    silenceBackoffMultiplier === undefined &&
    (!choiceWeights || Object.keys(choiceWeights).length === 0)
  ) {
    return {
      ok: false,
      message:
        "L-D ReAnchor 'decision_settings' must specify at least one numeric threshold, cut, backoff, or choice weight."
    }
  }

  const decisionSettings: RsiReanchorDecisionSettings = {
    thresholds,
    ...(cuts !== undefined ? { cuts } : {}),
    ...(silenceBackoffMultiplier !== undefined ? { silenceBackoffMultiplier } : {}),
    ...(choiceWeights !== undefined ? { choiceWeights } : {})
  }

  const calibrationMapDigest =
    pickString(raw, "calibration_map_digest", "calibrationMapDigest") ??
    (isPresentArtifactComponent(raw["calibration_map"] ?? raw["calibrationMap"])
      ? sha256Hex(canonicalJsonString(raw["calibration_map"] ?? raw["calibrationMap"]))
      : "")
  if (calibrationMapDigest.length === 0) {
    return {
      ok: false,
      message: "L-D ReAnchor requires pinned 'calibration_map_digest' (or 'calibration_map')."
    }
  }

  const cvFolds = Math.trunc(pickNumber(raw, "cv_folds", "cvFolds") ?? 5)
  if (cvFolds < 2) {
    return { ok: false, message: "L-D ReAnchor requires held-out group CV ('cv_folds >= 2')." }
  }

  const compiled = computeFullCompiledArtifactId({
    signatures: targetSignatures,
    promptOrRubric: promptOrRubricDigest,
    decisionSettings,
    calibrationMap: calibrationMapDigest
  })
  if (!compiled.coversFullArtifact) {
    return {
      ok: false,
      message:
        "L-D ReAnchor compiled artifact must cover signatures, prompt/rubric, decision_settings, and calibration_map."
    }
  }

  const datasetRev = pickString(raw, "dataset_rev", "datasetRev") ?? fallbackDatasetRev

  return {
    ok: true,
    candidate: {
      optimizerKind: "reanchor_coord_cv.v1",
      targetSignatures,
      promptOrRubricDigest,
      decisionSettings,
      calibrationMapDigest,
      cvFolds,
      compiledArtifactId: compiled.compiledArtifactId,
      coversFullArtifact: true,
      datasetRev
    }
  }
}

export interface RsiResolvedLeverRecommendation {
  readonly lever: RsiLeverKind | null
  readonly halted: boolean
  readonly escalated: boolean
  readonly escalatedFromLever: RsiLeverKind | null
  readonly lastLever: RsiLeverKind | null
  readonly textPolicyPlateauStreak: number
  readonly leverPlateauStreak: number
  readonly plateauEscalationLimit: number
}

export const resolveRecommendedLeverWithPlateau = (params: {
  readonly rec: StoredRsiLoopRecord
  readonly cutoff: CutoffDecisionKind
  readonly failureCode: RsiFailureCode | null
  readonly overrideDevPlateauStreak?: number | undefined
}): RsiResolvedLeverRecommendation => {
  const { rec, cutoff, failureCode, overrideDevPlateauStreak } = params
  const allowCodeLever = rec.spec.allowedLevers.includes("L-C_repo_code_harness")
  const allowAuthorityLever = rec.spec.allowedLevers.includes("L-E_exact_authority_core")
  const allowLoraLever = rec.spec.allowedLevers.includes("L-F_sovereign_lora")
  const lastLever = rec.lastLever ?? null
  const textPolicyPlateauStreak = rec.textPolicyPlateauStreak ?? 0
  const leverPlateauStreak = rec.leverPlateauStreak ?? 0
  const plateauEscalationLimit =
    rec.plateauEscalationLimit !== undefined && rec.plateauEscalationLimit > 0
      ? rec.plateauEscalationLimit
      : RSI_TEXT_POLICY_PLATEAU_LIMIT

  const baseDecision = selectNextRsiLever({
    failureCode,
    devPlateauStreak: overrideDevPlateauStreak ?? rec.devPlateauStreak,
    cutoff,
    allowCodeLever,
    allowAuthorityLever,
    allowLoraLever
  })
  if (baseDecision.halted) {
    return {
      lever: null,
      halted: true,
      escalated: false,
      escalatedFromLever: null,
      lastLever,
      textPolicyPlateauStreak,
      leverPlateauStreak,
      plateauEscalationLimit
    }
  }

  if (lastLever !== null) {
    const isTextOrPolicy =
      lastLever === "L-A_prompt_context" || lastLever === "L-D_operator_policy"
    const effectiveStreak = isTextOrPolicy ? textPolicyPlateauStreak : leverPlateauStreak
    const escalation = escalateRsiPlateauLever({
      currentLever: lastLever,
      consecutiveNonPromoting: effectiveStreak,
      plateauThreshold: plateauEscalationLimit,
      cutoff,
      allowCodeLever,
      allowAuthorityLever,
      allowLoraLever
    })
    if (escalation.halted) {
      return {
        lever: null,
        halted: true,
        escalated: false,
        escalatedFromLever: null,
        lastLever,
        textPolicyPlateauStreak,
        leverPlateauStreak,
        plateauEscalationLimit
      }
    }
    if (
      escalation.escalated &&
      escalation.lever !== null &&
      rec.spec.allowedLevers.includes(escalation.lever)
    ) {
      return {
        lever: escalation.lever,
        halted: false,
        escalated: true,
        escalatedFromLever: lastLever,
        lastLever,
        textPolicyPlateauStreak,
        leverPlateauStreak,
        plateauEscalationLimit
      }
    }
  }

  const chosen: RsiLeverKind | null =
    baseDecision.lever !== null && rec.spec.allowedLevers.includes(baseDecision.lever)
      ? baseDecision.lever
      : (rec.spec.allowedLevers[0] ?? null)

  return {
    lever: chosen,
    halted: false,
    escalated: false,
    escalatedFromLever: null,
    lastLever,
    textPolicyPlateauStreak,
    leverPlateauStreak,
    plateauEscalationLimit
  }
}

export const extractCostEvidenceFromInput = (
  input: Readonly<Record<string, unknown>>,
  championScoreBps: number,
  candidateScoreBps: number
): {
  readonly provided: boolean
  readonly explicitNegative: boolean
  readonly championExpectedLossMicros: number | null
  readonly candidateExpectedLossMicros: number | null
} => {
  const explicitHasCost = pickBoolean(input, "has_cost_evidence", "hasCostEvidence")
  if (explicitHasCost === false) {
    return {
      provided: false,
      explicitNegative: true,
      championExpectedLossMicros: null,
      candidateExpectedLossMicros: null
    }
  }
  const nestedRaw =
    input["cost_evidence"] ??
    input["costEvidence"] ??
    input["expected_loss_evidence"] ??
    input["expectedLossEvidence"]
  const src: Readonly<Record<string, unknown>> =
    nestedRaw && typeof nestedRaw === "object" && !Array.isArray(nestedRaw)
      ? (nestedRaw as Readonly<Record<string, unknown>>)
      : input

  const directChamp = pickNumber(
    src,
    "champion_expected_loss_micros",
    "championExpectedLossMicros",
    "baseline_expected_loss_micros",
    "baselineExpectedLossMicros"
  )
  const directCand = pickNumber(
    src,
    "candidate_expected_loss_micros",
    "candidateExpectedLossMicros"
  )
  if (directChamp !== undefined && directCand !== undefined) {
    return {
      provided: true,
      explicitNegative: false,
      championExpectedLossMicros: Math.trunc(directChamp),
      candidateExpectedLossMicros: Math.trunc(directCand)
    }
  }

  const champCost = pickNumber(src, "champion_cost_usd_micros", "championCostUsdMicros")
  const candCost = pickNumber(src, "candidate_cost_usd_micros", "candidateCostUsdMicros")
  const champLat = pickNumber(src, "champion_p95_latency_ms", "championP95LatencyMs")
  const candLat = pickNumber(src, "candidate_p95_latency_ms", "candidateP95LatencyMs")
  if (
    champCost !== undefined &&
    candCost !== undefined &&
    champLat !== undefined &&
    candLat !== undefined
  ) {
    return {
      provided: true,
      explicitNegative: false,
      championExpectedLossMicros: computeRsiExpectedLossMicros({
        costUsdMicros: champCost,
        p95LatencyMs: champLat,
        scoreBps: championScoreBps
      }),
      candidateExpectedLossMicros: computeRsiExpectedLossMicros({
        costUsdMicros: candCost,
        p95LatencyMs: candLat,
        scoreBps: candidateScoreBps
      })
    }
  }

  return {
    provided: false,
    explicitNegative: false,
    championExpectedLossMicros: null,
    candidateExpectedLossMicros: null
  }
}

export const buildClaimDseEvidenceFromInput = (params: {
  readonly input: Readonly<Record<string, unknown>>
  readonly selectedLever: RsiLeverKind
  readonly failureCode: RsiFailureCode | null
  readonly baseChampBps: number
}):
  | { readonly ok: true; readonly dse: StoredRsiDseEvidence }
  | { readonly ok: false; readonly message: string } => {
  const { input, selectedLever, failureCode, baseChampBps } = params

  let reflectionCandidate: RsiBoundedReflectionCandidate | null = null
  let reanchorCandidate: RsiReanchorPolicyCandidate | null = null
  const rawReflection =
    input["reflection"] ?? input["bounded_reflection"] ?? input["boundedReflection"]
  if (rawReflection && typeof rawReflection === "object" && !Array.isArray(rawReflection)) {
    if (selectedLever !== "L-A_prompt_context" && selectedLever !== "L-B_skill_tool_recipe") {
      return {
        ok: false,
        message: `Bounded reflection payloads require lever L-A_prompt_context or L-B_skill_tool_recipe (got '${selectedLever}').`
      }
    }
    const built = buildBoundedReflectionCandidate(
      asObj(rawReflection),
      failureCode,
      pickString(input, "dataset_rev", "datasetRev") ?? ""
    )
    if (!built.ok) return built
    reflectionCandidate = built.candidate
  }

  const rawReanchor = input["reanchor"] ?? input["reanchor_policy"] ?? input["reanchorPolicy"]
  if (rawReanchor && typeof rawReanchor === "object" && !Array.isArray(rawReanchor)) {
    if (selectedLever !== "L-D_operator_policy") {
      return {
        ok: false,
        message: `ReAnchor numeric policy payloads require lever L-D_operator_policy (got '${selectedLever}').`
      }
    }
    const built = buildReanchorPolicyCandidate(
      asObj(rawReanchor),
      pickString(input, "dataset_rev", "datasetRev") ?? ""
    )
    if (!built.ok) return built
    reanchorCandidate = built.candidate
  }

  const executedOptimizerKind = resolveHonestOptimizerForLever(
    selectedLever,
    input["executed_optimizer_kind"] ??
      input["executedOptimizerKind"] ??
      input["optimizer_kind"] ??
      input["optimizerKind"]
  )
  const hasExplicitClaimedOpt =
    "optimizer_kind" in input ||
    "optimizerKind" in input ||
    "claimed_optimizer_kind" in input ||
    "claimedOptimizerKind" in input
  const rawClaimedOpt =
    input["claimed_optimizer_kind"] ??
    input["claimedOptimizerKind"] ??
    input["optimizer_kind"] ??
    input["optimizerKind"]
  const claimedOptimizerRaw = hasExplicitClaimedOpt
    ? typeof rawClaimedOpt === "string"
      ? rawClaimedOpt.trim()
      : ""
    : executedOptimizerKind

  const rawArtifactManifest = input["artifact_manifest"] ?? input["artifactManifest"]
  const computedFromManifest =
    rawArtifactManifest && typeof rawArtifactManifest === "object" && !Array.isArray(rawArtifactManifest)
      ? computeFullCompiledArtifactId({
          signatures:
            asObj(rawArtifactManifest)["signatures"] ??
            asObj(rawArtifactManifest)["target_signatures"] ??
            asObj(rawArtifactManifest)["targetSignatures"],
          promptOrRubric:
            asObj(rawArtifactManifest)["prompt_or_rubric"] ??
            asObj(rawArtifactManifest)["promptOrRubric"] ??
            asObj(rawArtifactManifest)["prompt_or_rubric_digest"],
          decisionSettings:
            asObj(rawArtifactManifest)["decision_settings"] ??
            asObj(rawArtifactManifest)["decisionSettings"],
          calibrationMap:
            asObj(rawArtifactManifest)["calibration_map"] ??
            asObj(rawArtifactManifest)["calibrationMap"] ??
            asObj(rawArtifactManifest)["calibration_map_digest"]
        })
      : null

  const explicitCompiledId = pickString(input, "compiled_artifact_id", "compiledArtifactId")
  const compiledArtifactId =
    reflectionCandidate?.compiledArtifactId ??
    reanchorCandidate?.compiledArtifactId ??
    computedFromManifest?.compiledArtifactId ??
    explicitCompiledId ??
    ""
  const coversFullArtifact =
    pickBoolean(input, "covers_full_artifact", "coversFullArtifact") ??
    (reflectionCandidate !== null ||
      reanchorCandidate !== null ||
      (computedFromManifest?.coversFullArtifact ?? explicitCompiledId !== undefined))

  const datasetRev =
    reflectionCandidate?.datasetRev ||
    reanchorCandidate?.datasetRev ||
    pickString(input, "dataset_rev", "datasetRev") ||
    ""

  const claimCost = extractCostEvidenceFromInput(input, baseChampBps, baseChampBps)

  return {
    ok: true,
    dse: {
      compiledArtifactId,
      coversFullArtifact,
      datasetRev,
      claimedOptimizerRaw,
      executedOptimizerKind,
      hasCostEvidence: claimCost.provided,
      championExpectedLossMicros: claimCost.championExpectedLossMicros,
      candidateExpectedLossMicros: claimCost.candidateExpectedLossMicros,
      trainSplitSha256: null,
      holdoutSplitSha256: null,
      holdoutDistinctOverride: null,
      hasSealedHoldoutOverride: null,
      reflectionCandidate,
      reanchorCandidate
    }
  }
}

export const mergeRungDseEvidence = (
  dse: StoredRsiDseEvidence | undefined,
  input: Readonly<Record<string, unknown>>,
  championScoreBps: number,
  candidateScoreBps: number
): void => {
  if (!dse) return
  const rungCost = extractCostEvidenceFromInput(input, championScoreBps, candidateScoreBps)
  if (rungCost.explicitNegative) {
    dse.hasCostEvidence = false
    dse.championExpectedLossMicros = null
    dse.candidateExpectedLossMicros = null
  } else if (rungCost.provided) {
    dse.hasCostEvidence = true
    dse.championExpectedLossMicros = rungCost.championExpectedLossMicros
    dse.candidateExpectedLossMicros = rungCost.candidateExpectedLossMicros
  }
  const rungTrainSha = pickString(input, "train_split_sha256", "trainSplitSha256", "dev_split_sha256")
  const rungHoldoutSha = pickString(
    input,
    "holdout_split_sha256",
    "holdoutSplitSha256",
    "confirm_split_sha256"
  )
  if (rungTrainSha !== undefined) dse.trainSplitSha256 = rungTrainSha
  if (rungHoldoutSha !== undefined) dse.holdoutSplitSha256 = rungHoldoutSha
  const rungDistinct = pickBoolean(input, "holdout_distinct_from_train", "holdoutDistinctFromTrain")
  if (rungDistinct !== undefined) dse.holdoutDistinctOverride = rungDistinct
  const rungHasHoldout = pickBoolean(input, "has_sealed_holdout", "hasSealedHoldout")
  if (rungHasHoldout !== undefined) dse.hasSealedHoldoutOverride = rungHasHoldout
  const rungDatasetRev = pickString(input, "dataset_rev", "datasetRev")
  if (rungDatasetRev !== undefined) dse.datasetRev = rungDatasetRev
  const rungCompiledId = pickString(input, "compiled_artifact_id", "compiledArtifactId")
  if (rungCompiledId !== undefined) {
    dse.compiledArtifactId = rungCompiledId
    dse.coversFullArtifact = pickBoolean(input, "covers_full_artifact", "coversFullArtifact") ?? true
  }
}

export const evaluateRsiDseGateForPromotion = (params: {
  readonly rec: StoredRsiLoopRecord
  readonly expState: StoredRsiExperimentState
  readonly confirmVerdict: RsiRungVerdict | undefined
  readonly input: Readonly<Record<string, unknown>>
}): {
  readonly decision: RsiDseInvariantsPolicyDecision
  readonly compiledArtifactId: string
  readonly datasetRev: string
  readonly claimedOptimizerKind: string
  readonly executedOptimizerKind: RsiOptimizerKind
  readonly championExpectedLossMicros: number | null
  readonly candidateExpectedLossMicros: number | null
} => {
  const { rec, expState, confirmVerdict, input } = params
  const lever = expState.claim.lever
  const isTextOrPolicyLever =
    lever === "L-A_prompt_context" || lever === "L-D_operator_policy"
  const dse = expState.dse

  // 1. Full-artifact compiled ID
  const hasExplicitCompiledKey = "compiled_artifact_id" in input || "compiledArtifactId" in input
  const rawExplicitCompiled = input["compiled_artifact_id"] ?? input["compiledArtifactId"]
  let compiledArtifactId = ""
  let coversFullArtifact = dse?.coversFullArtifact ?? false

  if (hasExplicitCompiledKey) {
    compiledArtifactId = typeof rawExplicitCompiled === "string" ? rawExplicitCompiled.trim() : ""
    coversFullArtifact = compiledArtifactId.length > 0
  } else if (
    (input["artifact_manifest"] && typeof input["artifact_manifest"] === "object") ||
    (input["artifactManifest"] && typeof input["artifactManifest"] === "object")
  ) {
    const m = asObj(input["artifact_manifest"] ?? input["artifactManifest"])
    const computed = computeFullCompiledArtifactId({
      signatures: m["signatures"] ?? m["target_signatures"] ?? m["targetSignatures"],
      promptOrRubric: m["prompt_or_rubric"] ?? m["promptOrRubric"] ?? m["prompt_or_rubric_digest"],
      decisionSettings: m["decision_settings"] ?? m["decisionSettings"],
      calibrationMap: m["calibration_map"] ?? m["calibrationMap"] ?? m["calibration_map_digest"]
    })
    compiledArtifactId = computed.compiledArtifactId
    coversFullArtifact = computed.coversFullArtifact
  } else if (dse && dse.compiledArtifactId.length > 0) {
    compiledArtifactId = dse.compiledArtifactId
    coversFullArtifact = dse.coversFullArtifact
  } else if (!isTextOrPolicyLever) {
    const computed = computeFullCompiledArtifactId({
      signatures: [rec.spec.benchmark.scaffoldId, expState.claim.claimId],
      promptOrRubric: rec.spec.benchmark.policySha256,
      decisionSettings: { lever, scorerSha256: rec.spec.benchmark.scorerSha256 },
      calibrationMap: rec.lastCalibrationReceipt?.receiptId ?? rec.spec.benchmark.casesSha256
    })
    compiledArtifactId = computed.compiledArtifactId
    coversFullArtifact = computed.coversFullArtifact
  }

  if (pickBoolean(input, "covers_full_artifact", "coversFullArtifact") === false) {
    coversFullArtifact = false
  }

  // 2. Sealed holdout present
  const hasSealedHoldout =
    confirmVerdict !== undefined &&
    rec.spec.benchmark.confirmCaseCount >= 1 &&
    rec.lastCalibrationReceipt?.confirmProtected403Verified === true &&
    dse?.hasSealedHoldoutOverride !== false &&
    pickBoolean(input, "has_sealed_holdout", "hasSealedHoldout") !== false

  // 3. Holdout strictly distinct from train/dev
  const trainSplitSha =
    pickString(input, "train_split_sha256", "trainSplitSha256", "dev_split_sha256") ??
    dse?.trainSplitSha256 ??
    rec.files.devSplitSha256 ??
    null
  const holdoutSplitSha =
    pickString(input, "holdout_split_sha256", "holdoutSplitSha256", "confirm_split_sha256") ??
    dse?.holdoutSplitSha256 ??
    rec.files.confirmSplitSha256 ??
    null
  const splitsDistinctByHash =
    trainSplitSha === null || holdoutSplitSha === null || trainSplitSha !== holdoutSplitSha
  const holdoutDistinctFromTrain =
    rec.files.devPath !== rec.files.confirmPath &&
    rec.files.devFileId !== rec.files.confirmFileId &&
    splitsDistinctByHash &&
    dse?.holdoutDistinctOverride !== false &&
    pickBoolean(input, "holdout_distinct_from_train", "holdoutDistinctFromTrain") !== false

  // 4. Honest optimizer identifier
  const executedOptimizerKind: RsiOptimizerKind =
    dse?.executedOptimizerKind ?? resolveHonestOptimizerForLever(lever)
  const hasExplicitOptimizerKey =
    "optimizer_kind" in input ||
    "optimizerKind" in input ||
    "claimed_optimizer_kind" in input ||
    "claimedOptimizerKind" in input
  const rawExplicitOptimizer =
    input["claimed_optimizer_kind"] ??
    input["claimedOptimizerKind"] ??
    input["optimizer_kind"] ??
    input["optimizerKind"]
  const claimedOptimizerKind = hasExplicitOptimizerKey
    ? typeof rawExplicitOptimizer === "string"
      ? rawExplicitOptimizer.trim()
      : ""
    : (dse?.claimedOptimizerRaw ?? executedOptimizerKind)

  // 5. Immutable dataset_rev binding pinned to benchmark casesSha256
  const hasExplicitDatasetRevKey = "dataset_rev" in input || "datasetRev" in input
  const rawExplicitDatasetRev = input["dataset_rev"] ?? input["datasetRev"]
  const datasetRev = hasExplicitDatasetRevKey
    ? typeof rawExplicitDatasetRev === "string"
      ? rawExplicitDatasetRev.trim()
      : ""
    : dse && dse.datasetRev.length > 0
      ? dse.datasetRev
      : isTextOrPolicyLever
        ? ""
        : rec.spec.benchmark.casesSha256
  const hasDatasetRev =
    isValidRsiLowerSha256(datasetRev) && datasetRev === rec.spec.benchmark.casesSha256

  // 6. Explicit cost/latency L(pi) evidence & non-regression
  const baseScoreBps =
    confirmVerdict?.championScoreBps ??
    rec.spec.championScoreBps ??
    rec.spec.baselineScoreBps ??
    0
  const candScoreBps = confirmVerdict?.candidateScoreBps ?? baseScoreBps
  const extractedCost = extractCostEvidenceFromInput(input, baseScoreBps, candScoreBps)

  let hasCostEvidence = false
  let championExpectedLossMicros: number | null = null
  let candidateExpectedLossMicros: number | null = null

  if (extractedCost.explicitNegative) {
    hasCostEvidence = false
  } else if (extractedCost.provided) {
    hasCostEvidence = true
    championExpectedLossMicros = extractedCost.championExpectedLossMicros
    candidateExpectedLossMicros = extractedCost.candidateExpectedLossMicros
  } else if (
    dse?.hasCostEvidence &&
    dse.championExpectedLossMicros !== null &&
    dse.candidateExpectedLossMicros !== null
  ) {
    hasCostEvidence = true
    championExpectedLossMicros = dse.championExpectedLossMicros
    candidateExpectedLossMicros = dse.candidateExpectedLossMicros
  } else if (!isTextOrPolicyLever && confirmVerdict !== undefined) {
    const champBaselineCost = Math.max(10_000, expState.totalSpentUsdMicros)
    const effFactor = Math.max(0.1, 1 - confirmVerdict.efficiencyGainBps / 10_000)
    const candRunCost = Math.round(champBaselineCost * effFactor)
    const normalizedBaseScore =
      rec.spec.benchmark.direction === "minimize"
        ? Math.max(0, 10_000 - baseScoreBps)
        : baseScoreBps
    const normalizedCandScore =
      rec.spec.benchmark.direction === "minimize"
        ? Math.max(0, 10_000 - candScoreBps)
        : candScoreBps
    championExpectedLossMicros = computeRsiExpectedLossMicros({
      costUsdMicros: champBaselineCost,
      p95LatencyMs: 250,
      scoreBps: normalizedBaseScore
    })
    candidateExpectedLossMicros = computeRsiExpectedLossMicros({
      costUsdMicros: candRunCost,
      p95LatencyMs: Math.round(250 * effFactor),
      scoreBps: normalizedCandScore
    })
    hasCostEvidence = true
  }

  const decision = admitRsiDseInvariants({
    compiledArtifactId,
    coversFullArtifact,
    hasSealedHoldout,
    holdoutDistinctFromTrain,
    lever,
    claimedOptimizerKind,
    executedOptimizerKind,
    hasDatasetRev,
    hasCostEvidence,
    championExpectedLossMicros: championExpectedLossMicros ?? -1,
    candidateExpectedLossMicros: candidateExpectedLossMicros ?? -1
  })

  if (expState.dse !== undefined) {
    if (compiledArtifactId) expState.dse.compiledArtifactId = compiledArtifactId
    if (datasetRev) expState.dse.datasetRev = datasetRev
    if (claimedOptimizerKind) expState.dse.claimedOptimizerRaw = claimedOptimizerKind
    expState.dse.executedOptimizerKind = executedOptimizerKind
    expState.dse.coversFullArtifact = coversFullArtifact
    if (championExpectedLossMicros !== null) {
      expState.dse.championExpectedLossMicros = championExpectedLossMicros
    }
    if (candidateExpectedLossMicros !== null) {
      expState.dse.candidateExpectedLossMicros = candidateExpectedLossMicros
    }
  }

  return {
    decision,
    compiledArtifactId,
    datasetRev,
    claimedOptimizerKind,
    executedOptimizerKind,
    championExpectedLossMicros,
    candidateExpectedLossMicros
  }
}

export const recordRollbackPlateauStreak = (
  rec: StoredRsiLoopRecord,
  rolledLever: RsiLeverKind
): void => {
  rec.devPlateauStreak += 1
  const isTextOrPolicy =
    rolledLever === "L-A_prompt_context" || rolledLever === "L-D_operator_policy"
  rec.textPolicyPlateauStreak = isTextOrPolicy ? (rec.textPolicyPlateauStreak ?? 0) + 1 : 0
  rec.leverPlateauStreak =
    rec.lastLever === rolledLever ? (rec.leverPlateauStreak ?? 0) + 1 : 1
  rec.lastLever = rolledLever
}

export const formatPlateauEscalationPayload = (rec: RsiResolvedLeverRecommendation) => ({
  last_lever: rec.lastLever,
  text_policy_plateau_streak: rec.textPolicyPlateauStreak,
  lever_plateau_streak: rec.leverPlateauStreak,
  plateau_escalation_limit: rec.plateauEscalationLimit,
  escalated: rec.escalated,
  escalated_from_lever: rec.escalatedFromLever
})

export const formatDseVerificationPayload = (
  dseGate: ReturnType<typeof evaluateRsiDseGateForPromotion>,
  expState: StoredRsiExperimentState
) => ({
  admitted: dseGate.decision.admitted,
  reason: dseGate.decision.reason,
  compiled_artifact_id: dseGate.compiledArtifactId || null,
  dataset_rev: dseGate.datasetRev || null,
  optimizer_kind: dseGate.executedOptimizerKind,
  claimed_optimizer_kind: dseGate.claimedOptimizerKind || null,
  executed_optimizer_kind: dseGate.executedOptimizerKind,
  champion_expected_loss_micros: dseGate.championExpectedLossMicros,
  candidate_expected_loss_micros: dseGate.candidateExpectedLossMicros,
  ...(expState.dse?.reflectionCandidate !== null && expState.dse?.reflectionCandidate !== undefined
    ? { reflection_candidate: expState.dse.reflectionCandidate }
    : {}),
  ...(expState.dse?.reanchorCandidate !== null && expState.dse?.reanchorCandidate !== undefined
    ? { reanchor_candidate: expState.dse.reanchorCandidate }
    : {})
})
