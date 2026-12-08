/**
 * Sovereign Company-Alignment LoRA (`zerosft-colleague-grpo-nullspace-v1`, Operators Phase O5 #14567)
 * Shared Effect v4 Schemas, Bradley-Terry Elo Solver, and Bidirectional Judge Debiasing Helpers.
 *
 * UI Boundary (`AGENTS.md`):
 * - Strictly technical metrics and USD estimates only (zero sats, Bitcoin, Lightning, or wallet fields).
 */
import { Schema } from "effect"
import {
  SURGERY_COLLEAGUE_OBJECTIVE_PROFILE,
  SURGERY_DEFAULT_TARGET_ALLOWLIST,
  SurgeryScorecardDisplaySummary
} from "./behavioral-surgery.ts"

export const CompanyAlignmentRunStatus = Schema.Literals([
  "collecting",
  "voting",
  "calibrating_judge",
  "ready_to_train",
  "training",
  "awaiting_psionic_trainer",
  "evaluating",
  "admitted",
  "gate_failed",
  "active",
  "rolled_back",
  "failed"
])
export type CompanyAlignmentRunStatus = typeof CompanyAlignmentRunStatus.Type

export const BlindVoteChoice = Schema.Literals(["prefer_a", "prefer_b", "tie", "skip"])
export type BlindVoteChoice = typeof BlindVoteChoice.Type

export const AlignmentSnapshotSplit = Schema.Literals(["train", "val", "test"])
export type AlignmentSnapshotSplit = typeof AlignmentSnapshotSplit.Type

export const BlindBallotThreadMessage = Schema.Struct({
  authorLabel: Schema.String,
  timestampLabel: Schema.String,
  text: Schema.String
})
export type BlindBallotThreadMessage = typeof BlindBallotThreadMessage.Type

export const BlindBallotOption = Schema.Struct({
  slotToken: Schema.String,
  text: Schema.String
})
export type BlindBallotOption = typeof BlindBallotOption.Type

/**
 * Anonymized double-blind pairwise comparison card shown to team voters.
 * Intentionally omits candidate model names and `isHumanReal` markers.
 */
export const BlindVotingBallot = Schema.Struct({
  pairId: Schema.String,
  snapshotId: Schema.String,
  channelLabel: Schema.String,
  threadSummary: Schema.String,
  threadMessages: Schema.Array(BlindBallotThreadMessage),
  optionA: BlindBallotOption,
  optionB: BlindBallotOption
})
export type BlindVotingBallot = typeof BlindVotingBallot.Type

export const BlindVotingProgress = Schema.Struct({
  runId: Schema.String,
  voterVotesCast: Schema.Number,
  voterTargetVotes: Schema.Number,
  teamVotesCollected: Schema.Number,
  teamTargetVotes: Schema.Number,
  estimatedMinutesRemaining: Schema.Number
})
export type BlindVotingProgress = typeof BlindVotingProgress.Type

export const BradleyTerryRating = Schema.Struct({
  modelTag: Schema.String,
  elo: Schema.Number,
  wins: Schema.Number,
  losses: Schema.Number,
  ties: Schema.Number,
  comparisons: Schema.Number
})
export type BradleyTerryRating = typeof BradleyTerryRating.Type

export const BidirectionalJudgePairSample = Schema.Struct({
  pairId: Schema.String,
  pRawAB: Schema.Number,
  pRawBA: Schema.Number
})
export type BidirectionalJudgePairSample = typeof BidirectionalJudgePairSample.Type

export const JudgeCalibrationReport = Schema.Struct({
  judgeModel: Schema.String,
  evaluatedPairs: Schema.Number,
  agreedPairs: Schema.Number,
  agreementRate: Schema.Number,
  minRequiredAgreementRate: Schema.Number,
  passed: Schema.Boolean,
  calibratedAtMs: Schema.Number
})
export type JudgeCalibrationReport = typeof JudgeCalibrationReport.Type

export const PsionicColleagueGrpoJobManifest = Schema.Struct({
  schemaVersion: Schema.Literal("psionic-colleague-grpo-v1"),
  runId: Schema.String,
  teamId: Schema.String,
  operatorId: Schema.String,
  objectiveProfile: Schema.Literal(SURGERY_COLLEAGUE_OBJECTIVE_PROFILE),
  baseModel: Schema.String,
  baseModelSha256: Schema.String,
  targetAllowlist: Schema.Literal(SURGERY_DEFAULT_TARGET_ALLOWLIST),
  rank: Schema.Number,
  alpha: Schema.Number,
  hasMoeLora: Schema.Literal(false),
  fastMoeOkRequired: Schema.Literal(true),
  sftSteps: Schema.Literal(0),
  varKeep: Schema.Number,
  topKKl: Schema.Number,
  maxKlNats: Schema.Number,
  grpoBatchQuestions: Schema.Number,
  grpoRolloutsPerQuestion: Schema.Number,
  grpoReferenceDraftsPerQuestion: Schema.Number,
  minSteps: Schema.Number,
  maxSteps: Schema.Number,
  valEvalEverySteps: Schema.Number,
  trainSnapshotCount: Schema.Number,
  valSnapshotCount: Schema.Number,
  testSnapshotCount: Schema.Number,
  blindVoteCount: Schema.Number,
  judgeModel: Schema.String,
  judgeHumanAgreementRate: Schema.Number,
  createdAtMs: Schema.Number
})
export type PsionicColleagueGrpoJobManifest = typeof PsionicColleagueGrpoJobManifest.Type

export const OperatorLoraPin = Schema.Struct({
  operatorId: Schema.String,
  teamId: Schema.String,
  runId: Schema.String,
  adapterId: Schema.String,
  objectiveProfile: Schema.String,
  baseModel: Schema.String,
  baseModelSha256: Schema.String,
  adapterSha256: Schema.String,
  cmekKeyId: Schema.optional(Schema.String),
  cmekKeyEpoch: Schema.optional(Schema.Number),
  cmekEnvelopePath: Schema.String,
  activatedAtMs: Schema.Number
})
export type OperatorLoraPin = typeof OperatorLoraPin.Type

export const AlignmentSnapshotCounts = Schema.Struct({
  train: Schema.Number,
  val: Schema.Number,
  test: Schema.Number,
  targetTrain: Schema.Number,
  targetVal: Schema.Number,
  targetTest: Schema.Number
})
export type AlignmentSnapshotCounts = typeof AlignmentSnapshotCounts.Type

export const CompanyAlignmentRunSummary = Schema.Struct({
  runId: Schema.String,
  teamId: Schema.String,
  operatorId: Schema.String,
  operatorName: Schema.String,
  baseModel: Schema.String,
  baseModelSha256: Schema.String,
  objectiveProfile: Schema.String,
  status: CompanyAlignmentRunStatus,
  snapshotCounts: AlignmentSnapshotCounts,
  votingProgress: Schema.Struct({
    teamVotesCollected: Schema.Number,
    teamTargetVotes: Schema.Number,
    uniqueVoters: Schema.Number
  }),
  baselineRatings: Schema.Array(BradleyTerryRating),
  judgeCalibration: Schema.NullOr(JudgeCalibrationReport),
  psionicManifestPath: Schema.NullOr(Schema.String),
  trainingNote: Schema.NullOr(Schema.String),
  scorecardSummary: Schema.NullOr(SurgeryScorecardDisplaySummary),
  gateFailureReasons: Schema.Array(Schema.String),
  cmekWrapped: Schema.Boolean,
  cmekKeyId: Schema.NullOr(Schema.String),
  cmekKeyEpoch: Schema.NullOr(Schema.Number),
  activePin: Schema.NullOr(OperatorLoraPin),
  rollbackAvailable: Schema.Boolean,
  createdAtMs: Schema.Number,
  updatedAtMs: Schema.Number
})
export type CompanyAlignmentRunSummary = typeof CompanyAlignmentRunSummary.Type

export interface PairwiseComparisonOutcome {
  readonly leftModelTag: string
  readonly rightModelTag: string
  /** `"left"` if left won, `"right"` if right won, `"tie"` for draw. */
  readonly winner: "left" | "right" | "tie"
}

const clamp01 = (x: number): number => {
  if (!Number.isFinite(x)) return 0.5
  if (x <= 0) return 0
  if (x >= 1) return 1
  return x
}

/**
 * Bidirectional position-debiased judge win probability (§8.3):
 *   P_judge(A > B) = 0.5 * (p_raw(A, B) + (1 - p_raw(B, A)))
 */
export const computeBidirectionalJudgeProbability = (
  pRawAB: number,
  pRawBA: number
): number => 0.5 * (clamp01(pRawAB) + (1 - clamp01(pRawBA)))

/**
 * Pure deterministic Bradley-Terry Elo solver anchored at `Real = 1000` (or mean 1000).
 * Uses smoothed Minorization-Maximization (MM) updates with symmetric Laplace prior `0.5`
 * so undefeated/winless models remain finite and well-conditioned.
 */
export const computeBradleyTerryElo = (
  comparisons: ReadonlyArray<PairwiseComparisonOutcome>,
  options?: {
    readonly anchorModelTag?: string | undefined
    readonly anchorElo?: number | undefined
    readonly iterations?: number | undefined
  }
): ReadonlyArray<BradleyTerryRating> => {
  const anchorModelTag = options?.anchorModelTag ?? "human_real"
  const anchorElo = options?.anchorElo ?? 1000
  const iterations = Math.max(10, Math.min(200, options?.iterations ?? 50))

  const modelSet = new Set<string>()
  const stats = new Map<
    string,
    { wins: number; losses: number; ties: number; comparisons: number }
  >()
  const ensure = (tag: string) => {
    modelSet.add(tag)
    let cur = stats.get(tag)
    if (!cur) {
      cur = { wins: 0, losses: 0, ties: 0, comparisons: 0 }
      stats.set(tag, cur)
    }
    return cur
  }

  for (const c of comparisons) {
    if (c.leftModelTag === c.rightModelTag) continue
    const left = ensure(c.leftModelTag)
    const right = ensure(c.rightModelTag)
    left.comparisons += 1
    right.comparisons += 1
    if (c.winner === "left") {
      left.wins += 1
      right.losses += 1
    } else if (c.winner === "right") {
      right.wins += 1
      left.losses += 1
    } else {
      left.ties += 1
      right.ties += 1
    }
  }

  const models = [...modelSet].sort()
  if (models.length === 0) return []

  const indexOf = new Map<string, number>()
  models.forEach((m, i) => indexOf.set(m, i))
  const n = models.length

  // Pairwise win matrix W[i][j] and total games N[i][j]
  const winTotals = new Float64Array(n)
  const pairGames = new Float64Array(n * n)
  const PRIOR = 0.25

  for (let i = 0; i < n; i += 1) {
    for (let j = 0; j < n; j += 1) {
      if (i !== j) {
        pairGames[i * n + j] = PRIOR * 2
        winTotals[i] = (winTotals[i] ?? 0) + PRIOR
      }
    }
  }

  for (const c of comparisons) {
    const i = indexOf.get(c.leftModelTag)
    const j = indexOf.get(c.rightModelTag)
    if (i === undefined || j === undefined || i === j) continue
    pairGames[i * n + j] = (pairGames[i * n + j] ?? 0) + 1
    pairGames[j * n + i] = (pairGames[j * n + i] ?? 0) + 1
    if (c.winner === "left") {
      winTotals[i] = (winTotals[i] ?? 0) + 1
    } else if (c.winner === "right") {
      winTotals[j] = (winTotals[j] ?? 0) + 1
    } else {
      winTotals[i] = (winTotals[i] ?? 0) + 0.5
      winTotals[j] = (winTotals[j] ?? 0) + 0.5
    }
  }

  const strength = new Float64Array(n).fill(1.0)
  for (let iter = 0; iter < iterations; iter += 1) {
    const next = new Float64Array(n)
    let logSum = 0
    for (let i = 0; i < n; i += 1) {
      let denom = 0
      const si = strength[i] ?? 1.0
      for (let j = 0; j < n; j += 1) {
        if (i === j) continue
        const nij = pairGames[i * n + j] ?? 0
        if (nij > 0) {
          denom += nij / (si + (strength[j] ?? 1.0))
        }
      }
      const val = denom > 0 ? (winTotals[i] ?? 0) / denom : 1.0
      next[i] = Math.max(1e-6, val)
      logSum += Math.log(next[i]!)
    }
    // Normalize geometric mean to 1 for numerical stability
    const geoMean = Math.exp(logSum / n)
    for (let i = 0; i < n; i += 1) {
      strength[i] = (next[i] ?? 1.0) / geoMean
    }
  }

  const anchorIdx = indexOf.get(anchorModelTag)
  const anchorStrength = anchorIdx !== undefined ? (strength[anchorIdx] ?? 1.0) : 1.0

  return models
    .map((modelTag, idx) => {
      const s = stats.get(modelTag)!
      const rawElo = anchorElo + 400 * Math.log10((strength[idx] ?? 1.0) / anchorStrength)
      return {
        modelTag,
        elo: Math.round(rawElo * 10) / 10,
        wins: s.wins,
        losses: s.losses,
        ties: s.ties,
        comparisons: s.comparisons
      }
    })
    .sort((a, b) => b.elo - a.elo || a.modelTag.localeCompare(b.modelTag))
}
