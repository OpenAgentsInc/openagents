import { Effect, Option, Schema } from "effect"
import { describe, expect, it } from "vitest"
import {
  RSI_CALIBRATION_SCHEMA_ID,
  RSI_CALIB_CONFIRM_BOUNDARY_UNVERIFIED,
  RSI_CALIB_CV_EXCEEDED,
  RSI_CALIB_EMPTY_CONFIRM_SPLIT,
  RSI_CALIB_EMPTY_DEV_SPLIT,
  RSI_CALIB_HARNESS_ERRORS,
  RSI_CALIB_INVALID_CASES_SHA256,
  RSI_CALIB_INVALID_CV_BOUNDS,
  RSI_CALIB_INVALID_POLICY_SHA256,
  RSI_CALIB_INVALID_SCORER_SHA256,
  RSI_CALIB_NULL_PROBE_VACUOUS,
  RSI_CALIB_OK,
  RSI_DOGFOOD_RECEIPT_SCHEMA_ID,
  RSI_DSE_ADMIT,
  RSI_DSE_DENY_EXPECTED_LOSS_REGRESSED,
  RSI_DSE_DENY_HOLDOUT_TRAIN_REUSE,
  RSI_DSE_DENY_INVALID_OPTIMIZER,
  RSI_DSE_DENY_MISSING_COMPILED_ID,
  RSI_DSE_DENY_MISSING_COST_EVIDENCE,
  RSI_DSE_DENY_MISSING_DATASET_REV,
  RSI_DSE_DENY_MISSING_HOLDOUT,
  RSI_GAP_FREEZE_AUDIT,
  RSI_GAP_OK,
  RSI_GAP_WARN,
  RSI_LEVER_HALT_CUTOFF,
  RSI_LEVER_LA_PROMPT_CONTEXT,
  RSI_LEVER_LB_SKILL_TOOL_RECIPE,
  RSI_LEVER_LC_REPO_CODE_HARNESS,
  RSI_LEVER_LD_OPERATOR_POLICY,
  RSI_LEVER_LE_EXACT_AUTHORITY_CORE,
  RSI_LEVER_LF_SOVEREIGN_LORA,
  RSI_PROMOTE_ADMIT,
  RSI_PROMOTE_DENY_AUTHORITY_MUTANTS,
  RSI_PROMOTE_DENY_CONTAMINATION,
  RSI_PROMOTE_DENY_CUTOFF,
  RSI_PROMOTE_DENY_FORBIDDEN_PATH,
  RSI_PROMOTE_DENY_GOLDEN_REGRESSED,
  RSI_PROMOTE_DENY_HARNESS_ERRORS,
  RSI_PROMOTE_DENY_MEMORY_FLOOR,
  RSI_PROMOTE_DENY_NO_VERIFIED_WIN,
  RSI_PROMOTE_DENY_REFINERY_REVIEW,
  RSI_PROMOTE_DENY_SCAFFOLD_MISMATCH,
  RSI_PROMOTE_DENY_SURGERY_GATES,
  RSI_PROMOTION_RECEIPT_SCHEMA_ID,
  RSI_SCORE_SCHEMA_ID,
  RSI_SPRT_ABORT_BUDGET_CAP,
  RSI_SPRT_ABORT_FUTILITY,
  RSI_SPRT_CONTINUE,
  RsiCalibrationReceipt,
  RsiExperimentClaim,
  RsiLoopError,
  RsiLoopSpec,
  RsiPromotionReceipt,
  RsiRungVerdict,
  RsiScoreOutputV1,
  admitRsiCalibration,
  admitRsiDseInvariants,
  admitRsiPromotion,
  computeExactOneSidedMcNemarPValue,
  computeMarginalRoiMicrosPerBps,
  computeRsiExpectedLossMicros,
  computeTaskClusterBootstrapCi,
  decodeRsiCalibrationReceiptJsonEffect,
  decodeRsiPromotionReceiptJsonEffect,
  decodeRsiScoreOutputJsonEffect,
  encodeRsiCalibrationReceiptJsonEffect,
  encodeRsiPromotionReceiptJsonEffect,
  encodeRsiScoreOutputJsonEffect,
  escalateRsiPlateauLever,
  evaluateRsiGeneralizationGap,
  evaluateRsiSprtAbort,
  formatRsiUsdCredits,
  isValidRsiLowerSha256,
  isValidRsiOptimizerForLever,
  parseRsiScoreOutputLine,
  rsiLeverCodeToKind,
  selectNextRsiLever,
  type RsiCalibrationPolicyInput,
  type RsiDseInvariantsPolicyInput,
  type RsiPromotionPolicyInput
} from "./rsi-service.ts"

const VALID_SHA = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"

describe("rsi-service (#14587): Coax #authority policy mirrors", () => {
  it("validates 64-char lowercase hex SHA-256 digests matching rsi_valid_sha256", () => {
    expect(isValidRsiLowerSha256(VALID_SHA)).toBe(true)
    expect(isValidRsiLowerSha256("")).toBe(false)
    expect(isValidRsiLowerSha256(VALID_SHA.slice(0, 63))).toBe(false)
    expect(isValidRsiLowerSha256(`${VALID_SHA}0`)).toBe(false)
    expect(isValidRsiLowerSha256(VALID_SHA.toUpperCase())).toBe(false)
    expect(isValidRsiLowerSha256(`g${VALID_SHA.slice(1)}`)).toBe(false)
    expect(isValidRsiLowerSha256(`${VALID_SHA.slice(0, 63)}/`)).toBe(false)
  })

  it("enforces all 10 distinct calibration refusal codes and admits calibrated benchmarks", () => {
    const base: RsiCalibrationPolicyInput = {
      casesSha256: VALID_SHA,
      scorerSha256: VALID_SHA,
      policySha256: VALID_SHA,
      devCases: 24,
      confirmCases: 15,
      nullProbeCaughtFailure: true,
      baselineHarnessErrors: 0,
      confirmProtected403Verified: true,
      baselineCvBps: 180,
      maxCvBps: 500
    }

    expect(admitRsiCalibration(base)).toEqual({
      admitted: true,
      code: RSI_CALIB_OK,
      reason: "ok"
    })
    expect(admitRsiCalibration({ ...base, baselineCvBps: 0, maxCvBps: 1 }).admitted).toBe(true)
    expect(admitRsiCalibration({ ...base, baselineCvBps: 500, maxCvBps: 500 }).admitted).toBe(true)

    expect(admitRsiCalibration({ ...base, casesSha256: "bad" }).code).toBe(
      RSI_CALIB_INVALID_CASES_SHA256
    )
    expect(admitRsiCalibration({ ...base, scorerSha256: "bad" }).code).toBe(
      RSI_CALIB_INVALID_SCORER_SHA256
    )
    expect(admitRsiCalibration({ ...base, policySha256: "bad" }).code).toBe(
      RSI_CALIB_INVALID_POLICY_SHA256
    )
    expect(admitRsiCalibration({ ...base, devCases: 0 }).code).toBe(RSI_CALIB_EMPTY_DEV_SPLIT)
    expect(admitRsiCalibration({ ...base, confirmCases: 0 }).code).toBe(
      RSI_CALIB_EMPTY_CONFIRM_SPLIT
    )
    expect(admitRsiCalibration({ ...base, nullProbeCaughtFailure: false }).code).toBe(
      RSI_CALIB_NULL_PROBE_VACUOUS
    )
    expect(admitRsiCalibration({ ...base, baselineHarnessErrors: 1 }).code).toBe(
      RSI_CALIB_HARNESS_ERRORS
    )
    expect(admitRsiCalibration({ ...base, confirmProtected403Verified: false }).code).toBe(
      RSI_CALIB_CONFIRM_BOUNDARY_UNVERIFIED
    )
    expect(admitRsiCalibration({ ...base, baselineCvBps: -1 }).code).toBe(
      RSI_CALIB_INVALID_CV_BOUNDS
    )
    expect(admitRsiCalibration({ ...base, maxCvBps: 0 }).code).toBe(RSI_CALIB_INVALID_CV_BOUNDS)
    expect(admitRsiCalibration({ ...base, baselineCvBps: 501, maxCvBps: 500 }).code).toBe(
      RSI_CALIB_CV_EXCEEDED
    )
  })

  it("evaluates SPRT futility bailout and per-experiment USD-micro caps accurately", () => {
    expect(
      evaluateRsiSprtAbort({
        completedPairs: 5,
        rescuesN01: 0,
        regressionsN10: 5,
        candidateSpendMicros: 500_000,
        maxExperimentMicros: 1_000_000
      })
    ).toEqual({
      shouldAbort: false,
      code: RSI_SPRT_CONTINUE,
      action: "continue"
    })

    expect(
      evaluateRsiSprtAbort({
        completedPairs: 6,
        rescuesN01: 1,
        regressionsN10: 4,
        candidateSpendMicros: 500_000,
        maxExperimentMicros: 1_000_000
      })
    ).toEqual({
      shouldAbort: true,
      code: RSI_SPRT_ABORT_FUTILITY,
      action: "abort_futility_sprt"
    })

    expect(
      evaluateRsiSprtAbort({
        completedPairs: 6,
        rescuesN01: 0,
        regressionsN10: 5,
        candidateSpendMicros: 1_000_001,
        maxExperimentMicros: 1_000_000
      })
    ).toEqual({
      shouldAbort: true,
      code: RSI_SPRT_ABORT_BUDGET_CAP,
      action: "abort_budget_cap"
    })
  })

  it("evaluates generalization gap warn and 3-streak overfit audit freeze", () => {
    expect(
      evaluateRsiGeneralizationGap({
        devGainBps: 1000,
        confirmGainBps: 0,
        priorHighGapStreak: 4
      })
    ).toEqual({
      deltaGenBps: 1000,
      code: RSI_GAP_OK,
      verdict: "ok",
      nextHighGapStreak: 0
    })

    expect(
      evaluateRsiGeneralizationGap({
        devGainBps: 1250,
        confirmGainBps: 150,
        priorHighGapStreak: 1
      })
    ).toEqual({
      deltaGenBps: 1100,
      code: RSI_GAP_WARN,
      verdict: "warn_high_gap",
      nextHighGapStreak: 2
    })

    expect(
      evaluateRsiGeneralizationGap({
        devGainBps: 1250,
        confirmGainBps: 150,
        priorHighGapStreak: 2
      })
    ).toEqual({
      deltaGenBps: 1100,
      code: RSI_GAP_FREEZE_AUDIT,
      verdict: "freeze_overfit_audit",
      nextHighGapStreak: 3
    })
  })

  it("routes 6-lever escalation deterministically and blocks L-F LoRA under 85% conservation", () => {
    expect(rsiLeverCodeToKind(4)).toBe("L-D_operator_policy")

    for (const hardCutoff of [
      "cutoff_credit_event",
      "cutoff_balance_floor",
      "cutoff_tag_spend_cap",
      "cutoff_failure_streak"
    ] as const) {
      expect(
        selectNextRsiLever({
          failureCode: "F2_BLIND_MUTATION",
          devPlateauStreak: 5,
          cutoff: hardCutoff,
          allowCodeLever: true,
          allowAuthorityLever: true,
          allowLoraLever: true
        })
      ).toEqual({
        code: RSI_LEVER_HALT_CUTOFF,
        halted: true,
        lever: null
      })
    }

    // Plateau >= 3 escalates to L-F when healthy or at 70% warn, NEVER at 85% conserve
    expect(
      selectNextRsiLever({
        failureCode: "F1_PREMISE_DRIFT",
        devPlateauStreak: 3,
        cutoff: "soft_tier_70_warn",
        allowCodeLever: true,
        allowAuthorityLever: true,
        allowLoraLever: true
      }).code
    ).toBe(RSI_LEVER_LF_SOVEREIGN_LORA)

    expect(
      selectNextRsiLever({
        failureCode: "F5_EPOCH_MEMORY_LOSS",
        devPlateauStreak: 6,
        cutoff: "soft_tier_85_conserve",
        allowCodeLever: true,
        allowAuthorityLever: true,
        allowLoraLever: true
      })
    ).toEqual({
      code: RSI_LEVER_LC_REPO_CODE_HARNESS,
      halted: false,
      lever: "L-C_repo_code_harness"
    })

    // Failure code routing across F1..F10
    expect(
      selectNextRsiLever({
        failureCode: "F2_BLIND_MUTATION",
        devPlateauStreak: 0,
        cutoff: "ok",
        allowCodeLever: true,
        allowAuthorityLever: true,
        allowLoraLever: false
      }).code
    ).toBe(RSI_LEVER_LE_EXACT_AUTHORITY_CORE)

    expect(
      selectNextRsiLever({
        failureCode: "F3_EXACT_CALC_CFG",
        devPlateauStreak: 0,
        cutoff: "ok",
        allowCodeLever: true,
        allowAuthorityLever: false,
        allowLoraLever: false
      }).code
    ).toBe(RSI_LEVER_LA_PROMPT_CONTEXT)

    expect(
      selectNextRsiLever({
        failureCode: "F9_DOMAIN_TOOLCHAIN_GAP",
        devPlateauStreak: 0,
        cutoff: "ok",
        allowCodeLever: false,
        allowAuthorityLever: false,
        allowLoraLever: false
      }).code
    ).toBe(RSI_LEVER_LB_SKILL_TOOL_RECIPE)

    expect(
      selectNextRsiLever({
        failureCode: "F4_TOOL_GRAMMAR_TRUNC",
        devPlateauStreak: 0,
        cutoff: "ok",
        allowCodeLever: true,
        allowAuthorityLever: false,
        allowLoraLever: false
      }).code
    ).toBe(RSI_LEVER_LC_REPO_CODE_HARNESS)
  })

  it("enforces all 11 fail-closed promotion gate rejection codes and admits verified wins", () => {
    const base: RsiPromotionPolicyInput = {
      cutoff: "ok",
      touchedForbiddenPath: false,
      contaminationHits: 0,
      scaffoldsMatch: true,
      confirmHarnessErrors: 0,
      goldenRegressed: false,
      capabilityWinVerified: true,
      confirmRegressionsN10: 0,
      confirmRescuesN01: 4,
      efficiencyGainBps: 0,
      touchedMemory: false,
      retrievalBeatsSimpleSearch: false,
      touchedAuthorityCoax: false,
      authorityMutantsSurvived: 0,
      touchedLora: false,
      surgeryGates1To7Passed: false,
      autoMergeMode: true,
      hop1UnprivilegedPassed: true,
      independentReviewPassed: true,
      reviewerSameAsAuthor: false
    }

    expect(admitRsiPromotion(base)).toEqual({
      admitted: true,
      decision: "promote",
      code: RSI_PROMOTE_ADMIT,
      reason: "promoted"
    })

    // Pareto efficiency win (>= 1500 bps with 0 regressions) promotes even without capability lift
    expect(
      admitRsiPromotion({
        ...base,
        capabilityWinVerified: false,
        confirmRegressionsN10: 0,
        confirmRescuesN01: 0,
        efficiencyGainBps: 1500
      }).code
    ).toBe(RSI_PROMOTE_ADMIT)

    expect(admitRsiPromotion({ ...base, cutoff: "cutoff_tag_spend_cap" }).code).toBe(
      RSI_PROMOTE_DENY_CUTOFF
    )
    expect(admitRsiPromotion({ ...base, touchedForbiddenPath: true }).code).toBe(
      RSI_PROMOTE_DENY_FORBIDDEN_PATH
    )
    expect(admitRsiPromotion({ ...base, contaminationHits: 1 }).code).toBe(
      RSI_PROMOTE_DENY_CONTAMINATION
    )
    expect(admitRsiPromotion({ ...base, scaffoldsMatch: false }).code).toBe(
      RSI_PROMOTE_DENY_SCAFFOLD_MISMATCH
    )
    expect(admitRsiPromotion({ ...base, confirmHarnessErrors: 1 }).code).toBe(
      RSI_PROMOTE_DENY_HARNESS_ERRORS
    )
    expect(admitRsiPromotion({ ...base, goldenRegressed: true }).code).toBe(
      RSI_PROMOTE_DENY_GOLDEN_REGRESSED
    )
    expect(
      admitRsiPromotion({
        ...base,
        capabilityWinVerified: false,
        efficiencyGainBps: 1499
      }).code
    ).toBe(RSI_PROMOTE_DENY_NO_VERIFIED_WIN)
    expect(
      admitRsiPromotion({
        ...base,
        touchedMemory: true,
        retrievalBeatsSimpleSearch: false
      }).code
    ).toBe(RSI_PROMOTE_DENY_MEMORY_FLOOR)
    expect(
      admitRsiPromotion({
        ...base,
        touchedAuthorityCoax: true,
        authorityMutantsSurvived: 2
      }).code
    ).toBe(RSI_PROMOTE_DENY_AUTHORITY_MUTANTS)
    expect(
      admitRsiPromotion({
        ...base,
        touchedLora: true,
        surgeryGates1To7Passed: false
      }).code
    ).toBe(RSI_PROMOTE_DENY_SURGERY_GATES)
    expect(
      admitRsiPromotion({
        ...base,
        autoMergeMode: true,
        reviewerSameAsAuthor: true
      }).code
    ).toBe(RSI_PROMOTE_DENY_REFINERY_REVIEW)
  })
})

describe("rsi-service (#14587): statistical, economic, and Effect v4 JSON wire contracts", () => {
  it("computes exact one-sided McNemar binomial p-values across small and large discordant counts", () => {
    expect(computeExactOneSidedMcNemarPValue(0, 0)).toBe(1)
    expect(computeExactOneSidedMcNemarPValue(0, 4)).toBe(1)
    expect(computeExactOneSidedMcNemarPValue(4, 0)).toBeCloseTo(0.0625, 12)
    expect(computeExactOneSidedMcNemarPValue(5, 0)).toBeCloseTo(0.03125, 12)
    expect(computeExactOneSidedMcNemarPValue(7, 1)).toBeCloseTo(9 / 256, 12)
    expect(computeExactOneSidedMcNemarPValue(3, 3)).toBeCloseTo(42 / 64, 12)

    // Large n > 1024 does not overflow IEEE-754 double
    const largeWinP = computeExactOneSidedMcNemarPValue(900, 600)
    expect(Number.isFinite(largeWinP)).toBe(true)
    expect(largeWinP).toBeGreaterThan(0)
    expect(largeWinP).toBeLessThan(1e-10)
  })

  it("computes deterministic seeded task-cluster bootstrap CIs with zero non-determinism", () => {
    expect(computeTaskClusterBootstrapCi([], [])).toEqual({
      meanDeltaBps: 0,
      low95Bps: 0,
      high95Bps: 0,
      stdErrBps: 0
    })

    const baseTasks = [5000, 6000, 4000, 7000, 5500, 6200, 4800, 5100]
    const candTasks = [5800, 6700, 4900, 7600, 6300, 7100, 5600, 6000]

    const runA = computeTaskClusterBootstrapCi(baseTasks, candTasks, 2500, 42)
    const runB = computeTaskClusterBootstrapCi(baseTasks, candTasks, 2500, 42)
    expect(runA).toEqual(runB)
    expect(runA.meanDeltaBps).toBe(800)
    expect(runA.low95Bps).toBeGreaterThan(700)
    expect(runA.high95Bps).toBeLessThan(900)
    expect(runA.stdErrBps).toBeGreaterThan(0)
  })

  it("computes marginal USD ROI per bps and formats USD credits strictly as $XX.XX", () => {
    expect(computeMarginalRoiMicrosPerBps(1_500_000, 100)).toBe(15_000)
    expect(computeMarginalRoiMicrosPerBps(1_500_000, 0)).toBeNull()
    expect(computeMarginalRoiMicrosPerBps(1_500_000, -50)).toBeNull()
    expect(computeMarginalRoiMicrosPerBps(-100, 50)).toBeNull()

    expect(formatRsiUsdCredits(0)).toBe("$0.00")
    expect(formatRsiUsdCredits(-50_000)).toBe("$0.00")
    expect(formatRsiUsdCredits(650_000)).toBe("$0.65")
    expect(formatRsiUsdCredits(5_000_000)).toBe("$5.00")
    expect(formatRsiUsdCredits(14_200_000)).toBe("$14.20")
    expect(formatRsiUsdCredits(40_000_000)).toBe("$40.00")
  })

  it("round-trips canonical Effect v4 schemas and JSON wire envelopes cleanly", () => {
    const score: RsiScoreOutputV1 = {
      schema: RSI_SCORE_SCHEMA_ID,
      passed: true,
      score_bps: 8450,
      golden_regressed: false,
      harness_errors: 0,
      metrics: {
        p95_latency_ms: 41.2,
        exact_match_pct: 84.5
      }
    }
    const encodedScore = Effect.runSync(encodeRsiScoreOutputJsonEffect(score))
    expect(Option.getOrThrow(parseRsiScoreOutputLine(`  ${encodedScore}\n`))).toEqual(score)
    expect(Effect.runSync(decodeRsiScoreOutputJsonEffect(encodedScore))).toEqual(score)

    const badDecode = Effect.runSyncExit(decodeRsiScoreOutputJsonEffect('{"schema":"wrong.v1"}'))
    expect(badDecode._tag).toBe("Failure")

    const calibration: RsiCalibrationReceipt = {
      schema: RSI_CALIBRATION_SCHEMA_ID,
      receiptId: "rsic_01JXYZ0001",
      loopId: "rsi_01JXYZ0001",
      benchmarkId: "rsib_01JXYZ0001",
      casesSha256: VALID_SHA,
      scorerSha256: VALID_SHA,
      policySha256: VALID_SHA,
      devCaseCount: 24,
      canaryCaseCount: 8,
      confirmCaseCount: 15,
      vaultCaseCount: 12,
      nullProbeScoreBps: 0,
      nullProbeCaughtFailure: true,
      baselineScoreBps: 6420,
      baselineRepeatabilityCvBps: 140,
      maxRepeatabilityCvBps: 500,
      baselineHarnessErrors: 0,
      confirmProtected403Verified: true,
      estimatedCycleUsdMicros: 650_000,
      admitted: true,
      reason: "ok",
      calibratedAtMs: 1_796_774_400_000
    }
    const encodedCalib = Effect.runSync(encodeRsiCalibrationReceiptJsonEffect(calibration))
    expect(Effect.runSync(decodeRsiCalibrationReceiptJsonEffect(encodedCalib))).toEqual(calibration)

    const promotion: RsiPromotionReceipt = {
      schema: RSI_PROMOTION_RECEIPT_SCHEMA_ID,
      promotionId: "rsip_01JXYZ0002",
      loopId: "rsi_01JXYZ0001",
      claimId: "exp_014",
      lever: "L-C_repo_code_harness",
      promotionMode: "draft_pr_human_merge",
      admitted: true,
      reason: "promoted",
      previousScoreBps: 6420,
      newChampionScoreBps: 7180,
      confirmDeltaBps: 760,
      devDeltaBps: 920,
      generalizationGapBps: 160,
      rescuesN01: 6,
      regressionsN10: 0,
      pMcNemarOneSided: 0.015625,
      bootstrapLow95Bps: 420,
      bootstrapHigh95Bps: 1100,
      efficiencyGainBps: 2400,
      spentUsdMicros: 850_000,
      costPerBasisPointMicros: 1118,
      promotedArtifactRef: "pr#418",
      createdAtMs: 1_796_778_000_000
    }
    const encodedPromo = Effect.runSync(encodeRsiPromotionReceiptJsonEffect(promotion))
    expect(Effect.runSync(decodeRsiPromotionReceiptJsonEffect(encodedPromo))).toEqual(promotion)

    // Verify RsiLoopSpec, RsiExperimentClaim, RsiRungVerdict, and RsiLoopError schemas
    const loopSpec: RsiLoopSpec = {
      loopId: "rsi_01JXYZ0001",
      projectId: "prj_01JXYZ0001",
      teamId: null,
      ownerAccountId: "usr_01JXYZ0001",
      slug: "checkout-latency",
      title: "Improve Checkout API Latency",
      goalStatement: "Cut p95 checkout latency while keeping all integration tests green.",
      targetKind: "codebase",
      allowedLevers: ["L-B_skill_tool_recipe", "L-C_repo_code_harness", "L-E_exact_authority_core"],
      promotionMode: "draft_pr_human_merge",
      confidentialityTier: "hardened_os",
      benchmark: {
        benchmarkId: "rsib_01JXYZ0001",
        scaffoldId: "sc_checkout_v1",
        direction: "minimize",
        unitLabel: "p95_ms",
        casesSha256: VALID_SHA,
        scorerSha256: VALID_SHA,
        policySha256: VALID_SHA,
        devCaseCount: 24,
        canaryCaseCount: 8,
        confirmCaseCount: 15,
        vaultCaseCount: 12,
        confirmTrialsPerCase: 3,
        maxRepeatabilityCvBps: 500,
        forbiddenPathGlobs: ["tests/**", "evals/**", "runtime/cloud/*.coax"]
      },
      budget: {
        systemTag: "rsi:checkout-latency",
        monthlyCapUsdMicros: 40_000_000,
        minAccountFloorUsdMicros: 5_000_000,
        maxExperimentUsdMicros: 2_000_000,
        maxConsecutiveFailures: 3
      },
      baselineScoreBps: 6420,
      championScoreBps: 7180,
      championArtifactRef: "pr#418",
      status: "active",
      revision: 2,
      createdAtMs: 1_796_774_000_000,
      updatedAtMs: 1_796_778_000_000
    }
    expect(Option.isSome(Schema.decodeUnknownOption(RsiLoopSpec)(loopSpec))).toBe(true)

    const claim: RsiExperimentClaim = {
      claimId: "exp_014",
      loopId: "rsi_01JXYZ0001",
      fencingEpoch: 3,
      lever: "L-C_repo_code_harness",
      failureCodeTargeted: "F4_TOOL_GRAMMAR_TRUNC",
      hypothesisSummary: "Add prepared statement cache on checkout query path",
      deadEndSignature: "sql:prepared-stmt-cache:v1",
      baseChampionRef: "main@815501d40c",
      maxExperimentUsdMicros: 2_000_000,
      claimedAtMs: 1_796_776_000_000
    }
    expect(Option.isSome(Schema.decodeUnknownOption(RsiExperimentClaim)(claim))).toBe(true)

    const rungVerdict: RsiRungVerdict = {
      claimId: "exp_014",
      loopId: "rsi_01JXYZ0001",
      rung: "rung_3_confirm_abba",
      passed: true,
      stopReason: "completed",
      completedPairs: 15,
      rescuesN01: 6,
      regressionsN10: 0,
      candidateScoreBps: 7180,
      championScoreBps: 6420,
      deltaScoreBps: 760,
      pMcNemarOneSided: 0.015625,
      bootstrapLow95Bps: 420,
      bootstrapHigh95Bps: 1100,
      efficiencyGainBps: 2400,
      harnessErrors: 0,
      goldenRegressed: false,
      spentUsdMicros: 850_000,
      evaluatedAtMs: 1_796_777_500_000
    }
    expect(Option.isSome(Schema.decodeUnknownOption(RsiRungVerdict)(rungVerdict))).toBe(true)

    const loopErr = new RsiLoopError({
      code: "cutoff_tripped",
      status: 402,
      message: "Monthly RSI tag cap ($40.00) reached."
    })
    expect(loopErr._tag).toBe("RsiLoopError")
    expect(loopErr.code).toBe("cutoff_tripped")
  })
})

describe("rsi-service (#14610 / D6): DSE 6 acceptance invariants, honest optimizers, and plateau escalation", () => {
  it("enforces all 6 DSE acceptance invariants fail-closed and admits honest L-A / L-D promotions", () => {
    expect(isValidRsiOptimizerForLever("L-A_prompt_context", "bounded_reflection.v1")).toBe(true)
    expect(isValidRsiOptimizerForLever("L-A_prompt_context", "reanchor_coord_cv.v1")).toBe(false)
    expect(isValidRsiOptimizerForLever("L-D_operator_policy", "reanchor_coord_cv.v1")).toBe(true)
    expect(isValidRsiOptimizerForLever("L-D_operator_policy", "gepa")).toBe(false)
    expect(isValidRsiOptimizerForLever("L-C_repo_code_harness", "code_patch.v1")).toBe(true)
    expect(isValidRsiOptimizerForLever("L-E_exact_authority_core", "classe.v1")).toBe(true)
    expect(isValidRsiOptimizerForLever("L-F_sovereign_lora", "lora.v1")).toBe(true)

    const base: RsiDseInvariantsPolicyInput = {
      compiledArtifactId: "dse_art_0123456789abcdef",
      coversFullArtifact: true,
      hasSealedHoldout: true,
      holdoutDistinctFromTrain: true,
      lever: "L-D_operator_policy",
      claimedOptimizerKind: "reanchor_coord_cv.v1",
      executedOptimizerKind: "reanchor_coord_cv.v1",
      hasDatasetRev: true,
      hasCostEvidence: true,
      championExpectedLossMicros: 2_500_000,
      candidateExpectedLossMicros: 1_900_000
    }

    expect(admitRsiDseInvariants(base)).toEqual({
      admitted: true,
      code: RSI_DSE_ADMIT,
      reason: "ok"
    })
    expect(
      admitRsiDseInvariants({
        ...base,
        lever: "L-A_prompt_context",
        claimedOptimizerKind: "bounded_reflection.v1",
        executedOptimizerKind: "bounded_reflection.v1"
      }).admitted
    ).toBe(true)

    // 1. Missing/partial compiled artifact ID
    expect(admitRsiDseInvariants({ ...base, compiledArtifactId: "" }).code).toBe(
      RSI_DSE_DENY_MISSING_COMPILED_ID
    )
    expect(admitRsiDseInvariants({ ...base, coversFullArtifact: false }).code).toBe(
      RSI_DSE_DENY_MISSING_COMPILED_ID
    )
    // 2. Missing holdout
    expect(admitRsiDseInvariants({ ...base, hasSealedHoldout: false }).code).toBe(
      RSI_DSE_DENY_MISSING_HOLDOUT
    )
    // 3. Train/dev substituted for holdout
    expect(admitRsiDseInvariants({ ...base, holdoutDistinctFromTrain: false }).code).toBe(
      RSI_DSE_DENY_HOLDOUT_TRAIN_REUSE
    )
    // 4. Dishonest / unknown / wrong-lever optimizer
    expect(admitRsiDseInvariants({ ...base, claimedOptimizerKind: "gepa" }).code).toBe(
      RSI_DSE_DENY_INVALID_OPTIMIZER
    )
    expect(
      admitRsiDseInvariants({
        ...base,
        claimedOptimizerKind: "bounded_reflection.v1",
        executedOptimizerKind: "bounded_reflection.v1"
      }).code
    ).toBe(RSI_DSE_DENY_INVALID_OPTIMIZER)
    // 5. Missing dataset_rev
    expect(admitRsiDseInvariants({ ...base, hasDatasetRev: false }).code).toBe(
      RSI_DSE_DENY_MISSING_DATASET_REV
    )
    // 6. Missing cost evidence or expected loss regression
    expect(admitRsiDseInvariants({ ...base, hasCostEvidence: false }).code).toBe(
      RSI_DSE_DENY_MISSING_COST_EVIDENCE
    )
    expect(admitRsiDseInvariants({ ...base, candidateExpectedLossMicros: -1 }).code).toBe(
      RSI_DSE_DENY_MISSING_COST_EVIDENCE
    )
    expect(
      admitRsiDseInvariants({
        ...base,
        championExpectedLossMicros: 2_500_000,
        candidateExpectedLossMicros: 2_500_001
      }).code
    ).toBe(RSI_DSE_DENY_EXPECTED_LOSS_REGRESSED)

    const baseLoss = computeRsiExpectedLossMicros({
      costUsdMicros: 500_000,
      p95LatencyMs: 300,
      scoreBps: 7_000
    })
    const improvedLoss = computeRsiExpectedLossMicros({
      costUsdMicros: 200_000,
      p95LatencyMs: 150,
      scoreBps: 8_200
    })
    expect(improvedLoss).toBeLessThan(baseLoss)
  })

  it("escalates plateauing L-A/L-D -> L-C -> L-E -> L-F and blocks L-F under 85% conservation", () => {
    // Below threshold stays on L-A / L-D
    expect(
      escalateRsiPlateauLever({
        currentLever: "L-A_prompt_context",
        consecutiveNonPromoting: 1,
        cutoff: "ok",
        allowCodeLever: true,
        allowAuthorityLever: true,
        allowLoraLever: true
      })
    ).toEqual({
      code: RSI_LEVER_LA_PROMPT_CONTEXT,
      halted: false,
      escalated: false,
      lever: "L-A_prompt_context"
    })

    // >= 2 consecutive non-promoting L-A or L-D escalates -> L-C -> L-E -> L-F
    expect(
      escalateRsiPlateauLever({
        currentLever: "L-A_prompt_context",
        consecutiveNonPromoting: 2,
        cutoff: "ok",
        allowCodeLever: true,
        allowAuthorityLever: true,
        allowLoraLever: true
      })
    ).toEqual({
      code: RSI_LEVER_LC_REPO_CODE_HARNESS,
      halted: false,
      escalated: true,
      lever: "L-C_repo_code_harness"
    })
    expect(
      escalateRsiPlateauLever({
        currentLever: "L-D_operator_policy",
        consecutiveNonPromoting: 2,
        cutoff: "ok",
        allowCodeLever: false,
        allowAuthorityLever: true,
        allowLoraLever: true
      })
    ).toEqual({
      code: RSI_LEVER_LE_EXACT_AUTHORITY_CORE,
      halted: false,
      escalated: true,
      lever: "L-E_exact_authority_core"
    })
    expect(
      escalateRsiPlateauLever({
        currentLever: "L-C_repo_code_harness",
        consecutiveNonPromoting: 2,
        cutoff: "ok",
        allowCodeLever: true,
        allowAuthorityLever: true,
        allowLoraLever: true
      }).lever
    ).toBe("L-E_exact_authority_core")
    expect(
      escalateRsiPlateauLever({
        currentLever: "L-E_exact_authority_core",
        consecutiveNonPromoting: 2,
        cutoff: "ok",
        allowCodeLever: true,
        allowAuthorityLever: true,
        allowLoraLever: true
      }).lever
    ).toBe("L-F_sovereign_lora")

    // Under 85% conservation, NEVER escalates to L-F
    expect(
      escalateRsiPlateauLever({
        currentLever: "L-E_exact_authority_core",
        consecutiveNonPromoting: 3,
        cutoff: "soft_tier_85_conserve",
        allowCodeLever: true,
        allowAuthorityLever: true,
        allowLoraLever: true
      })
    ).toEqual({
      code: RSI_LEVER_LE_EXACT_AUTHORITY_CORE,
      halted: false,
      escalated: false,
      lever: "L-E_exact_authority_core"
    })
    expect(
      escalateRsiPlateauLever({
        currentLever: "L-D_operator_policy",
        consecutiveNonPromoting: 2,
        cutoff: "cutoff_tag_spend_cap",
        allowCodeLever: true,
        allowAuthorityLever: true,
        allowLoraLever: true
      })
    ).toEqual({
      code: RSI_LEVER_HALT_CUTOFF,
      halted: true,
      escalated: false,
      lever: null
    })
    expect(RSI_LEVER_LD_OPERATOR_POLICY).toBe(4)
    expect(RSI_DOGFOOD_RECEIPT_SCHEMA_ID).toBe("openagents.rsi.dogfood-receipt.v1")
  })
})
