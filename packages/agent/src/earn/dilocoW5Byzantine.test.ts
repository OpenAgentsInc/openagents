import { Effect } from "effect"
import { describe, expect, it } from "vitest"
import { sha256Hex } from "@openagentsinc/shared/sha256.ts"
import {
  SharedOwnerFirstGovernor,
  verifyTier0ValidatorBatchProof,
  verifyTier1W4RolloutSettlement
} from "./computeGovernor.ts"
import {
  CH325_REQUIRED_BUG_INVARIANT_COUNT,
  computeW5VrfProofSha256,
  DILOCO_FP64_NULLSPACE_MAX_RESIDUAL,
  feistelPermuteShardIndex,
  packSparseLoCoInt8Delta,
  runW5DilocoSurvivalCampaign,
  SDC_CANARY_REQUIRED_STEPS,
  type Ch325PreflightGateReceipt,
  type SdcCanary250Receipt,
  type W5DilocoWorkerSubmission,
  type W5OuterRoundInput
} from "./dilocoEarnEngine.ts"
import { buildNonMonetaryNipXpAttestation } from "./rsiRoyaltyBridge.ts"

const makePubkey = (tag: string): string => sha256Hex(new TextEncoder().encode(tag))

const CLEAN_PREFLIGHT: Ch325PreflightGateReceipt = {
  schema: "psionic.zealot-train.preflight.ch325.v1",
  passedInvariantCount: CH325_REQUIRED_BUG_INVARIANT_COUNT,
  failedBugIds: [],
  dion3GramNsHealthy: true,
  bf16SrAdamwBytesPerParam: 6,
  exposureLedgerZlr1Clean: true
}

const CANARY_HASH = sha256Hex(new TextEncoder().encode("sdc-250-golden-canary"))
const CLEAN_SDC: SdcCanary250Receipt = {
  stepsCompleted: SDC_CANARY_REQUIRED_STEPS,
  expectedCanarySha256: CANARY_HASH,
  observedCanarySha256: CANARY_HASH,
  maxAbsDrift: 2.5e-7,
  nanOrInfCount: 0
}

function makeWorkerSub(opts: {
  readonly workerId: string
  readonly pubkey: string
  readonly backend: "metal" | "cuda" | "tpu"
  readonly generation: number
  readonly shardIndex: number
  readonly vector: ReadonlyArray<number>
  readonly seed: string
  readonly preflight?: Ch325PreflightGateReceipt | undefined
  readonly sdcCanary?: SdcCanary250Receipt | undefined
}): W5DilocoWorkerSubmission {
  const sparseDelta = packSparseLoCoInt8Delta(opts.vector, 12 * 1024 * 1024)
  const scale = sparseDelta.scalesF32[0]!
  const spotIndices = [0, 3, 7]
  const expectedValues = spotIndices.map((idx) => sparseDelta.quantizedCodesI8[idx]! * scale)
  const vrfProofSha256 = computeW5VrfProofSha256({
    challengeSeed: opts.seed,
    workerPubkey: opts.pubkey,
    spotIndices,
    expectedValues
  })
  return {
    workerId: opts.workerId,
    workerPubkey: opts.pubkey,
    backend: opts.backend,
    generation: opts.generation,
    shardIndex: opts.shardIndex,
    preflight: opts.preflight ?? CLEAN_PREFLIGHT,
    sdcCanary: opts.sdcCanary ?? CLEAN_SDC,
    sparseDelta,
    vrfChallengeSeed: opts.seed,
    vrfSpotIndices: spotIndices,
    vrfExpectedValues: expectedValues,
    vrfProofSha256
  }
}

describe("W5 DiLoCo 4-Node Byzantine E2E, O(1) Feistel, FP64 Null-Space & K=3 Survival Escrow (#15126)", () => {
  it("bijectively permutes shard indices via 4-round cycle-walking Feistel in O(1) memory", () => {
    for (const domainSize of [1, 7, 64, 313]) {
      const seen = new Set<number>()
      for (let i = 0; i < domainSize; i += 1) {
        const mapped = feistelPermuteShardIndex(i, domainSize, 0x15126)
        expect(mapped).toBeGreaterThanOrEqual(0)
        expect(mapped).toBeLessThan(domainSize)
        seen.add(mapped)
      }
      expect(seen.size).toBe(domainSize)
    }
  })

  it("rejects sign-flip Byzantine node (PA_VERDICT_STRIKE), pays honest validator 15%, enforces FP64 <1e-7 & SO-09/DEAD-TB-009/Ch.274, and releases K=3 survival escrow", () => {
    const validatorPk = makePubkey("validator-honest")
    const honestMetal1 = makePubkey("worker-metal-1")
    const honestMetal2 = makePubkey("worker-metal-2")
    const honestCuda3 = makePubkey("worker-cuda-3")
    const byzantineFlip4 = makePubkey("worker-byzantine-signflip-4")

    const baseGrad = [0.42, -0.31, 0.18, 0.55, -0.22, 0.37, -0.14, 0.29, 0.48, -0.19, 0.33, -0.41]
    const protectedBasis = [
      [1, 0, 1, 0, -1, 0, 1, 0, 0, 1, 0, -1],
      [0, 1, 0, -1, 0, 1, 0, 1, -1, 0, 1, 0]
    ]

    const buildRound = (roundNum: number, forceSo09Fail = false): W5OuterRoundInput => {
      const gen = 10 + roundNum
      const seed = `w5-round-${roundNum}`
      return {
        roundNumber: roundNum,
        currentGeneration: gen,
        maxByzantineF: 1,
        roundRewardSats: 1_000,
        validatorPubkey: validatorPk,
        submissions: [
          makeWorkerSub({
            workerId: "metal-1",
            pubkey: honestMetal1,
            backend: "metal",
            generation: gen,
            shardIndex: feistelPermuteShardIndex(0, 128, roundNum),
            vector: baseGrad,
            seed
          }),
          makeWorkerSub({
            workerId: "metal-2",
            pubkey: honestMetal2,
            backend: "metal",
            generation: gen - 1, // staleness lag = 1 -> 1/(1+1) = 0.5 damping
            shardIndex: feistelPermuteShardIndex(1, 128, roundNum),
            vector: baseGrad.map((v) => v * 1.02),
            seed
          }),
          makeWorkerSub({
            workerId: "cuda-3",
            pubkey: honestCuda3,
            backend: "cuda",
            generation: gen,
            shardIndex: feistelPermuteShardIndex(2, 128, roundNum),
            vector: baseGrad.map((v) => v * 0.98),
            seed
          }),
          makeWorkerSub({
            workerId: "byzantine-4",
            pubkey: byzantineFlip4,
            backend: "cuda",
            generation: gen,
            shardIndex: feistelPermuteShardIndex(3, 128, roundNum),
            // Sign-flip Byzantine attack (-4x opposite direction)
            vector: baseGrad.map((v) => -4.0 * v),
            seed
          })
        ],
        protectedNullSpaceBasis: protectedBasis,
        promotionGates: {
          so09Passed: !forceSo09Fail,
          so09LatencyMs: 11.4,
          deadTb009ReadonlyHighEffortRatio: 0.02,
          restraintRegressions: 0,
          ch274QuarantinePassed: true,
          ch247BlindnessClean: true
        },
        bep52PropagationMs: 1_420 // < 3,000 ms BEP-52 propagation ceiling
      }
    }

    // 1. Only 2 rounds (< K=3) -> escrow stays locked!
    const twoRoundPreview = runW5DilocoSurvivalCampaign([buildRound(1), buildRound(2)])
    expect(twoRoundPreview.consecutiveSurvivedRounds).toBe(2)
    expect(twoRoundPreview.escrowUnlockedAtK3).toBe(false)
    expect(twoRoundPreview.settledWorkerSatsByPubkey.size).toBe(0)

    // 2. Rollback at round 3 (SO-09 failure) wipes pending rounds 1 & 2 worker escrow while validator still gets paid!
    const rolledBack = runW5DilocoSurvivalCampaign([
      buildRound(1),
      buildRound(2),
      buildRound(3, true)
    ])
    expect(rolledBack.consecutiveSurvivedRounds).toBe(0)
    expect(rolledBack.escrowUnlockedAtK3).toBe(false)
    expect(rolledBack.settledWorkerSatsByPubkey.size).toBe(0)
    expect(rolledBack.totalValidatorSats).toBe(450) // 150 sats/round * 3 rounds

    // 3. Full K=3 un-rolled-back campaign promotes all 3 rounds and unlocks Spark L2 survival escrow!
    const campaign = runW5DilocoSurvivalCampaign([buildRound(1), buildRound(2), buildRound(3)])
    expect(campaign.consecutiveSurvivedRounds).toBe(3)
    expect(campaign.escrowUnlockedAtK3).toBe(true)
    expect(campaign.totalValidatorSats).toBe(450) // 15% of 3,000 sats
    expect(campaign.settledWorkerSatsByPubkey.get(byzantineFlip4)).toBeUndefined()

    for (const r of campaign.rounds) {
      expect(r.promoted).toBe(true)
      expect(r.bep52PropagatedWithin3s).toBe(true)
      expect(r.fp64NullSpaceResidual).toBeLessThan(DILOCO_FP64_NULLSPACE_MAX_RESIDUAL)
      const byzVerdict = r.workerVerdicts.find((v) => v.workerPubkey === byzantineFlip4)
      expect(byzVerdict?.verdict).toBe("PA_VERDICT_STRIKE")
      const laggedVerdict = r.workerVerdicts.find((v) => v.workerPubkey === honestMetal2)
      expect(laggedVerdict?.stalenessLag).toBe(1)
      expect(laggedVerdict?.dampingFactor).toBeCloseTo(0.5, 6)
    }

    const totalHonestSettled =
      (campaign.settledWorkerSatsByPubkey.get(honestMetal1) ?? 0) +
      (campaign.settledWorkerSatsByPubkey.get(honestMetal2) ?? 0) +
      (campaign.settledWorkerSatsByPubkey.get(honestCuda3) ?? 0)
    // Conservation: honestWorkers + validator + withheldByzantine === 3,000 sats
    expect(
      totalHonestSettled + campaign.totalValidatorSats + campaign.totalWithheldByzantineSats
    ).toBe(3_000)

    // 4. Regression (BUG-5): Round 4 worker NEVER unlocks prematurely at K=1 when Round 5 fails/rolls back!
    const newWorkerR4 = makePubkey("worker-r4-newcomer")
    const round4WithNewcomer: W5OuterRoundInput = {
      ...buildRound(4),
      submissions: [
        makeWorkerSub({
          workerId: "r4-new",
          pubkey: newWorkerR4,
          backend: "metal",
          generation: 14,
          shardIndex: 7,
          vector: baseGrad,
          seed: "w5-round-4"
        }),
        ...buildRound(4).submissions.slice(1)
      ]
    }
    const r4RollbackCampaign = runW5DilocoSurvivalCampaign([
      buildRound(1),
      buildRound(2),
      buildRound(3),
      round4WithNewcomer,
      buildRound(5, true) // rollback at R5!
    ])
    expect(r4RollbackCampaign.settledWorkerSatsByPubkey.get(newWorkerR4)).toBeUndefined()

    // Full second K=3 cohort [R4, R5, R6] unlocks R4 newcomer cleanly at R6
    const r6FullCampaign = runW5DilocoSurvivalCampaign([
      buildRound(1),
      buildRound(2),
      buildRound(3),
      round4WithNewcomer,
      buildRound(5),
      buildRound(6)
    ])
    expect(r6FullCampaign.settledWorkerSatsByPubkey.get(newWorkerR4) ?? 0).toBeGreaterThan(0)
  })

  it("preempts active MESH jobs immediately (<5ms) when LOCAL or TRUSTED arrives via runGovernedAsync / runGovernedEffect (BUG-6)", async () => {
    const gov = new SharedOwnerFirstGovernor({
      onlyOnAc: false,
      gpuTempC: 48,
      apfsFreeGib: 120,
      wiredCompressorPercent: 40,
      idleForSec: 300,
      metalLockHeld: false
    })

    const meshTasks = Array.from({ length: 4 }, () =>
      gov.runGovernedAsync({ workloadPriority: "MESH" }, (signal) => {
        return new Promise<string>((resolve) => {
          const timer = setTimeout(() => resolve("mesh_finished"), 2_000)
          signal.addEventListener(
            "abort",
            () => {
              clearTimeout(timer)
              resolve("aborted")
            },
            { once: true }
          )
        })
      })
    )
    expect(gov.getActiveJobCount()).toBe(4)

    const localOutcome = await Effect.runPromise(
      gov.runGovernedEffect({ workloadPriority: "LOCAL" }, async () => "local_done")
    )
    expect(localOutcome.ok).toBe(true)
    const settledMesh = await Promise.all(meshTasks)
    expect(settledMesh.every((r) => !r.ok && r.status === "preempted")).toBe(true)
    expect(gov.getLastPreemptionReceipt()?.abortedTaskCount).toBe(4)
    expect(gov.getLastPreemptionReceipt()?.withinBudget).toBe(true)
  })

  it("enforces Lane 2a W4 85/15 strike withholding (paying honest validator 15%), Tier-0 5-50 sats, and NIP-XP=0", () => {
    const workerPk = makePubkey("w4-cheater")
    const valPk = makePubkey("w4-honest-validator")

    const strikeRes = verifyTier1W4RolloutSettlement({
      shardId: "shard_01",
      workerPubkey: workerPk,
      validatorPubkey: valPk,
      totalRewardSats: 200,
      groupSizeG: 8,
      nPass: 0,
      sandboxNetworkNone: true,
      testExitCode: 1,
      verdict: "PA_VERDICT_STRIKE"
    })
    expect(strikeRes.ok).toBe(true)
    expect(strikeRes.workerSats).toBe(0)
    expect(strikeRes.validatorSats).toBe(30) // 15% paid to honest validator!
    expect(strikeRes.withheldCheaterSats).toBe(170) // 85% withheld from cheater!

    const selfVal = verifyTier1W4RolloutSettlement({
      shardId: "shard_02",
      workerPubkey: workerPk,
      validatorPubkey: workerPk,
      totalRewardSats: 200,
      groupSizeG: 8,
      nPass: 3,
      sandboxNetworkNone: true,
      testExitCode: 0,
      verdict: "PA_VERDICT_PASS"
    })
    expect(selfVal.ok).toBe(false)
    expect(selfVal.rejectionCode).toBe("self_validation_forbidden")

    const t0 = verifyTier0ValidatorBatchProof({
      batchId: "b1",
      validatorPubkey: valPk,
      so09FramesVerified: 16,
      fenixExecReceiptsVerified: 8,
      ir7WitnessesVerified: 4,
      exposureAuditsClean: true,
      maxFrameLatencyMs: 12
    })
    expect(t0.ok).toBe(true)
    expect(t0.payoutSats).toBeGreaterThanOrEqual(5)
    expect(t0.payoutSats).toBeLessThanOrEqual(50)

    const xp = buildNonMonetaryNipXpAttestation({ subjectPubkey: valPk, xpPoints: 100 })
    expect(xp.monetaryValueAlwaysZero).toBe(0)
    expect(() =>
      buildNonMonetaryNipXpAttestation({
        subjectPubkey: valPk,
        xpPoints: 100,
        claimedMonetarySats: 1
      })
    ).toThrow()
  })
})
