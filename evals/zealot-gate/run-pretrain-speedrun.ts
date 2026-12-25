#!/usr/bin/env bun
/**
 * 3-Tier Multi-Seed Pretraining Speedrun Harness (`ZP-04`, `openagents#15029`).
 *
 * Orchestrates progressive `1 -> 3 -> 8` trial evaluation around `zealot-probe-15m`
 * (`CompleteP` width/depth-matched proxy for `zealot-base-96m-v2` & Phase-2 `Dragoon`):
 *   - Stage A (`n = 1`, seed `0xC0FFEE`): Full-WSD directional screen. Never stops
 *     early mid-schedule and never rejects a candidate on a sub-`sigma` single-trial delta.
 *   - Stage B (`n = 3`, seeds `0xC0FFEE + 0..2`): 3-seed confirmation and automatic
 *     stacking of mutually orthogonal sub-bar improvements (`+0.0008 BPB` each, etc.)
 *     into a combined candidate branch.
 *   - Stage C (`n = 8`, seeds `0xC0FFEE + 0..7`): Frozen promotion gate delegated
 *     strictly to read-only `verifyPretrainPromotionRecord` (`p < 0.001` one-sided,
 *     `cand_step_ms <= ctl_step_ms`, zero dropped/cherry-picked seeds).
 *
 * Appends every screened, stacked, rejected, and promoted run (positive AND negative)
 * to `evals/zealot-gate/pretrain_speedrun_ledger.jsonl` with zero `sleep` polling loops.
 */
import { spawnSync } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import {
  FROZEN_ONE_SIDED_P001_Z,
  FROZEN_STAGE_A_SEEDS,
  FROZEN_STAGE_B_SEEDS,
  FROZEN_STAGE_C_BASE_SEED,
  FROZEN_STAGE_C_SEEDS,
  PRETRAIN_SPEEDRUN_SCHEMA,
  computeMean,
  computeSampleStd,
  isValidWsdSchedule,
  verifyPretrainPromotionRecord,
  type PretrainArmRecord,
  type PretrainPromotionRecordV1,
  type PretrainRejectionCode,
  type PretrainTrialResult,
  type PretrainVerificationResult,
  type WsdScheduleSpec
} from "./verify-pretrain-record.ts"

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url))
export const DEFAULT_PRETRAIN_SPEEDRUN_LEDGER_PATH = path.join(
  SCRIPT_DIR,
  "pretrain_speedrun_ledger.jsonl"
)

export const DEFAULT_ZEALOT_PROBE_15M_SCHEDULE: WsdScheduleSpec = Object.freeze({
  warmupSteps: 200,
  stableSteps: 1400,
  decaySteps: 400,
  totalSteps: 2000
})

export const DEFAULT_STAGE_A_NOISE_SIGMA_BPB = 0.0015
export const DEFAULT_STAGE_A_MAX_REGRESSION_SIGMA = 1.0
export const DEFAULT_STAGE_A_MAX_STEP_MS_RATIO = 1.05
export const DEFAULT_BYTES_PER_TOKEN = 3.45

export type SpeedrunStageName =
  | "stage_a_screen"
  | "stage_b_confirm"
  | "stage_b_stack"
  | "stage_c_promotion"

export type SpeedrunVerdict =
  | "advanced_to_stage_b"
  | "rejected_stage_a"
  | "eligible_for_stacking"
  | "advanced_to_stage_c"
  | "rejected_stage_b"
  | "promoted"
  | "rejected_stage_c"

export interface SpeedrunCandidateSpec {
  readonly id: string
  readonly hypothesis: string
  readonly axes: ReadonlyArray<string>
  readonly knobs?: Readonly<Record<string, string | number | boolean>> | undefined
  readonly cliArgs?: ReadonlyArray<string> | undefined
  readonly gitSha?: string | undefined
  readonly stackedFromCandidateIds?: ReadonlyArray<string> | undefined
  readonly forceChallengeStageC?: boolean | undefined
}

export interface SpeedrunControlSpec {
  readonly id: string
  readonly gitSha?: string | undefined
  readonly cliArgs?: ReadonlyArray<string> | undefined
  readonly knobs?: Readonly<Record<string, string | number | boolean>> | undefined
}

export interface TrialExecutionRequest {
  readonly armRole: "control" | "candidate"
  readonly armId: string
  readonly trialIndex: number
  readonly seed: number
  readonly schedule: WsdScheduleSpec
  readonly knobs: Readonly<Record<string, string | number | boolean>>
  readonly cliArgs: ReadonlyArray<string>
  readonly stackedFromCandidateIds?: ReadonlyArray<string> | undefined
}

export type SpeedrunTrialExecutor = (
  req: TrialExecutionRequest
) => PretrainTrialResult | Promise<PretrainTrialResult>

export interface PretrainSpeedrunLedgerEntryV1 {
  readonly schemaVersion: typeof PRETRAIN_SPEEDRUN_SCHEMA
  readonly entryId: string
  readonly campaignId: string
  readonly recordedAt: string
  readonly modelTarget: string
  readonly executionBackend: string
  readonly isHardwareTrainingReceipt: boolean
  readonly stage: SpeedrunStageName
  readonly verdict: SpeedrunVerdict
  readonly controlArmId: string
  readonly candidateArmId: string
  readonly hypothesis: string
  readonly axes: ReadonlyArray<string>
  readonly stackedFromCandidateIds: ReadonlyArray<string>
  readonly trialCount: number
  readonly seeds: ReadonlyArray<number>
  readonly schedule: WsdScheduleSpec
  readonly allTrialsCompletedFullWsd: boolean
  readonly subSigmaProtected: boolean
  readonly controlMeanBpb: number
  readonly candidateMeanBpb: number
  readonly bpbImprovement: number
  readonly controlMeanStepMs: number
  readonly candidateMeanStepMs: number
  readonly reason: string
  readonly rejectionCodes: ReadonlyArray<PretrainRejectionCode>
  readonly stageCVerification?: PretrainVerificationResult | undefined
}

export interface PretrainSpeedrunCampaignOptions {
  readonly campaignId?: string | undefined
  readonly modelTarget?: string | undefined
  readonly executionBackend?: string | undefined
  readonly isHardwareTrainingReceipt?: boolean | undefined
  readonly schedule?: WsdScheduleSpec | undefined
  readonly control: SpeedrunControlSpec
  readonly candidates: ReadonlyArray<SpeedrunCandidateSpec>
  readonly executor: SpeedrunTrialExecutor
  readonly ledgerPath?: string | undefined
  readonly stageANoiseSigmaBpb?: number | undefined
  readonly stageAMaxRegressionSigma?: number | undefined
  readonly stageAMaxStepMsRatio?: number | undefined
  readonly stageBDirectAdvanceMinBpb?: number | undefined
  readonly enableOrthogonalStacking?: boolean | undefined
  readonly nowIso?: (() => string) | undefined
}

export interface PretrainSpeedrunCampaignResult {
  readonly campaignId: string
  readonly modelTarget: string
  readonly schedule: WsdScheduleSpec
  readonly ledgerPath: string | null
  readonly entries: ReadonlyArray<PretrainSpeedrunLedgerEntryV1>
  readonly promotedRecords: ReadonlyArray<{
    readonly record: PretrainPromotionRecordV1
    readonly verification: PretrainVerificationResult
  }>
  readonly rejectedStageCCount: number
  readonly stackedCandidateIds: ReadonlyArray<string>
}

function hashDigestHex(payload: string): string {
  return crypto.createHash("sha256").update(payload, "utf8").digest("hex")
}

export function areCandidatesOrthogonal(
  a: SpeedrunCandidateSpec,
  b: SpeedrunCandidateSpec
): boolean {
  const axesA = new Set(a.axes)
  for (const ax of b.axes) {
    if (axesA.has(ax)) return false
  }
  const knobsA = Object.keys(a.knobs ?? {})
  const knobSetA = new Set(knobsA)
  for (const key of Object.keys(b.knobs ?? {})) {
    if (knobSetA.has(key)) return false
  }
  const flagsA = new Set((a.cliArgs ?? []).filter((arg) => arg.startsWith("--")))
  for (const arg of b.cliArgs ?? []) {
    if (arg.startsWith("--") && flagsA.has(arg)) return false
  }
  return true
}

export function composeOrthogonalStageBStack(
  rankedPositiveCandidates: ReadonlyArray<{
    readonly spec: SpeedrunCandidateSpec
    readonly mean3ImprovementBpb: number
  }>
): SpeedrunCandidateSpec | null {
  if (rankedPositiveCandidates.length < 2) return null
  const ordered = [...rankedPositiveCandidates].sort(
    (x, y) => y.mean3ImprovementBpb - x.mean3ImprovementBpb
  )
  const chosen: Array<SpeedrunCandidateSpec> = []
  for (const item of ordered) {
    if (chosen.every((existing) => areCandidatesOrthogonal(existing, item.spec))) {
      chosen.push(item.spec)
    }
  }
  if (chosen.length < 2) return null

  const memberIds = chosen.flatMap((c) =>
    c.stackedFromCandidateIds && c.stackedFromCandidateIds.length > 0
      ? [...c.stackedFromCandidateIds]
      : [c.id]
  )
  const mergedKnobs: Record<string, string | number | boolean> = {}
  const mergedCliArgs: Array<string> = []
  const mergedAxes: Array<string> = []
  for (const c of chosen) {
    for (const ax of c.axes) {
      if (!mergedAxes.includes(ax)) mergedAxes.push(ax)
    }
    for (const [k, v] of Object.entries(c.knobs ?? {})) {
      mergedKnobs[k] = v
    }
    for (const arg of c.cliArgs ?? []) {
      mergedCliArgs.push(arg)
    }
  }

  return {
    id: `stack:${memberIds.join("+")}`,
    hypothesis: `Stacked orthogonal Stage-B improvements (${memberIds.join(" + ")})`,
    axes: mergedAxes,
    knobs: mergedKnobs,
    cliArgs: mergedCliArgs,
    stackedFromCandidateIds: memberIds
  }
}

export function appendLedgerEntry(
  ledgerPath: string,
  entry: PretrainSpeedrunLedgerEntryV1
): void {
  fs.mkdirSync(path.dirname(ledgerPath), { recursive: true })
  fs.appendFileSync(ledgerPath, `${JSON.stringify(entry)}\n`, "utf8")
}

export function readSpeedrunLedgerEntries(
  ledgerPath: string
): ReadonlyArray<PretrainSpeedrunLedgerEntryV1> {
  if (!fs.existsSync(ledgerPath)) return []
  const text = fs.readFileSync(ledgerPath, "utf8")
  const lines = text
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l.length > 0)
  return lines.map((line) => JSON.parse(line) as PretrainSpeedrunLedgerEntryV1)
}

function trialsCompletedFullWsd(
  trials: ReadonlyArray<PretrainTrialResult>,
  schedule: WsdScheduleSpec
): boolean {
  if (!isValidWsdSchedule(schedule) || trials.length === 0) return false
  return trials.every(
    (t) =>
      Number.isInteger(t.completedSteps) &&
      Number.isInteger(t.totalSteps) &&
      t.completedSteps === schedule.totalSteps &&
      t.totalSteps === schedule.totalSteps &&
      Number.isFinite(t.finalValBpb) &&
      t.finalValBpb > 0 &&
      Number.isFinite(t.meanStepMs) &&
      t.meanStepMs > 0
  )
}

export async function runPretrainSpeedrunCampaign(
  options: PretrainSpeedrunCampaignOptions
): Promise<PretrainSpeedrunCampaignResult> {
  const schedule = options.schedule ?? DEFAULT_ZEALOT_PROBE_15M_SCHEDULE
  if (!isValidWsdSchedule(schedule)) {
    throw new Error(
      `Invalid WSD schedule: warmup+stable+decay must equal totalSteps with decaySteps > 0`
    )
  }

  const campaignId =
    options.campaignId ??
    `zp04-${hashDigestHex(`${options.control.id}:${Date.now()}`).slice(0, 12)}`
  const modelTarget = options.modelTarget ?? "zealot-probe-15m"
  const executionBackend = options.executionBackend ?? "external_trainer"
  const isHardwareTrainingReceipt = options.isHardwareTrainingReceipt ?? false
  const ledgerPath = options.ledgerPath ?? null
  const stageANoiseSigma = options.stageANoiseSigmaBpb ?? DEFAULT_STAGE_A_NOISE_SIGMA_BPB
  const stageAMaxRegSigma =
    options.stageAMaxRegressionSigma ?? DEFAULT_STAGE_A_MAX_REGRESSION_SIGMA
  const stageAMaxStepMsRatio =
    options.stageAMaxStepMsRatio ?? DEFAULT_STAGE_A_MAX_STEP_MS_RATIO
  const stageBDirectMinBpb =
    options.stageBDirectAdvanceMinBpb ??
    (FROZEN_ONE_SIDED_P001_Z * stageANoiseSigma) / Math.sqrt(FROZEN_STAGE_C_SEEDS.length)
  const enableStacking = options.enableOrthogonalStacking ?? true
  const nowIso = options.nowIso ?? (() => new Date().toISOString())

  const entries: Array<PretrainSpeedrunLedgerEntryV1> = []
  const promotedRecords: Array<{
    readonly record: PretrainPromotionRecordV1
    readonly verification: PretrainVerificationResult
  }> = []
  const stackedCandidateIds: Array<string> = []
  let rejectedStageCCount = 0
  let entrySeq = 0

  const controlTrialCache = new Map<number, PretrainTrialResult>()
  const candidateTrialCaches = new Map<string, Map<number, PretrainTrialResult>>()

  const getControlTrials = async (
    seeds: ReadonlyArray<number>
  ): Promise<ReadonlyArray<PretrainTrialResult>> => {
    const out: Array<PretrainTrialResult> = []
    for (let i = 0; i < seeds.length; i += 1) {
      const seed = seeds[i]!
      const trialIndex = seed - FROZEN_STAGE_C_BASE_SEED
      let cached = controlTrialCache.get(seed)
      if (!cached) {
        cached = await options.executor({
          armRole: "control",
          armId: options.control.id,
          trialIndex,
          seed,
          schedule,
          knobs: options.control.knobs ?? {},
          cliArgs: options.control.cliArgs ?? []
        })
        controlTrialCache.set(seed, cached)
      }
      out.push(cached)
    }
    return out
  }

  const getCandidateTrials = async (
    cand: SpeedrunCandidateSpec,
    seeds: ReadonlyArray<number>
  ): Promise<ReadonlyArray<PretrainTrialResult>> => {
    let cache = candidateTrialCaches.get(cand.id)
    if (!cache) {
      cache = new Map<number, PretrainTrialResult>()
      candidateTrialCaches.set(cand.id, cache)
    }
    const out: Array<PretrainTrialResult> = []
    for (let i = 0; i < seeds.length; i += 1) {
      const seed = seeds[i]!
      const trialIndex = seed - FROZEN_STAGE_C_BASE_SEED
      let cached = cache.get(seed)
      if (!cached) {
        cached = await options.executor({
          armRole: "candidate",
          armId: cand.id,
          trialIndex,
          seed,
          schedule,
          knobs: cand.knobs ?? {},
          cliArgs: cand.cliArgs ?? [],
          stackedFromCandidateIds: cand.stackedFromCandidateIds
        })
        cache.set(seed, cached)
      }
      out.push(cached)
    }
    return out
  }

  const recordEntry = (entry: Omit<PretrainSpeedrunLedgerEntryV1, "entryId" | "recordedAt">) => {
    entrySeq += 1
    const fullEntry: PretrainSpeedrunLedgerEntryV1 = {
      ...entry,
      entryId: `${campaignId}-e${String(entrySeq).padStart(3, "0")}`,
      recordedAt: nowIso()
    }
    entries.push(fullEntry)
    if (ledgerPath) {
      appendLedgerEntry(ledgerPath, fullEntry)
    }
  }

  // =========================================================================
  // Stage A (`n = 1`, seed `0xC0FFEE`): Full-WSD directional screen
  // =========================================================================
  const ctlStageA = await getControlTrials(FROZEN_STAGE_A_SEEDS)
  if (!trialsCompletedFullWsd(ctlStageA, schedule)) {
    throw new Error(`Control arm "${options.control.id}" failed full WSD horizon in Stage A`)
  }
  const ctlMeanA = computeMean(ctlStageA.map((t) => t.finalValBpb))
  const ctlStepA = computeMean(ctlStageA.map((t) => t.meanStepMs))

  const stageBSurvivors: Array<SpeedrunCandidateSpec> = []

  for (const cand of options.candidates) {
    const candTrialsA = await getCandidateTrials(cand, FROZEN_STAGE_A_SEEDS)
    const fullWsdA = trialsCompletedFullWsd(candTrialsA, schedule)
    const candMeanA = computeMean(candTrialsA.map((t) => t.finalValBpb))
    const candStepA = computeMean(candTrialsA.map((t) => t.meanStepMs))
    const bpbImprovementA = ctlMeanA - candMeanA
    const subSigmaProtected =
      fullWsdA &&
      bpbImprovementA >= -stageAMaxRegSigma * stageANoiseSigma &&
      Math.abs(bpbImprovementA) < FROZEN_ONE_SIDED_P001_Z * stageANoiseSigma

    let verdictA: SpeedrunVerdict
    let reasonA: string
    const rejCodesA: Array<PretrainRejectionCode> = []

    if (!fullWsdA) {
      verdictA = "rejected_stage_a"
      reasonA = "Candidate did not complete full WSD cooldown schedule in Stage A (early stop forbidden)"
      rejCodesA.push("incomplete_wsd_horizon")
    } else if (candStepA > ctlStepA * stageAMaxStepMsRatio) {
      verdictA = "rejected_stage_a"
      reasonA = `Stage A step time ${candStepA.toFixed(2)} ms exceeded ${stageAMaxStepMsRatio.toFixed(2)}x control (${ctlStepA.toFixed(2)} ms)`
      rejCodesA.push("step_time_regression")
    } else if (bpbImprovementA < -stageAMaxRegSigma * stageANoiseSigma) {
      verdictA = "rejected_stage_a"
      reasonA = `Stage A single-seed regression (${bpbImprovementA.toFixed(6)} BPB < -${(stageAMaxRegSigma * stageANoiseSigma).toFixed(6)} BPB)`
      rejCodesA.push("insufficient_bpb_improvement")
    } else {
      verdictA = "advanced_to_stage_b"
      reasonA = subSigmaProtected
        ? `Sub-sigma delta (${bpbImprovementA >= 0 ? "+" : ""}${bpbImprovementA.toFixed(6)} BPB) protected from single-seed noise rejection -> advancing to Stage B (n=3)`
        : `Directional win (+${bpbImprovementA.toFixed(6)} BPB) -> advancing to Stage B (n=3)`
      stageBSurvivors.push(cand)
    }

    recordEntry({
      schemaVersion: PRETRAIN_SPEEDRUN_SCHEMA,
      campaignId,
      modelTarget,
      executionBackend,
      isHardwareTrainingReceipt,
      stage: "stage_a_screen",
      verdict: verdictA,
      controlArmId: options.control.id,
      candidateArmId: cand.id,
      hypothesis: cand.hypothesis,
      axes: cand.axes,
      stackedFromCandidateIds: cand.stackedFromCandidateIds ?? [],
      trialCount: FROZEN_STAGE_A_SEEDS.length,
      seeds: [...FROZEN_STAGE_A_SEEDS],
      schedule,
      allTrialsCompletedFullWsd: fullWsdA,
      subSigmaProtected,
      controlMeanBpb: ctlMeanA,
      candidateMeanBpb: candMeanA,
      bpbImprovement: bpbImprovementA,
      controlMeanStepMs: ctlStepA,
      candidateMeanStepMs: candStepA,
      reason: reasonA,
      rejectionCodes: rejCodesA
    })
  }

  // =========================================================================
  // Stage B (`n = 3`, seeds `0xC0FFEE + 0..2`): Confirmation & Orthogonal Stack
  // =========================================================================
  const stageCFinalists: Array<SpeedrunCandidateSpec> = []
  const positiveStageBForStacking: Array<{
    readonly spec: SpeedrunCandidateSpec
    readonly mean3ImprovementBpb: number
  }> = []

  if (stageBSurvivors.length > 0) {
    const ctlStageB = await getControlTrials(FROZEN_STAGE_B_SEEDS)
    if (!trialsCompletedFullWsd(ctlStageB, schedule)) {
      throw new Error(`Control arm "${options.control.id}" failed full WSD horizon in Stage B`)
    }
    const ctlMeanB = computeMean(ctlStageB.map((t) => t.finalValBpb))
    const ctlStepB = computeMean(ctlStageB.map((t) => t.meanStepMs))

    for (const cand of stageBSurvivors) {
      const candTrialsB = await getCandidateTrials(cand, FROZEN_STAGE_B_SEEDS)
      const fullWsdB = trialsCompletedFullWsd(candTrialsB, schedule)
      const candMeanB = computeMean(candTrialsB.map((t) => t.finalValBpb))
      const candStepB = computeMean(candTrialsB.map((t) => t.meanStepMs))
      const bpbImprovementB = ctlMeanB - candMeanB

      let verdictB: SpeedrunVerdict
      let reasonB: string
      const rejCodesB: Array<PretrainRejectionCode> = []

      if (!fullWsdB) {
        verdictB = "rejected_stage_b"
        reasonB = "Candidate failed full WSD completion across 3 Stage-B seeds"
        rejCodesB.push("incomplete_wsd_horizon")
      } else if (candStepB > ctlStepB) {
        verdictB = "rejected_stage_b"
        reasonB = `Stage B 3-seed step time regression (${candStepB.toFixed(2)} ms > ${ctlStepB.toFixed(2)} ms)`
        rejCodesB.push("step_time_regression")
      } else if (bpbImprovementB <= 0) {
        verdictB = "rejected_stage_b"
        reasonB = `Stage B 3-seed non-positive BPB delta (${bpbImprovementB.toFixed(6)} BPB)`
        rejCodesB.push("insufficient_bpb_improvement")
      } else if (bpbImprovementB >= stageBDirectMinBpb || cand.forceChallengeStageC === true) {
        verdictB = "advanced_to_stage_c"
        reasonB = `Stage B 3-seed improvement (+${bpbImprovementB.toFixed(6)} BPB) advancing to Stage C (n=8)`
        stageCFinalists.push(cand)
        positiveStageBForStacking.push({ spec: cand, mean3ImprovementBpb: bpbImprovementB })
      } else {
        verdictB = "eligible_for_stacking"
        reasonB = `Stage B 3-seed sub-bar positive win (+${bpbImprovementB.toFixed(6)} BPB < ${stageBDirectMinBpb.toFixed(6)} BPB) retained for orthogonal stacking`
        positiveStageBForStacking.push({ spec: cand, mean3ImprovementBpb: bpbImprovementB })
      }

      recordEntry({
        schemaVersion: PRETRAIN_SPEEDRUN_SCHEMA,
        campaignId,
        modelTarget,
        executionBackend,
        isHardwareTrainingReceipt,
        stage: "stage_b_confirm",
        verdict: verdictB,
        controlArmId: options.control.id,
        candidateArmId: cand.id,
        hypothesis: cand.hypothesis,
        axes: cand.axes,
        stackedFromCandidateIds: cand.stackedFromCandidateIds ?? [],
        trialCount: FROZEN_STAGE_B_SEEDS.length,
        seeds: [...FROZEN_STAGE_B_SEEDS],
        schedule,
        allTrialsCompletedFullWsd: fullWsdB,
        subSigmaProtected: false,
        controlMeanBpb: ctlMeanB,
        candidateMeanBpb: candMeanB,
        bpbImprovement: bpbImprovementB,
        controlMeanStepMs: ctlStepB,
        candidateMeanStepMs: candStepB,
        reason: reasonB,
        rejectionCodes: rejCodesB
      })
    }

    if (enableStacking) {
      const stackedSpec = composeOrthogonalStageBStack(positiveStageBForStacking)
      if (stackedSpec && !stageCFinalists.some((c) => c.id === stackedSpec.id)) {
        stackedCandidateIds.push(stackedSpec.id)
        const stackTrialsB = await getCandidateTrials(stackedSpec, FROZEN_STAGE_B_SEEDS)
        const fullWsdStackB = trialsCompletedFullWsd(stackTrialsB, schedule)
        const stackMeanB = computeMean(stackTrialsB.map((t) => t.finalValBpb))
        const stackStepB = computeMean(stackTrialsB.map((t) => t.meanStepMs))
        const stackImprovementB = ctlMeanB - stackMeanB

        let stackVerdict: SpeedrunVerdict
        let stackReason: string
        const stackRej: Array<PretrainRejectionCode> = []

        if (!fullWsdStackB) {
          stackVerdict = "rejected_stage_b"
          stackReason = "Stacked candidate failed full WSD completion on 3 seeds"
          stackRej.push("incomplete_wsd_horizon")
        } else if (stackStepB > ctlStepB) {
          stackVerdict = "rejected_stage_b"
          stackReason = `Stacked candidate step time (${stackStepB.toFixed(2)} ms) > control (${ctlStepB.toFixed(2)} ms)`
          stackRej.push("step_time_regression")
        } else if (stackImprovementB <= 0) {
          stackVerdict = "rejected_stage_b"
          stackReason = `Negative interference in stacked branch (${stackImprovementB.toFixed(6)} BPB)`
          stackRej.push("insufficient_bpb_improvement")
        } else {
          stackVerdict = "advanced_to_stage_c"
          stackReason = `Orthogonal stack confirmed on 3 seeds (+${stackImprovementB.toFixed(6)} BPB) -> advancing to Stage C (n=8)`
          stageCFinalists.push(stackedSpec)
        }

        recordEntry({
          schemaVersion: PRETRAIN_SPEEDRUN_SCHEMA,
          campaignId,
          modelTarget,
          executionBackend,
          isHardwareTrainingReceipt,
          stage: "stage_b_stack",
          verdict: stackVerdict,
          controlArmId: options.control.id,
          candidateArmId: stackedSpec.id,
          hypothesis: stackedSpec.hypothesis,
          axes: stackedSpec.axes,
          stackedFromCandidateIds: stackedSpec.stackedFromCandidateIds ?? [],
          trialCount: FROZEN_STAGE_B_SEEDS.length,
          seeds: [...FROZEN_STAGE_B_SEEDS],
          schedule,
          allTrialsCompletedFullWsd: fullWsdStackB,
          subSigmaProtected: false,
          controlMeanBpb: ctlMeanB,
          candidateMeanBpb: stackMeanB,
          bpbImprovement: stackImprovementB,
          controlMeanStepMs: ctlStepB,
          candidateMeanStepMs: stackStepB,
          reason: stackReason,
          rejectionCodes: stackRej
        })
      }
    }
  }

  // =========================================================================
  // Stage C (`n = 8`, seeds `0xC0FFEE + 0..7`): Frozen Promotion Verifier Gate
  // =========================================================================
  if (stageCFinalists.length > 0) {
    const ctlStageC = await getControlTrials(FROZEN_STAGE_C_SEEDS)
    const ctlArmRecord: PretrainArmRecord = {
      armId: options.control.id,
      gitSha: options.control.gitSha,
      configDigest: hashDigestHex(JSON.stringify(options.control.knobs ?? {})),
      declaredTrials: FROZEN_STAGE_C_SEEDS.length,
      schedule,
      trials: ctlStageC
    }

    for (const finalist of stageCFinalists) {
      const candStageC = await getCandidateTrials(finalist, FROZEN_STAGE_C_SEEDS)
      const candArmRecord: PretrainArmRecord = {
        armId: finalist.id,
        gitSha: finalist.gitSha,
        configDigest: hashDigestHex(JSON.stringify(finalist.knobs ?? {})),
        declaredTrials: FROZEN_STAGE_C_SEEDS.length,
        schedule,
        trials: candStageC
      }

      const promotionRecord: PretrainPromotionRecordV1 = {
        schemaVersion: PRETRAIN_SPEEDRUN_SCHEMA,
        experimentId: `${campaignId}:${finalist.id}`,
        createdAt: nowIso(),
        modelTarget,
        stage: "stage_c_promotion",
        hypothesis: finalist.hypothesis,
        stackedFromCandidateIds: finalist.stackedFromCandidateIds,
        control: ctlArmRecord,
        candidate: candArmRecord
      }

      const verification = verifyPretrainPromotionRecord(promotionRecord)
      const fullWsdC =
        trialsCompletedFullWsd(ctlStageC, schedule) &&
        trialsCompletedFullWsd(candStageC, schedule)
      const ctlMeanC =
        verification.statistics?.controlMeanBpb ??
        computeMean(ctlStageC.map((t) => t.finalValBpb))
      const candMeanC =
        verification.statistics?.candidateMeanBpb ??
        computeMean(candStageC.map((t) => t.finalValBpb))
      const ctlStepC =
        verification.statistics?.controlMeanStepMs ??
        computeMean(ctlStageC.map((t) => t.meanStepMs))
      const candStepC =
        verification.statistics?.candidateMeanStepMs ??
        computeMean(candStageC.map((t) => t.meanStepMs))

      if (verification.promoted) {
        promotedRecords.push({ record: promotionRecord, verification })
      } else {
        rejectedStageCCount += 1
      }

      recordEntry({
        schemaVersion: PRETRAIN_SPEEDRUN_SCHEMA,
        campaignId,
        modelTarget,
        executionBackend,
        isHardwareTrainingReceipt,
        stage: "stage_c_promotion",
        verdict: verification.promoted ? "promoted" : "rejected_stage_c",
        controlArmId: options.control.id,
        candidateArmId: finalist.id,
        hypothesis: finalist.hypothesis,
        axes: finalist.axes,
        stackedFromCandidateIds: finalist.stackedFromCandidateIds ?? [],
        trialCount: FROZEN_STAGE_C_SEEDS.length,
        seeds: [...FROZEN_STAGE_C_SEEDS],
        schedule,
        allTrialsCompletedFullWsd: fullWsdC,
        subSigmaProtected: false,
        controlMeanBpb: ctlMeanC,
        candidateMeanBpb: candMeanC,
        bpbImprovement: ctlMeanC - candMeanC,
        controlMeanStepMs: ctlStepC,
        candidateMeanStepMs: candStepC,
        reason: verification.promoted
          ? `Promoted via frozen 8-seed gate (z=${verification.statistics!.zScore.toFixed(3)}, p=${verification.statistics!.oneSidedPValue.toExponential(3)}, delta=+${verification.statistics!.bpbImprovement.toFixed(6)} BPB)`
          : verification.diagnostics.join("; "),
        rejectionCodes: verification.rejectionCodes,
        stageCVerification: verification
      })
    }
  }

  return {
    campaignId,
    modelTarget,
    schedule,
    ledgerPath,
    entries,
    promotedRecords,
    rejectedStageCCount,
    stackedCandidateIds
  }
}

/**
 * Parse a trainer `metrics.jsonl` file emitted by `zealot-tpu-train` or compatible
 * CPU/CUDA `zealot-probe-15m` trainers into a `PretrainTrialResult`.
 */
export function parseTrainerMetricsJsonlForTrial(
  metricsJsonlText: string,
  meta: {
    readonly trialIndex: number
    readonly seed: number
    readonly schedule: WsdScheduleSpec
    readonly bytesPerToken?: number | undefined
  }
): PretrainTrialResult {
  const bytesPerToken = meta.bytesPerToken ?? DEFAULT_BYTES_PER_TOKEN
  const natsToBpb = 1 / (Math.LN2 * bytesPerToken)

  const lines = metricsJsonlText
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l.length > 0)

  let completedSteps = 0
  let step0Loss: number | undefined
  let skippedSteps = 0
  const stepTimesMs: Array<number> = []
  let latestRawBpb: number | undefined
  let latestEmaBpb: number | undefined
  let latestEvalBpb: number | undefined

  for (const line of lines) {
    const row = JSON.parse(line) as Record<string, unknown>
    if (typeof row["step"] === "number" && row["step"] > completedSteps) {
      completedSteps = row["step"]
    }
    if (typeof row["step0Loss"] === "number") {
      step0Loss = row["step0Loss"]
    } else if (row["step"] === 1 && step0Loss === undefined && typeof row["loss"] === "number") {
      step0Loss = row["loss"]
    }
    const skipVal = row["skippedSteps"] ?? row["skipped_steps"]
    if (typeof skipVal === "number") {
      skippedSteps = skipVal
    }
    const stepMsVal = row["stepMs"] ?? row["step_ms"]
    if (typeof stepMsVal === "number" && Number.isFinite(stepMsVal) && stepMsVal > 0) {
      stepTimesMs.push(stepMsVal)
    }

    if (row["event"] === "eval") {
      if (typeof row["valBpb"] === "number") latestEvalBpb = row["valBpb"]
      else if (typeof row["code1kBpb"] === "number") latestEvalBpb = row["code1kBpb"]
      else if (typeof row["code1kBpc"] === "number") latestEvalBpb = row["code1kBpc"]
      else if (typeof row["emaCode1kNll"] === "number") {
        latestEvalBpb = row["emaCode1kNll"] * natsToBpb
      } else if (typeof row["code1kNll"] === "number") {
        latestEvalBpb = row["code1kNll"] * natsToBpb
      }
      if (typeof row["rawCode1kNll"] === "number") {
        latestRawBpb = row["rawCode1kNll"] * natsToBpb
      }
      if (typeof row["emaCode1kNll"] === "number") {
        latestEmaBpb = row["emaCode1kNll"] * natsToBpb
      }
    } else {
      if (typeof row["rawBpb"] === "number") latestRawBpb = row["rawBpb"]
      else if (typeof row["loss"] === "number") latestRawBpb = row["loss"] * natsToBpb

      if (typeof row["emaBpb"] === "number") latestEmaBpb = row["emaBpb"]
      else if (typeof row["emaLoss"] === "number") latestEmaBpb = row["emaLoss"] * natsToBpb
    }
  }

  const finalValBpb =
    latestEvalBpb ??
    (latestEmaBpb !== undefined && latestRawBpb !== undefined
      ? Math.min(latestEmaBpb, latestRawBpb)
      : (latestEmaBpb ?? latestRawBpb ?? Number.NaN))

  return {
    trialIndex: meta.trialIndex,
    seed: meta.seed,
    completedSteps,
    totalSteps: meta.schedule.totalSteps,
    warmupSteps: meta.schedule.warmupSteps,
    stableSteps: meta.schedule.stableSteps,
    decaySteps: meta.schedule.decaySteps,
    finalValBpb,
    rawFinalValBpb: latestRawBpb,
    emaFinalValBpb: latestEmaBpb,
    meanStepMs: stepTimesMs.length > 0 ? computeMean(stepTimesMs) : Number.NaN,
    step0Loss,
    skippedSteps
  }
}

export function createCommandTrialExecutor(options: {
  readonly trainerBin: string
  readonly baseArgs?: ReadonlyArray<string> | undefined
  readonly workRootDir?: string | undefined
  readonly timeoutMs?: number | undefined
}): SpeedrunTrialExecutor {
  const timeoutMs = options.timeoutMs ?? 15 * 60 * 1000
  const rootDir =
    options.workRootDir ?? fs.mkdtempSync(path.join(os.tmpdir(), "zp04-speedrun-"))

  return (req: TrialExecutionRequest): PretrainTrialResult => {
    const trialDir = path.join(
      rootDir,
      `${req.armId.replace(/[^a-zA-Z0-9._+-]/g, "_")}-seed-${req.seed.toString(16)}`
    )
    fs.mkdirSync(trialDir, { recursive: true })
    const args = [
      ...(options.baseArgs ?? []),
      "--seed",
      String(req.seed),
      "--warmup-steps",
      String(req.schedule.warmupSteps),
      "--stable-steps",
      String(req.schedule.stableSteps),
      "--decay-steps",
      String(req.schedule.decaySteps),
      "--total-steps",
      String(req.schedule.totalSteps),
      "--out-dir",
      trialDir,
      ...req.cliArgs
    ]
    const res = spawnSync(options.trainerBin, args, {
      encoding: "utf8",
      timeout: timeoutMs,
      env: {
        ...process.env,
        SSH_CONNECTION: "1",
        CLOUDSDK_ACTIVE_CONFIG_NAME: process.env.CLOUDSDK_ACTIVE_CONFIG_NAME ?? "tpu-ops"
      }
    })
    if (res.error) {
      throw res.error
    }
    const metricsFile = path.join(trialDir, "metrics.jsonl")
    if (!fs.existsSync(metricsFile)) {
      throw new Error(
        `Trainer exited with status=${String(res.status)} without writing ${metricsFile}: ${res.stderr.slice(0, 240)}`
      )
    }
    return parseTrainerMetricsJsonlForTrial(fs.readFileSync(metricsFile, "utf8"), {
      trialIndex: req.trialIndex,
      seed: req.seed,
      schedule: req.schedule
    })
  }
}

/**
 * Deterministic calibration campaign exercising all 3 tiers (`1 -> 3 -> 8`),
 * sub-`sigma` Stage-A retention, orthogonal Stage-B candidate stacking, negative
 * ledger recording across Stages A/B/C, and Stage-C frozen promotion verification.
 * Explicitly tagged `isHardwareTrainingReceipt: false`.
 */
export async function runDeterministicCalibrationCampaign(options: {
  readonly ledgerPath?: string | undefined
  readonly nowIso?: (() => string) | undefined
} = {}): Promise<PretrainSpeedrunCampaignResult> {
  const seedNoiseOffsets: readonly [number, number, number, number, number, number, number, number] =
    [+0.0007, -0.0014, +0.0011, -0.0009, +0.0016, -0.0012, +0.0004, -0.0003]

  const baseControlBpb = 0.742
  const baseStepMs = 42.0

  const candidateTrueDeltas: Readonly<
    Record<string, { bpbGain: number; stepMsDelta: number; seed0ExtraNoise?: number }>
  > = {
    "cand-lr-overshoot": { bpbGain: -0.0045, stepMsDelta: 0.0 },
    "cand-dion3-cautious-wd": { bpbGain: +0.00105, stepMsDelta: -0.15 },
    "cand-wsd-sqrt-cooldown": { bpbGain: +0.00115, stepMsDelta: -0.10 },
    "cand-lucky-seed0-mirage": { bpbGain: -0.0008, stepMsDelta: +0.05, seed0ExtraNoise: +0.0014 },
    "cand-subbar-solo-c": { bpbGain: +0.00075, stepMsDelta: -0.05 }
  }

  const controlSigmaPreview = computeSampleStd(
    seedNoiseOffsets.map((n) => baseControlBpb + n)
  )

  return runPretrainSpeedrunCampaign({
    campaignId: "zp04-calibration-v1",
    modelTarget: "zealot-probe-15m",
    executionBackend: "zp04_deterministic_calibration",
    isHardwareTrainingReceipt: false,
    schedule: DEFAULT_ZEALOT_PROBE_15M_SCHEDULE,
    stageANoiseSigmaBpb: controlSigmaPreview,
    ledgerPath: options.ledgerPath,
    nowIso: options.nowIso,
    control: {
      id: "ctl-zealot-probe-15m-v1",
      gitSha: "bf9c3c8c8d905f7184b9d0c08fbe476a5a956a6b",
      knobs: { peakLrMuon: 0.02, wdMuon: 0.01, cooldownCurve: "linear" }
    },
    candidates: [
      {
        id: "cand-lr-overshoot",
        hypothesis: "Double Muon peak LR to 0.04 (regresses stability beyond 1-sigma)",
        axes: ["lr"],
        knobs: { peakLrMuon: 0.04 }
      },
      {
        id: "cand-dion3-cautious-wd",
        hypothesis: "Enable cautious sign-aligned weight decay u*w >= 0 on Dion3 2D blocks",
        axes: ["optimizer_wd"],
        knobs: { cautiousWd: true }
      },
      {
        id: "cand-wsd-sqrt-cooldown",
        hypothesis: "Switch final 20% WSD decay from linear to 1 - sqrt(progress) cooldown",
        axes: ["schedule_cooldown"],
        knobs: { cooldownCurve: "one_minus_sqrt" }
      },
      {
        id: "cand-lucky-seed0-mirage",
        hypothesis: "Unregularized head temperature tweak (noisy at n=1, loses on 3 seeds)",
        axes: ["head_scale"],
        knobs: { headScale: 1.15 }
      },
      {
        id: "cand-subbar-solo-c",
        hypothesis: "Minor WD schedule tweak forced to Stage C solo (positive but p >= 0.001 noise)",
        axes: ["optimizer_wd"],
        knobs: { wdWarmupSteps: 100 },
        forceChallengeStageC: true
      }
    ],
    executor: (req) => {
      const slot = req.trialIndex
      const seedNoise = seedNoiseOffsets[slot] ?? 0
      if (req.armRole === "control") {
        const bpb = Number((baseControlBpb + seedNoise).toFixed(6))
        return {
          trialIndex: req.trialIndex,
          seed: req.seed,
          completedSteps: req.schedule.totalSteps,
          totalSteps: req.schedule.totalSteps,
          warmupSteps: req.schedule.warmupSteps,
          stableSteps: req.schedule.stableSteps,
          decaySteps: req.schedule.decaySteps,
          finalValBpb: bpb,
          meanStepMs: baseStepMs + (slot % 2 === 0 ? 0.1 : -0.1),
          step0Loss: 10.3972,
          skippedSteps: 0
        }
      }
      const effect: {
        readonly bpbGain: number
        readonly stepMsDelta: number
        readonly seed0ExtraNoise?: number | undefined
      } =
        req.stackedFromCandidateIds && req.stackedFromCandidateIds.length > 0
          ? req.stackedFromCandidateIds.reduce(
              (acc, id) => {
                const part = candidateTrueDeltas[id] ?? { bpbGain: 0, stepMsDelta: 0 }
                return {
                  bpbGain: acc.bpbGain + part.bpbGain,
                  stepMsDelta: acc.stepMsDelta + part.stepMsDelta
                }
              },
              { bpbGain: 0, stepMsDelta: 0 }
            )
          : (candidateTrueDeltas[req.armId] ?? { bpbGain: 0, stepMsDelta: 0 })
      const extra0 = slot === 0 ? (effect.seed0ExtraNoise ?? 0) : 0
      const candNoise = seedNoise * 0.95 - extra0
      const bpb = Number((baseControlBpb + candNoise - effect.bpbGain).toFixed(6))
      return {
        trialIndex: req.trialIndex,
        seed: req.seed,
        completedSteps: req.schedule.totalSteps,
        totalSteps: req.schedule.totalSteps,
        warmupSteps: req.schedule.warmupSteps,
        stableSteps: req.schedule.stableSteps,
        decaySteps: req.schedule.decaySteps,
        finalValBpb: bpb,
        meanStepMs: Number(
          (baseStepMs + effect.stepMsDelta + (slot % 2 === 0 ? 0.1 : -0.1)).toFixed(3)
        ),
        step0Loss: 10.3971,
        skippedSteps: 0
      }
    }
  })
}

interface SpeedrunManifestFile {
  readonly campaignId?: string | undefined
  readonly modelTarget?: string | undefined
  readonly executionBackend?: string | undefined
  readonly isHardwareTrainingReceipt?: boolean | undefined
  readonly trainerBin: string
  readonly baseArgs?: ReadonlyArray<string> | undefined
  readonly timeoutMs?: number | undefined
  readonly schedule?: WsdScheduleSpec | undefined
  readonly control: SpeedrunControlSpec
  readonly candidates: ReadonlyArray<SpeedrunCandidateSpec>
}

const isDirectExecution =
  process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)

if (isDirectExecution) {
  const argv = process.argv.slice(2)
  let selftest = false
  let manifestPath: string | undefined
  let ledgerPath: string | undefined = DEFAULT_PRETRAIN_SPEEDRUN_LEDGER_PATH
  let outRecordPath: string | undefined

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!
    if (arg === "--selftest") {
      selftest = true
    } else if (arg === "--manifest" && argv[i + 1]) {
      manifestPath = path.resolve(argv[++i]!)
    } else if (arg === "--ledger" && argv[i + 1]) {
      ledgerPath = path.resolve(argv[++i]!)
    } else if (arg === "--no-ledger") {
      ledgerPath = undefined
    } else if (arg === "--out-record" && argv[i + 1]) {
      outRecordPath = path.resolve(argv[++i]!)
    }
  }

  const runMain = async (): Promise<void> => {
    let result: PretrainSpeedrunCampaignResult
    if (selftest) {
      result = await runDeterministicCalibrationCampaign({ ledgerPath })
    } else if (manifestPath) {
      const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as SpeedrunManifestFile
      const executor = createCommandTrialExecutor({
        trainerBin: manifest.trainerBin,
        baseArgs: manifest.baseArgs,
        timeoutMs: manifest.timeoutMs
      })
      result = await runPretrainSpeedrunCampaign({
        campaignId: manifest.campaignId,
        modelTarget: manifest.modelTarget,
        executionBackend: manifest.executionBackend ?? "external_trainer",
        isHardwareTrainingReceipt: manifest.isHardwareTrainingReceipt ?? true,
        schedule: manifest.schedule,
        control: manifest.control,
        candidates: manifest.candidates,
        executor,
        ledgerPath
      })
    } else {
      process.stderr.write(
        "Usage: run-pretrain-speedrun.ts (--selftest | --manifest <campaign.json>) [--ledger <path.jsonl> | --no-ledger] [--out-record <promoted.json>]\n"
      )
      process.exit(2)
    }

    if (outRecordPath && result.promotedRecords.length > 0) {
      fs.mkdirSync(path.dirname(outRecordPath), { recursive: true })
      fs.writeFileSync(
        outRecordPath,
        `${JSON.stringify(result.promotedRecords[0]!.record, null, 2)}\n`,
        "utf8"
      )
    }

    process.stdout.write(
      `${JSON.stringify(
        {
          campaignId: result.campaignId,
          modelTarget: result.modelTarget,
          ledgerPath: result.ledgerPath,
          entriesRecorded: result.entries.length,
          stackedCandidateIds: result.stackedCandidateIds,
          promotedCandidateIds: result.promotedRecords.map((p) => p.record.candidate.armId),
          rejectedStageCCount: result.rejectedStageCCount
        },
        null,
        2
      )}\n`
    )
  }

  runMain().catch((err: unknown) => {
    const msg = err instanceof Error ? err.stack ?? err.message : String(err)
    process.stderr.write(`${msg}\n`)
    process.exit(1)
  })
}
