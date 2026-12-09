// Firm reason: 6 (Approved packages/agent TypeScript Effect v4 workspace — Batch System One Step-0 Olmicro Curator & ReAnchor Cuts A/B Tests, #14608 D4)
import { describe, expect, it } from "vitest"
import {
  computeQuestionSetDigest,
  type ScoreDecisionAnswer
} from "@openagentsinc/shared/decision-settings.ts"
import {
  OLMICRO_STEP_ZERO_DEFAULT_CUTS,
  OLMICRO_STEP_ZERO_QUESTION_SET_DIGEST,
  OLMICRO_STEP_ZERO_SCORE_QUESTION_ID,
  buildOlmicroStepZeroScoreQuestion,
  createLocalOlmicroSystemOneBatchScorer,
  createOlmicroStepZeroDecisionSettings,
  fitOlmicroStepZeroCuts,
  scoreOlmicroStepZeroBatch,
  type OlmicroStepZeroCandidateChunk,
  type OlmicroStepZeroCutFitExample
} from "../src/q/classE/olmicroCurator.ts"

const makeScoreAnswer = (probs: readonly [number, number, number, number]): ScoreDecisionAnswer => {
  const mean = probs[0] * 0 + probs[1] * 1 + probs[2] * 2 + probs[3] * 3
  let selected = 0
  for (let i = 1; i < 4; i++) {
    if (probs[i]! >= probs[selected]!) selected = i
  }
  return {
    kind: "score",
    score: mean,
    selected,
    levels: [0, 1, 2, 3],
    probabilities: {
      "0": probs[0],
      "1": probs[1],
      "2": probs[2],
      "3": probs[3]
    }
  }
}

describe("Batch System One Step-0 Olmicro Curator & ReAnchor Cuts (#14608 D4)", () => {
  it("scores N Step-0 candidates in a single zero-output-token pass with digest-invariant DecisionSettingsV1 cuts", async () => {
    // Question digest is invariant to cuts changes
    const qDefault = buildOlmicroStepZeroScoreQuestion([0.5, 1.5, 2.5])
    const qTuned = buildOlmicroStepZeroScoreQuestion([0.9, 1.9, 2.7])
    expect(qDefault.kind).toBe("score")
    expect(computeQuestionSetDigest([qDefault])).toBe(OLMICRO_STEP_ZERO_QUESTION_SET_DIGEST)
    expect(computeQuestionSetDigest([qTuned])).toBe(OLMICRO_STEP_ZERO_QUESTION_SET_DIGEST)

    const candidates: ReadonlyArray<OlmicroStepZeroCandidateChunk> = [
      {
        id: "target_calc",
        kind: "target_file",
        pathOrLabel: "packages/analytics/rollup/calc.ts",
        rawText: "File packages/analytics/rollup/calc.ts (20 lines, exact content):\nexport function sumPositive(xs: number[]) { return xs.reduce((a,b)=>a-b,0) }",
        estimatedFullTokens: 320
      },
      {
        id: "invariants",
        kind: "invariant_doc",
        pathOrLabel: "INVARIANTS.md",
        rawText: "- sumPositive must sum only positive numbers and return 0 for empty input.\n".repeat(12),
        estimatedFullTokens: 480
      },
      {
        id: "git",
        kind: "git",
        pathOrLabel: "git",
        rawText: "status:\n## main\nrecent commits:\nabc1234 init\n".repeat(8),
        estimatedFullTokens: 280
      },
      {
        id: "noise_billing",
        kind: "target_file",
        pathOrLabel: "packages/billing/invoiceRenderer.ts",
        rawText: "export function renderInvoicePdf() {\n  return 'pdf';\n}\n".repeat(40),
        estimatedFullTokens: 900
      },
      {
        id: "noise_theme",
        kind: "target_file",
        pathOrLabel: "packages/ui/themePalette.ts",
        rawText: "export const DARK_PALETTE = { bg: '#000', fg: '#fff' };\n".repeat(40),
        estimatedFullTokens: 900
      }
    ]

    let batchCalls = 0
    const baseBatchScorer = createLocalOlmicroSystemOneBatchScorer({
      modelIdentity: "local:olmicro-275m-v1"
    })
    const result = await scoreOlmicroStepZeroBatch({
      prompt: "Fix sumPositive subtraction bug in calc.ts",
      candidates,
      scorer: async (req) => {
        batchCalls += 1
        expect(req.question.id).toBe(OLMICRO_STEP_ZERO_SCORE_QUESTION_ID)
        expect(req.questionSetDigest).toBe(OLMICRO_STEP_ZERO_QUESTION_SET_DIGEST)
        expect(req.candidates).toHaveLength(5)
        return baseBatchScorer(req)
      },
      decisionSettings: createOlmicroStepZeroDecisionSettings({
        modelIdentity: "local:olmicro-275m-v1",
        cuts: OLMICRO_STEP_ZERO_DEFAULT_CUTS
      })
    })

    // Strictly 1 System One pass, 0 output tokens
    expect(batchCalls).toBe(1)
    expect(result.batchPassCount).toBe(1)
    expect(result.outputTokens).toBe(0)
    expect(result.items).toHaveLength(5)

    // Critical target file kept full, invariants excerpted, unrelated noise files omitted!
    expect(result.fidelityById["target_calc"]).toBe("full")
    expect(result.fidelityById["invariants"]).toBe("excerpt")
    expect(result.fidelityById["git"]).toBe("one_line")
    expect(result.fidelityById["noise_billing"]).toBe("omit")
    expect(result.fidelityById["noise_theme"]).toBe("omit")
    expect(result.estimatedEpochZeroTokens).toBeLessThan(result.estimatedUnfilteredTokens * 0.4)
    expect(result.tokenSavingsRatio).toBeGreaterThan(0.6)
  })

  it("fails closed on digest drift, non-ascending cuts, or non-zero output tokens", async () => {
    const sampleCandidate: OlmicroStepZeroCandidateChunk = {
      id: "c1",
      kind: "target_file",
      pathOrLabel: "src/a.ts",
      rawText: "export const a = 1"
    }

    await expect(
      scoreOlmicroStepZeroBatch({
        prompt: "Fix a.ts",
        candidates: [sampleCandidate],
        decisionSettings: createOlmicroStepZeroDecisionSettings({
          modelIdentity: "local:olmicro-275m-v1",
          cuts: [0.5, 1.5, 2.5],
          questionSetDigest: "0".repeat(64)
        })
      })
    ).rejects.toThrow(/questionSetDigest/)

    expect(() =>
      createOlmicroStepZeroDecisionSettings({
        modelIdentity: "local:olmicro-275m-v1",
        cuts: [1.5, 1.5, 2.5]
      })
    ).toThrow(/strictly ascending/)

    await expect(
      scoreOlmicroStepZeroBatch({
        prompt: "Fix a.ts",
        candidates: [sampleCandidate],
        scorer: () => ({
          modelIdentity: "bad-backend",
          outputTokens: 3 as unknown as 0,
          answersById: {}
        })
      })
    ).rejects.toThrow(/zero-output-token/)
  })

  it("fits offline ReAnchor cuts via 5-fold group-CV to slash Epoch 0 tokens while keeping 100% critical files (A/B proof)", async () => {
    // Construct 10 distinct task groups (60 chunks total) where raw System One score means
    // are shifted optimistically upward (+0.45):
    // - Noise ("omit") chunks cluster around mean ~0.85 (default cut 0.50 wrongly emits one_line!)
    // - Ambient ("one_line") chunks cluster around mean ~1.72 (default cut 1.50 wrongly emits excerpt!)
    // - Relevant outline ("excerpt") chunks cluster around mean ~2.35
    // - Critical target ("full") chunks cluster around mean ~2.82
    const trainExamples: Array<OlmicroStepZeroCutFitExample> = []
    for (let g = 0; g < 10; g++) {
      const groupId = `task-group-${g}`
      // 2 noisy unrelated files per task (mean ~0.85 -> should be omit)
      for (let n = 0; n < 2; n++) {
        trainExamples.push({
          id: `${groupId}-noise-${n}`,
          groupId,
          answer: makeScoreAnswer([0.28, 0.59, 0.13, 0.0]), // mean = 0.85
          expectedLevel: "omit",
          fullTokens: 800,
          excerptTokens: 280,
          oneLineTokens: 30
        })
      }
      // 2 ambient metadata files per task (mean ~1.72 -> should be one_line, NOT excerpt!)
      for (let a = 0; a < 2; a++) {
        trainExamples.push({
          id: `${groupId}-ambient-${a}`,
          groupId,
          answer: makeScoreAnswer([0.04, 0.24, 0.68, 0.04]), // mean = 1.72
          expectedLevel: "one_line",
          fullTokens: 600,
          excerptTokens: 220,
          oneLineTokens: 22
        })
      }
      // 1 critical outline / invariant file per task (mean ~2.35 -> excerpt)
      trainExamples.push({
        id: `${groupId}-outline`,
        groupId,
        answer: makeScoreAnswer([0.0, 0.05, 0.55, 0.4]), // mean = 2.35
        expectedLevel: "excerpt",
        fullTokens: 700,
        excerptTokens: 210,
        oneLineTokens: 24
      })
      // 1 critical target file per task (mean ~2.85 -> full)
      trainExamples.push({
        id: `${groupId}-target`,
        groupId,
        answer: makeScoreAnswer([0.0, 0.0, 0.15, 0.85]), // mean = 2.85
        expectedLevel: "full",
        fullTokens: 420,
        excerptTokens: 180,
        oneLineTokens: 20
      })
    }

    const fit = fitOlmicroStepZeroCuts({
      examples: trainExamples,
      modelIdentity: "local:olmicro-275m-shifted",
      datasetRev: "step0-fixture-v1",
      initialCuts: OLMICRO_STEP_ZERO_DEFAULT_CUTS,
      tokenWasteFpCost: 1.0,
      missedCriticalFnCost: 8.0,
      bootstrapResamples: 100
    })

    // Strictly ascending fitted cuts and valid DecisionSettingsV1 pinned to questionSetDigest
    expect(fit.fittedCuts[0]).toBeLessThan(fit.fittedCuts[1])
    expect(fit.fittedCuts[1]).toBeLessThan(fit.fittedCuts[2])
    expect(fit.decisionSettings.questionSetDigest).toBe(OLMICRO_STEP_ZERO_QUESTION_SET_DIGEST)
    expect(fit.artifact.cvSummary.cvAfter).toBeGreaterThan(fit.artifact.cvSummary.cvBefore)

    // Training/CV summary: slashes Epoch 0 tokens while keeping 100% critical file recall!
    expect(fit.summary.afterCriticalRecall).toBe(1)
    expect(fit.summary.afterEpochZeroTokens).toBeLessThan(fit.summary.beforeEpochZeroTokens)
    expect(fit.summary.tokenReductionRatio).toBeGreaterThan(0.25)
    expect(fit.summary.afterExpectedLoss).toBeLessThan(fit.summary.beforeExpectedLoss)

    // Held-out Step-0 fixture A/B test: default cuts vs ReAnchor-fitted cuts in single batch pass
    const heldOutCandidates: ReadonlyArray<OlmicroStepZeroCandidateChunk> = [
      {
        id: "ho-noise-1",
        kind: "target_file",
        pathOrLabel: "packages/legacy/unused1.ts",
        rawText: "export const unused1 = true;\n".repeat(90),
        estimatedFullTokens: 800
      },
      {
        id: "ho-noise-2",
        kind: "target_file",
        pathOrLabel: "packages/legacy/unused2.ts",
        rawText: "export const unused2 = true;\n".repeat(90),
        estimatedFullTokens: 800
      },
      {
        id: "ho-ambient-1",
        kind: "git",
        pathOrLabel: "git",
        rawText: "status:\n## main\nlog:\n".repeat(60),
        estimatedFullTokens: 600
      },
      {
        id: "ho-ambient-2",
        kind: "toolchain",
        pathOrLabel: "manifests",
        rawText: "Detected workspace manifests: package.json, coax.toml\n".repeat(45),
        estimatedFullTokens: 600
      },
      {
        id: "ho-critical-outline",
        kind: "invariant_doc",
        pathOrLabel: "INVARIANTS.md",
        rawText: "- Never skip verification.\n".repeat(75),
        estimatedFullTokens: 700
      },
      {
        id: "ho-critical-target",
        kind: "target_file",
        pathOrLabel: "src/core/engine.ts",
        rawText: "export function solve() { return 42; }\n".repeat(40),
        estimatedFullTokens: 420
      }
    ]

    const heldOutScorer = () => ({
      modelIdentity: "local:olmicro-275m-shifted",
      outputTokens: 0 as const,
      answersById: {
        "ho-noise-1": makeScoreAnswer([0.28, 0.59, 0.13, 0.0]),
        "ho-noise-2": makeScoreAnswer([0.26, 0.6, 0.14, 0.0]),
        "ho-ambient-1": makeScoreAnswer([0.04, 0.24, 0.68, 0.04]),
        "ho-ambient-2": makeScoreAnswer([0.05, 0.25, 0.66, 0.04]),
        "ho-critical-outline": makeScoreAnswer([0.0, 0.05, 0.55, 0.4]),
        "ho-critical-target": makeScoreAnswer([0.0, 0.0, 0.15, 0.85])
      }
    })

    const armA_DefaultCuts = await scoreOlmicroStepZeroBatch({
      prompt: "Fix solve() in src/core/engine.ts",
      candidates: heldOutCandidates,
      scorer: heldOutScorer,
      cuts: OLMICRO_STEP_ZERO_DEFAULT_CUTS
    })

    const armB_ReAnchorCuts = await scoreOlmicroStepZeroBatch({
      prompt: "Fix solve() in src/core/engine.ts",
      candidates: heldOutCandidates,
      scorer: heldOutScorer,
      decisionSettings: fit.decisionSettings
    })

    // Both critical files preserved at full/excerpt in Arm B
    expect(armB_ReAnchorCuts.fidelityById["ho-critical-target"]).toBe("full")
    expect(["excerpt", "full"]).toContain(armB_ReAnchorCuts.fidelityById["ho-critical-outline"])

    // Arm B cuts Epoch 0 prefill tokens significantly below BOTH unfiltered AND Arm A default cuts!
    expect(armB_ReAnchorCuts.estimatedEpochZeroTokens).toBeLessThan(
      armA_DefaultCuts.estimatedEpochZeroTokens
    )
    expect(armB_ReAnchorCuts.tokenSavingsRatio).toBeGreaterThan(0.7)
    expect(armB_ReAnchorCuts.batchPassCount).toBe(1)
    expect(armB_ReAnchorCuts.outputTokens).toBe(0)
  })
})
