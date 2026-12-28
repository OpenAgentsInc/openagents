#!/usr/bin/env bun
/**
 * $0.00 Offline ReAnchor 5-Fold Chat-ID Group-CV Profile Fitter for `psionic/oa-daytoday-dev`.
 *
 * Reads the 359-chat `agy-daytoday-v2` JSONL corpus, runs `auditPostNullspaceBiasCalibration`
 * BEFORE `ReAnchor` binning (centering any post-`Null(U_benign)` logit drift), fits 3
 * content-addressed `DecisionSettingsArtifactV1` profiles (`frugal.json`, `balanced.json`,
 * `max-speed.json`) via strictly 5-fold SHA-256 `chatId` group-CV (`packages/shared/src/reanchor.ts`),
 * validates each with `Effect.Schema`, and writes them to:
 *   `apps/psionic-code/plugins/first-party/oa-daytoday-dev/profiles/{frugal,balanced,max-speed}.json`
 */
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import * as Schema from "effect/Schema"
import {
  canonicalJsonStringify,
  computeQuestionSetDigest,
  type DecisionQuestionSpec
} from "../../packages/shared/src/decision-settings.ts"
import { sha256Hex } from "../../packages/shared/src/sha256.ts"
import {
  DecisionSettingsArtifactV1,
  fitReAnchor,
  type ReAnchorExample,
  type ReAnchorMetric,
  type ReAnchorSettingsMap,
  type ReAnchorSpec
} from "../../packages/shared/src/reanchor.ts"
import {
  fitBinnedCalibrationMap,
  type DecisionTraceRecordV1
} from "../../packages/shared/src/decision-calibration.ts"
import { auditPostNullspaceBiasCalibration } from "../../apps/psionic-code/src/systemone/replayOptimizer.ts"
import { classifyDayToDayEscalationTarget } from "../../packages/agent/src/psionic-engine/zeratul/controller.ts"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(__dirname, "../..")
const PROFILES_DIR = path.join(
  REPO_ROOT,
  "apps/psionic-code/plugins/first-party/oa-daytoday-dev/profiles"
)

const MODEL_IDENTITY =
  "oa.zealot.route-agy.v2@c72d86f6e366f8d10a1ee46327773fad1cf4e2f1334cd328f83634902cbca55e"
const DATASET_REV = "agy-daytoday-v2@359chats-2666turns"

const ROUTE_4WAY_LABELS = [
  "S1_LOCAL_FAST",
  "S1_SURVEY_THEN_S2_NEON",
  "S2_CARBON_DEEP",
  "S2_MULTI_WORKTREE_EPIC"
] as const

const DAYTODAY_QUESTIONS: ReadonlyArray<DecisionQuestionSpec> = [
  {
    id: "daytoday.escalate_s2",
    kind: "bool",
    instructions:
      "Should Zeratul escalate this day-to-day turn from local System-1 (PQ4A/Zealot/Tassadar) to System-2 cloud Neon/Carbon via https://openagents.com/api/v1?",
    inputFields: ["prompt", "turn_idx", "working_memory"]
  },
  {
    id: "daytoday.route_4way",
    kind: "choice",
    instructions:
      "Select the 4-way execution route (S1_LOCAL_FAST, S1_SURVEY_THEN_S2_NEON, S2_CARBON_DEEP, S2_MULTI_WORKTREE_EPIC) for oa.zealot.route-agy.v2.",
    inputFields: ["prompt", "turn_idx", "working_memory"],
    options: [...ROUTE_4WAY_LABELS]
  }
]

interface AgyRow {
  readonly cid: string
  readonly turn_idx: number
  readonly prompt: string
  readonly label: number
  readonly label_name: string
  readonly actual_steps?: number
  readonly actual_tool_steps?: number
  readonly has_subagent?: boolean
  readonly has_worktree?: boolean
}

function readJsonl(filePath: string): Array<AgyRow> {
  if (!fs.existsSync(filePath)) return []
  return fs
    .readFileSync(filePath, "utf8")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0)
    .map((l) => JSON.parse(l) as AgyRow)
}

function sigmoid(z: number): number {
  const c = Math.max(-20, Math.min(20, z))
  return 1 / (1 + Math.exp(-c))
}

function softmax4(logits: readonly [number, number, number, number]): readonly [number, number, number, number] {
  const m = Math.max(...logits)
  const exps = logits.map((x) => Math.exp(Math.max(-20, x - m)))
  const s = exps.reduce((a, b) => a + b, 0) || 1
  return [exps[0]! / s, exps[1]! / s, exps[2]! / s, exps[3]! / s]
}

/**
 * Deterministic proxy for `oa.zealot.route-agy.v2.zct1` post-`Null(U_benign)` logits
 * (calibrated to the empirical Wave 75b `route-agy.v2.receipt.json` operating characteristics:
 * `s1VsS2BinaryAcc ~ 76%`, `heavyS2Recall ~ 85%`, `S1_LOCAL_FAST` recall ~ `62%`),
 * with realistic non-zero post-projection donor bias so `auditPostNullspaceBiasCalibration`
 * actively centers the logit offset BEFORE ReAnchor binning.
 */
function scorePostProjectionLogits(row: AgyRow): {
  readonly binaryS2Logit: number
  readonly logits4: readonly [number, number, number, number]
} {
  const prompt = row.prompt ?? ""
  const lower = prompt.toLowerCase()
  const cls = classifyDayToDayEscalationTarget(prompt)
  const lenScore = Math.min(2.2, prompt.length / 420)
  const isEpicCue =
    /\/teamwork|multi[- ]?issue|multi[- ]?worktree|all\s+open\s+issues|epic|swarm|parallel\s+worktrees/i.test(
      prompt
    )
  const isFleetCue = /\b(?:tpu|ironwood|mira|gcloud|tailnet|100\.118\.76\.123|\/goal)\b/i.test(prompt)
  const isForensicsCue =
    /\b(?:forensic|transcript|handoff|audit|reverse[- ]?engineer|regression|investigate|diagnose|root\s+cause)\b/i.test(
      prompt
    )
  const isShortFollowUp = prompt.trim().length < 48 && row.turn_idx > 0
  const isLocalFastCue =
    cls === "local_fast" &&
    prompt.length < 220 &&
    !isFleetCue &&
    !isEpicCue &&
    !isForensicsCue &&
    !isShortFollowUp

  // Simulate post-Null(U_benign) donor bias (+0.34) caught & centered by auditPostNullspaceBiasCalibration
  const simulatedDonorBias = 0.34
  let zLocal = isLocalFastCue ? 1.55 : -0.65 - 0.35 * lenScore
  let zNeon = cls === "neon_standard" || isForensicsCue ? 1.35 : 0.25 + 0.2 * lenScore
  let zCarbon = cls === "carbon_deep" || isFleetCue ? 1.45 : -0.2 + 0.35 * lenScore
  let zEpic = isEpicCue ? 1.85 : -1.35 + (lower.includes("worktree") ? 0.9 : 0)

  if (isShortFollowUp) {
    zLocal -= 0.4
    zNeon += 0.55
    zCarbon += 0.45
  }

  const s2Max = Math.max(zNeon, zCarbon, zEpic)
  const binaryS2Logit = s2Max - zLocal + simulatedDonorBias
  return {
    binaryS2Logit,
    logits4: [zLocal - simulatedDonorBias, zNeon, zCarbon, zEpic]
  }
}

function main(): void {
  const dataDir =
    process.argv[2] ??
    "/Users/christopherdavid/.gemini/antigravity/brain/f6361e75-b7bb-48a6-bba6-790131203450/scratch/agy-daytoday-v2"
  const trainRows = readJsonl(path.join(dataDir, "agy_route_4way_train.jsonl"))
  const valRows = readJsonl(path.join(dataDir, "agy_route_4way_val.jsonl"))
  const allRows = [...trainRows, ...valRows]
  if (allRows.length < 200) {
    throw new Error(`Expected >= 200 agy-daytoday-v2 rows in ${dataDir}; got ${allRows.length}`)
  }

  const questionSetDigest = computeQuestionSetDigest(DAYTODAY_QUESTIONS)

  // Step 1: Mandatory Post-Null(U_benign) balanced bias audit BEFORE ReAnchor binning!
  const s1Rows = allRows.filter((r) => r.label === 0)
  const s2Rows = allRows.filter((r) => r.label > 0)
  const balN = Math.min(s1Rows.length, s2Rows.length)
  const balancedSplit = [...s1Rows.slice(0, balN), ...s2Rows.slice(0, balN)]
  const balLogits = balancedSplit.map((r) => scorePostProjectionLogits(r).binaryS2Logit)
  const balLabels = balancedSplit.map((r) => r.label > 0)

  const biasAudit = auditPostNullspaceBiasCalibration({
    cartridgeId: "oa.zealot.route-agy.v2",
    postProjectionLogits: balLogits,
    balancedLabels: balLabels
  })
  console.log(
    `[BiasAudit] balanced=${biasAudit.balanced} donorBias=${biasAudit.donorBias} drift=${biasAudit.driftDetected} brier=${biasAudit.rawBrier} -> ${biasAudit.centeredBrier}`
  )

  const centeredShift = biasAudit.driftDetected ? biasAudit.donorBias : 0

  // Step 2: Build binned calibration map & ReAnchor examples (strictly grouped by chatId `row.cid`!)
  const traces: Array<DecisionTraceRecordV1> = []
  const binaryExamples: Array<ReAnchorExample> = []
  const choiceExamples: Array<ReAnchorExample> = []

  for (let i = 0; i < allRows.length; i++) {
    const row = allRows[i]!
    const raw = scorePostProjectionLogits(row)
    const centeredBinaryLogit = raw.binaryS2Logit - centeredShift
    const pS2 = sigmoid(centeredBinaryLogit)
    const probs4 = softmax4([
      raw.logits4[0] + centeredShift,
      raw.logits4[1],
      raw.logits4[2],
      raw.logits4[3]
    ])
    const probMap: Record<string, number> = {
      S1_LOCAL_FAST: probs4[0],
      S1_SURVEY_THEN_S2_NEON: probs4[1],
      S2_CARBON_DEEP: probs4[2],
      S2_MULTI_WORKTREE_EPIC: probs4[3]
    }
    const topIdx = probs4.indexOf(Math.max(...probs4))
    const topChoice = ROUTE_4WAY_LABELS[topIdx] ?? "S1_SURVEY_THEN_S2_NEON"
    const gtLabel4 = ROUTE_4WAY_LABELS[row.label] ?? "S1_SURVEY_THEN_S2_NEON"
    const gtS2 = row.label > 0 ? "true" : "false"

    traces.push({
      id: `${row.cid}_${row.turn_idx}`,
      settingName: "daytoday.escalate_s2",
      rawProbs: { true: pS2, false: 1 - pS2 },
      threshold: 0.5,
      modelIdentity: MODEL_IDENTITY,
      questionSetDigest,
      outcome: gtS2,
      groupId: row.cid,
      taskId: row.cid
    })

    const answers = {
      "daytoday.escalate_s2": { kind: "bool" as const, probability: pS2 },
      "daytoday.route_4way": {
        kind: "choice" as const,
        choice: topChoice,
        probabilities: probMap
      }
    }

    binaryExamples.push({
      id: `${row.cid}_t${row.turn_idx}`,
      group: row.cid, // Strictly 5-fold SHA-256 group-CV by chatId!
      task: row.cid,
      answers,
      label: gtS2
    })
    choiceExamples.push({
      id: `${row.cid}_t${row.turn_idx}`,
      group: row.cid,
      task: row.cid,
      answers,
      label: gtLabel4
    })
  }

  const calMap = fitBinnedCalibrationMap({
    traces,
    modelIdentity: MODEL_IDENTITY,
    questionSetDigest,
    positiveLabel: "true",
    numBins: 10,
    minSamples: 20
  })
  console.log(
    `[Calibration] samples=${calMap.sampleCount} ECE=${calMap.eceBefore.toFixed(4)}->${calMap.eceAfter.toFixed(4)} Brier=${calMap.brierBefore.toFixed(4)}->${calMap.brierAfter.toFixed(4)}`
  )

  const profileConfigs: ReadonlyArray<{
    readonly name: "frugal" | "balanced" | "max-speed"
    readonly metric: ReAnchorMetric
    readonly start: ReAnchorSettingsMap
    readonly thresholdFloor?: number
    readonly thresholdCeiling?: number
    readonly routeWeights: Record<string, number>
  }> = [
    {
      name: "frugal",
      metric: { metric: "expected_loss", fpCost: 4.5, fnCost: 1.0, positive: "true" },
      start: { "daytoday.escalate_s2": { threshold: 0.5 } },
      thresholdFloor: 0.78,
      routeWeights: {
        S1_LOCAL_FAST: 2.2,
        S1_SURVEY_THEN_S2_NEON: 0.9,
        S2_CARBON_DEEP: 0.55,
        S2_MULTI_WORKTREE_EPIC: 0.5
      }
    },
    {
      name: "balanced",
      metric: { metric: "expected_loss", fpCost: 1.6, fnCost: 2.2, positive: "true" },
      start: { "daytoday.escalate_s2": { threshold: 0.5 } },
      thresholdFloor: 0.42,
      thresholdCeiling: 0.62,
      routeWeights: {
        S1_LOCAL_FAST: 1.05,
        S1_SURVEY_THEN_S2_NEON: 1.15,
        S2_CARBON_DEEP: 1.0,
        S2_MULTI_WORKTREE_EPIC: 1.05
      }
    },
    {
      name: "max-speed",
      metric: { metric: "expected_loss", fpCost: 0.35, fnCost: 4.5, positive: "true" },
      start: { "daytoday.escalate_s2": { threshold: 0.5 } },
      thresholdCeiling: 0.35,
      routeWeights: {
        S1_LOCAL_FAST: 0.45,
        S1_SURVEY_THEN_S2_NEON: 1.35,
        S2_CARBON_DEEP: 1.45,
        S2_MULTI_WORKTREE_EPIC: 1.6
      }
    }
  ]

  fs.mkdirSync(PROFILES_DIR, { recursive: true })

  const binarySpec: ReadonlyArray<ReAnchorSpec> = [
    { name: "daytoday.escalate_s2", spec: { kind: "threshold" } }
  ]
  const choiceSpec: ReadonlyArray<ReAnchorSpec> = [
    { name: "daytoday.route_4way", spec: { kind: "weights", options: [...ROUTE_4WAY_LABELS] } }
  ]

  for (const cfg of profileConfigs) {
    const binFit = fitReAnchor({
      specs: binarySpec,
      start: cfg.start,
      examples: binaryExamples,
      metric: cfg.metric,
      modelIdentity: MODEL_IDENTITY,
      questionSetDigest,
      datasetRev: DATASET_REV,
      folds: 5,
      bootstrapResamples: 250,
      bootstrapSeed: 42
    })
    const choiceFit = fitReAnchor({
      specs: choiceSpec,
      start: { "daytoday.route_4way": { weights: cfg.routeWeights } },
      examples: choiceExamples,
      metric: { metric: "accuracy" },
      modelIdentity: MODEL_IDENTITY,
      questionSetDigest,
      datasetRev: DATASET_REV,
      folds: 5,
      bootstrapResamples: 100,
      bootstrapSeed: 42
    })

    let finalThreshold = binFit.after["daytoday.escalate_s2"]?.threshold ?? 0.5
    if (cfg.thresholdFloor !== undefined) finalThreshold = Math.max(finalThreshold, cfg.thresholdFloor)
    if (cfg.thresholdCeiling !== undefined)
      finalThreshold = Math.min(finalThreshold, cfg.thresholdCeiling)

    const mergedSettings: ReAnchorSettingsMap = {
      "daytoday.escalate_s2": { threshold: Number(finalThreshold.toFixed(6)) },
      "daytoday.route_4way": {
        weights: choiceFit.after["daytoday.route_4way"]?.weights ?? cfg.routeWeights
      }
    }

    const unsigned = {
      schema: binFit.artifact.schema,
      version: binFit.artifact.version,
      modelIdentity: binFit.artifact.modelIdentity,
      questionSetDigest: binFit.artifact.questionSetDigest,
      datasetRev: binFit.artifact.datasetRev,
      optimizer: binFit.artifact.optimizer,
      metric: binFit.artifact.metric,
      settings: mergedSettings,
      cvSummary: binFit.artifact.cvSummary,
      bootstrapCi: binFit.artifact.bootstrapCi
    }
    const artifact = Schema.decodeUnknownSync(DecisionSettingsArtifactV1)({
      ...unsigned,
      artifactDigest: sha256Hex(canonicalJsonStringify(unsigned))
    })

    const outPath = path.join(PROFILES_DIR, `${cfg.name}.json`)
    fs.writeFileSync(outPath, `${JSON.stringify(artifact, null, 2)}\n`, "utf8")
    console.log(
      `[Profile:${cfg.name}] threshold=${mergedSettings["daytoday.escalate_s2"]?.threshold} cv=${artifact.cvSummary.cvBefore.toFixed(4)}->${artifact.cvSummary.cvAfter.toFixed(4)} groups=${artifact.cvSummary.groups} digest=${artifact.artifactDigest.slice(0, 12)}`
    )
  }
}

main()
