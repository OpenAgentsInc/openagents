/**
 * OpenAgents RSI-as-a-Service (`openagents.rsi.*`)
 * Shared Effect v4.2.0 Schemas, Coax `#authority` Policy Mirrors, and Statistical Promotion Helpers (#14587).
 *
 * Canonical TypeScript / Effect v4 mirror of:
 * - `runtime/cloud/rsi-loop-policy.coax` (`#authority`, 0 surviving mutants)
 * - `protocols/proto/coder/rsi-service-v1.json`
 * - `docs/rsi/MASTER_SPEC.md` (§4, §6, §7, §8, §10)
 *
 * UI Boundary (`AGENTS.md` & `docs/INVARIANTS-CROSS-CUTTING.md`):
 * - OpenAgents v1.0 UI is USD credits only (`1 USD = 1_000_000` microdollars, formatted as `$XX.XX`).
 * - Zero Bitcoin, Lightning, sats, or wallet fields appear anywhere in RSI schemas or formatters.
 */
import { Effect, Option, Schema } from "effect"
import type { CutoffDecisionKind } from "./autonomous-substrate.ts"
import { computeInferenceCostMicros } from "./credits.ts"

// ---------------------------------------------------------------------------
// Canonical Wire Schema Identifiers (`protocols/proto/registry.json`)
// ---------------------------------------------------------------------------

export const RSI_SCORE_SCHEMA_ID = "openagents.rsi.score.v1" as const
export const RSI_CALIBRATION_SCHEMA_ID = "openagents.rsi.calibration.v1" as const
export const RSI_PROMOTION_RECEIPT_SCHEMA_ID = "openagents.rsi.promotion-receipt.v1" as const
export const RSI_DOGFOOD_RECEIPT_SCHEMA_ID = "openagents.rsi.dogfood-receipt.v1" as const

// ---------------------------------------------------------------------------
// `#authority` Integer Verdict & Threshold Constants (`rsi-loop-policy.coax`)
// ---------------------------------------------------------------------------

export const RSI_CUTOFF_OK = 0 as const
export const RSI_CUTOFF_CREDIT_EVENT = 1 as const
export const RSI_CUTOFF_BALANCE_FLOOR = 2 as const
export const RSI_CUTOFF_TAG_SPEND_CAP = 3 as const
export const RSI_CUTOFF_FAILURE_STREAK = 4 as const
export const RSI_CUTOFF_SOFT_70_WARN = 11 as const
export const RSI_CUTOFF_SOFT_85_CONSERVE = 12 as const

export const RSI_CALIB_OK = 0 as const
export const RSI_CALIB_INVALID_CASES_SHA256 = 1 as const
export const RSI_CALIB_INVALID_SCORER_SHA256 = 2 as const
export const RSI_CALIB_INVALID_POLICY_SHA256 = 3 as const
export const RSI_CALIB_EMPTY_DEV_SPLIT = 4 as const
export const RSI_CALIB_EMPTY_CONFIRM_SPLIT = 5 as const
export const RSI_CALIB_NULL_PROBE_VACUOUS = 6 as const
export const RSI_CALIB_HARNESS_ERRORS = 7 as const
export const RSI_CALIB_CONFIRM_BOUNDARY_UNVERIFIED = 8 as const
export const RSI_CALIB_INVALID_CV_BOUNDS = 9 as const
export const RSI_CALIB_CV_EXCEEDED = 10 as const

export const RSI_SPRT_CONTINUE = 0 as const
export const RSI_SPRT_ABORT_BUDGET_CAP = 1 as const
export const RSI_SPRT_ABORT_FUTILITY = 2 as const
export const RSI_SPRT_MIN_PAIRS = 6 as const
export const RSI_SPRT_NET_REGRESSION_MARGIN = 3 as const

export const RSI_GAP_OK = 0 as const
export const RSI_GAP_WARN = 1 as const
export const RSI_GAP_FREEZE_AUDIT = 2 as const
export const RSI_MAX_GEN_GAP_BPS = 1000 as const
export const RSI_GEN_GAP_FREEZE_STREAK = 3 as const

export const RSI_LEVER_HALT_CUTOFF = 0 as const
export const RSI_LEVER_LA_PROMPT_CONTEXT = 1 as const
export const RSI_LEVER_LB_SKILL_TOOL_RECIPE = 2 as const
export const RSI_LEVER_LC_REPO_CODE_HARNESS = 3 as const
export const RSI_LEVER_LD_OPERATOR_POLICY = 4 as const
export const RSI_LEVER_LE_EXACT_AUTHORITY_CORE = 5 as const
export const RSI_LEVER_LF_SOVEREIGN_LORA = 6 as const
export const RSI_PLATEAU_STREAK_FOR_LORA = 3 as const
export const RSI_TEXT_POLICY_PLATEAU_LIMIT = 2 as const

export const RSI_OPT_UNKNOWN = 0 as const
export const RSI_OPT_REANCHOR_COORD_CV_V1 = 1 as const
export const RSI_OPT_BOUNDED_REFLECTION_V1 = 2 as const
export const RSI_OPT_CODE_PATCH_V1 = 3 as const
export const RSI_OPT_CLASSE_V1 = 4 as const
export const RSI_OPT_LORA_V1 = 5 as const

export const RSI_DSE_ADMIT = 0 as const
export const RSI_DSE_DENY_MISSING_COMPILED_ID = 1 as const
export const RSI_DSE_DENY_MISSING_HOLDOUT = 2 as const
export const RSI_DSE_DENY_HOLDOUT_TRAIN_REUSE = 3 as const
export const RSI_DSE_DENY_INVALID_OPTIMIZER = 4 as const
export const RSI_DSE_DENY_MISSING_DATASET_REV = 5 as const
export const RSI_DSE_DENY_MISSING_COST_EVIDENCE = 6 as const
export const RSI_DSE_DENY_EXPECTED_LOSS_REGRESSED = 7 as const

export const RSI_FAIL_F1_PREMISE_DRIFT = 1 as const
export const RSI_FAIL_F2_BLIND_MUTATION = 2 as const
export const RSI_FAIL_F3_EXACT_CALC_CFG = 3 as const
export const RSI_FAIL_F4_TOOL_GRAMMAR_TRUNC = 4 as const
export const RSI_FAIL_F5_EPOCH_MEMORY_LOSS = 5 as const
export const RSI_FAIL_F6_PREMATURE_FINISH = 6 as const
export const RSI_FAIL_F7_DEAD_END_THRASH = 7 as const
export const RSI_FAIL_F8_THINKING_TIMEOUT_BURN = 8 as const
export const RSI_FAIL_F9_DOMAIN_TOOLCHAIN_GAP = 9 as const
export const RSI_FAIL_F10_INFRA_ENV_FAULT = 10 as const

export const RSI_PROMOTE_ADMIT = 0 as const
export const RSI_PROMOTE_DENY_CUTOFF = 1 as const
export const RSI_PROMOTE_DENY_FORBIDDEN_PATH = 2 as const
export const RSI_PROMOTE_DENY_CONTAMINATION = 3 as const
export const RSI_PROMOTE_DENY_SCAFFOLD_MISMATCH = 4 as const
export const RSI_PROMOTE_DENY_HARNESS_ERRORS = 5 as const
export const RSI_PROMOTE_DENY_GOLDEN_REGRESSED = 6 as const
export const RSI_PROMOTE_DENY_NO_VERIFIED_WIN = 7 as const
export const RSI_PROMOTE_DENY_MEMORY_FLOOR = 8 as const
export const RSI_PROMOTE_DENY_AUTHORITY_MUTANTS = 9 as const
export const RSI_PROMOTE_DENY_SURGERY_GATES = 10 as const
export const RSI_PROMOTE_DENY_REFINERY_REVIEW = 11 as const
export const RSI_MIN_PARETO_EFFICIENCY_GAIN_BPS = 1500 as const

export const RSI_DEFAULT_BOOTSTRAP_ITERATIONS = 2000 as const
export const RSI_MAX_BOOTSTRAP_ITERATIONS = 10_000 as const
export const RSI_DEFAULT_BOOTSTRAP_SEED = 0x52534931 as const // "RSI1"

// ---------------------------------------------------------------------------
// Canonical Effect v4 Schemas (`docs/rsi/MASTER_SPEC.md` §7.1 & §8)
// ---------------------------------------------------------------------------

export const RsiTargetKind = Schema.Literals([
  "codebase",
  "coding_agent",
  "psionic_inference",
  "support_ops",
  "company_operator",
  "browser_workflow",
  "model_surgery",
  "custom"
])
export type RsiTargetKind = typeof RsiTargetKind.Type

export const RsiLeverKind = Schema.Literals([
  "L-A_prompt_context",
  "L-B_skill_tool_recipe",
  "L-C_repo_code_harness",
  "L-D_operator_policy",
  "L-E_exact_authority_core",
  "L-F_sovereign_lora"
])
export type RsiLeverKind = typeof RsiLeverKind.Type

export const RsiLoopStatus = Schema.Literals([
  "draft",
  "calibrating",
  "ready",
  "active",
  "conserving_85",
  "paused_user",
  "paused_cutoff",
  "frozen_overfit_audit",
  "archived"
])
export type RsiLoopStatus = typeof RsiLoopStatus.Type

export const RsiPromotionMode = Schema.Literals([
  "draft_pr_human_merge",
  "refinery_auto_merge",
  "artifact_auto_activate"
])
export type RsiPromotionMode = typeof RsiPromotionMode.Type

export const RsiConfidentialityTier = Schema.Literals([
  "standard_zdr",
  "hardened_os",
  "measured_bare_metal",
  "confidential_silicon",
  "local_enrolled_only"
])
export type RsiConfidentialityTier = typeof RsiConfidentialityTier.Type

export const RsiExecutionMode = Schema.Literals([
  "cloud_managed",
  "hybrid_enrolled_host",
  "earn_offset"
])
export type RsiExecutionMode = typeof RsiExecutionMode.Type

export const RsiFailureCode = Schema.Literals([
  "F1_PREMISE_DRIFT",
  "F2_BLIND_MUTATION",
  "F3_EXACT_CALC_CFG",
  "F4_TOOL_GRAMMAR_TRUNC",
  "F5_EPOCH_MEMORY_LOSS",
  "F6_PREMATURE_FINISH",
  "F7_DEAD_END_THRASH",
  "F8_THINKING_TIMEOUT_BURN",
  "F9_DOMAIN_TOOLCHAIN_GAP",
  "F10_INFRA_ENV_FAULT"
])
export type RsiFailureCode = typeof RsiFailureCode.Type

export const RsiRungId = Schema.Literals([
  "rung_0_preflight",
  "rung_0_5_fast_screen",
  "rung_1_canary",
  "rung_2_dev_ablation",
  "rung_3_confirm_abba",
  "rung_4_vault_audit"
])
export type RsiRungId = typeof RsiRungId.Type

export const RsiCalibrationReasonCode = Schema.Literals([
  "ok",
  "invalid_cases_sha256",
  "invalid_scorer_sha256",
  "invalid_policy_sha256",
  "empty_dev_split",
  "empty_confirm_split",
  "null_probe_vacuous",
  "baseline_harness_errors",
  "confirm_boundary_unverified",
  "invalid_cv_bounds",
  "cv_exceeded"
])
export type RsiCalibrationReasonCode = typeof RsiCalibrationReasonCode.Type

export const RsiSprtAction = Schema.Literals([
  "continue",
  "abort_budget_cap",
  "abort_futility_sprt"
])
export type RsiSprtAction = typeof RsiSprtAction.Type

export const RsiGeneralizationGapVerdict = Schema.Literals([
  "ok",
  "warn_high_gap",
  "freeze_overfit_audit"
])
export type RsiGeneralizationGapVerdict = typeof RsiGeneralizationGapVerdict.Type

export const RsiOptimizerKind = Schema.Literals([
  "reanchor_coord_cv.v1",
  "bounded_reflection.v1",
  "code_patch.v1",
  "classe.v1",
  "lora.v1"
])
export type RsiOptimizerKind = typeof RsiOptimizerKind.Type

export const RsiDseInvariantReasonCode = Schema.Literals([
  "ok",
  "dse_missing_compiled_artifact_id",
  "dse_missing_sealed_holdout",
  "dse_holdout_train_reuse",
  "dse_invalid_optimizer_kind",
  "dse_missing_dataset_rev",
  "dse_missing_cost_evidence",
  "dse_expected_loss_regressed"
])
export type RsiDseInvariantReasonCode = typeof RsiDseInvariantReasonCode.Type

export const RsiPromotionReasonCode = Schema.Literals([
  "promoted",
  "cutoff_tripped",
  "forbidden_path_touched",
  "contamination_detected",
  "scaffold_mismatch",
  "confirm_harness_errors",
  "golden_regressed",
  "no_verified_win",
  "memory_below_simple_search_floor",
  "authority_mutants_survived",
  "surgery_gates_failed",
  "refinery_review_incomplete",
  "dse_missing_compiled_artifact_id",
  "dse_missing_sealed_holdout",
  "dse_holdout_train_reuse",
  "dse_invalid_optimizer_kind",
  "dse_missing_dataset_rev",
  "dse_missing_cost_evidence",
  "dse_expected_loss_regressed"
])
export type RsiPromotionReasonCode = typeof RsiPromotionReasonCode.Type

export const RsiBenchmarkContract = Schema.Struct({
  benchmarkId: Schema.String,
  scaffoldId: Schema.String,
  direction: Schema.Literals(["maximize", "minimize"]),
  unitLabel: Schema.String,
  casesSha256: Schema.String,
  scorerSha256: Schema.String,
  policySha256: Schema.String,
  devCaseCount: Schema.Number,
  canaryCaseCount: Schema.Number,
  confirmCaseCount: Schema.Number,
  vaultCaseCount: Schema.Number,
  confirmTrialsPerCase: Schema.Number,
  maxRepeatabilityCvBps: Schema.Number,
  forbiddenPathGlobs: Schema.Array(Schema.String)
})
export type RsiBenchmarkContract = typeof RsiBenchmarkContract.Type

export const RsiBudgetPolicy = Schema.Struct({
  systemTag: Schema.String,
  monthlyCapUsdMicros: Schema.Number,
  minAccountFloorUsdMicros: Schema.Number,
  maxExperimentUsdMicros: Schema.Number,
  maxConsecutiveFailures: Schema.Number
})
export type RsiBudgetPolicy = typeof RsiBudgetPolicy.Type

export const RsiLoopSpec = Schema.Struct({
  loopId: Schema.String,
  projectId: Schema.String,
  teamId: Schema.NullOr(Schema.String),
  ownerAccountId: Schema.String,
  slug: Schema.String,
  title: Schema.String,
  goalStatement: Schema.String,
  targetKind: RsiTargetKind,
  allowedLevers: Schema.Array(RsiLeverKind),
  promotionMode: RsiPromotionMode,
  confidentialityTier: RsiConfidentialityTier,
  benchmark: RsiBenchmarkContract,
  budget: RsiBudgetPolicy,
  baselineScoreBps: Schema.NullOr(Schema.Number),
  championScoreBps: Schema.NullOr(Schema.Number),
  championArtifactRef: Schema.NullOr(Schema.String),
  status: RsiLoopStatus,
  revision: Schema.Number,
  createdAtMs: Schema.Number,
  updatedAtMs: Schema.Number
})
export type RsiLoopSpec = typeof RsiLoopSpec.Type

export const RsiScoreOutputV1 = Schema.Struct({
  schema: Schema.Literal(RSI_SCORE_SCHEMA_ID),
  passed: Schema.Boolean,
  score_bps: Schema.Number,
  golden_regressed: Schema.Boolean,
  harness_errors: Schema.Number,
  metrics: Schema.optional(Schema.Record(Schema.String, Schema.Number))
})
export type RsiScoreOutputV1 = typeof RsiScoreOutputV1.Type

export const RsiScoreOutputV1Json = Schema.fromJsonString(RsiScoreOutputV1)

export const RsiCalibrationReceipt = Schema.Struct({
  schema: Schema.Literal(RSI_CALIBRATION_SCHEMA_ID),
  receiptId: Schema.String,
  loopId: Schema.String,
  benchmarkId: Schema.String,
  casesSha256: Schema.String,
  scorerSha256: Schema.String,
  policySha256: Schema.String,
  devCaseCount: Schema.Number,
  canaryCaseCount: Schema.Number,
  confirmCaseCount: Schema.Number,
  vaultCaseCount: Schema.Number,
  nullProbeScoreBps: Schema.Number,
  nullProbeCaughtFailure: Schema.Boolean,
  baselineScoreBps: Schema.Number,
  baselineRepeatabilityCvBps: Schema.Number,
  maxRepeatabilityCvBps: Schema.Number,
  baselineHarnessErrors: Schema.Number,
  confirmProtected403Verified: Schema.Boolean,
  estimatedCycleUsdMicros: Schema.Number,
  admitted: Schema.Boolean,
  reason: RsiCalibrationReasonCode,
  calibratedAtMs: Schema.Number
})
export type RsiCalibrationReceipt = typeof RsiCalibrationReceipt.Type

export const RsiCalibrationReceiptJson = Schema.fromJsonString(RsiCalibrationReceipt)

export const RsiExperimentClaim = Schema.Struct({
  claimId: Schema.String,
  loopId: Schema.String,
  fencingEpoch: Schema.Number,
  lever: RsiLeverKind,
  failureCodeTargeted: Schema.NullOr(RsiFailureCode),
  hypothesisSummary: Schema.String,
  deadEndSignature: Schema.String,
  baseChampionRef: Schema.NullOr(Schema.String),
  maxExperimentUsdMicros: Schema.Number,
  claimedAtMs: Schema.Number
})
export type RsiExperimentClaim = typeof RsiExperimentClaim.Type

export const RsiRungStopReason = Schema.Literals([
  "completed",
  "preflight_failed",
  "early_futility_bailout",
  "budget_cap_exceeded",
  "ablation_no_gain",
  "confirm_quarantined",
  "overfit_freeze"
])
export type RsiRungStopReason = typeof RsiRungStopReason.Type

export const RsiRungVerdict = Schema.Struct({
  claimId: Schema.String,
  loopId: Schema.String,
  rung: RsiRungId,
  passed: Schema.Boolean,
  stopReason: RsiRungStopReason,
  completedPairs: Schema.Number,
  rescuesN01: Schema.Number,
  regressionsN10: Schema.Number,
  candidateScoreBps: Schema.Number,
  championScoreBps: Schema.Number,
  deltaScoreBps: Schema.Number,
  pMcNemarOneSided: Schema.NullOr(Schema.Number),
  bootstrapLow95Bps: Schema.NullOr(Schema.Number),
  bootstrapHigh95Bps: Schema.NullOr(Schema.Number),
  efficiencyGainBps: Schema.Number,
  harnessErrors: Schema.Number,
  goldenRegressed: Schema.Boolean,
  spentUsdMicros: Schema.Number,
  evaluatedAtMs: Schema.Number
})
export type RsiRungVerdict = typeof RsiRungVerdict.Type

export const RsiPromotionReceipt = Schema.Struct({
  schema: Schema.Literal(RSI_PROMOTION_RECEIPT_SCHEMA_ID),
  promotionId: Schema.String,
  loopId: Schema.String,
  claimId: Schema.String,
  lever: RsiLeverKind,
  promotionMode: RsiPromotionMode,
  admitted: Schema.Boolean,
  reason: RsiPromotionReasonCode,
  previousScoreBps: Schema.Number,
  newChampionScoreBps: Schema.Number,
  confirmDeltaBps: Schema.Number,
  devDeltaBps: Schema.Number,
  generalizationGapBps: Schema.Number,
  rescuesN01: Schema.Number,
  regressionsN10: Schema.Number,
  pMcNemarOneSided: Schema.Number,
  bootstrapLow95Bps: Schema.Number,
  bootstrapHigh95Bps: Schema.Number,
  efficiencyGainBps: Schema.Number,
  spentUsdMicros: Schema.Number,
  costPerBasisPointMicros: Schema.NullOr(Schema.Number),
  promotedArtifactRef: Schema.NullOr(Schema.String),
  createdAtMs: Schema.Number
})
export type RsiPromotionReceipt = typeof RsiPromotionReceipt.Type

export const RsiPromotionReceiptJson = Schema.fromJsonString(RsiPromotionReceipt)

export const RsiLoopErrorCode = Schema.Literals([
  "loop_not_found",
  "calibration_failed",
  "holdout_boundary_violated",
  "duplicate_dead_end_signature",
  "forbidden_path_modified",
  "cutoff_tripped",
  "promotion_gate_rejected",
  "cas_revision_conflict",
  "invalid_wire_payload"
])
export type RsiLoopErrorCode = typeof RsiLoopErrorCode.Type

export class RsiLoopError extends Schema.TaggedError<RsiLoopError>()("RsiLoopError", {
  code: RsiLoopErrorCode,
  status: Schema.Number,
  message: Schema.String
}) {}

// ---------------------------------------------------------------------------
// Typed JSON Wire Codecs (Zero `*Unsafe`, Zero `JSON.parse` / `JSON.stringify`)
// ---------------------------------------------------------------------------

export const decodeRsiScoreOutputJsonOption = Schema.decodeUnknownOption(RsiScoreOutputV1Json)

export const decodeRsiScoreOutputJsonEffect = (
  raw: string
): Effect.Effect<RsiScoreOutputV1, RsiLoopError> =>
  Schema.decodeUnknownEffect(RsiScoreOutputV1Json)(raw).pipe(
    Effect.mapError(
      (err) =>
        new RsiLoopError({
          code: "invalid_wire_payload",
          status: 400,
          message: `Invalid ${RSI_SCORE_SCHEMA_ID} payload: ${err.message}`
        })
    )
  )

export const encodeRsiScoreOutputJsonEffect = (
  value: RsiScoreOutputV1
): Effect.Effect<string, RsiLoopError> =>
  Schema.encodeEffect(RsiScoreOutputV1Json)(value).pipe(
    Effect.mapError(
      (err) =>
        new RsiLoopError({
          code: "invalid_wire_payload",
          status: 400,
          message: `Failed to encode ${RSI_SCORE_SCHEMA_ID}: ${err.message}`
        })
    )
  )

export const decodeRsiCalibrationReceiptJsonOption = Schema.decodeUnknownOption(
  RsiCalibrationReceiptJson
)

export const decodeRsiCalibrationReceiptJsonEffect = (
  raw: string
): Effect.Effect<RsiCalibrationReceipt, RsiLoopError> =>
  Schema.decodeUnknownEffect(RsiCalibrationReceiptJson)(raw).pipe(
    Effect.mapError(
      (err) =>
        new RsiLoopError({
          code: "invalid_wire_payload",
          status: 400,
          message: `Invalid ${RSI_CALIBRATION_SCHEMA_ID} payload: ${err.message}`
        })
    )
  )

export const encodeRsiCalibrationReceiptJsonEffect = (
  value: RsiCalibrationReceipt
): Effect.Effect<string, RsiLoopError> =>
  Schema.encodeEffect(RsiCalibrationReceiptJson)(value).pipe(
    Effect.mapError(
      (err) =>
        new RsiLoopError({
          code: "invalid_wire_payload",
          status: 400,
          message: `Failed to encode ${RSI_CALIBRATION_SCHEMA_ID}: ${err.message}`
        })
    )
  )

export const decodeRsiPromotionReceiptJsonOption = Schema.decodeUnknownOption(
  RsiPromotionReceiptJson
)

export const decodeRsiPromotionReceiptJsonEffect = (
  raw: string
): Effect.Effect<RsiPromotionReceipt, RsiLoopError> =>
  Schema.decodeUnknownEffect(RsiPromotionReceiptJson)(raw).pipe(
    Effect.mapError(
      (err) =>
        new RsiLoopError({
          code: "invalid_wire_payload",
          status: 400,
          message: `Invalid ${RSI_PROMOTION_RECEIPT_SCHEMA_ID} payload: ${err.message}`
        })
    )
  )

export const encodeRsiPromotionReceiptJsonEffect = (
  value: RsiPromotionReceipt
): Effect.Effect<string, RsiLoopError> =>
  Schema.encodeEffect(RsiPromotionReceiptJson)(value).pipe(
    Effect.mapError(
      (err) =>
        new RsiLoopError({
          code: "invalid_wire_payload",
          status: 400,
          message: `Failed to encode ${RSI_PROMOTION_RECEIPT_SCHEMA_ID}: ${err.message}`
        })
    )
  )

export const parseRsiScoreOutputLine = (line: string): Option.Option<RsiScoreOutputV1> =>
  decodeRsiScoreOutputJsonOption(line.trim())

// ---------------------------------------------------------------------------
// Pure TypeScript Mirrors of `runtime/cloud/rsi-loop-policy.coax` (`#authority`)
// ---------------------------------------------------------------------------

/**
 * Mirrors `rsi_valid_sha256` in `runtime/cloud/rsi-loop-policy.coax`:
 * exact 64-character lowercase hexadecimal `[0-9a-f]{64}`.
 */
export const isValidRsiLowerSha256 = (s: string): boolean => {
  if (typeof s !== "string" || s.length !== 64) return false
  for (let i = 0; i < 64; i += 1) {
    const c = s.charCodeAt(i)
    const ok = (c >= 48 && c <= 57) || (c >= 97 && c <= 102)
    if (!ok) return false
  }
  return true
}

export const cutoffDecisionToRsiCode = (decision: CutoffDecisionKind): number => {
  switch (decision) {
    case "ok":
      return RSI_CUTOFF_OK
    case "cutoff_credit_event":
      return RSI_CUTOFF_CREDIT_EVENT
    case "cutoff_balance_floor":
      return RSI_CUTOFF_BALANCE_FLOOR
    case "cutoff_tag_spend_cap":
      return RSI_CUTOFF_TAG_SPEND_CAP
    case "cutoff_failure_streak":
      return RSI_CUTOFF_FAILURE_STREAK
    case "soft_tier_70_warn":
      return RSI_CUTOFF_SOFT_70_WARN
    case "soft_tier_85_conserve":
      return RSI_CUTOFF_SOFT_85_CONSERVE
  }
}

export const rsiFailureCodeToInt = (code: RsiFailureCode | number | null | undefined): number => {
  if (typeof code === "number") return Number.isInteger(code) ? code : 0
  switch (code) {
    case "F1_PREMISE_DRIFT":
      return RSI_FAIL_F1_PREMISE_DRIFT
    case "F2_BLIND_MUTATION":
      return RSI_FAIL_F2_BLIND_MUTATION
    case "F3_EXACT_CALC_CFG":
      return RSI_FAIL_F3_EXACT_CALC_CFG
    case "F4_TOOL_GRAMMAR_TRUNC":
      return RSI_FAIL_F4_TOOL_GRAMMAR_TRUNC
    case "F5_EPOCH_MEMORY_LOSS":
      return RSI_FAIL_F5_EPOCH_MEMORY_LOSS
    case "F6_PREMATURE_FINISH":
      return RSI_FAIL_F6_PREMATURE_FINISH
    case "F7_DEAD_END_THRASH":
      return RSI_FAIL_F7_DEAD_END_THRASH
    case "F8_THINKING_TIMEOUT_BURN":
      return RSI_FAIL_F8_THINKING_TIMEOUT_BURN
    case "F9_DOMAIN_TOOLCHAIN_GAP":
      return RSI_FAIL_F9_DOMAIN_TOOLCHAIN_GAP
    case "F10_INFRA_ENV_FAULT":
      return RSI_FAIL_F10_INFRA_ENV_FAULT
    default:
      return 0
  }
}

export const rsiLeverCodeToKind = (code: number): RsiLeverKind | null => {
  switch (code) {
    case RSI_LEVER_LA_PROMPT_CONTEXT:
      return "L-A_prompt_context"
    case RSI_LEVER_LB_SKILL_TOOL_RECIPE:
      return "L-B_skill_tool_recipe"
    case RSI_LEVER_LC_REPO_CODE_HARNESS:
      return "L-C_repo_code_harness"
    case RSI_LEVER_LD_OPERATOR_POLICY:
      return "L-D_operator_policy"
    case RSI_LEVER_LE_EXACT_AUTHORITY_CORE:
      return "L-E_exact_authority_core"
    case RSI_LEVER_LF_SOVEREIGN_LORA:
      return "L-F_sovereign_lora"
    default:
      return null
  }
}

export const rsiLeverKindToInt = (lever: RsiLeverKind | number | null | undefined): number => {
  if (typeof lever === "number") return Number.isInteger(lever) ? lever : 0
  switch (lever) {
    case "L-A_prompt_context":
      return RSI_LEVER_LA_PROMPT_CONTEXT
    case "L-B_skill_tool_recipe":
      return RSI_LEVER_LB_SKILL_TOOL_RECIPE
    case "L-C_repo_code_harness":
      return RSI_LEVER_LC_REPO_CODE_HARNESS
    case "L-D_operator_policy":
      return RSI_LEVER_LD_OPERATOR_POLICY
    case "L-E_exact_authority_core":
      return RSI_LEVER_LE_EXACT_AUTHORITY_CORE
    case "L-F_sovereign_lora":
      return RSI_LEVER_LF_SOVEREIGN_LORA
    default:
      return RSI_LEVER_HALT_CUTOFF
  }
}

export const rsiOptimizerKindToInt = (kind: string | number | null | undefined): number => {
  if (typeof kind === "number") return Number.isInteger(kind) ? kind : RSI_OPT_UNKNOWN
  if (typeof kind !== "string") return RSI_OPT_UNKNOWN
  switch (kind.trim()) {
    case "reanchor_coord_cv.v1":
    case "reanchor_coord_cv_v1":
      return RSI_OPT_REANCHOR_COORD_CV_V1
    case "bounded_reflection.v1":
    case "bounded_reflection_v1":
      return RSI_OPT_BOUNDED_REFLECTION_V1
    case "code_patch.v1":
    case "code_patch_v1":
      return RSI_OPT_CODE_PATCH_V1
    case "classe.v1":
    case "classe_v1":
      return RSI_OPT_CLASSE_V1
    case "lora.v1":
    case "lora_v1":
      return RSI_OPT_LORA_V1
    default:
      return RSI_OPT_UNKNOWN
  }
}

export const rsiOptimizerCodeToKind = (code: number): RsiOptimizerKind | null => {
  switch (code) {
    case RSI_OPT_REANCHOR_COORD_CV_V1:
      return "reanchor_coord_cv.v1"
    case RSI_OPT_BOUNDED_REFLECTION_V1:
      return "bounded_reflection.v1"
    case RSI_OPT_CODE_PATCH_V1:
      return "code_patch.v1"
    case RSI_OPT_CLASSE_V1:
      return "classe.v1"
    case RSI_OPT_LORA_V1:
      return "lora.v1"
    default:
      return null
  }
}

/**
 * Mirrors `rsi_valid_optimizer_for_lever` in `runtime/cloud/rsi-loop-policy.coax`.
 */
export const isValidRsiOptimizerForLever = (
  lever: RsiLeverKind | number,
  optimizerKind: string | number | null | undefined
): boolean => {
  const leverCode = rsiLeverKindToInt(lever)
  const optCode = rsiOptimizerKindToInt(optimizerKind)
  if (leverCode === RSI_LEVER_LA_PROMPT_CONTEXT) {
    return optCode === RSI_OPT_BOUNDED_REFLECTION_V1
  }
  if (leverCode === RSI_LEVER_LB_SKILL_TOOL_RECIPE) {
    return optCode === RSI_OPT_BOUNDED_REFLECTION_V1 || optCode === RSI_OPT_CODE_PATCH_V1
  }
  if (leverCode === RSI_LEVER_LC_REPO_CODE_HARNESS) {
    return optCode === RSI_OPT_CODE_PATCH_V1
  }
  if (leverCode === RSI_LEVER_LD_OPERATOR_POLICY) {
    return optCode === RSI_OPT_REANCHOR_COORD_CV_V1
  }
  if (leverCode === RSI_LEVER_LE_EXACT_AUTHORITY_CORE) {
    return optCode === RSI_OPT_CLASSE_V1
  }
  if (leverCode === RSI_LEVER_LF_SOVEREIGN_LORA) {
    return optCode === RSI_OPT_LORA_V1
  }
  return false
}

export interface RsiCalibrationPolicyInput {
  readonly casesSha256: string
  readonly scorerSha256: string
  readonly policySha256: string
  readonly devCases: number
  readonly confirmCases: number
  readonly nullProbeCaughtFailure: boolean
  readonly baselineHarnessErrors: number
  readonly confirmProtected403Verified: boolean
  readonly baselineCvBps: number
  readonly maxCvBps: number
}

export interface RsiCalibrationPolicyDecision {
  readonly admitted: boolean
  readonly code: number
  readonly reason: RsiCalibrationReasonCode
}

/**
 * Mirrors `rsi_admit_calibration` in `runtime/cloud/rsi-loop-policy.coax`.
 */
export const admitRsiCalibration = (
  input: RsiCalibrationPolicyInput
): RsiCalibrationPolicyDecision => {
  if (!isValidRsiLowerSha256(input.casesSha256)) {
    return {
      admitted: false,
      code: RSI_CALIB_INVALID_CASES_SHA256,
      reason: "invalid_cases_sha256"
    }
  }
  if (!isValidRsiLowerSha256(input.scorerSha256)) {
    return {
      admitted: false,
      code: RSI_CALIB_INVALID_SCORER_SHA256,
      reason: "invalid_scorer_sha256"
    }
  }
  if (!isValidRsiLowerSha256(input.policySha256)) {
    return {
      admitted: false,
      code: RSI_CALIB_INVALID_POLICY_SHA256,
      reason: "invalid_policy_sha256"
    }
  }
  if (!Number.isInteger(input.devCases) || input.devCases < 1) {
    return {
      admitted: false,
      code: RSI_CALIB_EMPTY_DEV_SPLIT,
      reason: "empty_dev_split"
    }
  }
  if (!Number.isInteger(input.confirmCases) || input.confirmCases < 1) {
    return {
      admitted: false,
      code: RSI_CALIB_EMPTY_CONFIRM_SPLIT,
      reason: "empty_confirm_split"
    }
  }
  if (!input.nullProbeCaughtFailure) {
    return {
      admitted: false,
      code: RSI_CALIB_NULL_PROBE_VACUOUS,
      reason: "null_probe_vacuous"
    }
  }
  if (!Number.isInteger(input.baselineHarnessErrors) || input.baselineHarnessErrors !== 0) {
    return {
      admitted: false,
      code: RSI_CALIB_HARNESS_ERRORS,
      reason: "baseline_harness_errors"
    }
  }
  if (!input.confirmProtected403Verified) {
    return {
      admitted: false,
      code: RSI_CALIB_CONFIRM_BOUNDARY_UNVERIFIED,
      reason: "confirm_boundary_unverified"
    }
  }
  if (
    !Number.isInteger(input.baselineCvBps) ||
    !Number.isInteger(input.maxCvBps) ||
    input.baselineCvBps < 0 ||
    input.maxCvBps <= 0
  ) {
    return {
      admitted: false,
      code: RSI_CALIB_INVALID_CV_BOUNDS,
      reason: "invalid_cv_bounds"
    }
  }
  if (input.baselineCvBps > input.maxCvBps) {
    return {
      admitted: false,
      code: RSI_CALIB_CV_EXCEEDED,
      reason: "cv_exceeded"
    }
  }
  return {
    admitted: true,
    code: RSI_CALIB_OK,
    reason: "ok"
  }
}

export interface RsiSprtAbortInput {
  readonly completedPairs: number
  readonly rescuesN01: number
  readonly regressionsN10: number
  readonly candidateSpendMicros: number
  readonly maxExperimentMicros: number
}

export interface RsiSprtAbortDecision {
  readonly shouldAbort: boolean
  readonly code: 0 | 1 | 2
  readonly action: RsiSprtAction
}

/**
 * Mirrors `rsi_sprt_should_abort` in `runtime/cloud/rsi-loop-policy.coax`.
 */
export const evaluateRsiSprtAbort = (input: RsiSprtAbortInput): RsiSprtAbortDecision => {
  const completedPairs = Math.trunc(input.completedPairs)
  const rescuesN01 = Math.trunc(input.rescuesN01)
  const regressionsN10 = Math.trunc(input.regressionsN10)
  const candidateSpendMicros = Math.trunc(input.candidateSpendMicros)
  const maxExperimentMicros = Math.trunc(input.maxExperimentMicros)

  if (maxExperimentMicros > 0 && candidateSpendMicros > maxExperimentMicros) {
    return {
      shouldAbort: true,
      code: RSI_SPRT_ABORT_BUDGET_CAP,
      action: "abort_budget_cap"
    }
  }
  if (
    completedPairs >= RSI_SPRT_MIN_PAIRS &&
    regressionsN10 - rescuesN01 >= RSI_SPRT_NET_REGRESSION_MARGIN
  ) {
    return {
      shouldAbort: true,
      code: RSI_SPRT_ABORT_FUTILITY,
      action: "abort_futility_sprt"
    }
  }
  return {
    shouldAbort: false,
    code: RSI_SPRT_CONTINUE,
    action: "continue"
  }
}

export interface RsiGeneralizationGapInput {
  readonly devGainBps: number
  readonly confirmGainBps: number
  readonly priorHighGapStreak: number
}

export interface RsiGeneralizationGapDecision {
  readonly deltaGenBps: number
  readonly code: 0 | 1 | 2
  readonly verdict: RsiGeneralizationGapVerdict
  readonly nextHighGapStreak: number
}

/**
 * Mirrors `rsi_evaluate_generalization_gap` in `runtime/cloud/rsi-loop-policy.coax`.
 */
export const evaluateRsiGeneralizationGap = (
  input: RsiGeneralizationGapInput
): RsiGeneralizationGapDecision => {
  const deltaGenBps = Math.trunc(input.devGainBps) - Math.trunc(input.confirmGainBps)
  const priorStreak = Math.trunc(input.priorHighGapStreak)
  if (deltaGenBps <= RSI_MAX_GEN_GAP_BPS) {
    return {
      deltaGenBps,
      code: RSI_GAP_OK,
      verdict: "ok",
      nextHighGapStreak: 0
    }
  }
  const nextStreak = Math.max(0, priorStreak) + 1
  if (priorStreak + 1 >= RSI_GEN_GAP_FREEZE_STREAK) {
    return {
      deltaGenBps,
      code: RSI_GAP_FREEZE_AUDIT,
      verdict: "freeze_overfit_audit",
      nextHighGapStreak: nextStreak
    }
  }
  return {
    deltaGenBps,
    code: RSI_GAP_WARN,
    verdict: "warn_high_gap",
    nextHighGapStreak: nextStreak
  }
}

export interface RsiSelectLeverInput {
  readonly failureCode: RsiFailureCode | number | null
  readonly devPlateauStreak: number
  readonly cutoff: CutoffDecisionKind | number
  readonly allowCodeLever: boolean
  readonly allowAuthorityLever: boolean
  readonly allowLoraLever: boolean
}

export interface RsiSelectLeverDecision {
  readonly code: 0 | 1 | 2 | 3 | 4 | 5 | 6
  readonly halted: boolean
  readonly lever: RsiLeverKind | null
}

/**
 * Mirrors `rsi_select_next_lever` in `runtime/cloud/rsi-loop-policy.coax`.
 */
export const selectNextRsiLever = (input: RsiSelectLeverInput): RsiSelectLeverDecision => {
  const cutoffCode =
    typeof input.cutoff === "number"
      ? Math.trunc(input.cutoff)
      : cutoffDecisionToRsiCode(input.cutoff)
  const failureInt = rsiFailureCodeToInt(input.failureCode)
  const plateau = Math.trunc(input.devPlateauStreak)

  if (
    cutoffCode !== RSI_CUTOFF_OK &&
    cutoffCode !== RSI_CUTOFF_SOFT_70_WARN &&
    cutoffCode !== RSI_CUTOFF_SOFT_85_CONSERVE
  ) {
    return {
      code: RSI_LEVER_HALT_CUTOFF,
      halted: true,
      lever: null
    }
  }
  if (
    plateau >= RSI_PLATEAU_STREAK_FOR_LORA &&
    input.allowLoraLever &&
    cutoffCode !== RSI_CUTOFF_SOFT_85_CONSERVE
  ) {
    return {
      code: RSI_LEVER_LF_SOVEREIGN_LORA,
      halted: false,
      lever: "L-F_sovereign_lora"
    }
  }
  if (
    (failureInt === RSI_FAIL_F2_BLIND_MUTATION || failureInt === RSI_FAIL_F3_EXACT_CALC_CFG) &&
    input.allowAuthorityLever
  ) {
    return {
      code: RSI_LEVER_LE_EXACT_AUTHORITY_CORE,
      halted: false,
      lever: "L-E_exact_authority_core"
    }
  }
  if (failureInt === RSI_FAIL_F9_DOMAIN_TOOLCHAIN_GAP) {
    return {
      code: RSI_LEVER_LB_SKILL_TOOL_RECIPE,
      halted: false,
      lever: "L-B_skill_tool_recipe"
    }
  }
  if (
    failureInt >= RSI_FAIL_F4_TOOL_GRAMMAR_TRUNC &&
    failureInt <= RSI_FAIL_F6_PREMATURE_FINISH &&
    input.allowCodeLever
  ) {
    return {
      code: RSI_LEVER_LC_REPO_CODE_HARNESS,
      halted: false,
      lever: "L-C_repo_code_harness"
    }
  }
  return {
    code: RSI_LEVER_LA_PROMPT_CONTEXT,
    halted: false,
    lever: "L-A_prompt_context"
  }
}

export interface RsiPromotionPolicyInput {
  readonly cutoff: CutoffDecisionKind | number
  readonly touchedForbiddenPath: boolean
  readonly contaminationHits: number
  readonly scaffoldsMatch: boolean
  readonly confirmHarnessErrors: number
  readonly goldenRegressed: boolean
  readonly capabilityWinVerified: boolean
  readonly confirmRegressionsN10: number
  readonly confirmRescuesN01: number
  readonly efficiencyGainBps: number
  readonly touchedMemory: boolean
  readonly retrievalBeatsSimpleSearch: boolean
  readonly touchedAuthorityCoax: boolean
  readonly authorityMutantsSurvived: number
  readonly touchedLora: boolean
  readonly surgeryGates1To7Passed: boolean
  readonly autoMergeMode: boolean
  readonly hop1UnprivilegedPassed: boolean
  readonly independentReviewPassed: boolean
  readonly reviewerSameAsAuthor: boolean
}

export interface RsiPromotionPolicyDecision {
  readonly admitted: boolean
  readonly decision: "promote" | "rollback"
  readonly code: number
  readonly reason: RsiPromotionReasonCode
}

/**
 * Mirrors `rsi_admit_promotion` in `runtime/cloud/rsi-loop-policy.coax` (`0` = admit, `1..11` = rejections).
 */
export const admitRsiPromotion = (
  input: RsiPromotionPolicyInput
): RsiPromotionPolicyDecision => {
  const cutoffCode =
    typeof input.cutoff === "number"
      ? (Number.isInteger(input.cutoff) ? input.cutoff : -1)
      : cutoffDecisionToRsiCode(input.cutoff)

  if (
    cutoffCode !== RSI_CUTOFF_OK &&
    cutoffCode !== RSI_CUTOFF_SOFT_70_WARN &&
    cutoffCode !== RSI_CUTOFF_SOFT_85_CONSERVE
  ) {
    return {
      admitted: false,
      decision: "rollback",
      code: RSI_PROMOTE_DENY_CUTOFF,
      reason: "cutoff_tripped"
    }
  }
  if (input.touchedForbiddenPath) {
    return {
      admitted: false,
      decision: "rollback",
      code: RSI_PROMOTE_DENY_FORBIDDEN_PATH,
      reason: "forbidden_path_touched"
    }
  }
  if (!Number.isInteger(input.contaminationHits) || input.contaminationHits !== 0) {
    return {
      admitted: false,
      decision: "rollback",
      code: RSI_PROMOTE_DENY_CONTAMINATION,
      reason: "contamination_detected"
    }
  }
  if (!input.scaffoldsMatch) {
    return {
      admitted: false,
      decision: "rollback",
      code: RSI_PROMOTE_DENY_SCAFFOLD_MISMATCH,
      reason: "scaffold_mismatch"
    }
  }
  if (!Number.isInteger(input.confirmHarnessErrors) || input.confirmHarnessErrors !== 0) {
    return {
      admitted: false,
      decision: "rollback",
      code: RSI_PROMOTE_DENY_HARNESS_ERRORS,
      reason: "confirm_harness_errors"
    }
  }
  if (input.goldenRegressed) {
    return {
      admitted: false,
      decision: "rollback",
      code: RSI_PROMOTE_DENY_GOLDEN_REGRESSED,
      reason: "golden_regressed"
    }
  }
  const paretoWin =
    Number.isInteger(input.confirmRegressionsN10) &&
    input.confirmRegressionsN10 === 0 &&
    Number.isInteger(input.confirmRescuesN01) &&
    input.confirmRescuesN01 >= 0 &&
    Number.isFinite(input.efficiencyGainBps) &&
    Math.trunc(input.efficiencyGainBps) >= RSI_MIN_PARETO_EFFICIENCY_GAIN_BPS
  if (!input.capabilityWinVerified && !paretoWin) {
    return {
      admitted: false,
      decision: "rollback",
      code: RSI_PROMOTE_DENY_NO_VERIFIED_WIN,
      reason: "no_verified_win"
    }
  }
  if (input.touchedMemory && !input.retrievalBeatsSimpleSearch) {
    return {
      admitted: false,
      decision: "rollback",
      code: RSI_PROMOTE_DENY_MEMORY_FLOOR,
      reason: "memory_below_simple_search_floor"
    }
  }
  if (
    input.touchedAuthorityCoax &&
    (!Number.isInteger(input.authorityMutantsSurvived) || input.authorityMutantsSurvived !== 0)
  ) {
    return {
      admitted: false,
      decision: "rollback",
      code: RSI_PROMOTE_DENY_AUTHORITY_MUTANTS,
      reason: "authority_mutants_survived"
    }
  }
  if (input.touchedLora && !input.surgeryGates1To7Passed) {
    return {
      admitted: false,
      decision: "rollback",
      code: RSI_PROMOTE_DENY_SURGERY_GATES,
      reason: "surgery_gates_failed"
    }
  }
  if (
    input.autoMergeMode &&
    (!input.hop1UnprivilegedPassed ||
      !input.independentReviewPassed ||
      input.reviewerSameAsAuthor)
  ) {
    return {
      admitted: false,
      decision: "rollback",
      code: RSI_PROMOTE_DENY_REFINERY_REVIEW,
      reason: "refinery_review_incomplete"
    }
  }
  return {
    admitted: true,
    decision: "promote",
    code: RSI_PROMOTE_ADMIT,
    reason: "promoted"
  }
}

export interface RsiDseInvariantsPolicyInput {
  readonly compiledArtifactId: string
  readonly coversFullArtifact: boolean
  readonly hasSealedHoldout: boolean
  readonly holdoutDistinctFromTrain: boolean
  readonly lever: RsiLeverKind | number
  readonly claimedOptimizerKind: string | number | null | undefined
  readonly executedOptimizerKind: string | number | null | undefined
  readonly hasDatasetRev: boolean
  readonly hasCostEvidence: boolean
  readonly championExpectedLossMicros: number
  readonly candidateExpectedLossMicros: number
}

export interface RsiDseInvariantsPolicyDecision {
  readonly admitted: boolean
  readonly code: 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7
  readonly reason: RsiDseInvariantReasonCode
}

/**
 * Mirrors `rsi_admit_dse_invariants` in `runtime/cloud/rsi-loop-policy.coax` (#14610 / D6).
 */
export const admitRsiDseInvariants = (
  input: RsiDseInvariantsPolicyInput
): RsiDseInvariantsPolicyDecision => {
  const compiledId = typeof input.compiledArtifactId === "string" ? input.compiledArtifactId.trim() : ""
  if (compiledId.length === 0 || !input.coversFullArtifact) {
    return {
      admitted: false,
      code: RSI_DSE_DENY_MISSING_COMPILED_ID,
      reason: "dse_missing_compiled_artifact_id"
    }
  }
  if (!input.hasSealedHoldout) {
    return {
      admitted: false,
      code: RSI_DSE_DENY_MISSING_HOLDOUT,
      reason: "dse_missing_sealed_holdout"
    }
  }
  if (!input.holdoutDistinctFromTrain) {
    return {
      admitted: false,
      code: RSI_DSE_DENY_HOLDOUT_TRAIN_REUSE,
      reason: "dse_holdout_train_reuse"
    }
  }
  const claimedCode = rsiOptimizerKindToInt(input.claimedOptimizerKind)
  const executedCode = rsiOptimizerKindToInt(input.executedOptimizerKind)
  if (claimedCode !== executedCode || !isValidRsiOptimizerForLever(input.lever, executedCode)) {
    return {
      admitted: false,
      code: RSI_DSE_DENY_INVALID_OPTIMIZER,
      reason: "dse_invalid_optimizer_kind"
    }
  }
  if (!input.hasDatasetRev) {
    return {
      admitted: false,
      code: RSI_DSE_DENY_MISSING_DATASET_REV,
      reason: "dse_missing_dataset_rev"
    }
  }
  if (
    !input.hasCostEvidence ||
    !Number.isFinite(input.championExpectedLossMicros) ||
    !Number.isFinite(input.candidateExpectedLossMicros) ||
    Math.trunc(input.championExpectedLossMicros) < 0 ||
    Math.trunc(input.candidateExpectedLossMicros) < 0
  ) {
    return {
      admitted: false,
      code: RSI_DSE_DENY_MISSING_COST_EVIDENCE,
      reason: "dse_missing_cost_evidence"
    }
  }
  if (Math.trunc(input.candidateExpectedLossMicros) > Math.trunc(input.championExpectedLossMicros)) {
    return {
      admitted: false,
      code: RSI_DSE_DENY_EXPECTED_LOSS_REGRESSED,
      reason: "dse_expected_loss_regressed"
    }
  }
  return {
    admitted: true,
    code: RSI_DSE_ADMIT,
    reason: "ok"
  }
}

export interface RsiPlateauEscalationInput {
  readonly currentLever: RsiLeverKind | number
  readonly consecutiveNonPromoting: number
  readonly plateauThreshold?: number | undefined
  readonly cutoff: CutoffDecisionKind | number
  readonly allowCodeLever: boolean
  readonly allowAuthorityLever: boolean
  readonly allowLoraLever: boolean
}

export interface RsiPlateauEscalationDecision {
  readonly code: 0 | 1 | 2 | 3 | 4 | 5 | 6
  readonly halted: boolean
  readonly escalated: boolean
  readonly lever: RsiLeverKind | null
}

/**
 * Mirrors `rsi_escalate_plateau_lever` in `runtime/cloud/rsi-loop-policy.coax` (#14610 / D6).
 */
export const escalateRsiPlateauLever = (
  input: RsiPlateauEscalationInput
): RsiPlateauEscalationDecision => {
  const cutoffCode =
    typeof input.cutoff === "number"
      ? (Number.isInteger(input.cutoff) ? input.cutoff : -1)
      : cutoffDecisionToRsiCode(input.cutoff)
  const currentCode = rsiLeverKindToInt(input.currentLever)
  const streak = Math.trunc(input.consecutiveNonPromoting)
  const rawThreshold = input.plateauThreshold !== undefined ? Math.trunc(input.plateauThreshold) : 0
  const limit = rawThreshold > 0 ? rawThreshold : RSI_TEXT_POLICY_PLATEAU_LIMIT

  if (
    cutoffCode !== RSI_CUTOFF_OK &&
    cutoffCode !== RSI_CUTOFF_SOFT_70_WARN &&
    cutoffCode !== RSI_CUTOFF_SOFT_85_CONSERVE
  ) {
    return { code: RSI_LEVER_HALT_CUTOFF, halted: true, escalated: false, lever: null }
  }
  if (currentCode < RSI_LEVER_LA_PROMPT_CONTEXT || currentCode > RSI_LEVER_LF_SOVEREIGN_LORA) {
    return { code: RSI_LEVER_HALT_CUTOFF, halted: true, escalated: false, lever: null }
  }

  const canLora = input.allowLoraLever && cutoffCode !== RSI_CUTOFF_SOFT_85_CONSERVE
  let nextCode = currentCode
  if (streak < limit) {
    if (currentCode === RSI_LEVER_LF_SOVEREIGN_LORA && !canLora) {
      return { code: RSI_LEVER_HALT_CUTOFF, halted: true, escalated: false, lever: null }
    }
    return {
      code: currentCode as 1 | 2 | 3 | 4 | 5 | 6,
      halted: false,
      escalated: false,
      lever: rsiLeverCodeToKind(currentCode)
    }
  }

  if (
    currentCode === RSI_LEVER_LA_PROMPT_CONTEXT ||
    currentCode === RSI_LEVER_LD_OPERATOR_POLICY
  ) {
    if (input.allowCodeLever) {
      nextCode = RSI_LEVER_LC_REPO_CODE_HARNESS
    } else if (input.allowAuthorityLever) {
      nextCode = RSI_LEVER_LE_EXACT_AUTHORITY_CORE
    } else if (canLora) {
      nextCode = RSI_LEVER_LF_SOVEREIGN_LORA
    }
  } else if (currentCode === RSI_LEVER_LC_REPO_CODE_HARNESS) {
    if (input.allowAuthorityLever) {
      nextCode = RSI_LEVER_LE_EXACT_AUTHORITY_CORE
    } else if (canLora) {
      nextCode = RSI_LEVER_LF_SOVEREIGN_LORA
    }
  } else if (currentCode === RSI_LEVER_LE_EXACT_AUTHORITY_CORE) {
    if (canLora) {
      nextCode = RSI_LEVER_LF_SOVEREIGN_LORA
    }
  } else if (currentCode === RSI_LEVER_LF_SOVEREIGN_LORA && !canLora) {
    return { code: RSI_LEVER_HALT_CUTOFF, halted: true, escalated: false, lever: null }
  }

  return {
    code: nextCode as 1 | 2 | 3 | 4 | 5 | 6,
    halted: false,
    escalated: nextCode !== currentCode,
    lever: rsiLeverCodeToKind(nextCode)
  }
}

/**
 * Deterministic expected-total-cost objective `L(pi)` in integer micro-units
 * (`docs/rsi/MASTER_SPEC.md` §4.4):
 *   `L(pi) = (w_cost * costUsdMicros) + (latencyMicrosPerMs * p95LatencyMs) + ((10_000 - clampedScoreBps) / 10_000) * missCostUsdMicros`
 */
export const computeRsiExpectedLossMicros = (input: {
  readonly costUsdMicros: number
  readonly p95LatencyMs: number
  readonly scoreBps: number
  readonly costWeightBps?: number | undefined
  readonly latencyMicrosPerMs?: number | undefined
  readonly missCostUsdMicros?: number | undefined
}): number => {
  const costMicros = Math.max(0, Number.isFinite(input.costUsdMicros) ? input.costUsdMicros : 0)
  const latMs = Math.max(0, Number.isFinite(input.p95LatencyMs) ? input.p95LatencyMs : 0)
  const clampedScore = Math.max(
    0,
    Math.min(10_000, Number.isFinite(input.scoreBps) ? input.scoreBps : 0)
  )
  const costWeightBps =
    input.costWeightBps !== undefined && Number.isFinite(input.costWeightBps)
      ? Math.max(0, input.costWeightBps)
      : 10_000
  const latMicrosPerMs =
    input.latencyMicrosPerMs !== undefined && Number.isFinite(input.latencyMicrosPerMs)
      ? Math.max(0, input.latencyMicrosPerMs)
      : 1_000
  const missCostMicros =
    input.missCostUsdMicros !== undefined && Number.isFinite(input.missCostUsdMicros)
      ? Math.max(0, input.missCostUsdMicros)
      : 10_000_000

  const costTerm = (costMicros * costWeightBps) / 10_000
  const latTerm = latMs * latMicrosPerMs
  const missTerm = ((10_000 - clampedScore) * missCostMicros) / 10_000
  return Math.round(costTerm + latTerm + missTerm)
}

// ---------------------------------------------------------------------------
// Confidentiality Model Routing Policy & Exact Token Billing (`#14716`)
// ---------------------------------------------------------------------------

export const RsiInferencePrincipalKind = Schema.Literals([
  "P1_explorer",
  "P2_proposer",
  "P3_judge",
  "P4_refinery",
  "scorer"
])
export type RsiInferencePrincipalKind = typeof RsiInferencePrincipalKind.Type

export interface RsiInferenceUsageStep {
  readonly principal: RsiInferencePrincipalKind
  readonly model: string
  readonly inputTokens: number
  readonly outputTokens: number
  readonly cachedInputTokens?: number | undefined
}

export interface RsiComputedUsageStep extends RsiInferenceUsageStep {
  readonly costUsdMicros: number
}

export interface RsiShiftUsageSummary {
  readonly totalInputTokens: number
  readonly totalOutputTokens: number
  readonly totalCachedInputTokens: number
  readonly totalInferenceCostUsdMicros: number
  readonly steps: ReadonlyArray<RsiComputedUsageStep>
}

export const computeRsiUsageStepCostMicros = (step: RsiInferenceUsageStep): number =>
  computeInferenceCostMicros({
    model: step.model,
    inputTokens: step.inputTokens,
    outputTokens: step.outputTokens,
    cachedInputTokens: step.cachedInputTokens
  })

export const summarizeRsiUsageSteps = (
  steps: ReadonlyArray<RsiInferenceUsageStep>
): RsiShiftUsageSummary => {
  let totalInputTokens = 0
  let totalOutputTokens = 0
  let totalCachedInputTokens = 0
  let totalInferenceCostUsdMicros = 0
  const computed: Array<RsiComputedUsageStep> = []

  for (const s of steps) {
    const inp = Math.max(0, Math.trunc(Number.isFinite(s.inputTokens) ? s.inputTokens : 0))
    const out = Math.max(0, Math.trunc(Number.isFinite(s.outputTokens) ? s.outputTokens : 0))
    const cached = Math.min(
      inp,
      Math.max(0, Math.trunc(Number.isFinite(s.cachedInputTokens ?? 0) ? (s.cachedInputTokens ?? 0) : 0))
    )
    const costUsdMicros = computeInferenceCostMicros({
      model: s.model,
      inputTokens: inp,
      outputTokens: out,
      cachedInputTokens: cached
    })
    totalInputTokens += inp
    totalOutputTokens += out
    totalCachedInputTokens += cached
    totalInferenceCostUsdMicros += costUsdMicros
    computed.push({
      principal: s.principal,
      model: s.model,
      inputTokens: inp,
      outputTokens: out,
      ...(cached > 0 ? { cachedInputTokens: cached } : {}),
      costUsdMicros
    })
  }

  return {
    totalInputTokens,
    totalOutputTokens,
    totalCachedInputTokens,
    totalInferenceCostUsdMicros,
    steps: computed
  }
}

export interface RsiConfidentialityModelPolicy {
  readonly confidentialityTier: RsiConfidentialityTier
  readonly explorerModel: string
  readonly proposerFastModel: string
  readonly proposerDeepModel: string
  readonly judgeConfirmModel: string
  readonly refineryReviewModel: string
  readonly allowPlane2NonTee: boolean
  readonly requireTee: boolean
  readonly requireZdr: boolean
  readonly isPrivate: boolean
  readonly minAtLevel: 1 | 2 | 3 | 4
}

/**
 * Resolves the strict Zero Downgrade model & fleet routing policy for an RSI loop's
 * `confidentialityTier` (`#14716`):
 * - `confidential_silicon`: strictly TEE (`openagents/pq4a-confidential` on Plane 1 TDX+H100 CC
 *   or Plane 3 `AtLevel == 4` ZDR Pylons; NEVER routes to Plane 2 `psionic-deepseek-v41-1214`).
 * - `local_enrolled_only`: strictly Plane 0 (`openagents/pq4a@private`).
 * - `hardened_os` / `measured_bare_metal`: `AtLevel >= 2 / 3` (`allowPlane2NonTee: false`).
 * - `standard_zdr`: cross-family `openagents/pq4a` + `openagents/psionic-deepseek-v41-1214`.
 */
export const resolveRsiConfidentialityModelPolicy = (
  confidentialityTier: RsiConfidentialityTier
): RsiConfidentialityModelPolicy => {
  if (confidentialityTier === "confidential_silicon") {
    return {
      confidentialityTier,
      explorerModel: "openagents/pq4a-confidential",
      proposerFastModel: "openagents/pq4a-confidential",
      proposerDeepModel: "openagents/pq4a-confidential",
      judgeConfirmModel: "openagents/pq4a-confidential",
      refineryReviewModel: "openagents/pq4a-confidential",
      allowPlane2NonTee: false,
      requireTee: true,
      requireZdr: true,
      isPrivate: false,
      minAtLevel: 4
    }
  }
  if (confidentialityTier === "local_enrolled_only") {
    return {
      confidentialityTier,
      explorerModel: "openagents/pq4a@private",
      proposerFastModel: "openagents/pq4a@private",
      proposerDeepModel: "openagents/pq4a@private",
      judgeConfirmModel: "openagents/pq4a@private",
      refineryReviewModel: "openagents/pq4a@private",
      allowPlane2NonTee: false,
      requireTee: false,
      requireZdr: false,
      isPrivate: true,
      minAtLevel: 1
    }
  }
  if (confidentialityTier === "hardened_os" || confidentialityTier === "measured_bare_metal") {
    const minAtLevel = confidentialityTier === "measured_bare_metal" ? 3 : 2
    const suffix =
      confidentialityTier === "measured_bare_metal"
        ? "@tier:measured-bare-metal"
        : "@tier:hardened-os"
    return {
      confidentialityTier,
      explorerModel: `openagents/pq4a${suffix}`,
      proposerFastModel: `openagents/pq4a${suffix}`,
      proposerDeepModel: "openagents/pq4a-confidential",
      judgeConfirmModel: "openagents/pq4a-confidential",
      refineryReviewModel: "openagents/pq4a-confidential",
      allowPlane2NonTee: false,
      requireTee: false,
      requireZdr: false,
      isPrivate: false,
      minAtLevel
    }
  }
  return {
    confidentialityTier: "standard_zdr",
    explorerModel: "openagents/pq4a",
    proposerFastModel: "openagents/pq4a",
    proposerDeepModel: "openagents/psionic-deepseek-v41-1214",
    judgeConfirmModel: "openagents/psionic-deepseek-v41-1214",
    refineryReviewModel: "openagents/psionic-deepseek-v41-1214",
    allowPlane2NonTee: true,
    requireTee: false,
    requireZdr: false,
    isPrivate: false,
    minAtLevel: 1
  }
}

// ---------------------------------------------------------------------------
// Statistical, Economic & Autonomous Shift Policy Helpers (`rsi-shift-policy.ts`)
// ---------------------------------------------------------------------------

export const selectRsiNextLever = selectNextRsiLever
export const evaluateRsiCanarySprt = evaluateRsiSprtAbort
export * from "./rsi-shift-policy.ts"
