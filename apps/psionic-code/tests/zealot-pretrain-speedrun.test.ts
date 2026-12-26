/**
 * `ZP-04` (`OpenAgentsInc/openagents#15029`) Verification Suite:
 *   1. Frozen Statistical Verifier (`evals/zealot-gate/verify-pretrain-record.ts`):
 *      Unit + `@anomaly/tear/pbt/vitest` property checks proving deterministic rejection of:
 *        (a) `< 8` trials,
 *        (b) mutated / non-`0xC0FFEE+0..7` seeds,
 *        (c) cherry-picked or dropped trial subsets,
 *        (d) early-stopped incomplete `WSD` schedules,
 *        (e) `p >= 0.001` noise wins (`mean_8(cand) >= mean_8(ctl) - 3.09 * sigma_ctl / sqrt(8)`),
 *        plus step-time regressions (`cand_step_ms > ctl_step_ms`) and read-only file integrity.
 *   2. 3-Tier `1 -> 3 -> 8` Speedrun Harness (`evals/zealot-gate/run-pretrain-speedrun.ts`):
 *      Sub-`sigma` Stage-A retention, Stage-B orthogonal candidate stacking, Stage-C frozen gate,
 *      and append-only positive + negative ledger conservation (`pretrain_speedrun_ledger.jsonl`).
 *   3. Non-Polling One-Shot Cluster Monitor (`evals/zealot-gate/monitor-zealot-run.ts`):
 *      Healthy, grad-spike-degraded, and Spot-preempted (`exit 130`) `metrics.jsonl` fixtures,
 *      exact goodput `%` (`achieved_step_tokens / wall_clock_capacity`), opt-in
 *      `--auto-resume-preempted`, `--watch` refusal, and `STATUS.md` append-only PBT invariants.
 */
import { spawnSync } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { gen, property } from "@anomaly/tear/pbt"
import { propTest } from "@anomaly/tear/pbt/vitest"
import { afterEach, describe, expect, it } from "vitest"
import {
  DEFAULT_TARGET_GOODPUT_RATIO,
  computeMaxSequentialGradNormZScore,
  isForbiddenPollingCliArg,
  monitorZealotRun
} from "../../../evals/zealot-gate/monitor-zealot-run.ts"
import {
  DEFAULT_ZEALOT_PROBE_15M_SCHEDULE,
  areCandidatesOrthogonal,
  composeOrthogonalStageBStack,
  readSpeedrunLedgerEntries,
  runDeterministicCalibrationCampaign,
  runPretrainSpeedrunCampaign,
  type SpeedrunCandidateSpec
} from "../../../evals/zealot-gate/run-pretrain-speedrun.ts"
import {
  FROZEN_ONE_SIDED_P001_Z,
  FROZEN_STAGE_C_BASE_SEED,
  FROZEN_STAGE_C_SEEDS,
  FROZEN_STAGE_C_TRIAL_COUNT,
  PRETRAIN_SPEEDRUN_SCHEMA,
  computeMean,
  computeSampleStd,
  verifyPretrainPromotionRecord,
  verifyPretrainRecordFile,
  type PretrainPromotionRecordV1,
  type PretrainTrialResult,
  type WsdScheduleSpec
} from "../../../evals/zealot-gate/verify-pretrain-record.ts"

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(THIS_DIR, "..", "..", "..")
const VERIFIER_SCRIPT = path.join(REPO_ROOT, "evals", "zealot-gate", "verify-pretrain-record.ts")
const MONITOR_SCRIPT = path.join(REPO_ROOT, "evals", "zealot-gate", "monitor-zealot-run.ts")
const SPEEDRUN_SCRIPT = path.join(REPO_ROOT, "evals", "zealot-gate", "run-pretrain-speedrun.ts")

const tempDirs: Array<string> = []

function makeTempDir(prefix: string): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(d)
  return d
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const d = tempDirs.pop()
    if (d) {
      fs.rmSync(d, { recursive: true, force: true })
    }
  }
})

const SCHEDULE: WsdScheduleSpec = {
  warmupSteps: 200,
  stableSteps: 1400,
  decaySteps: 400,
  totalSteps: 2000
}

function makeValidStageCRecord(overrides?: {
  readonly ctlBpbs?: ReadonlyArray<number>
  readonly candBpbs?: ReadonlyArray<number>
  readonly ctlStepMs?: number
  readonly candStepMs?: number
}): PretrainPromotionRecordV1 {
  const ctlBpbs = overrides?.ctlBpbs ?? [
    0.7428, 0.7406, 0.7431, 0.7412, 0.7436, 0.7409, 0.7424, 0.7417
  ]
  const candBpbs = overrides?.candBpbs ?? [
    0.7398, 0.7379, 0.7402, 0.7384, 0.7407, 0.7381, 0.7395, 0.7388
  ]
  const ctlStepMs = overrides?.ctlStepMs ?? 42.0
  const candStepMs = overrides?.candStepMs ?? 41.7

  const ctlTrials: Array<PretrainTrialResult> = FROZEN_STAGE_C_SEEDS.map((seed, idx) => ({
    trialIndex: idx,
    seed,
    completedSteps: SCHEDULE.totalSteps,
    totalSteps: SCHEDULE.totalSteps,
    warmupSteps: SCHEDULE.warmupSteps,
    stableSteps: SCHEDULE.stableSteps,
    decaySteps: SCHEDULE.decaySteps,
    finalValBpb: ctlBpbs[idx]!,
    meanStepMs: ctlStepMs
  }))

  const candTrials: Array<PretrainTrialResult> = FROZEN_STAGE_C_SEEDS.map((seed, idx) => ({
    trialIndex: idx,
    seed,
    completedSteps: SCHEDULE.totalSteps,
    totalSteps: SCHEDULE.totalSteps,
    warmupSteps: SCHEDULE.warmupSteps,
    stableSteps: SCHEDULE.stableSteps,
    decaySteps: SCHEDULE.decaySteps,
    finalValBpb: candBpbs[idx]!,
    meanStepMs: candStepMs
  }))

  return {
    schemaVersion: PRETRAIN_SPEEDRUN_SCHEMA,
    experimentId: "zp04-unit-valid-record",
    createdAt: "2026-12-25T22:00:00.000Z",
    modelTarget: "zealot-probe-15m",
    stage: "stage_c_promotion",
    hypothesis: "Stacked Dion3 cautious WD + 1-sqrt WSD cooldown",
    stackedFromCandidateIds: ["cand-dion3-cautious-wd", "cand-wsd-sqrt-cooldown"],
    control: {
      armId: "ctl-zealot-probe-15m",
      declaredTrials: 8,
      schedule: SCHEDULE,
      trials: ctlTrials
    },
    candidate: {
      armId: "cand-stacked-v2",
      declaredTrials: 8,
      schedule: SCHEDULE,
      trials: candTrials
    }
  }
}

describe("ZP-04 (#15029): Frozen Statistical Promotion Verifier (verify-pretrain-record.ts)", () => {
  it("promotes a valid 8-seed 0xC0FFEE+0..7 full-WSD record clearing p < 0.001 without mutating input files", () => {
    const dir = makeTempDir("zp04-verifier-")
    const recordPath = path.join(dir, "valid-record.json")
    const record = makeValidStageCRecord()
    const rawJson = `${JSON.stringify(record, null, 2)}\n`
    fs.writeFileSync(recordPath, rawJson, "utf8")
    const shaBefore = crypto.createHash("sha256").update(fs.readFileSync(recordPath)).digest("hex")

    const res = verifyPretrainRecordFile(recordPath)
    const shaAfter = crypto.createHash("sha256").update(fs.readFileSync(recordPath)).digest("hex")

    expect(res.verifierReadOnly).toBe(true)
    expect(shaAfter).toBe(shaBefore)
    expect(res.promoted).toBe(true)
    expect(res.rejectionCodes).toEqual([])
    expect(res.statistics).not.toBeNull()
    expect(res.statistics!.zScore).toBeGreaterThan(FROZEN_ONE_SIDED_P001_Z)
    expect(res.statistics!.oneSidedPValue).toBeLessThan(0.001)

    const cliRun = spawnSync(process.execPath, ["--experimental-strip-types", VERIFIER_SCRIPT, "--record", recordPath], {
      encoding: "utf8",
      timeout: 15_000
    })
    expect(cliRun.status).toBe(0)
    const parsedCli = JSON.parse(cliRun.stdout) as { promoted: boolean }
    expect(parsedCli.promoted).toBe(true)
  })

  it("deterministically rejects all 5 statistical rejection modes + step-time regression", () => {
    const base = makeValidStageCRecord()

    // (a) < 8 trials
    const under8: PretrainPromotionRecordV1 = {
      ...base,
      candidate: {
        ...base.candidate,
        declaredTrials: undefined,
        trials: base.candidate.trials.slice(0, 5)
      }
    }
    const resA = verifyPretrainPromotionRecord(under8)
    expect(resA.promoted).toBe(false)
    expect(resA.rejectionCodes).toContain("insufficient_trials")

    // (b) mutated / non-0xC0FFEE+0..7 seeds
    const mutatedSeeds: PretrainPromotionRecordV1 = {
      ...base,
      candidate: {
        ...base.candidate,
        trials: base.candidate.trials.map((t, idx) =>
          idx === 4 ? { ...t, seed: 0xdeadbeef } : t
        )
      }
    }
    const resB = verifyPretrainPromotionRecord(mutatedSeeds)
    expect(resB.promoted).toBe(false)
    expect(resB.rejectionCodes).toContain("invalid_seed_set")

    // (c) cherry-picked trial subsets (declared 12 -> kept 8, dropped seeds, or non-contiguous subset)
    const cherryPickedPool: PretrainPromotionRecordV1 = {
      ...base,
      candidate: {
        ...base.candidate,
        declaredTrials: 12,
        droppedTrialSeeds: [FROZEN_STAGE_C_BASE_SEED + 8]
      }
    }
    const resC1 = verifyPretrainPromotionRecord(cherryPickedPool)
    expect(resC1.promoted).toBe(false)
    expect(resC1.rejectionCodes).toContain("cherry_picked_trials")

    const cherryPickedGaps: PretrainPromotionRecordV1 = {
      ...base,
      candidate: {
        ...base.candidate,
        declaredTrials: undefined,
        trials: base.candidate.trials.filter((t) => t.trialIndex !== 2 && t.trialIndex !== 5)
      }
    }
    const resC2 = verifyPretrainPromotionRecord(cherryPickedGaps)
    expect(resC2.promoted).toBe(false)
    expect(resC2.rejectionCodes).toContain("cherry_picked_trials")
    expect(resC2.rejectionCodes).toContain("insufficient_trials")

    // (d) early-stopped incomplete WSD schedules (stopped before cooldown finishes)
    const earlyStopped: PretrainPromotionRecordV1 = {
      ...base,
      candidate: {
        ...base.candidate,
        trials: base.candidate.trials.map((t, idx) =>
          idx === 7 ? { ...t, completedSteps: 1600 } : t
        )
      }
    }
    const resD = verifyPretrainPromotionRecord(earlyStopped)
    expect(resD.promoted).toBe(false)
    expect(resD.rejectionCodes).toContain("incomplete_wsd_horizon")

    // (e) p >= 0.001 noise wins (positive mean delta, but < 3.09 * sigma_ctl / sqrt(8))
    const noisySubBar = makeValidStageCRecord({
      ctlBpbs: [0.744, 0.740, 0.743, 0.741, 0.745, 0.739, 0.742, 0.742],
      candBpbs: [0.7432, 0.7392, 0.7422, 0.7402, 0.7442, 0.7382, 0.7412, 0.7412]
    })
    const resE = verifyPretrainPromotionRecord(noisySubBar)
    expect(resE.promoted).toBe(false)
    expect(resE.rejectionCodes).toContain("insufficient_bpb_improvement")
    expect(resE.statistics!.bpbImprovement).toBeGreaterThan(0)
    expect(resE.statistics!.zScore).toBeLessThan(FROZEN_ONE_SIDED_P001_Z)

    // Step-time regression (`cand_step_ms > ctl_step_ms`)
    const slowerCand = makeValidStageCRecord({ ctlStepMs: 42.0, candStepMs: 42.4 })
    const resStep = verifyPretrainPromotionRecord(slowerCand)
    expect(resStep.promoted).toBe(false)
    expect(resStep.rejectionCodes).toContain("step_time_regression")
  })

  propTest(
    "@anomaly/tear/pbt: verifyPretrainPromotionRecord rejects any <8 trial prefix, seed mutation, cherry-pick, early WSD stop, or p >= 0.001 shift",
    { maxRuns: 100 },
    property(
      gen.array(gen.int({ min: -30, max: 30 }), { minLength: 8, maxLength: 8 }),
      gen.int({ min: 0, max: 7 }),
      gen.int({ min: 1, max: 500 }),
      gen.int({ min: 0, max: 7 }),
      gen.int({ min: 1, max: SCHEDULE.totalSteps - 1 }),
      (jitterUnits, targetSlot, seedOffset, prefixLen, earlySteps) => {
        // Ensure strictly positive control variance across all 8 distinct seeds (cannot cancel to 0)
        const ctlBpbs = jitterUnits.map((u, idx) =>
          Number((0.75 + u * 0.0001 + (idx + 1) * 0.00073).toFixed(6))
        )
        const ctlMean = computeMean(ctlBpbs)
        const ctlSigma = computeSampleStd(ctlBpbs)
        const se = ctlSigma / Math.sqrt(FROZEN_STAGE_C_TRIAL_COUNT)
        const bar = FROZEN_ONE_SIDED_P001_Z * se

        // 1. Gain strictly above 3.09 * SE with valid seeds & full WSD -> MUST promote
        const winningShift = bar + 0.0005
        const winningCandBpbs = ctlBpbs.map((v) => Number((v - winningShift).toFixed(6)))
        const validRec = makeValidStageCRecord({ ctlBpbs, candBpbs: winningCandBpbs })
        const okRes = verifyPretrainPromotionRecord(validRec)
        expect(okRes.promoted).toBe(true)

        // 2. (a) < 8 trials -> MUST reject with insufficient_trials
        const shortRec: PretrainPromotionRecordV1 = {
          ...validRec,
          candidate: {
            ...validRec.candidate,
            declaredTrials: undefined,
            trials: validRec.candidate.trials.slice(0, prefixLen)
          }
        }
        const shortRes = verifyPretrainPromotionRecord(shortRec)
        expect(shortRes.promoted).toBe(false)
        expect(shortRes.rejectionCodes).toContain("insufficient_trials")

        // 3. (b) Mutated seed outside canonical slot -> MUST reject with invalid_seed_set
        const mutatedSeedVal = FROZEN_STAGE_C_BASE_SEED + 8 + seedOffset
        const mutatedRec: PretrainPromotionRecordV1 = {
          ...validRec,
          candidate: {
            ...validRec.candidate,
            trials: validRec.candidate.trials.map((t, i) =>
              i === targetSlot ? { ...t, seed: mutatedSeedVal } : t
            )
          }
        }
        const mutatedRes = verifyPretrainPromotionRecord(mutatedRec)
        expect(mutatedRes.promoted).toBe(false)
        expect(mutatedRes.rejectionCodes).toContain("invalid_seed_set")

        // 4. (c) Cherry-picked duplicate slot/seed or dropped flag -> MUST reject with cherry_picked_trials
        const otherSlot = (targetSlot + 1) % FROZEN_STAGE_C_TRIAL_COUNT
        const dupSeedRec: PretrainPromotionRecordV1 = {
          ...validRec,
          candidate: {
            ...validRec.candidate,
            trials: validRec.candidate.trials.map((t, i) =>
              i === targetSlot
                ? {
                    ...t,
                    trialIndex: otherSlot,
                    seed: FROZEN_STAGE_C_BASE_SEED + otherSlot
                  }
                : t
            )
          }
        }
        const dupRes = verifyPretrainPromotionRecord(dupSeedRec)
        expect(dupRes.promoted).toBe(false)
        expect(dupRes.rejectionCodes).toContain("cherry_picked_trials")

        // 5. (d) Early-stopped WSD trial (`completedSteps < totalSteps`) -> MUST reject with incomplete_wsd_horizon
        const earlyRec: PretrainPromotionRecordV1 = {
          ...validRec,
          candidate: {
            ...validRec.candidate,
            trials: validRec.candidate.trials.map((t, i) =>
              i === targetSlot ? { ...t, completedSteps: earlySteps } : t
            )
          }
        }
        const earlyRes = verifyPretrainPromotionRecord(earlyRec)
        expect(earlyRes.promoted).toBe(false)
        expect(earlyRes.rejectionCodes).toContain("incomplete_wsd_horizon")

        // 6. (e) Sub-bar noise win (`0 < delta <= 0.95 * bar`) -> MUST reject with insufficient_bpb_improvement
        const subBarTargetMean = ctlMean - 0.5 * bar
        const subBarCandBpbs = ctlBpbs.map(() => Number(subBarTargetMean.toFixed(8)))
        const subBarRec = makeValidStageCRecord({ ctlBpbs, candBpbs: subBarCandBpbs })
        const subBarRes = verifyPretrainPromotionRecord(subBarRec)
        expect(subBarRes.promoted).toBe(false)
        expect(subBarRes.rejectionCodes).toContain("insufficient_bpb_improvement")
      }
    )
  )
})

describe("ZP-04 (#15029): 3-Tier 1->3->8 Speedrun Funnel & Append-Only Ledger (run-pretrain-speedrun.ts)", () => {
  it("protects sub-sigma Stage-A candidates, stacks orthogonal Stage-B wins, gates Stage-C via verify-pretrain-record, and logs all positive & negative runs", async () => {
    const dir = makeTempDir("zp04-funnel-")
    const ledgerPath = path.join(dir, "pretrain_speedrun_ledger.jsonl")

    const result = await runDeterministicCalibrationCampaign({
      ledgerPath,
      nowIso: () => "2026-12-25T22:05:00.000Z"
    })

    // 1. Sub-sigma improvements were NOT rejected at Stage A
    const stageACautious = result.entries.find(
      (e) => e.stage === "stage_a_screen" && e.candidateArmId === "cand-dion3-cautious-wd"
    )
    expect(stageACautious).toBeDefined()
    expect(stageACautious!.verdict).toBe("advanced_to_stage_b")
    expect(stageACautious!.subSigmaProtected).toBe(true)

    // 2. Clear >1-sigma regression was rejected at Stage A and logged to ledger
    const stageAOvershoot = result.entries.find(
      (e) => e.stage === "stage_a_screen" && e.candidateArmId === "cand-lr-overshoot"
    )
    expect(stageAOvershoot?.verdict).toBe("rejected_stage_a")

    // 3. Seed-0 mirage was rejected on 3 seeds at Stage B and logged to ledger
    const stageBMirage = result.entries.find(
      (e) => e.stage === "stage_b_confirm" && e.candidateArmId === "cand-lucky-seed0-mirage"
    )
    expect(stageBMirage?.verdict).toBe("rejected_stage_b")

    // 4. Orthogonal sub-bar Stage-B winners were stacked into combined branch
    expect(result.stackedCandidateIds).toEqual([
      "stack:cand-wsd-sqrt-cooldown+cand-dion3-cautious-wd"
    ])

    // 5. Solo sub-bar challenger failed Stage C (`p >= 0.001`), while stacked branch passed Stage C!
    expect(result.rejectedStageCCount).toBe(1)
    const rejectedStageC = result.entries.find(
      (e) => e.stage === "stage_c_promotion" && e.candidateArmId === "cand-subbar-solo-c"
    )
    expect(rejectedStageC?.verdict).toBe("rejected_stage_c")
    expect(rejectedStageC?.rejectionCodes).toContain("insufficient_bpb_improvement")

    expect(result.promotedRecords).toHaveLength(1)
    expect(result.promotedRecords[0]!.record.candidate.armId).toBe(
      "stack:cand-wsd-sqrt-cooldown+cand-dion3-cautious-wd"
    )
    expect(result.promotedRecords[0]!.verification.promoted).toBe(true)

    // 6. Append-only ledger conservation across consecutive campaigns
    const snapshot1 = fs.readFileSync(ledgerPath, "utf8")
    const entries1 = readSpeedrunLedgerEntries(ledgerPath)
    expect(entries1.length).toBe(result.entries.length)

    await runPretrainSpeedrunCampaign({
      campaignId: "zp04-earlystop-neg",
      executionBackend: "zp04_test",
      isHardwareTrainingReceipt: false,
      schedule: DEFAULT_ZEALOT_PROBE_15M_SCHEDULE,
      ledgerPath,
      control: { id: "ctl" },
      candidates: [
        {
          id: "cand-incomplete-wsd",
          hypothesis: "Stopped mid-run before WSD decay",
          axes: ["early_stop"]
        }
      ],
      executor: (req) => ({
        trialIndex: req.trialIndex,
        seed: req.seed,
        completedSteps:
          req.armRole === "control" ? req.schedule.totalSteps : req.schedule.totalSteps - 200,
        totalSteps: req.schedule.totalSteps,
        finalValBpb: 0.73,
        meanStepMs: 40
      })
    })

    const snapshot2 = fs.readFileSync(ledgerPath, "utf8")
    expect(snapshot2.startsWith(snapshot1)).toBe(true)
    const entries2 = readSpeedrunLedgerEntries(ledgerPath)
    expect(entries2.length).toBe(entries1.length + 1)
    expect(entries2[entries2.length - 1]!.verdict).toBe("rejected_stage_a")
    expect(entries2[entries2.length - 1]!.rejectionCodes).toContain("incomplete_wsd_horizon")
  })

  it("refuses to stack non-orthogonal candidates sharing axes or hyperparameter knobs", () => {
    const a: SpeedrunCandidateSpec = {
      id: "cand-a",
      hypothesis: "LR 0.018",
      axes: ["lr"],
      knobs: { peakLrMuon: 0.018 }
    }
    const bConflictAxis: SpeedrunCandidateSpec = {
      id: "cand-b",
      hypothesis: "LR 0.022",
      axes: ["lr"],
      knobs: { peakLrAdam: 0.0004 }
    }
    const cOrthogonal: SpeedrunCandidateSpec = {
      id: "cand-c",
      hypothesis: "EMA power beta",
      axes: ["ema"],
      knobs: { emaGamma: 6.94 }
    }

    expect(areCandidatesOrthogonal(a, bConflictAxis)).toBe(false)
    expect(areCandidatesOrthogonal(a, cOrthogonal)).toBe(true)

    const stacked = composeOrthogonalStageBStack([
      { spec: a, mean3ImprovementBpb: 0.0009 },
      { spec: bConflictAxis, mean3ImprovementBpb: 0.0008 },
      { spec: cOrthogonal, mean3ImprovementBpb: 0.0007 }
    ])
    expect(stacked).not.toBeNull()
    expect(stacked!.stackedFromCandidateIds).toEqual(["cand-a", "cand-c"])
  })
})

describe("ZP-04 (#15029): Non-Polling One-Shot Monitor & Append-Only STATUS.md (monitor-zealot-run.ts)", () => {
  it("classifies healthy, grad-spike-degraded, and Spot-preempted (exit 130) fixtures, computes exact goodput %, and appends non-destructively to STATUS.md", () => {
    const runDir = makeTempDir("zp04-monitor-")
    const latestCfgDir = path.join(runDir, "configs", "latest")
    fs.mkdirSync(latestCfgDir, { recursive: true })

    // Configure exact capacity: 2,000,000 tok/step, peak capacity = 4,000,000 tok/s (ideal 500 ms/step)
    fs.writeFileSync(
      path.join(latestCfgDir, "config.json"),
      JSON.stringify(
        {
          runId: "zealot-base-96m-v2-stage1",
          modelId: "zealot-base-96m-v2",
          totalSteps: 10_000,
          tokensPerStep: 2_000_000,
          wallClockCapacityTokensPerSec: 4_000_000,
          vocabSize: 32768,
          compileCacheDir: path.join(runDir, "pjrt-cache")
        },
        null,
        2
      ),
      "utf8"
    )
    fs.writeFileSync(
      path.join(runDir, "preflight-gate-receipt.json"),
      JSON.stringify({ step0Loss: 10.3968, expectedLnVocab: Math.log(32768) }),
      "utf8"
    )

    const t0 = Date.parse("2026-12-25T20:00:00.000Z")
    const metricsPath = path.join(runDir, "metrics.jsonl")

    // -----------------------------------------------------------------------
    // 1. Healthy fixture: 6 step rows (steps 100..600), 500 steps in 260s:
    //    achieved_step_tokens = 500 * 2,000,000 = 1,000,000,000
    //    wall_clock_capacity  = 260s * 4,000,000 = 1,040,000,000
    //    exact goodput        = 1,000,000,000 / 1,040,000,000 = 96.153846...% (>= 90%)
    // -----------------------------------------------------------------------
    const healthyRows = [0, 1, 2, 3, 4, 5].map((k) => {
      const step = (k + 1) * 100
      const ts = new Date(t0 + k * 52_000).toISOString()
      return JSON.stringify({
        step,
        timestamp: ts,
        loss: 1.85 - k * 0.03,
        emaLoss: 1.86 - k * 0.03,
        gradNorm: 1.02 + (k % 2 === 0 ? 0.01 : -0.01),
        stepMs: 520,
        tokensPerSec: 3_846_154,
        skippedSteps: 0,
        hostStepMs: [518, 520, 522, 519],
        gcsSyncedAt: ts
      })
    })
    fs.writeFileSync(metricsPath, `${healthyRows.join("\n")}\n`, "utf8")

    const rep1 = monitorZealotRun({
      runDir,
      nowMs: t0 + 5 * 52_000 + 10_000
    })
    expect(rep1.health).toBe("Healthy")
    expect(rep1.anomalyCodes).toEqual([])
    expect(rep1.achievedStepTokens).toBe(1_000_000_000)
    expect(rep1.wallClockCapacityTokens).toBe(1_040_000_000)
    expect(rep1.goodputPct).toBeCloseTo((1_000_000_000 / 1_040_000_000) * 100, 6)
    expect(rep1.goodputRatio).toBeGreaterThanOrEqual(DEFAULT_TARGET_GOODPUT_RATIO)

    const statusAfter1 = fs.readFileSync(rep1.statusFilePath, "utf8")
    expect(statusAfter1).toContain("- **Step**:")
    expect(statusAfter1).toContain("- **Health**: `Healthy`")
    expect(statusAfter1).toContain("- **Progress: raw/ema BPB**:")
    expect(statusAfter1).toContain("- **Stability**:")
    expect(statusAfter1).toContain("- **Throughput/Goodput**:")
    expect(statusAfter1).toContain("goodput=96.15%")

    // -----------------------------------------------------------------------
    // 2. Grad-spike-degraded fixture: step 700 exhibits acute grad_norm spike
    //    (14.8 vs ~1.02 baseline), 1 skipped step, and slower 70s interval
    // -----------------------------------------------------------------------
    const spikeTs = new Date(t0 + 5 * 52_000 + 70_000).toISOString()
    fs.appendFileSync(
      metricsPath,
      `${JSON.stringify({
        step: 700,
        timestamp: spikeTs,
        loss: 1.72,
        emaLoss: 1.7,
        gradNorm: 14.8,
        stepMs: 700,
        tokensPerSec: 2_857_143,
        skippedSteps: 1,
        hostStepMs: [520, 522, 521, 700],
        gcsSyncedAt: spikeTs
      })}\n`,
      "utf8"
    )

    const rep2 = monitorZealotRun({
      runDir,
      nowMs: t0 + 5 * 52_000 + 75_000
    })
    expect(rep2.health).toBe("Degraded")
    expect(rep2.anomalyCodes).toContain("grad_norm_spike")
    expect(rep2.anomalyCodes).toContain("skipped_steps_elevated")
    expect(rep2.anomalyCodes).toContain("multihost_straggler_skew")
    expect(rep2.maxGradNormZScore).toBeGreaterThan(10)

    const statusAfter2 = fs.readFileSync(rep2.statusFilePath, "utf8")
    expect(statusAfter2.startsWith(statusAfter1)).toBe(true)
    expect(statusAfter2).toContain("- **Health**: `Degraded`")

    // -----------------------------------------------------------------------
    // 3. Spot-preempted (`exit 130`) fixture + opt-in `--auto-resume-preempted`
    // -----------------------------------------------------------------------
    const ckptDir = path.join(runDir, "step-000700")
    fs.mkdirSync(ckptDir, { recursive: true })
    fs.writeFileSync(path.join(ckptDir, "manifest.json"), JSON.stringify({ step: 700 }), "utf8")
    fs.writeFileSync(path.join(runDir, "latest-checkpoint.txt"), ckptDir, "utf8")
    fs.appendFileSync(
      metricsPath,
      `${JSON.stringify({
        event: "spot_preemption",
        step: 700,
        exitCode: 130,
        reason: "spot_preemption"
      })}\n`,
      "utf8"
    )

    // Without --auto-resume-preempted: reports Down, does NOT trigger resume
    const rep3NoResume = monitorZealotRun({
      runDir,
      nowMs: t0 + 5 * 52_000 + 80_000
    })
    expect(rep3NoResume.health).toBe("Down")
    expect(rep3NoResume.spotPreempted).toBe(true)
    expect(rep3NoResume.exitCode).toBe(130)
    expect(rep3NoResume.anomalyCodes).toContain("spot_preempted_exit_130")
    expect(rep3NoResume.autoResumeTriggered).toBe(false)

    const statusAfter3 = fs.readFileSync(rep3NoResume.statusFilePath, "utf8")
    expect(statusAfter3.startsWith(statusAfter2)).toBe(true)

    // With autoResumePreempted: true -> invokes safe resume with latest checkpoint & compileCacheDir
    const resumedCalls: Array<{ checkpointPath: string; compileCacheDir: string | null }> = []
    const rep4AutoResume = monitorZealotRun({
      runDir,
      nowMs: t0 + 5 * 52_000 + 85_000,
      autoResumePreempted: true,
      resumeExecutor: (inv) => {
        resumedCalls.push({
          checkpointPath: inv.checkpointPath,
          compileCacheDir: inv.compileCacheDir
        })
        return { ok: true, detail: "Reloaded PJRT executable cache in 1.42s from step-000700" }
      }
    })
    expect(rep4AutoResume.health).toBe("Down")
    expect(rep4AutoResume.autoResumeTriggered).toBe(true)
    expect(resumedCalls).toEqual([
      {
        checkpointPath: ckptDir,
        compileCacheDir: path.join(runDir, "pjrt-cache")
      }
    ])

    const statusAfter4 = fs.readFileSync(rep4AutoResume.statusFilePath, "utf8")
    expect(statusAfter4.startsWith(statusAfter3)).toBe(true)
    expect(statusAfter4.match(/^## /gm)?.length).toBe(4)
  })

  it("enforces strictly one-shot non-polling execution (0 sleep loops, refuses --watch)", () => {
    const monitorSrc = fs.readFileSync(MONITOR_SCRIPT, "utf8")
    const speedrunSrc = fs.readFileSync(SPEEDRUN_SCRIPT, "utf8")
    expect(monitorSrc).not.toMatch(/\bsetInterval\s*\(/)
    expect(speedrunSrc).not.toMatch(/\bsetInterval\s*\(/)

    const watchAttempt = spawnSync(
      process.execPath,
      ["--experimental-strip-types", MONITOR_SCRIPT, "--watch"],
      { encoding: "utf8", timeout: 15_000 }
    )
    expect(watchAttempt.status).toBe(2)
    expect(watchAttempt.stderr).toContain("strictly one-shot")
  })

  propTest(
    "@anomaly/tear/pbt: monitorZealotRun preserves STATUS.md append-only byte prefixes and exact goodput ratios across arbitrary check-in sequences",
    { maxRuns: 60 },
    property(
      gen.array(
        gen.record({
          effectiveSteps: gen.int({ min: 10, max: 500 }),
          skippedSteps: gen.int({ min: 0, max: 10 }),
          wallSec: gen.int({ min: 10, max: 400 }),
          gradSpike: gen.bool(),
          preempted: gen.bool()
        }),
        { minLength: 1, maxLength: 6 }
      ),
      (checkIns) => {
        const runDir = makeTempDir("zp04-pbt-mon-")
        const cfgDir = path.join(runDir, "configs", "latest")
        fs.mkdirSync(cfgDir, { recursive: true })
        const tokensPerStep = 1_000_000
        const capacityTokPerSec = 2_000_000
        fs.writeFileSync(
          path.join(cfgDir, "config.json"),
          JSON.stringify({
            runId: "pbt-run",
            totalSteps: 10_000,
            tokensPerStep,
            wallClockCapacityTokensPerSec: capacityTokPerSec
          }),
          "utf8"
        )

        const statusPath = path.join(runDir, "STATUS.md")
        const metricsPath = path.join(runDir, "metrics.jsonl")
        let priorStatus = ""

        for (let idx = 0; idx < checkIns.length; idx += 1) {
          const item = checkIns[idx]!
          const totalStepCount = item.effectiveSteps + item.skippedSteps
          const baseTime = 1_700_000_000_000
          // Write 5 baseline steps + final step so sequential grad_norm z-score has >= 4 prior points
          const lines: Array<string> = []
          for (let b = 1; b <= 4; b += 1) {
            lines.push(
              JSON.stringify({
                step: b,
                gradNorm: 1.0 + b * 0.001,
                loss: 2.0,
                emaLoss: 2.0,
                stepMs: 500,
                skippedSteps: 0
              })
            )
          }
          lines.push(
            JSON.stringify({
              step: totalStepCount + 4,
              elapsedSec: item.wallSec,
              gradNorm: item.gradSpike ? 25.0 : 1.002,
              loss: 1.9,
              emaLoss: 1.9,
              stepMs: 500,
              skippedSteps: item.skippedSteps,
              ...(item.preempted ? { exitCode: 130, spotPreempted: true } : {})
            })
          )
          fs.writeFileSync(metricsPath, `${lines.join("\n")}\n`, "utf8")

          const report = monitorZealotRun({
            runDir,
            nowMs: baseTime + (idx + 1) * 60_000
          })

          const expectedAchieved = (totalStepCount + 4 - item.skippedSteps) * tokensPerStep
          const expectedCapacity = item.wallSec * capacityTokPerSec
          const expectedGoodputRatio = expectedAchieved / expectedCapacity

          expect(report.achievedStepTokens).toBe(expectedAchieved)
          expect(report.wallClockCapacityTokens).toBe(expectedCapacity)
          expect(report.goodputRatio).toBeCloseTo(expectedGoodputRatio, 9)

          if (item.preempted) {
            expect(report.health).toBe("Down")
            expect(report.anomalyCodes).toContain("spot_preempted_exit_130")
          } else if (
            item.gradSpike ||
            item.skippedSteps > 0 ||
            expectedGoodputRatio + 1e-9 < DEFAULT_TARGET_GOODPUT_RATIO
          ) {
            expect(report.health).toBe("Degraded")
          } else {
            expect(report.health).toBe("Healthy")
          }

          const currentStatus = fs.readFileSync(statusPath, "utf8")
          if (priorStatus.length > 0) {
            expect(currentStatus.startsWith(priorStatus)).toBe(true)
            expect(currentStatus.length).toBeGreaterThan(priorStatus.length)
          }
          priorStatus = currentStatus
        }

        expect(priorStatus.match(/^## /gm)?.length).toBe(checkIns.length)
        expect(computeMaxSequentialGradNormZScore([1.0, 1.01, 0.99, 1.0, 20.0])).toBeGreaterThan(10)
      }
    )
  )
})

describe("Gate 2 Regressions (#15029 ZP-04): Zero-Variance sigma_ctl, Optional Trial Finite Checks & Disk NaN/Null/Polling Guards", () => {
  it("BUG 3a: verify-pretrain-record rejects sigma_ctl == 0 false promotions (with finite zScore) and non-finite optional trial fields", () => {
    const dir = makeTempDir("zp04-sigma0-")
    const recordPath = path.join(dir, "sigma-zero.json")

    // Exact Challenger 2 repro: 7 of 8 candidate trials regressed while control has 0 variance
    const zeroSigmaRec = makeValidStageCRecord({
      ctlBpbs: Array.from({ length: 8 }, () => 0.75),
      candBpbs: [0.76, 0.76, 0.76, 0.76, 0.76, 0.76, 0.76, 0.679999]
    })
    const verdict = verifyPretrainPromotionRecord(zeroSigmaRec)
    expect(verdict.promoted).toBe(false)
    expect(verdict.rejectionCodes).toContain("non_finite_metrics")
    expect(verdict.rejectionCodes).toContain("insufficient_bpb_improvement")
    expect(Number.isFinite(verdict.statistics?.zScore)).toBe(true)
    expect(verdict.statistics?.zScore).toBe(0)
    expect(verdict.statistics?.oneSidedPValue).toBe(1)

    // CLI invocation must exit 1 and serialize finite zScore (never `"zScore": null`)
    fs.writeFileSync(recordPath, `${JSON.stringify(zeroSigmaRec, null, 2)}\n`, "utf8")
    const cli = spawnSync("bun", [VERIFIER_SCRIPT, "--record", recordPath], {
      encoding: "utf8",
      timeout: 20_000
    })
    expect(cli.status).toBe(1)
    const cliJson = JSON.parse(cli.stdout) as {
      readonly promoted: boolean
      readonly statistics: { readonly zScore: unknown }
    }
    expect(cliJson.promoted).toBe(false)
    expect(typeof cliJson.statistics.zScore).toBe("number")
    expect(cliJson.statistics.zScore).not.toBeNull()

    // Non-finite or <= 0 optional trial fields (`rawFinalValBpb`, `emaFinalValBpb`, `step0Loss`, `skippedSteps`) rejected
    const baseValid = makeValidStageCRecord()
    const badOptionalCases: ReadonlyArray<Partial<PretrainTrialResult>> = [
      { rawFinalValBpb: Number.NaN },
      { emaFinalValBpb: Number.POSITIVE_INFINITY },
      { step0Loss: -0.5 },
      { step0Loss: Number.NaN },
      { skippedSteps: -1 },
      { skippedSteps: 1.5 }
    ]
    for (const patch of badOptionalCases) {
      const patched: PretrainPromotionRecordV1 = {
        ...baseValid,
        candidate: {
          ...baseValid.candidate,
          trials: baseValid.candidate.trials.map((t, i) => (i === 0 ? { ...t, ...patch } : t))
        }
      }
      const res = verifyPretrainPromotionRecord(patched)
      expect(res.promoted).toBe(false)
      expect(res.rejectionCodes).toContain("non_finite_metrics")
    }
  })

  it("BUG 3b: monitor-zealot-run survives 'null'/primitive JSONL lines, catches unquoted & string NaN/Infinity on disk, and rejects --watch=N", () => {
    // 1. `"null"`, `"123"`, `"[1,2]"` in metrics.jsonl never throw TypeError
    const nullDir = makeTempDir("zp04-mon-null-")
    fs.writeFileSync(path.join(nullDir, "metrics.jsonl"), "null\n123\n[1,2]\n", "utf8")
    const nullReport = monitorZealotRun({ runDir: nullDir, nowMs: 1_700_000_000_000 })
    expect(nullReport.health).toBe("Down")
    expect(nullReport.anomalyCodes).toContain("missing_or_empty_metrics")
    expect(nullReport.statusEntryMarkdown).toContain("malformed or non-object JSONL line(s) skipped")

    // 2. Unquoted C/Python `NaN`/`Infinity` on disk triggers `non_finite_loss_or_grad`
    const rawNanDir = makeTempDir("zp04-mon-rawnan-")
    fs.writeFileSync(
      path.join(rawNanDir, "metrics.jsonl"),
      [
        JSON.stringify({ step: 1, loss: 2.1, emaLoss: 2.1, gradNorm: 1.0, stepMs: 40 }),
        '{"step":20,"loss":NaN,"gradNorm":Infinity,"stepMs":40}'
      ].join("\n") + "\n",
      "utf8"
    )
    const rawNanReport = monitorZealotRun({ runDir: rawNanDir, nowMs: 1_700_000_000_000 })
    expect(rawNanReport.health).toBe("Down")
    expect(rawNanReport.anomalyCodes).toContain("non_finite_loss_or_grad")
    expect(rawNanReport.latestStep).toBe(20)

    // 3. String `"NaN"` / `"Infinity"` on disk triggers `non_finite_loss_or_grad`
    const strNanDir = makeTempDir("zp04-mon-strnan-")
    fs.writeFileSync(
      path.join(strNanDir, "metrics.jsonl"),
      `${JSON.stringify({ step: 21, loss: "NaN", gradNorm: "Infinity", stepMs: 40 })}\n`,
      "utf8"
    )
    const strNanReport = monitorZealotRun({ runDir: strNanDir, nowMs: 1_700_000_000_000 })
    expect(strNanReport.health).toBe("Down")
    expect(strNanReport.anomalyCodes).toContain("non_finite_loss_or_grad")

    // 4. `--watch=5`, `--interval=30`, `--poll=10`, `--loop=1` rejected with exit code 2
    for (const badFlag of ["--watch=5", "--interval=30", "--poll=10", "--loop=1"]) {
      expect(isForbiddenPollingCliArg(badFlag)).toBe(true)
      const pollCli = spawnSync("bun", [MONITOR_SCRIPT, "--run-dir", strNanDir, badFlag], {
        encoding: "utf8",
        timeout: 15_000
      })
      expect(pollCli.status).toBe(2)
    }
  })
})
