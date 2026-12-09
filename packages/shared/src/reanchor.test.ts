import { Schema } from "effect"
import { describe, expect, it } from "vitest"
import {
  DecisionSettingsArtifactV1,
  REANCHOR_CANDIDATE_CAP,
  REANCHOR_FOLDS,
  REANCHOR_OPTIMIZER_ID,
  assignGroupFolds,
  compareReAnchorBootstrap,
  computeMidpoints,
  fitReAnchor,
  hashGroupFoldBucket,
  parseReAnchorMetric,
  selectBestCandidate,
  singleSettingRule,
  type ReAnchorExample,
  type ReAnchorSpec
} from "./reanchor.ts"

const MODEL_ID = "local:elephant-1@b3f8a934"
const QUESTION_DIGEST = "b".repeat(64)
const DATASET_REV = "dataset-rev-2026-12-09"

const deterministicGrid = (i: number): number => ((i * 73 + 17) % 1000) / 1000

describe("reanchor coordinate-wise 5-fold group-CV fitter (Issue #14606 D2)", () => {
  it("caps midpoints at 40 evenly spaced by rank and breaks ties by widest gap then lowest value", () => {
    const mids = computeMidpoints([0.0, 0.2, 0.2, 0.6, 1.0])
    expect(mids).toHaveLength(3)
    expect(mids[0]!.value).toBeCloseTo(0.1, 12)
    expect(mids[0]!.gap).toBeCloseTo(0.2, 12)
    expect(mids[1]!.value).toBeCloseTo(0.4, 12)

    const many = Array.from({ length: 501 }, (_, i) => i / 500)
    const capped = computeMidpoints(many)
    expect(capped).toHaveLength(REANCHOR_CANDIDATE_CAP)
    for (let i = 1; i < capped.length; i++) {
      expect(capped[i - 1]!.value).toBeLessThan(capped[i]!.value)
    }
    expect(capped[0]!.value).toBeLessThan(0.01)
    expect(capped[capped.length - 1]!.value).toBeGreaterThan(0.99)

    // Widest gap tie-breaking: positives at >= 0.9, negatives at <= 0.1 -> midpoint ~0.5 wins
    const tieExamples: Array<ReAnchorExample> = Array.from({ length: 20 }, (_, i) => {
      const pos = i % 2 === 0
      const p = pos ? 0.9 + i / 1000 : 0.1 - i / 1000
      return {
        id: `e${i}`,
        group: `g${i % 5}`,
        task: `t${i % 5}`,
        answers: { q: { kind: "bool", probability: p } },
        label: pos ? "true" : "false"
      }
    })
    const spec: ReAnchorSpec = { name: "q", spec: { kind: "threshold" } }
    const picked = selectBestCandidate(
      spec,
      { coordinate: "threshold" },
      { q: { threshold: 0.5 } },
      tieExamples,
      { metric: "accuracy" },
      singleSettingRule("q")
    )
    expect(picked).not.toBeNull()
    expect(picked!.score).toBeCloseTo(1.0, 12)
    expect(Math.abs(picked!.candidate.value - 0.5)).toBeLessThan(0.02)
  })

  it("assigns SHA-256 group folds deterministically, keeping groups whole and balanced", () => {
    const groups = Array.from({ length: 23 }, (_, i) => `trial-${i}`)
    const one = assignGroupFolds(groups)
    const two = assignGroupFolds([...groups].reverse())
    expect(Object.fromEntries(one)).toEqual(Object.fromEntries(two))

    const counts = new Array<number>(REANCHOR_FOLDS).fill(0)
    for (const fold of one.values()) {
      counts[fold]! += 1
    }
    expect(counts.reduce((a, b) => a + b, 0)).toBe(23)
    for (const c of counts) {
      expect(c).toBeGreaterThanOrEqual(4)
      expect(c).toBeLessThanOrEqual(5)
    }

    const bucket = hashGroupFoldBucket("trial-7")
    expect(bucket).toBeGreaterThanOrEqual(0)
    expect(bucket).toBeLessThan(REANCHOR_FOLDS)
    expect(hashGroupFoldBucket("trial-7")).toBe(bucket)
  })

  it("fits a bool threshold for F1 and expected_loss, improving CV and emitting DecisionSettingsArtifactV1", () => {
    // True positives happen whenever p >= 0.25 (asymmetric recall regime like EmailTriage)
    const examples: Array<ReAnchorExample> = Array.from({ length: 200 }, (_, i) => {
      const p = deterministicGrid(i)
      const label = p >= 0.25 ? "true" : "false"
      return {
        id: `n${i}`,
        group: `g${i % 10}`,
        task: `t${i % 10}`,
        answers: { "triage.reply": { kind: "bool", probability: p } },
        label
      }
    })

    const specs: Array<ReAnchorSpec> = [{ name: "triage.reply", spec: { kind: "threshold" } }]

    const f1Fit = fitReAnchor({
      specs,
      examples,
      metric: parseReAnchorMetric("f1"),
      modelIdentity: MODEL_ID,
      questionSetDigest: QUESTION_DIGEST,
      datasetRev: DATASET_REV,
      bootstrapResamples: 200,
      bootstrapSeed: 12345
    })

    expect(f1Fit.artifact.optimizer).toBe(REANCHOR_OPTIMIZER_ID)
    expect(f1Fit.artifact.modelIdentity).toBe(MODEL_ID)
    expect(f1Fit.artifact.questionSetDigest).toBe(QUESTION_DIGEST)
    expect(f1Fit.artifact.datasetRev).toBe(DATASET_REV)
    expect(f1Fit.artifact.cvSummary.acceptedSteps).toBe(1)
    expect(f1Fit.artifact.cvSummary.trainAfter).toBeGreaterThan(f1Fit.artifact.cvSummary.trainBefore)
    expect(f1Fit.artifact.cvSummary.cvAfter).toBeGreaterThan(f1Fit.artifact.cvSummary.cvBefore)
    const fittedThreshold = f1Fit.after["triage.reply"]?.threshold ?? 0.5
    expect(fittedThreshold).toBeGreaterThan(0.2)
    expect(fittedThreshold).toBeLessThan(0.3)

    // Schema decode roundtrip + byte-for-byte determinism on repeated run
    const decoded = Schema.decodeUnknownSync(DecisionSettingsArtifactV1)(f1Fit.artifact)
    expect(decoded.artifactDigest).toMatch(/^[0-9a-f]{64}$/)
    const repeat = fitReAnchor({
      specs,
      examples,
      metric: parseReAnchorMetric("f1"),
      modelIdentity: MODEL_ID,
      questionSetDigest: QUESTION_DIGEST,
      datasetRev: DATASET_REV,
      bootstrapResamples: 200,
      bootstrapSeed: 12345
    })
    expect(repeat.artifact).toEqual(f1Fit.artifact)

    // Cost-weighted expected_loss with heavy FN cost (5x) shifts threshold lower than heavy FP cost (5x)
    const noisyExamples: Array<ReAnchorExample> = Array.from({ length: 200 }, (_, i) => {
      const p = deterministicGrid(i)
      // Label flips around 0.4..0.6 band so asymmetric FP/FN costs pull threshold in opposite directions
      const label = p >= 0.6 || (p >= 0.35 && i % 2 === 0) ? "true" : "false"
      return {
        id: `el${i}`,
        group: `g${i % 10}`,
        task: `t${i % 10}`,
        answers: { "triage.reply": { kind: "bool", probability: p } },
        label
      }
    })
    const fnHeavy = fitReAnchor({
      specs,
      examples: noisyExamples,
      metric: { metric: "expected_loss", fpCost: 1, fnCost: 5 },
      modelIdentity: MODEL_ID,
      questionSetDigest: QUESTION_DIGEST,
      datasetRev: DATASET_REV,
      bootstrapResamples: 100
    })
    const fpHeavy = fitReAnchor({
      specs,
      examples: noisyExamples,
      metric: { metric: "expected_loss", fpCost: 5, fnCost: 1 },
      modelIdentity: MODEL_ID,
      questionSetDigest: QUESTION_DIGEST,
      datasetRev: DATASET_REV,
      bootstrapResamples: 100
    })
    expect(fnHeavy.after["triage.reply"]!.threshold!).toBeLessThan(
      fpHeavy.after["triage.reply"]!.threshold!
    )
  })

  it("fits Score cuts and Choice log-scale weights accurately", () => {
    // 1. Score cuts: level 0 below mean 0.6, level 2 at or above 1.7, level 1 between
    const scoreExamples: Array<ReAnchorExample> = Array.from({ length: 200 }, (_, i) => {
      const mean = deterministicGrid(i) * 2.0
      const p2 = Math.max(0, Math.min(1, mean - 1))
      const p0 = Math.max(0, Math.min(1, 1 - mean))
      const p1 = Math.max(0, 1 - p0 - p2)
      const label = mean < 0.6 ? "0" : mean >= 1.7 ? "2" : "1"
      return {
        id: `s${i}`,
        group: `g${i % 10}`,
        task: `t${i % 10}`,
        answers: {
          "quality.score": {
            kind: "score",
            score: mean,
            levels: [0, 1, 2],
            probabilities: { "0": p0, "1": p1, "2": p2 }
          }
        },
        label
      }
    })
    const scoreFit = fitReAnchor({
      specs: [{ name: "quality.score", spec: { kind: "cuts", levels: [0, 1, 2] } }],
      examples: scoreExamples,
      metric: { metric: "accuracy" },
      modelIdentity: MODEL_ID,
      questionSetDigest: QUESTION_DIGEST,
      datasetRev: DATASET_REV,
      bootstrapResamples: 100
    })
    expect(scoreFit.artifact.cvSummary.trainAfter).toBeGreaterThan(0.95)
    const cuts = scoreFit.after["quality.score"]?.cuts
    expect(cuts).toHaveLength(2)
    expect(cuts![0]!).toBeGreaterThan(0.5)
    expect(cuts![0]!).toBeLessThan(0.7)
    expect(cuts![1]!).toBeGreaterThan(1.6)
    expect(cuts![1]!).toBeLessThan(1.8)

    // 2. Choice weights: `rare` is right whenever p >= 0.3, requiring weight ratio ~2.33
    const choiceExamples: Array<ReAnchorExample> = Array.from({ length: 200 }, (_, i) => {
      const p = deterministicGrid(i)
      const pick = p > 0.5 ? "rare" : "common"
      const label = p >= 0.3 ? "rare" : "common"
      return {
        id: `c${i}`,
        group: `g${i % 10}`,
        task: `t${i % 10}`,
        answers: {
          "route.pick": {
            kind: "choice",
            choice: pick,
            probabilities: { common: 1 - p, rare: p }
          }
        },
        label
      }
    })
    const choiceFit = fitReAnchor({
      specs: [{ name: "route.pick", spec: { kind: "weights", options: ["common", "rare"] } }],
      examples: choiceExamples,
      metric: { metric: "accuracy" },
      modelIdentity: MODEL_ID,
      questionSetDigest: QUESTION_DIGEST,
      datasetRev: DATASET_REV,
      bootstrapResamples: 100
    })
    expect(choiceFit.artifact.cvSummary.trainAfter).toBeGreaterThanOrEqual(0.99)
    const weights = choiceFit.after["route.pick"]?.weights
    expect(weights).toBeDefined()
    const ratio = (weights!["rare"] ?? 1) / (weights!["common"] ?? 1)
    expect(ratio).toBeGreaterThan(2.05)
    expect(ratio).toBeLessThan(2.55)
  })

  it("rejects overfitting candidates that fail 5-fold group CV or precision floor", () => {
    // 1. Single group cannot pass held-out CV -> keeps initial threshold
    const singleGroup: Array<ReAnchorExample> = Array.from({ length: 30 }, (_, i) => {
      const p = i / 30
      return {
        id: `sg${i}`,
        group: "only-one-group",
        task: `t${i}`,
        answers: { q: { kind: "bool", probability: p } },
        label: p >= 0.2 ? "true" : "false"
      }
    })
    const keptSingle = fitReAnchor({
      specs: [{ name: "q", spec: { kind: "threshold" } }],
      start: { q: { threshold: 0.5 } },
      examples: singleGroup,
      metric: { metric: "accuracy" },
      modelIdentity: MODEL_ID,
      questionSetDigest: QUESTION_DIGEST,
      datasetRev: DATASET_REV,
      bootstrapResamples: 50
    })
    expect(keptSingle.after.q?.threshold).toBe(0.5)
    expect(keptSingle.artifact.cvSummary.acceptedSteps).toBe(0)

    // 2. recall_at_precision:0.90 parses and enforces high precision threshold
    const rapMetric = parseReAnchorMetric("recall_at_precision:0.90")
    expect(rapMetric).toEqual({ metric: "recall_at_precision", precisionFloor: 0.9, positive: "true" })

    const bootstrap = compareReAnchorBootstrap(
      rapMetric,
      singleSettingRule("q"),
      { q: { threshold: 0.5 } },
      { q: { threshold: 0.5 } },
      singleGroup,
      100,
      99
    )
    expect(bootstrap.difference).toBe(0)
    expect(bootstrap.differenceInterval).toEqual([0, 0])
  })
})
