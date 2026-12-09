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
import { Effect, FileSystem, Path, Schema } from "effect"
import { describe, expect } from "vitest"

const WordinessSnapshotSchema = Schema.Struct({
  strings: Schema.Number,
  totalWords: Schema.Number,
  bloatWords: Schema.Number,
  wallCount: Schema.Number,
  fillerCount: Schema.Number,
  overBudgetCount: Schema.Number,
  wordinessScore: Schema.Number,
  fileCount: Schema.Number
})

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

const DogfoodLoopReceiptSchema = Schema.Struct({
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
    firstBadSeq: Schema.Number,
    sprtBailedOutEarly: Schema.Boolean,
    canaryPairsEvaluated: Schema.Number,
    canaryTotalCases: Schema.Number,
    debitedUsdMicros: Schema.Number,
    debitedUsd: Schema.String,
    deadEndSignature: Schema.String,
    rolledBackCleanly: Schema.Boolean
  }),
  shift2Champion: Schema.Struct({
    claimId: Schema.String,
    outcome: Schema.Literal("promoted"),
    lever: RsiLeverKind,
    optimizerKind: Schema.String,
    confirmAbbaPairsEvaluated: Schema.Number,
    debitedUsdMicros: Schema.Number,
    debitedUsd: Schema.String,
    chatPromotionCardEmitted: Schema.Boolean,
    promotionReceipt: RsiPromotionReceipt,
    dseVerification: DseVerificationSchema
  }),
  vaultAudit: Schema.Struct({
    rung: Schema.Literal("rung_4_vault_audit"),
    passed: Schema.Boolean,
    generalizationGapBps: Schema.Number,
    verdict: Schema.String
  }),
  lessonsExcerpt: Schema.String
})

const RsiDogfoodReceiptV1Schema = Schema.Struct({
  schema: Schema.Literal(RSI_DOGFOOD_RECEIPT_SCHEMA_ID),
  runId: Schema.String,
  issueNumber: Schema.Number,
  recordedAtIso: Schema.String,
  currency: Schema.Literal("USD"),
  budgetSummary: Schema.Struct({
    perLoopMonthlyCapUsdMicros: Schema.Number,
    perLoopMonthlyCapUsd: Schema.String,
    totalRunSpendUsdMicros: Schema.Number,
    totalRunSpendUsd: Schema.String,
    withinAllCaps: Schema.Boolean
  }),
  wordinessRepoDelta: Schema.Struct({
    baseline: WordinessSnapshotSchema,
    champion: WordinessSnapshotSchema,
    delta: Schema.Struct({
      visibleWordsDelta: Schema.Number,
      bloatWordsDelta: Schema.Number,
      wallCountDelta: Schema.Number,
      fillerHitsDelta: Schema.Number,
      overBudgetDelta: Schema.Number,
      wordinessScoreDelta: Schema.Number,
      filesImprovedCount: Schema.Number
    })
  }),
  companyAgentBenchSummary: Schema.Struct({
    suiteASimpleSearchAcc: Schema.Number,
    suiteAMemoryHarnessAcc: Schema.Number,
    suiteAOverallDelta: Schema.Number,
    suiteAFutureLeakageViolations: Schema.Number,
    suiteAGatePassed: Schema.Boolean,
    suiteBAnchorElo: Schema.Number,
    suiteBColleagueLoraElo: Schema.Number,
    suiteBColleagueLoraCiLow: Schema.Number,
    suiteBColleagueLoraCiHigh: Schema.Number,
    suiteBStyleHackingFlagsOnChampion: Schema.Number,
    reanchorSilenceBiasBefore: Schema.Number,
    reanchorSilenceBiasAfter: Schema.Number,
    reanchorCvBeforeBps: Schema.Number,
    reanchorCvAfterBps: Schema.Number,
    reanchorLlmTokenCostUsdMicros: Schema.Number,
    persistedPolicyPath: Schema.String
  }),
  loops: Schema.Array(DogfoodLoopReceiptSchema)
})

const OperatorPolicyArtifactSchema = Schema.Struct({
  model_identity: Schema.String,
  prompt_spec: Schema.String,
  decision: Schema.Struct({
    thresholds: Schema.Record(Schema.String, Schema.Number)
  })
})

const decodeDogfoodReceiptJson = Schema.decodeUnknownEffect(
  Schema.fromJsonString(RsiDogfoodReceiptV1Schema)
)
const decodeOperatorPolicyJson = Schema.decodeUnknownEffect(
  Schema.fromJsonString(OperatorPolicyArtifactSchema)
)

const testDir = fileURLToPath(new URL(".", import.meta.url))

describe("RSI Phase R9 (#14596): Dogfood Run #1 Production Receipt & DSE Invariant Verification", () => {
  it.effect(
    "validates dogfood-run1-receipt.json schema, DSE 6-invariants, paired ABBA Confirm wins, <$10.00 spend, and 0 holdout leakage",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const pathSvc = yield* Path.Path
        const repoRoot = pathSvc.resolve(testDir, "../../../..")

        const receiptPath = pathSvc.join(
          repoRoot,
          "docs/rsi/baselines/dogfood-run1-receipt.json"
        )
        const rawReceipt = yield* fs.readFileString(receiptPath)

        // Strict USD-only v1 check: zero crypto/sats leakage in receipt
        expect(rawReceipt.toLowerCase()).not.toMatch(/\b(sats|bitcoin|lightning)\b/)

        const receipt = yield* decodeDogfoodReceiptJson(rawReceipt)
        expect(receipt.schema).toBe("openagents.rsi.dogfood-receipt.v1")
        expect(receipt.issueNumber).toBe(14596)
        expect(receipt.currency).toBe("USD")
        expect(receipt.budgetSummary.perLoopMonthlyCapUsdMicros).toBe(10_000_000)
        expect(receipt.budgetSummary.perLoopMonthlyCapUsd).toBe("$10.00")
        expect(receipt.budgetSummary.withinAllCaps).toBe(true)
        expect(receipt.loops).toHaveLength(2)

        // Verify repo-wide UI wordiness compaction win (`rsi:ui-wordiness`)
        const wd = receipt.wordinessRepoDelta
        expect(wd.delta.visibleWordsDelta).toBeLessThan(0)
        expect(wd.delta.bloatWordsDelta).toBeLessThanOrEqual(-80)
        expect(wd.champion.bloatWords).toBeLessThan(150)
        expect(wd.delta.wallCountDelta).toBeLessThanOrEqual(-15)
        expect(wd.delta.fillerHitsDelta).toBeLessThanOrEqual(-10)
        expect(wd.delta.wordinessScoreDelta).toBeLessThanOrEqual(-300)
        expect(wd.delta.filesImprovedCount).toBeGreaterThanOrEqual(30)

        // Verify Company Agent Bench & ReAnchor calibration (`rsi:company-operators`)
        const cab = receipt.companyAgentBenchSummary
        expect(cab.suiteAGatePassed).toBe(true)
        expect(cab.suiteAMemoryHarnessAcc).toBeGreaterThan(cab.suiteASimpleSearchAcc + 0.12)
        expect(cab.suiteAFutureLeakageViolations).toBe(0)
        expect(cab.suiteBColleagueLoraElo).toBeGreaterThan(cab.suiteBAnchorElo)
        expect(cab.suiteBStyleHackingFlagsOnChampion).toBe(0)
        expect(cab.reanchorSilenceBiasBefore).toBe(0.78)
        expect(cab.reanchorSilenceBiasAfter).toBe(0.65)
        expect(cab.reanchorCvAfterBps).toBeGreaterThan(cab.reanchorCvBeforeBps)
        expect(cab.reanchorLlmTokenCostUsdMicros).toBe(0)

        const policyPath = pathSvc.join(repoRoot, cab.persistedPolicyPath)
        const rawPolicy = yield* fs.readFileString(policyPath)
        const parsedPolicy = yield* decodeOperatorPolicyJson(rawPolicy)
        expect(parsedPolicy.decision.thresholds["slack.triage.silence_bias"]).toBe(0.65)

        // Verify both loops' calibration, Shift 1 rollback, Shift 2 DSE + Confirm promotion, and 0 holdout leakage
        for (const loop of receipt.loops) {
          expect(loop.totalSpentUsdMicros).toBeGreaterThan(0)
          expect(loop.totalSpentUsdMicros).toBeLessThan(10_000_000)
          expect(loop.totalSpentUsd.startsWith("$")).toBe(true)

          // Zero Confirm holdout reads or lesson leakage
          expect(loop.explorerConfirmReads).toBe(0)
          expect(loop.proposerConfirmReads).toBe(0)
          expect(loop.holdoutLeakageCount).toBe(0)

          // Day-Zero Calibration re-validated via #authority mirror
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

          // Shift 1 negative result & clean rollback
          expect(loop.shift1DeadEnd.rolledBackCleanly).toBe(true)
          expect(loop.shift1DeadEnd.debitedUsdMicros).toBeGreaterThan(0)
          expect(loop.lessonsExcerpt).toContain(`Lesson ${loop.shift1DeadEnd.claimId}`)

          // Shift 2 Champion promotion & paired ABBA Confirm statistical rigor
          const promo = loop.shift2Champion.promotionReceipt
          expect(promo.admitted).toBe(true)
          expect(promo.reason).toBe("promoted")
          expect(promo.confirmDeltaBps).toBeGreaterThan(0)
          expect(promo.rescuesN01).toBeGreaterThanOrEqual(6)
          expect(promo.regressionsN10).toBe(0)
          expect(promo.pMcNemarOneSided).toBeLessThanOrEqual(0.05)
          expect(promo.pMcNemarOneSided).toBeCloseTo(
            computeExactOneSidedMcNemarPValue(promo.rescuesN01, promo.regressionsN10),
            8
          )
          expect(promo.bootstrapLow95Bps).toBeGreaterThan(0)
          expect(promo.bootstrapHigh95Bps).toBeGreaterThan(promo.bootstrapLow95Bps)
          expect(loop.shift2Champion.chatPromotionCardEmitted).toBe(true)

          // Re-verify all 6 DSE Acceptance Invariants (#14610)
          const dse = loop.shift2Champion.dseVerification
          expect(dse.admitted).toBe(true)
          expect(dse.reason).toBe("ok")
          expect(isValidRsiLowerSha256(dse.compiledArtifactId)).toBe(true)
          expect(dse.coversFullArtifact).toBe(true)
          expect(dse.hasSealedHoldout).toBe(true)
          expect(dse.holdoutDistinctFromTrain).toBe(true)
          expect(dse.trainSplitSha256).not.toBe(dse.holdoutSplitSha256)
          expect(isValidRsiOptimizerForLever(loop.shift2Champion.lever, dse.executedOptimizerKind)).toBe(
            true
          )
          expect(dse.claimedOptimizerKind).toBe(dse.executedOptimizerKind)
          expect(dse.datasetRev).toBe(loop.calibrationReceipt.casesSha256)
          expect(dse.championExpectedLossMicros).toBeGreaterThan(0)
          expect(dse.candidateExpectedLossMicros).toBeGreaterThan(0)
          expect(dse.candidateExpectedLossMicros).toBeLessThan(dse.championExpectedLossMicros)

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

          // Rung 4 periodic Vault generalization gap audit
          expect(loop.vaultAudit.passed).toBe(true)
          expect(loop.vaultAudit.verdict).toBe("ok")
        }
      }).pipe(Effect.provide(NodePersistenceLayer))
  )
})
