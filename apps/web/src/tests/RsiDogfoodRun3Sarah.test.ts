import { fileURLToPath } from "node:url"
import { it } from "@effect/vitest"
import { NodePersistenceLayer } from "@openagentsinc/shared/node/effect-filesystem.ts"
import {
  admitRsiCalibration,
  admitRsiDseInvariants,
  computeExactOneSidedMcNemarPValue,
  isValidRsiLowerSha256,
  isValidRsiOptimizerForLever,
  RSI_DOGFOOD_RECEIPT_SCHEMA_ID,
  RsiCalibrationReceipt,
  RsiLeverKind,
  RsiPromotionReceipt
} from "@openagentsinc/shared/rsi-service.ts"
import {
  SARAH_EP289_CHAMPION_THRESHOLDS,
  SARAH_EP289_SETTING_PLUGIN_SYNTH,
  SARAH_EP289_SETTING_QUANTUM_HANDOFF,
  SARAH_EP289_SETTING_ROUTE_SURE,
  SARAH_EP289_SETTING_RSI_LAUNCH
} from "@openagentsinc/shared/sarah-ep289.ts"
import { Effect, FileSystem, Path, Schema } from "effect"
import { describe, expect } from "vitest"

const DseVerificationSchema = Schema.Struct({
  admitted: Schema.Boolean,
  reason: Schema.String,
  compiledArtifactId: Schema.String,
  coversFullArtifact: Schema.Boolean,
  hasSealedHoldout: Schema.Boolean,
  holdoutDistinctFromTrain: Schema.Boolean,
  claimedOptimizerKind: Schema.String,
  executedOptimizerKind: Schema.String,
  datasetRev: Schema.String,
  trainSplitSha256: Schema.String,
  holdoutSplitSha256: Schema.String,
  championExpectedLossMicros: Schema.Number,
  candidateExpectedLossMicros: Schema.Number
})

const SarahDogfoodLoopSchema = Schema.Struct({
  slug: Schema.String,
  systemTag: Schema.String,
  template: Schema.String,
  direction: Schema.Literals(["maximize", "minimize"]),
  unitLabel: Schema.String,
  monthlyCapUsdMicros: Schema.Number,
  monthlyCapUsd: Schema.String,
  totalSpentUsdMicros: Schema.Number,
  totalSpentUsd: Schema.String,
  explorerConfirmReads: Schema.Number,
  proposerConfirmReads: Schema.Number,
  holdoutLeakageCount: Schema.Number,
  calibrationReceipt: RsiCalibrationReceipt,
  shift1DeadEnd: Schema.Struct({
    claimId: Schema.String,
    outcome: Schema.String,
    lever: RsiLeverKind,
    failureCode: Schema.String,
    debitedUsdMicros: Schema.Number,
    debitedUsd: Schema.String,
    rolledBackCleanly: Schema.Boolean
  }),
  shift2Champion: Schema.Struct({
    claimId: Schema.String,
    outcome: Schema.Literal("promoted"),
    lever: RsiLeverKind,
    optimizerKind: Schema.String,
    debitedUsdMicros: Schema.Number,
    debitedUsd: Schema.String,
    reanchorCvBeforeBps: Schema.Number,
    reanchorCvAfterBps: Schema.Number,
    reanchorLlmTokenCostUsdMicros: Schema.Number,
    fittedThresholds: Schema.Record(Schema.String, Schema.Number),
    promotionReceipt: RsiPromotionReceipt,
    dseVerification: DseVerificationSchema
  }),
  vaultAudit: Schema.Struct({
    rung: Schema.Literal("rung_4_vault_audit"),
    passed: Schema.Boolean,
    generalizationGapBps: Schema.Number,
    verdict: Schema.String
  })
})

const RsiDogfoodReceiptRun3Schema = Schema.Struct({
  schema: Schema.Literal(RSI_DOGFOOD_RECEIPT_SCHEMA_ID),
  runId: Schema.Literal("rsi_dogfood_run3_sarah_ep289"),
  recordedAtIso: Schema.String,
  currency: Schema.Literal("USD"),
  budgetSummary: Schema.Struct({
    perLoopMonthlyCapUsdMicros: Schema.Number,
    perLoopMonthlyCapUsd: Schema.String,
    totalRunSpendUsdMicros: Schema.Number,
    totalRunSpendUsd: Schema.String,
    withinAllCaps: Schema.Boolean
  }),
  sarahEp289Summary: Schema.Struct({
    totalTurns: Schema.Number,
    routeCount: Schema.Number,
    quantumRouteMovedTo: Schema.Literal("/quantum"),
    sarahFrontDoorRoute: Schema.Literal("/sarah"),
    baselineAccuracyBps: Schema.Number,
    championAccuracyBps: Schema.Number,
    reanchorThresholdsBefore: Schema.Record(Schema.String, Schema.Number),
    reanchorThresholdsAfter: Schema.Record(Schema.String, Schema.Number),
    reanchorCvBeforeBps: Schema.Number,
    reanchorCvAfterBps: Schema.Number,
    reanchorLlmTokenCostUsdMicros: Schema.Number,
    sqliteRestartVerified: Schema.Boolean,
    oaProCliVerified: Schema.Boolean,
    persistedPolicyPath: Schema.String
  }),
  loops: Schema.Array(SarahDogfoodLoopSchema)
})

const SarahPolicyArtifactSchema = Schema.Struct({
  model_identity: Schema.String,
  prompt_spec: Schema.String,
  decision: Schema.Struct({
    thresholds: Schema.Record(Schema.String, Schema.Number)
  })
})

const decodeRun3ReceiptJson = Schema.decodeUnknownEffect(
  Schema.fromJsonString(RsiDogfoodReceiptRun3Schema)
)
const decodeSarahPolicyJson = Schema.decodeUnknownEffect(
  Schema.fromJsonString(SarahPolicyArtifactSchema)
)

const REPO_ROOT = fileURLToPath(new URL("../../../../", import.meta.url))

describe("RSI Dogfood Run #3: Sarah Episode 289 Composable General Agent Launch (rsi:sarah-ep289-launch)", () => {
  it.effect(
    "validates committed dogfood-run3-sarah-289-receipt.json, ReAnchor policy parity, DSE invariants, and zero Confirm leakage",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const pathSvc = yield* Path.Path
        const receiptRaw = yield* fs.readFileString(
          pathSvc.join(REPO_ROOT, "docs/rsi/baselines/dogfood-run3-sarah-289-receipt.json")
        )
        const policyRaw = yield* fs.readFileString(
          pathSvc.join(REPO_ROOT, "docs/rsi/baselines/sarah-ep289-reanchor-policy.json")
        )

        const receipt = yield* decodeRun3ReceiptJson(receiptRaw)
        const policy = yield* decodeSarahPolicyJson(policyRaw)

        expect(receipt.budgetSummary.withinAllCaps).toBe(true)
        expect(receipt.budgetSummary.totalRunSpendUsdMicros).toBeGreaterThan(0)
        expect(receipt.budgetSummary.totalRunSpendUsdMicros).toBeLessThanOrEqual(10_000_000)

        expect(receipt.sarahEp289Summary.totalTurns).toBe(64)
        expect(receipt.sarahEp289Summary.routeCount).toBe(8)
        expect(receipt.sarahEp289Summary.championAccuracyBps).toBe(10_000)
        expect(receipt.sarahEp289Summary.reanchorCvAfterBps).toBe(10_000)
        expect(receipt.sarahEp289Summary.reanchorLlmTokenCostUsdMicros).toBe(0)
        expect(receipt.sarahEp289Summary.sqliteRestartVerified).toBe(true)
        expect(receipt.sarahEp289Summary.oaProCliVerified).toBe(true)

        // Persisted ReAnchor policy matches shipped SARAH_EP289_CHAMPION_THRESHOLDS in @openagentsinc/shared
        expect(policy.decision.thresholds[SARAH_EP289_SETTING_ROUTE_SURE]).toBe(
          SARAH_EP289_CHAMPION_THRESHOLDS[SARAH_EP289_SETTING_ROUTE_SURE]
        )
        expect(policy.decision.thresholds[SARAH_EP289_SETTING_PLUGIN_SYNTH]).toBe(
          SARAH_EP289_CHAMPION_THRESHOLDS[SARAH_EP289_SETTING_PLUGIN_SYNTH]
        )
        expect(policy.decision.thresholds[SARAH_EP289_SETTING_RSI_LAUNCH]).toBe(
          SARAH_EP289_CHAMPION_THRESHOLDS[SARAH_EP289_SETTING_RSI_LAUNCH]
        )
        expect(policy.decision.thresholds[SARAH_EP289_SETTING_QUANTUM_HANDOFF]).toBe(
          SARAH_EP289_CHAMPION_THRESHOLDS[SARAH_EP289_SETTING_QUANTUM_HANDOFF]
        )

        const loop = receipt.loops[0]!
        expect(loop.explorerConfirmReads).toBe(0)
        expect(loop.proposerConfirmReads).toBe(0)
        expect(loop.holdoutLeakageCount).toBe(0)
        const calibCheck = admitRsiCalibration({
          casesSha256: loop.calibrationReceipt.casesSha256,
          scorerSha256: loop.calibrationReceipt.scorerSha256,
          policySha256: loop.calibrationReceipt.policySha256,
          devCases: loop.calibrationReceipt.devCaseCount,
          confirmCases: loop.calibrationReceipt.confirmCaseCount,
          nullProbeCaughtFailure: loop.calibrationReceipt.nullProbeCaughtFailure,
          baselineHarnessErrors: loop.calibrationReceipt.baselineHarnessErrors,
          confirmProtected403Verified: loop.calibrationReceipt.confirmProtected403Verified,
          baselineCvBps: loop.calibrationReceipt.baselineRepeatabilityCvBps,
          maxCvBps: loop.calibrationReceipt.maxRepeatabilityCvBps
        })
        expect(calibCheck.admitted).toBe(true)
        expect(calibCheck.reason).toBe("ok")
        expect(loop.shift1DeadEnd.rolledBackCleanly).toBe(true)
        expect(loop.shift1DeadEnd.outcome).toBe("rolled_back_sprt_bailout")

        const promo = loop.shift2Champion.promotionReceipt
        expect(promo.admitted).toBe(true)
        expect(promo.newChampionScoreBps).toBe(10_000)
        expect(promo.rescuesN01).toBeGreaterThanOrEqual(6)
        expect(promo.regressionsN10).toBe(0)
        expect(promo.pMcNemarOneSided).toBeCloseTo(
          computeExactOneSidedMcNemarPValue(promo.rescuesN01, promo.regressionsN10),
          8
        )
        expect(promo.pMcNemarOneSided).toBeLessThanOrEqual(0.05)

        const dse = loop.shift2Champion.dseVerification
        expect(dse.admitted).toBe(true)
        expect(isValidRsiLowerSha256(dse.compiledArtifactId)).toBe(true)
        expect(isValidRsiOptimizerForLever("L-D_operator_policy", dse.executedOptimizerKind)).toBe(
          true
        )
        const dseCheck = admitRsiDseInvariants({
          compiledArtifactId: dse.compiledArtifactId,
          coversFullArtifact: dse.coversFullArtifact,
          hasSealedHoldout: dse.hasSealedHoldout,
          holdoutDistinctFromTrain: dse.holdoutDistinctFromTrain,
          lever: loop.shift2Champion.lever,
          claimedOptimizerKind: dse.claimedOptimizerKind,
          executedOptimizerKind: dse.executedOptimizerKind,
          hasDatasetRev: dse.datasetRev === loop.calibrationReceipt.casesSha256,
          hasCostEvidence: true,
          championExpectedLossMicros: dse.championExpectedLossMicros,
          candidateExpectedLossMicros: dse.candidateExpectedLossMicros
        })
        expect(dseCheck.admitted).toBe(true)
        expect(dseCheck.reason).toBe("ok")

        expect(loop.vaultAudit.passed).toBe(true)
      }).pipe(Effect.provide(NodePersistenceLayer))
  )
})
