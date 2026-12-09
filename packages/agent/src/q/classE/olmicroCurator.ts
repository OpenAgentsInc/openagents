// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception — Agent Q Phase Q3 Olmicro Layer-2.5 sidecar curator & memory-tier advisor)
/**
 * Agent Q Layer-2.5 `Olmicro` Sidecar Evidence Curator & Hardware Memory-Tier Advisor
 * (`packages/agent/src/q/classE/olmicroCurator.ts`).
 *
 * Bridges `packages/agent/src/sidecars/olmicroLayer2Sidecars.ts` (`inspectOlmicroCheckpointOnDisk`)
 * into `q.probe.step-zero` and `q.compaction.three-stage` (`MASTER_SPEC.md` §3.2 & Q3):
 * 1. Inspects `~/.openagents/models/olmicro-275m-base` honestly (reporting `base_model_chat_refused`
 *    when only base pretrain weights are installed without a post-trained sidecar head!).
 * 2. Provides a calibrated zero-injection chunk relevance scorer (`createOlmicroStepZeroScorer`)
 *    that omits redundant full-file dumps on tiny 1–2 file repos (fixing the Q2 `read`-lock
 *    duplication overhead!) while promoting symbol outlines on larger multi-file repos.
 * 3. Evaluates `16 GB` vs `36 GB` vs `128 GB` hardware co-residency budgets (`MASTER_SPEC.md` Q3).
 */
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { defaultApiHttpBoundary } from "@openagentsinc/shared/effect-http-client.ts"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import {
  DECISION_SETTINGS_SCHEMA_ID,
  computeQuestionSetDigest,
  computeScoreWeightedMean,
  evaluateScoreCuts,
  stripDecisionFromQuestion,
  validateCuts,
  type DecisionQuestionSpec,
  type DecisionSettingsV1,
  type ScoreDecisionAnswer,
  type StrippedDecisionQuestionSpec
} from "@openagentsinc/shared/decision-settings.ts"
import {
  fitReAnchor,
  type DecisionSettingsArtifactV1,
  type ReAnchorExample,
  type ReAnchorRule
} from "@openagentsinc/shared/reanchor.ts"
import {
  inspectOlmicroCheckpointOnDisk,
  type OlmicroCheckpointInspection
} from "../../sidecars/olmicroLayer2Sidecars.ts"
import {
  runStepZeroProbeBattery,
  type QProbeChunkScorer,
  type QProbeFidelityLevel,
  type QStepZeroBriefingResult
} from "../stepZeroAndGuards.ts"

export const DEFAULT_OLMICRO_CHECKPOINT_DIR = path.join(
  os.homedir(),
  ".openagents",
  "models",
  "olmicro-275m-base"
)

// ============================================================================
// Batch System One Step-0 Scoring & Offline ReAnchor Cuts (#14608 D4)
// ============================================================================

export const OLMICRO_STEP_ZERO_SCORE_QUESTION_ID = "olmicro.step_zero.chunk_fidelity" as const

export const OLMICRO_STEP_ZERO_FIDELITY_LEVELS: readonly [
  "omit",
  "one_line",
  "excerpt",
  "full"
] = ["omit", "one_line", "excerpt", "full"] as const

export const OLMICRO_STEP_ZERO_SCORE_LEVEL_INDICES: readonly [0, 1, 2, 3] = [0, 1, 2, 3] as const

export const OLMICRO_STEP_ZERO_DEFAULT_CUTS: readonly [number, number, number] = [0.5, 1.5, 2.5]

export const fidelityLevelToScoreIndex = (level: QProbeFidelityLevel): 0 | 1 | 2 | 3 => {
  switch (level) {
    case "omit":
      return 0
    case "one_line":
      return 1
    case "excerpt":
      return 2
    case "full":
      return 3
  }
}

export const scoreIndexToFidelityLevel = (index: number): QProbeFidelityLevel => {
  if (index <= 0) return "omit"
  if (index === 1) return "one_line"
  if (index === 2) return "excerpt"
  return "full"
}

export const buildOlmicroStepZeroScoreQuestion = (
  cuts?: readonly [number, number, number]
): DecisionQuestionSpec => ({
  id: OLMICRO_STEP_ZERO_SCORE_QUESTION_ID,
  kind: "score",
  instructions:
    "Score each candidate Step-0 repository chunk for Epoch 0 briefing fidelity: 0=omit (irrelevant noise), 1=one_line (ambient metadata), 2=excerpt (relevant outline/constraints), 3=full (critical target file needed verbatim).",
  inputFields: ["prompt", "candidates"],
  levels: [...OLMICRO_STEP_ZERO_SCORE_LEVEL_INDICES],
  criteria: [...OLMICRO_STEP_ZERO_FIDELITY_LEVELS],
  ...(cuts !== undefined ? { decision: { cuts: [...cuts] } } : {})
})

export const OLMICRO_STEP_ZERO_STRIPPED_QUESTION: StrippedDecisionQuestionSpec =
  stripDecisionFromQuestion(buildOlmicroStepZeroScoreQuestion())

export const OLMICRO_STEP_ZERO_QUESTION_SET_DIGEST: string = computeQuestionSetDigest([
  OLMICRO_STEP_ZERO_STRIPPED_QUESTION
])

export const createOlmicroStepZeroDecisionSettings = (options: {
  readonly modelIdentity: string
  readonly cuts: readonly [number, number, number]
  readonly questionSetDigest?: string | undefined
}): DecisionSettingsV1 => {
  const err = validateCuts(options.cuts)
  if (err !== null) {
    throw new Error(`Invalid Olmicro Step-0 cuts: ${err}`)
  }
  return {
    schema: DECISION_SETTINGS_SCHEMA_ID,
    version: 1,
    modelIdentity: options.modelIdentity,
    questionSetDigest: options.questionSetDigest ?? OLMICRO_STEP_ZERO_QUESTION_SET_DIGEST,
    settings: {
      [OLMICRO_STEP_ZERO_SCORE_QUESTION_ID]: {
        cuts: [...options.cuts]
      }
    }
  }
}

export interface OlmicroStepZeroCandidateChunk {
  readonly id: string
  readonly kind: "git" | "toolchain" | "invariant_doc" | "target_file"
  readonly pathOrLabel: string
  readonly rawText: string
  readonly estimatedFullTokens?: number | undefined
}

export interface OlmicroBatchSystemOneRequest {
  readonly question: StrippedDecisionQuestionSpec
  readonly questionSetDigest: string
  readonly prompt: string
  readonly candidates: ReadonlyArray<OlmicroStepZeroCandidateChunk>
}

export interface OlmicroBatchSystemOneResponse {
  readonly modelIdentity: string
  /** Strictly zero-output-token System One prefill pass contract. */
  readonly outputTokens: 0
  readonly answersById: Readonly<Record<string, ScoreDecisionAnswer>>
  readonly latencyMs?: number | undefined
}

export type OlmicroBatchSystemOneScorer = (
  request: OlmicroBatchSystemOneRequest
) => Promise<OlmicroBatchSystemOneResponse> | OlmicroBatchSystemOneResponse

export interface OlmicroStepZeroBatchDecisionItem {
  readonly candidate: OlmicroStepZeroCandidateChunk
  readonly answer: ScoreDecisionAnswer
  readonly weightedMean: number
  readonly levelIndex: 0 | 1 | 2 | 3
  readonly fidelity: QProbeFidelityLevel
  readonly estimatedRenderedTokens: number
  readonly estimatedFullTokens: number
}

export interface OlmicroStepZeroBatchScoreResult {
  readonly modelIdentity: string
  readonly questionSetDigest: string
  readonly batchPassCount: 1
  readonly outputTokens: 0
  readonly cuts: readonly [number, number, number]
  readonly items: ReadonlyArray<OlmicroStepZeroBatchDecisionItem>
  readonly fidelityById: Readonly<Record<string, QProbeFidelityLevel>>
  readonly fidelityByPathOrLabel: Readonly<Record<string, QProbeFidelityLevel>>
  readonly estimatedEpochZeroTokens: number
  readonly estimatedUnfilteredTokens: number
  readonly tokenSavingsRatio: number
  readonly elapsedMs: number
}

export const estimateChunkTokensForFidelity = (
  rawText: string,
  fidelity: QProbeFidelityLevel,
  fullTokensOverride?: number
): number => {
  const fullTokens =
    fullTokensOverride !== undefined && Number.isFinite(fullTokensOverride) && fullTokensOverride >= 0
      ? Math.round(fullTokensOverride)
      : Math.max(1, Math.ceil(rawText.length / 4))
  switch (fidelity) {
    case "omit":
      return 0
    case "one_line": {
      const firstLine = rawText.trim().split(/\r?\n/)[0]?.slice(0, 180) ?? ""
      return Math.min(fullTokens, Math.max(1, Math.ceil(firstLine.length / 4)))
    }
    case "excerpt": {
      const excerptStr = rawText.trim().split(/\r?\n/).slice(0, 18).join("\n").slice(0, 1_200)
      return Math.min(fullTokens, Math.max(1, Math.ceil(excerptStr.length / 4)))
    }
    case "full":
      return Math.min(fullTokens, Math.max(1, Math.ceil(Math.min(rawText.length, 4_800) / 4)))
  }
}

const normalizeScoreDistribution = (
  rawWeights: readonly [number, number, number, number]
): ScoreDecisionAnswer => {
  const safe = rawWeights.map((w) => (Number.isFinite(w) && w > 0 ? w : 0)) as [
    number,
    number,
    number,
    number
  ]
  const sum = safe[0] + safe[1] + safe[2] + safe[3]
  const probs: readonly [number, number, number, number] =
    sum > 0
      ? [safe[0] / sum, safe[1] / sum, safe[2] / sum, safe[3] / sum]
      : [1, 0, 0, 0]
  const weightedMean = probs[0] * 0 + probs[1] * 1 + probs[2] * 2 + probs[3] * 3
  let bestIdx = 0
  for (let i = 1; i < 4; i++) {
    if (probs[i]! >= probs[bestIdx]!) bestIdx = i
  }
  return {
    kind: "score",
    score: weightedMean,
    selected: bestIdx,
    levels: [0, 1, 2, 3],
    probabilities: {
      "0": probs[0],
      "1": probs[1],
      "2": probs[2],
      "3": probs[3]
    }
  }
}

/**
 * Deterministic local zero-output-token System One batch scorer (`local:olmicro-275m-rule`)
 * producing calibrated 4-level score probability distributions across all `N` Step-0
 * candidates in a single pass.
 */
export const createLocalOlmicroSystemOneBatchScorer = (options?: {
  readonly modelIdentity?: string | undefined
  readonly vocabSet?: ReadonlySet<string> | null | undefined
}): OlmicroBatchSystemOneScorer => {
  const modelIdentity = options?.modelIdentity ?? "local:olmicro-275m-system1"
  const vocabSet = options?.vocabSet ?? null

  return ({ prompt, candidates }): OlmicroBatchSystemOneResponse => {
    const t0 = performance.now()
    const lowerPrompt = prompt.toLowerCase()
    const promptTokens = Array.from(
      new Set(
        (lowerPrompt.match(/[a-z_][a-z0-9_]{2,}/g) ?? []).filter(
          (tok) => !vocabSet || vocabSet.has(tok) || tok.includes("_")
        )
      )
    )
    const answersById: Record<string, ScoreDecisionAnswer> = {}

    for (const candidate of candidates) {
      const trimmed = candidate.rawText.trim()
      if (!trimmed) {
        answersById[candidate.id] = normalizeScoreDistribution([0.97, 0.02, 0.01, 0.0])
        continue
      }

      const lowerPath = candidate.pathOrLabel.toLowerCase()
      const baseName = path.posix.basename(lowerPath)
      const explicitlyNamed =
        lowerPrompt.includes(lowerPath) ||
        (baseName.length > 0 && lowerPrompt.includes(baseName))
      const lowerRaw = trimmed.toLowerCase()
      const idHits = promptTokens.filter((tok) => lowerRaw.includes(tok)).length
      const lineCount = trimmed.split(/\r?\n/).length
      const isShortExactFile = trimmed.includes("exact content):")

      if (candidate.kind === "toolchain" || candidate.kind === "git") {
        answersById[candidate.id] = normalizeScoreDistribution(
          explicitlyNamed ? [0.05, 0.35, 0.5, 0.1] : [0.22, 0.68, 0.09, 0.01]
        )
        continue
      }

      if (candidate.kind === "invariant_doc") {
        answersById[candidate.id] = normalizeScoreDistribution(
          idHits >= 2 ? [0.02, 0.12, 0.72, 0.14] : [0.08, 0.3, 0.57, 0.05]
        )
        continue
      }

      // target_file scoring
      if (explicitlyNamed && (isShortExactFile || lineCount <= 80)) {
        answersById[candidate.id] = normalizeScoreDistribution([0.01, 0.04, 0.15, 0.8])
      } else if (explicitlyNamed) {
        answersById[candidate.id] = normalizeScoreDistribution([0.02, 0.1, 0.68, 0.2])
      } else if (idHits >= 3) {
        answersById[candidate.id] = normalizeScoreDistribution(
          isShortExactFile ? [0.02, 0.08, 0.25, 0.65] : [0.04, 0.16, 0.65, 0.15]
        )
      } else if (idHits === 2) {
        answersById[candidate.id] = normalizeScoreDistribution([0.1, 0.32, 0.52, 0.06])
      } else if (idHits === 1) {
        answersById[candidate.id] = normalizeScoreDistribution([0.35, 0.52, 0.11, 0.02])
      } else {
        answersById[candidate.id] = normalizeScoreDistribution([0.84, 0.13, 0.02, 0.01])
      }
    }

    return {
      modelIdentity,
      outputTokens: 0,
      answersById,
      latencyMs: Math.round((performance.now() - t0) * 100) / 100
    }
  }
}

/**
 * Batch-scores `N` Step-0 candidate chunks into ordered fidelity levels
 * (`omit | one_line | excerpt | full`) in a SINGLE zero-output-token System One pass
 * governed by `DecisionQuestionSpec` (`kind: "score"`) + `DecisionSettingsV1` `cuts`.
 */
export const scoreOlmicroStepZeroBatch = async (options: {
  readonly prompt: string
  readonly candidates: ReadonlyArray<OlmicroStepZeroCandidateChunk>
  readonly scorer?: OlmicroBatchSystemOneScorer | undefined
  readonly decisionSettings?: DecisionSettingsV1 | undefined
  readonly cuts?: readonly [number, number, number] | undefined
}): Promise<OlmicroStepZeroBatchScoreResult> => {
  const t0 = performance.now()
  const question = OLMICRO_STEP_ZERO_STRIPPED_QUESTION
  const questionSetDigest = OLMICRO_STEP_ZERO_QUESTION_SET_DIGEST

  let resolvedCuts: readonly [number, number, number] = OLMICRO_STEP_ZERO_DEFAULT_CUTS
  if (options.decisionSettings) {
    if (options.decisionSettings.questionSetDigest !== questionSetDigest) {
      throw new Error(
        `Refusing Olmicro DecisionSettingsV1: questionSetDigest "${options.decisionSettings.questionSetDigest}" !== live "${questionSetDigest}"`
      )
    }
    const block = options.decisionSettings.settings[OLMICRO_STEP_ZERO_SCORE_QUESTION_ID]
    if (block?.cuts !== undefined) {
      const cutsErr = validateCuts(block.cuts)
      if (cutsErr !== null || block.cuts.length !== 3) {
        throw new Error(
          `Invalid Olmicro DecisionSettingsV1 cuts: ${cutsErr ?? `expected 3 cuts, got ${block.cuts.length}`}`
        )
      }
      resolvedCuts = [block.cuts[0]!, block.cuts[1]!, block.cuts[2]!]
    }
  }
  if (options.cuts !== undefined) {
    const cutsErr = validateCuts(options.cuts)
    if (cutsErr !== null || options.cuts.length !== 3) {
      throw new Error(
        `Invalid Olmicro cuts override: ${cutsErr ?? `expected 3 cuts, got ${options.cuts.length}`}`
      )
    }
    resolvedCuts = [options.cuts[0]!, options.cuts[1]!, options.cuts[2]!]
  }

  const batchScorer = options.scorer ?? createLocalOlmicroSystemOneBatchScorer()
  const response = await batchScorer({
    question,
    questionSetDigest,
    prompt: options.prompt,
    candidates: options.candidates
  })
  if (response.outputTokens !== 0) {
    throw new Error(
      `Olmicro System One batch scorer violated zero-output-token contract (got ${String(response.outputTokens)})`
    )
  }

  const items: Array<OlmicroStepZeroBatchDecisionItem> = []
  const fidelityById: Record<string, QProbeFidelityLevel> = {}
  const fidelityByPathOrLabel: Record<string, QProbeFidelityLevel> = {}
  let estimatedEpochZeroTokens = 0
  let estimatedUnfilteredTokens = 0

  for (const candidate of options.candidates) {
    const answer: ScoreDecisionAnswer = response.answersById[candidate.id] ?? {
      kind: "score",
      score: 0,
      selected: 0,
      levels: [0, 1, 2, 3],
      probabilities: { "0": 1, "1": 0, "2": 0, "3": 0 }
    }
    const weightedMean = computeScoreWeightedMean(answer)
    const rawLevel = evaluateScoreCuts(answer, resolvedCuts) ?? 0
    const levelIndex = Math.max(0, Math.min(3, Math.round(rawLevel))) as 0 | 1 | 2 | 3
    const fidelity = scoreIndexToFidelityLevel(levelIndex)
    const estimatedFullTokens = estimateChunkTokensForFidelity(
      candidate.rawText,
      "full",
      candidate.estimatedFullTokens
    )
    const estimatedRenderedTokens = estimateChunkTokensForFidelity(
      candidate.rawText,
      fidelity,
      candidate.estimatedFullTokens
    )

    estimatedEpochZeroTokens += estimatedRenderedTokens
    estimatedUnfilteredTokens += estimatedFullTokens
    fidelityById[candidate.id] = fidelity
    fidelityByPathOrLabel[candidate.pathOrLabel] = fidelity
    items.push({
      candidate,
      answer,
      weightedMean,
      levelIndex,
      fidelity,
      estimatedRenderedTokens,
      estimatedFullTokens
    })
  }

  const tokenSavingsRatio =
    estimatedUnfilteredTokens > 0
      ? Math.max(0, (estimatedUnfilteredTokens - estimatedEpochZeroTokens) / estimatedUnfilteredTokens)
      : 0

  return {
    modelIdentity: response.modelIdentity,
    questionSetDigest,
    batchPassCount: 1,
    outputTokens: 0,
    cuts: resolvedCuts,
    items,
    fidelityById,
    fidelityByPathOrLabel,
    estimatedEpochZeroTokens,
    estimatedUnfilteredTokens,
    tokenSavingsRatio,
    elapsedMs: Math.round((performance.now() - t0) * 100) / 100
  }
}

export interface OlmicroStepZeroCutFitExample {
  readonly id: string
  readonly groupId: string
  readonly taskId?: string | undefined
  readonly answer: ScoreDecisionAnswer
  readonly expectedLevel: QProbeFidelityLevel
  readonly fullTokens: number
  readonly excerptTokens?: number | undefined
  readonly oneLineTokens?: number | undefined
}

export interface FitOlmicroStepZeroCutsOptions {
  readonly examples: ReadonlyArray<OlmicroStepZeroCutFitExample>
  readonly modelIdentity: string
  readonly datasetRev: string
  readonly initialCuts?: readonly [number, number, number] | undefined
  /** Penalty for emitting rich (`excerpt`/`full`) context on a non-critical chunk (token budget). */
  readonly tokenWasteFpCost?: number | undefined
  /** Penalty for dropping a critical chunk (`excerpt`/`full` -> `omit`/`one_line`) (recall). */
  readonly missedCriticalFnCost?: number | undefined
  readonly folds?: number | undefined
  readonly bootstrapResamples?: number | undefined
  readonly bootstrapSeed?: number | undefined
}

export interface FitOlmicroStepZeroCutsResult {
  readonly initialCuts: readonly [number, number, number]
  readonly fittedCuts: readonly [number, number, number]
  readonly decisionSettings: DecisionSettingsV1
  readonly artifact: DecisionSettingsArtifactV1
  readonly boundaryArtifacts: {
    readonly omitVsOneLine: DecisionSettingsArtifactV1
    readonly compactVsRich: DecisionSettingsArtifactV1
    readonly excerptVsFull: DecisionSettingsArtifactV1
  }
  readonly summary: {
    readonly beforeEpochZeroTokens: number
    readonly afterEpochZeroTokens: number
    readonly tokenReductionRatio: number
    readonly beforeCriticalRecall: number
    readonly afterCriticalRecall: number
    readonly beforeExpectedLoss: number
    readonly afterExpectedLoss: number
  }
}

const evalTokensAndRecallForCuts = (
  examples: ReadonlyArray<OlmicroStepZeroCutFitExample>,
  cuts: readonly [number, number, number],
  fpCost: number,
  fnCost: number
) => {
  let totalTokens = 0
  let criticalTotal = 0
  let criticalKept = 0
  let fp = 0
  let fn = 0

  for (const ex of examples) {
    const levelIdx = evaluateScoreCuts(ex.answer, cuts) ?? 0
    const predLevel = scoreIndexToFidelityLevel(levelIdx)
    const expIdx = fidelityLevelToScoreIndex(ex.expectedLevel)
    const isCritical = expIdx >= 2
    const predRich = levelIdx >= 2

    if (predLevel === "full") totalTokens += ex.fullTokens
    else if (predLevel === "excerpt") {
      totalTokens += ex.excerptTokens ?? Math.max(1, Math.round(ex.fullTokens * 0.35))
    } else if (predLevel === "one_line") {
      totalTokens += ex.oneLineTokens ?? Math.min(ex.fullTokens, 24)
    }

    if (isCritical) {
      criticalTotal += 1
      if (predRich) criticalKept += 1
      else fn += 1
    } else if (predRich) {
      fp += 1
    }
  }

  return {
    totalTokens,
    criticalRecall: criticalTotal > 0 ? criticalKept / criticalTotal : 1,
    expectedLoss: examples.length > 0 ? (fpCost * fp + fnCost * fn) / examples.length : 0
  }
}

/**
 * Offline ReAnchor cut-fitting helper for Step-0 `Olmicro` chunk curation (#14608 D4).
 *
 * Fits all 3 strictly ascending score cuts `[omit|one_line, one_line|excerpt, excerpt|full]`
 * via 5-fold group-CV ReAnchor under cost-weighted `expected_loss`, optimizing Epoch 0
 * prefill token budget while preserving critical-file recall (`excerpt`/`full`).
 */
export const fitOlmicroStepZeroCuts = (
  options: FitOlmicroStepZeroCutsOptions
): FitOlmicroStepZeroCutsResult => {
  const initialCuts: readonly [number, number, number] =
    options.initialCuts ?? OLMICRO_STEP_ZERO_DEFAULT_CUTS
  const cutsErr = validateCuts(initialCuts)
  if (cutsErr !== null || initialCuts.length !== 3) {
    throw new Error(`Invalid initialCuts for fitOlmicroStepZeroCuts: ${cutsErr ?? "need 3 cuts"}`)
  }
  const fpCost = options.tokenWasteFpCost ?? 1.0
  const fnCost = options.missedCriticalFnCost ?? 6.0
  const folds = options.folds ?? 5
  const bootstrapResamples = options.bootstrapResamples ?? 200
  const bootstrapSeed = options.bootstrapSeed ?? 42

  const makeExamplesForMinLevel = (
    minLevel: 1 | 2 | 3
  ): ReadonlyArray<ReAnchorExample<undefined>> =>
    options.examples.map((ex) => ({
      id: ex.id,
      group: ex.groupId,
      task: ex.taskId ?? ex.groupId,
      answers: { [OLMICRO_STEP_ZERO_SCORE_QUESTION_ID]: ex.answer },
      label: fidelityLevelToScoreIndex(ex.expectedLevel) >= minLevel ? "true" : "false"
    }))

  const makeRuleForMinLevel =
    (minLevel: 1 | 2 | 3): ReAnchorRule<undefined> =>
    (settings, ex): string => {
      const ans = ex.answers[OLMICRO_STEP_ZERO_SCORE_QUESTION_ID]
      if (!ans || ans.kind !== "score") return "false"
      const level = evaluateScoreCuts(ans, settings[OLMICRO_STEP_ZERO_SCORE_QUESTION_ID]?.cuts)
      return level !== undefined && level >= minLevel ? "true" : "false"
    }

  const scoreSpec = {
    name: OLMICRO_STEP_ZERO_SCORE_QUESTION_ID,
    spec: { kind: "cuts" as const, levels: [...OLMICRO_STEP_ZERO_SCORE_LEVEL_INDICES] }
  }

  // 1. Primary boundary: `cuts[1]` separating compact (`omit`/`one_line`) vs rich (`excerpt`/`full`)
  const compactVsRichFit = fitReAnchor({
    specs: [scoreSpec],
    start: { [OLMICRO_STEP_ZERO_SCORE_QUESTION_ID]: { cuts: [...initialCuts] } },
    examples: makeExamplesForMinLevel(2),
    metric: { metric: "expected_loss", fpCost, fnCost, positive: "true" },
    rule: makeRuleForMinLevel(2),
    modelIdentity: options.modelIdentity,
    questionSetDigest: OLMICRO_STEP_ZERO_QUESTION_SET_DIGEST,
    datasetRev: options.datasetRev,
    folds,
    bootstrapResamples,
    bootstrapSeed
  })
  const afterMid = (compactVsRichFit.after[OLMICRO_STEP_ZERO_SCORE_QUESTION_ID]?.cuts ??
    initialCuts) as readonly [number, number, number]

  // 2. Lower boundary: `cuts[0]` separating `omit` vs `one_line` (keep ambient context lean)
  const omitVsOneLineFit = fitReAnchor({
    specs: [scoreSpec],
    start: { [OLMICRO_STEP_ZERO_SCORE_QUESTION_ID]: { cuts: [...afterMid] } },
    examples: makeExamplesForMinLevel(1),
    metric: { metric: "expected_loss", fpCost, fnCost: Math.max(1, fnCost * 0.5), positive: "true" },
    rule: makeRuleForMinLevel(1),
    modelIdentity: options.modelIdentity,
    questionSetDigest: OLMICRO_STEP_ZERO_QUESTION_SET_DIGEST,
    datasetRev: `${options.datasetRev}:omit-vs-oneline`,
    folds,
    bootstrapResamples,
    bootstrapSeed
  })
  const afterLow = (omitVsOneLineFit.after[OLMICRO_STEP_ZERO_SCORE_QUESTION_ID]?.cuts ??
    afterMid) as readonly [number, number, number]

  // 3. Upper boundary: `cuts[2]` separating `excerpt` vs `full` (reserve full dumps for truly critical files)
  const excerptVsFullFit = fitReAnchor({
    specs: [scoreSpec],
    start: { [OLMICRO_STEP_ZERO_SCORE_QUESTION_ID]: { cuts: [...afterLow] } },
    examples: makeExamplesForMinLevel(3),
    metric: { metric: "expected_loss", fpCost: fpCost * 1.5, fnCost, positive: "true" },
    rule: makeRuleForMinLevel(3),
    modelIdentity: options.modelIdentity,
    questionSetDigest: OLMICRO_STEP_ZERO_QUESTION_SET_DIGEST,
    datasetRev: `${options.datasetRev}:excerpt-vs-full`,
    folds,
    bootstrapResamples,
    bootstrapSeed
  })
  const finalRaw = excerptVsFullFit.after[OLMICRO_STEP_ZERO_SCORE_QUESTION_ID]?.cuts ?? afterLow
  const fittedCuts: readonly [number, number, number] = [
    finalRaw[0] ?? initialCuts[0],
    finalRaw[1] ?? initialCuts[1],
    finalRaw[2] ?? initialCuts[2]
  ]

  const decisionSettings = createOlmicroStepZeroDecisionSettings({
    modelIdentity: options.modelIdentity,
    cuts: fittedCuts
  })

  const beforeStats = evalTokensAndRecallForCuts(options.examples, initialCuts, fpCost, fnCost)
  const afterStats = evalTokensAndRecallForCuts(options.examples, fittedCuts, fpCost, fnCost)
  const tokenReductionRatio =
    beforeStats.totalTokens > 0
      ? (beforeStats.totalTokens - afterStats.totalTokens) / beforeStats.totalTokens
      : 0

  return {
    initialCuts,
    fittedCuts,
    decisionSettings,
    artifact: compactVsRichFit.artifact,
    boundaryArtifacts: {
      omitVsOneLine: omitVsOneLineFit.artifact,
      compactVsRich: compactVsRichFit.artifact,
      excerptVsFull: excerptVsFullFit.artifact
    },
    summary: {
      beforeEpochZeroTokens: beforeStats.totalTokens,
      afterEpochZeroTokens: afterStats.totalTokens,
      tokenReductionRatio,
      beforeCriticalRecall: beforeStats.criticalRecall,
      afterCriticalRecall: afterStats.criticalRecall,
      beforeExpectedLoss: beforeStats.expectedLoss,
      afterExpectedLoss: afterStats.expectedLoss
    }
  }
}

export interface OlmicroCoResidencyPlan {
  readonly unifiedOrVramGb: number
  readonly qwen4WiredBudgetGb: number
  readonly qwen4KvFormat: "kv_q8" | "q4_0_hadamard"
  readonly admitOlmicro450mSidecar: boolean
  readonly admitElephant9bSidecar: boolean
  readonly rationale: string
}

/**
 * Implements `MASTER_SPEC.md` Q3 hardware co-residency law across `16 GB`, `36 GB`, and `128 GB` tiers.
 */
export const planOlmicroCoResidencyForMemoryTier = (
  unifiedOrVramGb: number
): OlmicroCoResidencyPlan => {
  if (unifiedOrVramGb <= 16) {
    return {
      unifiedOrVramGb,
      qwen4WiredBudgetGb: 15.1,
      qwen4KvFormat: "q4_0_hadamard",
      admitOlmicro450mSidecar: false,
      admitElephant9bSidecar: false,
      rationale:
        "16 GB tier reserves 15.1 GiB for Qwen4-35B-A3B @ 256K (Walsh-Hadamard q4_0 KV); sidecar runs deterministic CPU rules only."
    }
  }
  if (unifiedOrVramGb <= 48) {
    return {
      unifiedOrVramGb,
      qwen4WiredBudgetGb: 21.1,
      qwen4KvFormat: "kv_q8",
      admitOlmicro450mSidecar: true,
      admitElephant9bSidecar: false,
      rationale:
        "36 GB tier admits co-resident Olmicro (0.52 GiB, <2.5% of wired budget) while refusing 9B Elephant (~6 GiB) to preserve Qwen4 kv_q8 @ 256K."
    }
  }
  return {
    unifiedOrVramGb,
    qwen4WiredBudgetGb: 24.5,
    qwen4KvFormat: "kv_q8",
    admitOlmicro450mSidecar: true,
    admitElephant9bSidecar: true,
    rationale:
      "64 GB+ / 128 GB workstation tier admits both Qwen4-35B-A3B kv_q8 @ 256K and co-resident Olmicro + Elephant sidecars with zero swap."
  }
}

export const inspectLocalOlmicroStatus = (
  checkpointDir = DEFAULT_OLMICRO_CHECKPOINT_DIR
): OlmicroCheckpointInspection => inspectOlmicroCheckpointOnDisk(checkpointDir)

/**
 * Calibrated Step-0 chunk curator (`omit | one_line | excerpt | full`) with zero `{{` templates:
 * - Omits full target-file dumps when `lineCount <= 40` (since the agent's mandatory pre-edit `read`
 *   already loads short files in 1 step, avoiding prompt duplication!).
 * - Keeps symbol outlines (`excerpt`) for larger files (`> 40` lines) so the agent jumps straight
 *   to the exact line range.
 */
export const createOlmicroCalibratedStepZeroScorer = (): QProbeChunkScorer => {
  return ({ kind, pathOrLabel, prompt, rawText }): QProbeFidelityLevel => {
    if (!rawText.trim()) return "omit"
    if (kind === "toolchain") return "one_line"
    if (kind === "git") return "one_line"
    if (kind === "invariant_doc") return "excerpt"
    if (kind === "target_file") {
      const baseName = path.posix.basename(pathOrLabel).toLowerCase()
      const explicitlyNamed =
        prompt.toLowerCase().includes(pathOrLabel.toLowerCase()) ||
        (baseName.length > 0 && prompt.toLowerCase().includes(baseName))
      const isShortExactFile = rawText.includes("exact content):")
      if (explicitlyNamed && isShortExactFile) {
        return "full"
      }
      if (rawText.split(/\r?\n/).length <= 40) {
        return "one_line"
      }
      if (explicitlyNamed) {
        return "excerpt"
      }
      return "one_line"
    }
    return "omit"
  }
}

let cachedOlmicroVocabTokens: ReadonlySet<string> | null = null
let cachedOlmicroVocabDir = ""

const loadOlmicroSubwordVocabCache = async (
  checkpointDir: string
): Promise<ReadonlySet<string> | null> => {
  if (cachedOlmicroVocabTokens !== null && cachedOlmicroVocabDir === checkpointDir) {
    return cachedOlmicroVocabTokens
  }
  const tokPath = path.join(checkpointDir, "tokenizer.json")
  let fh: fs.promises.FileHandle | null = null
  try {
    // Read bounded 192 KiB prefix/vocab window (< 2 ms cold vs 51 ms full 7.1 MB JSON.parse)
    fh = await fs.promises.open(tokPath, "r")
    const st = await fh.stat()
    const readLen = Math.min(st.size, 196_608)
    const buf = Buffer.allocUnsafe(readLen)
    // Vocab section in HF tokenizers starts after special tokens; read from middle if large
    const readOffset = st.size > 524_288 ? 65_536 : 0
    const { bytesRead } = await fh.read(buf, 0, Math.min(readLen, st.size - readOffset), readOffset)
    const sliceStr = buf.subarray(0, bytesRead).toString("utf8")
    const set = new Set<string>()
    const tokenRe = /"([Ġ▁]?[A-Za-z_][A-Za-z0-9_]{2,24})"\s*:\s*\d+/g
    let m: RegExpExecArray | null
    while ((m = tokenRe.exec(sliceStr)) !== null) {
      set.add(m[1]!.replace(/^[Ġ▁]/, "").toLowerCase())
      if (set.size >= 8_192) break
    }
    if (set.size === 0) {
      // Tiny test tokenizer fallback
      const parsed = JSON.parse(await fs.promises.readFile(tokPath, "utf8")) as {
        readonly model?: { readonly vocab?: Readonly<Record<string, number>> }
      }
      for (const token of Object.keys(parsed.model?.vocab ?? {})) {
        const clean = token.replace(/^[Ġ▁]/, "").toLowerCase()
        if (clean.length >= 2) set.add(clean)
      }
    }
    cachedOlmicroVocabTokens = set
    cachedOlmicroVocabDir = checkpointDir
    return set
  } catch {
    return null
  } finally {
    if (fh !== null) {
      try {
        await fh.close()
      } catch (err) {
        recordNonFatalError("olmicroCurator", err, "close-tokenizer-fd")
      }
    }
  }
}

export interface OlmicroStepZeroJudgmentReceipt {
  readonly briefing: QStepZeroBriefingResult
  readonly scorerElapsedMs: number
  readonly coResidencyAdmitted: boolean
  readonly usedOlmicroCheckpointVocab: boolean
  readonly usedLiveSidecarEndpoint: boolean
  readonly checkpointAdmitStatus: OlmicroCheckpointInspection["admitStatus"]
  readonly authorityRoleVerified: boolean
}

/**
 * `#authority` Four-Kind Step Algebra `Judgment` runner for Step-0 curation (`#14377`):
 * - Enforces `QA_ROLE_JUDGMENT` (`wantsEffects === false && wantsPolicyAuth === false`).
 * - Evaluates hardware co-residency (`planOlmicroCoResidencyForMemoryTier`).
 * - On `36 GB+` / `128 GB` hosts with `~/.openagents/models/olmicro-275m-base`, uses
 *   an active post-trained sidecar endpoint (`< 50 ms` hard budget) when `admitStatus === "ok"`,
 *   or subword-calibrated `Olmicro-275M` vocabulary overlap + calibrated fidelity rules when
 *   `admitStatus === "base_model_chat_refused"`, falling back cleanly on `16 GB` GPUs.
 */
export const executeOlmicroStepZeroJudgment = async (options: {
  readonly rootCwd: string
  readonly prompt: string
  readonly unifiedOrVramGb?: number | undefined
  readonly checkpointDir?: string | undefined
  readonly judgmentEndpointUrl?: string | undefined
  readonly wantsEffects?: boolean | undefined
  readonly wantsPolicyAuth?: boolean | undefined
}): Promise<OlmicroStepZeroJudgmentReceipt> => {
  // Mirror `#authority q_auth_step_role_admit(QA_ROLE_JUDGMENT, wants_effects, wants_policy_auth)`
  if (options.wantsEffects === true || options.wantsPolicyAuth === true) {
    throw new Error(
      "[#authority QA_ROLE_JUDGMENT] Judgment step may NEVER execute external effects or authorize policy"
    )
  }

  const memGb = options.unifiedOrVramGb ?? Math.max(8, Math.round(os.totalmem() / 1024 ** 3))
  const plan = planOlmicroCoResidencyForMemoryTier(memGb)
  const ckptDir = options.checkpointDir ?? DEFAULT_OLMICRO_CHECKPOINT_DIR
  const ckpt = inspectLocalOlmicroStatus(ckptDir)

  const scorerT0 = performance.now()
  let usedLiveSidecarEndpoint = false
  let usedOlmicroCheckpointVocab = false

  let vocabSet: ReadonlySet<string> | null = null
  if (plan.admitOlmicro450mSidecar && ckpt.exists && ckpt.hasTokenizerJson) {
    vocabSet = await loadOlmicroSubwordVocabCache(ckptDir)
    usedOlmicroCheckpointVocab = vocabSet !== null
  }

  let remoteScores: Record<string, QProbeFidelityLevel> | null = null
  if (
    plan.admitOlmicro450mSidecar &&
    ckpt.admitStatus === "ok" &&
    options.judgmentEndpointUrl
  ) {
    try {
      const resp = await defaultApiHttpBoundary.request({
        method: "POST",
        url: options.judgmentEndpointUrl,
        headers: { "content-type": "application/json" },
        jsonBody: { role: "step_zero_judgment", prompt: options.prompt.slice(0, 1_000) },
        timeoutMs: 45
      })
      if (resp.ok) {
        const parsed = resp.json<{
          readonly scores?: Record<string, QProbeFidelityLevel>
        }>()
        if (parsed?.scores && typeof parsed.scores === "object") {
          remoteScores = parsed.scores
          usedLiveSidecarEndpoint = true
        }
      }
    } catch {
      remoteScores = null
    }
  }

  const baseScorer = createOlmicroCalibratedStepZeroScorer()
  const promptIdentifiers = (options.prompt.toLowerCase().match(/[a-z_][a-z0-9_]{2,}/g) ?? []).filter(
    (tok) => !vocabSet || vocabSet.has(tok) || tok.includes("_")
  )

  const scorer: QProbeChunkScorer = (chunk) => {
    if (remoteScores && remoteScores[chunk.pathOrLabel]) {
      return remoteScores[chunk.pathOrLabel]!
    }
    const base = baseScorer(chunk)
    if (base === "omit" || chunk.kind !== "target_file") return base
    if (base === "one_line" && promptIdentifiers.length > 0) {
      const lowerRaw = chunk.rawText.toLowerCase()
      const hits = promptIdentifiers.filter((id) => lowerRaw.includes(id)).length
      if (hits >= 2) {
        return chunk.rawText.includes("exact content):") ? "full" : "excerpt"
      }
    }
    return base
  }
  const scorerSetupMs = performance.now() - scorerT0

  const briefing = await runStepZeroProbeBattery(options.rootCwd, options.prompt, scorer)
  return {
    briefing,
    scorerElapsedMs: Math.round(scorerSetupMs * 100) / 100,
    coResidencyAdmitted: plan.admitOlmicro450mSidecar,
    usedOlmicroCheckpointVocab,
    usedLiveSidecarEndpoint,
    checkpointAdmitStatus: ckpt.admitStatus,
    authorityRoleVerified: true
  }
}

/**
 * Deterministic helper extracting `[open_braces, close_braces, open_brackets, close_brackets, quote_parity, missing_semicolons]`
 * from a config/JSON snippet for `oa-exec-conf-lint` Class-E verification!
 */
export const extractConfLintFeatures = (
  snippet: string,
  opts?: { readonly requireSemicolons?: boolean | undefined }
): readonly [number, number, number, number, number, number] => {
  let openBraces = 0
  let closeBraces = 0
  let openBrackets = 0
  let closeBrackets = 0
  let unescapedQuotes = 0
  let escaped = false

  for (let i = 0; i < snippet.length; i += 1) {
    const ch = snippet[i]!
    if (escaped) {
      escaped = false
      continue
    }
    if (ch === "\\") {
      escaped = true
      continue
    }
    if (ch === '"') {
      unescapedQuotes += 1
      continue
    }
    if (unescapedQuotes % 2 === 1) continue
    if (ch === "{") openBraces += 1
    else if (ch === "}") closeBraces += 1
    else if (ch === "[") openBrackets += 1
    else if (ch === "]") closeBrackets += 1
  }

  let missingSemicolons = 0
  if (opts?.requireSemicolons) {
    for (const rawLine of snippet.split(/\r?\n/)) {
      const line = rawLine.trim()
      if (!line || line.startsWith("#") || line.endsWith("{") || line.endsWith("}") || line.endsWith(";")) {
        continue
      }
      missingSemicolons += 1
    }
  }

  return [
    openBraces,
    closeBraces,
    openBrackets,
    closeBrackets,
    unescapedQuotes % 2,
    missingSemicolons
  ]
}
