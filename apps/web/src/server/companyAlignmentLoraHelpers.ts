// Firm reason: 6 (Types, Config, Error, Scoped DEK zeroizer, and pure projections for CompanyAlignmentLoraService #14567).
import { createHash, randomBytes } from "node:crypto"
import { Config, Effect, Redacted, Schema, Scope } from "effect"
import {
  SURGERY_COLLEAGUE_DEFAULT_RANK,
  SURGERY_COLLEAGUE_DEFAULT_TOP_K_KL,
  SURGERY_COLLEAGUE_DEFAULT_VAR_KEEP,
  SURGERY_COLLEAGUE_MIN_BLIND_VOTES,
  SURGERY_COLLEAGUE_MIN_TEST_SNAPSHOTS,
  SURGERY_COLLEAGUE_MIN_TRAIN_SNAPSHOTS,
  SURGERY_COLLEAGUE_MIN_VAL_SNAPSHOTS,
  SURGERY_COLLEAGUE_OBJECTIVE_PROFILE,
  SURGERY_DEFAULT_TARGET_ALLOWLIST,
  SURGERY_GATE3_DEFAULT_MAX_KL_NATS,
  SURGERY_GATE7_MIN_JUDGE_HUMAN_AGREEMENT_RATE,
  type SurgeryAdapterManifest,
  type SurgeryAdmissionPolicy
} from "@openagentsinc/shared/behavioral-surgery.ts"
import {
  type AlignmentSnapshotSplit,
  type BidirectionalJudgePairSample,
  type BlindBallotThreadMessage,
  type BlindVoteChoice,
  type BlindVotingBallot,
  type BlindVotingProgress,
  type CompanyAlignmentRunStatus,
  type CompanyAlignmentRunSummary,
  type JudgeCalibrationReport,
  type OperatorLoraPin,
  type PairwiseComparisonOutcome,
  type PsionicColleagueGrpoJobManifest,
  computeBradleyTerryElo
} from "@openagentsinc/shared/company-alignment.ts"

export const CompanyAlignmentErrorCode = Schema.Literals([
  "not_found",
  "invalid_payload",
  "insufficient_snapshots",
  "duplicate_vote",
  "judge_agreement_below_threshold",
  "gate_1_to_7_failed",
  "cmek_unavailable",
  "psionic_train_failed",
  "adapter_not_admitted",
  "no_rollback_target"
])
export type CompanyAlignmentErrorCode = typeof CompanyAlignmentErrorCode.Type

export class CompanyAlignmentError extends Schema.TaggedError<CompanyAlignmentError>()(
  "CompanyAlignmentError",
  {
    code: CompanyAlignmentErrorCode,
    status: Schema.Number,
    message: Schema.String,
    reasons: Schema.optional(Schema.Array(Schema.String))
  }
) {}

export const CompanyAlignmentConfig = Config.all({
  psionicTrainerUrl: Config.option(Config.String("OA_PSIONIC_TRAINER_URL")),
  psionicTrainerToken: Config.option(Config.Redacted("OA_PSIONIC_TRAINER_TOKEN")),
  stagingDir: Config.String("OA_ALIGNMENT_STAGING_DIR").pipe(
    Config.withDefault("/tmp/openagents-company-alignment")
  ),
  defaultJudgeModel: Config.String("OA_COLLEAGUE_JUDGE_MODEL").pipe(
    Config.withDefault("gemini-4-neon")
  ),
  minTrainSnapshots: Config.Int("OA_ALIGNMENT_MIN_TRAIN_SNAPSHOTS").pipe(
    Config.withDefault(SURGERY_COLLEAGUE_MIN_TRAIN_SNAPSHOTS)
  ),
  minValSnapshots: Config.Int("OA_ALIGNMENT_MIN_VAL_SNAPSHOTS").pipe(
    Config.withDefault(SURGERY_COLLEAGUE_MIN_VAL_SNAPSHOTS)
  ),
  minTestSnapshots: Config.Int("OA_ALIGNMENT_MIN_TEST_SNAPSHOTS").pipe(
    Config.withDefault(SURGERY_COLLEAGUE_MIN_TEST_SNAPSHOTS)
  ),
  teamTargetVotes: Config.Int("OA_ALIGNMENT_TEAM_TARGET_VOTES").pipe(
    Config.withDefault(SURGERY_COLLEAGUE_MIN_BLIND_VOTES)
  ),
  voterTargetVotes: Config.Int("OA_ALIGNMENT_VOTER_TARGET_VOTES").pipe(
    Config.withDefault(40)
  )
})

export interface AlignmentSnapshotCandidateInput {
  readonly candidateId: string
  readonly modelTag: string
  readonly text: string
  readonly isHumanReal?: boolean | undefined
}

export interface AlignmentSnapshotInput {
  readonly snapshotId: string
  readonly split: AlignmentSnapshotSplit
  readonly channelLabel: string
  readonly threadSummary: string
  readonly threadMessages: ReadonlyArray<BlindBallotThreadMessage>
  readonly candidates: ReadonlyArray<AlignmentSnapshotCandidateInput>
}

export interface CreateAlignmentRunInput {
  readonly teamId: string
  readonly operatorId: string
  readonly operatorName: string
  readonly baseModel: string
  readonly baseModelSha256: string
  readonly snapshots: ReadonlyArray<AlignmentSnapshotInput>
  readonly snapshotCountOverrides?: {
    readonly train?: number | undefined
    readonly val?: number | undefined
    readonly test?: number | undefined
  } | undefined
  readonly teamTargetVotes?: number | undefined
  readonly voterTargetVotes?: number | undefined
}

export interface SubmitBlindVoteInput {
  readonly teamId: string
  readonly runId: string
  readonly pairId: string
  readonly voterAccountId: string
  readonly choice: BlindVoteChoice
}

export interface CalibrateJudgeInput {
  readonly teamId: string
  readonly runId: string
  readonly judgeModel?: string | undefined
  readonly samples: ReadonlyArray<BidirectionalJudgePairSample>
}

export interface StartTrainingInput {
  readonly teamId: string
  readonly runId: string
  readonly rank?: number | undefined
  readonly varKeep?: number | undefined
  readonly maxKlNats?: number | undefined
}

export interface EvaluateAdapterInput {
  readonly teamId: string
  readonly runId: string
  readonly manifest: SurgeryAdapterManifest
  readonly observedAdapterSha256: string
  readonly policy?: Partial<SurgeryAdmissionPolicy> | undefined
}

export interface ActivateAdapterInput {
  readonly teamId: string
  readonly runId: string
  readonly operatorId?: string | undefined
}

export interface RollbackAdapterInput {
  readonly teamId: string
  readonly operatorId: string
}

export interface ScopedAdapterDekHandle {
  readonly dek: Uint8Array
  readonly keyId: string
  readonly zeroizedRef: { zeroized: boolean }
}

export interface CompanyAlignmentProgressSnapshot {
  readonly runId: string
  readonly teamId: string
  readonly operatorId: string
  readonly status: CompanyAlignmentRunStatus
  readonly teamVotesCollected: number
  readonly teamTargetVotes: number
  readonly judgeAgreementRate: number | null
  readonly judgePassed: boolean
  readonly updatedAtMs: number
}

export interface CompanyAlignmentLoraServiceOptions {
  readonly psionicTrainerUrl?: string | undefined
  readonly psionicTrainerToken?: Redacted.Redacted<string> | undefined
  readonly stagingDir?: string | undefined
  readonly defaultJudgeModel?: string | undefined
  readonly minTrainSnapshots?: number | undefined
  readonly minValSnapshots?: number | undefined
  readonly minTestSnapshots?: number | undefined
  readonly teamTargetVotes?: number | undefined
  readonly voterTargetVotes?: number | undefined
  readonly coinFlip?: (() => boolean) | undefined
  readonly onScopedDekAllocated?: ((handle: ScopedAdapterDekHandle) => void) | undefined
}

export interface InternalBallotPair {
  readonly pairId: string
  readonly snapshotId: string
  readonly channelLabel: string
  readonly threadSummary: string
  readonly threadMessages: ReadonlyArray<BlindBallotThreadMessage>
  readonly optionAToken: string
  readonly optionBToken: string
  readonly optionAText: string
  readonly optionBText: string
  readonly optionAModelTag: string
  readonly optionBModelTag: string
  readonly orderFlipped: boolean
}

export interface InternalVoteRecord {
  readonly pairId: string
  readonly voterAccountId: string
  readonly choice: BlindVoteChoice
  readonly votedAtMs: number
}

export interface InternalAlignmentRun {
  readonly runId: string
  readonly teamId: string
  readonly operatorId: string
  readonly operatorName: string
  readonly baseModel: string
  readonly baseModelSha256: string
  readonly status: CompanyAlignmentRunStatus
  readonly trainSnapshotCount: number
  readonly valSnapshotCount: number
  readonly testSnapshotCount: number
  readonly targetTrainSnapshots: number
  readonly targetValSnapshots: number
  readonly targetTestSnapshots: number
  readonly teamTargetVotes: number
  readonly voterTargetVotes: number
  readonly pairs: ReadonlyArray<InternalBallotPair>
  readonly votes: ReadonlyArray<InternalVoteRecord>
  readonly judgeCalibration: JudgeCalibrationReport | null
  readonly psionicManifest: PsionicColleagueGrpoJobManifest | null
  readonly psionicManifestPath: string | null
  readonly trainingNote: string | null
  readonly admittedAdapterId: string | null
  readonly admittedAdapterSha256: string | null
  readonly scorecardSummary: CompanyAlignmentRunSummary["scorecardSummary"]
  readonly gateFailureReasons: ReadonlyArray<string>
  readonly cmekWrapped: boolean
  readonly cmekKeyId: string | null
  readonly cmekKeyEpoch: number | null
  readonly cmekEnvelopePath: string | null
  readonly createdAtMs: number
  readonly updatedAtMs: number
}

export interface CompanyAlignmentServiceState {
  readonly runs: ReadonlyMap<string, InternalAlignmentRun>
  readonly activePins: ReadonlyMap<string, OperatorLoraPin>
  readonly pinHistory: ReadonlyMap<string, ReadonlyArray<OperatorLoraPin | null>>
}

/**
 * Acquires a fresh 32-byte ephemeral adapter metadata DEK bound to an Effect `Scope`,
 * guaranteeing deterministic zeroization (`dek.fill(0)`) on normal exit, error, or interruption.
 */
export const acquireScopedAdapterDek = (
  keyId: string,
  onAllocated?: (handle: ScopedAdapterDekHandle) => void
): Effect.Effect<ScopedAdapterDekHandle, never, Scope.Scope> =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const handle: ScopedAdapterDekHandle = {
        dek: new Uint8Array(randomBytes(32)),
        keyId,
        zeroizedRef: { zeroized: false }
      }
      if (onAllocated) onAllocated(handle)
      return handle
    }),
    (handle) =>
      Effect.sync(() => {
        handle.dek.fill(0)
        handle.zeroizedRef.zeroized = true
      })
  )

export const operatorPinKey = (teamId: string, operatorId: string): string =>
  `${teamId}::${operatorId}`

export const defaultCoinFlip = (): boolean => (randomBytes(1)[0]! & 1) === 1

export const opaqueSlotToken = (runId: string, pairId: string, slot: "a" | "b"): string =>
  `slot_${slot}_${createHash("sha256").update(`${runId}:${pairId}:${slot}`).digest("hex").slice(0, 12)}`

export const toBlindBallot = (pair: InternalBallotPair): BlindVotingBallot => ({
  pairId: pair.pairId,
  snapshotId: pair.snapshotId,
  channelLabel: pair.channelLabel,
  threadSummary: pair.threadSummary,
  threadMessages: pair.threadMessages,
  optionA: {
    slotToken: pair.optionAToken,
    text: pair.optionAText
  },
  optionB: {
    slotToken: pair.optionBToken,
    text: pair.optionBText
  }
})

export const computeProgressForVoter = (
  run: InternalAlignmentRun,
  voterAccountId: string
): BlindVotingProgress => {
  const voterVotesCast = run.votes.filter(
    (v) => v.voterAccountId === voterAccountId && v.choice !== "skip"
  ).length
  const teamVotesCollected = run.votes.filter((v) => v.choice !== "skip").length
  const remainingForVoter = Math.max(0, run.voterTargetVotes - voterVotesCast)
  const estimatedMinutesRemaining = Math.ceil(remainingForVoter / 5)
  return {
    runId: run.runId,
    voterVotesCast,
    voterTargetVotes: run.voterTargetVotes,
    teamVotesCollected,
    teamTargetVotes: run.teamTargetVotes,
    estimatedMinutesRemaining
  }
}

export const toPairwiseOutcomes = (
  run: InternalAlignmentRun
): ReadonlyArray<PairwiseComparisonOutcome> => {
  const pairById = new Map<string, InternalBallotPair>()
  for (const p of run.pairs) pairById.set(p.pairId, p)
  const outcomes: PairwiseComparisonOutcome[] = []
  for (const vote of run.votes) {
    if (vote.choice === "skip") continue
    const pair = pairById.get(vote.pairId)
    if (!pair) continue
    outcomes.push({
      leftModelTag: pair.optionAModelTag,
      rightModelTag: pair.optionBModelTag,
      winner:
        vote.choice === "prefer_a"
          ? "left"
          : vote.choice === "prefer_b"
            ? "right"
            : "tie"
    })
  }
  return outcomes
}

export const projectRunSummary = (
  run: InternalAlignmentRun,
  state: CompanyAlignmentServiceState
): CompanyAlignmentRunSummary => {
  const pinKey = operatorPinKey(run.teamId, run.operatorId)
  const activePin = state.activePins.get(pinKey) ?? null
  const history = state.pinHistory.get(pinKey) ?? []
  const nonSkipVotes = run.votes.filter((v) => v.choice !== "skip")
  const uniqueVoters = new Set(nonSkipVotes.map((v) => v.voterAccountId)).size
  const baselineRatings = computeBradleyTerryElo(toPairwiseOutcomes(run))

  return {
    runId: run.runId,
    teamId: run.teamId,
    operatorId: run.operatorId,
    operatorName: run.operatorName,
    baseModel: run.baseModel,
    baseModelSha256: run.baseModelSha256,
    objectiveProfile: SURGERY_COLLEAGUE_OBJECTIVE_PROFILE,
    status: run.status,
    snapshotCounts: {
      train: run.trainSnapshotCount,
      val: run.valSnapshotCount,
      test: run.testSnapshotCount,
      targetTrain: run.targetTrainSnapshots,
      targetVal: run.targetValSnapshots,
      targetTest: run.targetTestSnapshots
    },
    votingProgress: {
      teamVotesCollected: nonSkipVotes.length,
      teamTargetVotes: run.teamTargetVotes,
      uniqueVoters
    },
    baselineRatings: [...baselineRatings],
    judgeCalibration: run.judgeCalibration,
    psionicManifestPath: run.psionicManifestPath,
    trainingNote: run.trainingNote,
    scorecardSummary: run.scorecardSummary,
    gateFailureReasons: [...run.gateFailureReasons],
    cmekWrapped: run.cmekWrapped,
    cmekKeyId: run.cmekKeyId,
    cmekKeyEpoch: run.cmekKeyEpoch,
    activePin,
    rollbackAvailable: history.length > 0 || activePin !== null,
    createdAtMs: run.createdAtMs,
    updatedAtMs: run.updatedAtMs
  }
}

export const toProgressSnapshot = (
  run: InternalAlignmentRun
): CompanyAlignmentProgressSnapshot => ({
  runId: run.runId,
  teamId: run.teamId,
  operatorId: run.operatorId,
  status: run.status,
  teamVotesCollected: run.votes.filter((v) => v.choice !== "skip").length,
  teamTargetVotes: run.teamTargetVotes,
  judgeAgreementRate: run.judgeCalibration?.agreementRate ?? null,
  judgePassed: run.judgeCalibration?.passed ?? false,
  updatedAtMs: run.updatedAtMs
})

export const buildManifestFromRun = (
  run: InternalAlignmentRun,
  nowMs: number,
  overrides?: {
    readonly rank?: number | undefined
    readonly varKeep?: number | undefined
    readonly maxKlNats?: number | undefined
  }
): Effect.Effect<PsionicColleagueGrpoJobManifest, CompanyAlignmentError> => {
  if (
    run.trainSnapshotCount < run.targetTrainSnapshots ||
    run.valSnapshotCount < run.targetValSnapshots ||
    run.testSnapshotCount < run.targetTestSnapshots
  ) {
    return Effect.fail(
      new CompanyAlignmentError({
        code: "insufficient_snapshots",
        status: 409,
        message: `Insufficient workspace snapshots for training (have train=${run.trainSnapshotCount}/${run.targetTrainSnapshots}, val=${run.valSnapshotCount}/${run.targetValSnapshots}, test=${run.testSnapshotCount}/${run.targetTestSnapshots}).`
      })
    )
  }

  const cal = run.judgeCalibration
  if (
    !cal ||
    !cal.passed ||
    cal.agreementRate < SURGERY_GATE7_MIN_JUDGE_HUMAN_AGREEMENT_RATE
  ) {
    const actualPct = cal ? `${(cal.agreementRate * 100).toFixed(1)}%` : "uncalibrated"
    return Effect.fail(
      new CompanyAlignmentError({
        code: "judge_agreement_below_threshold",
        status: 409,
        message: `ColleagueJudge calibration must reach >= 70.0% held-out human agreement before training can start (current: ${actualPct}).`
      })
    )
  }

  const rank = overrides?.rank ?? SURGERY_COLLEAGUE_DEFAULT_RANK
  if (!Number.isInteger(rank) || rank < 1 || rank > SURGERY_COLLEAGUE_DEFAULT_RANK) {
    return Effect.fail(
      new CompanyAlignmentError({
        code: "invalid_payload",
        status: 400,
        message: `LoRA rank must be an integer in [1, ${SURGERY_COLLEAGUE_DEFAULT_RANK}] (got ${rank}).`
      })
    )
  }

  const varKeep = overrides?.varKeep ?? SURGERY_COLLEAGUE_DEFAULT_VAR_KEEP
  if (!Number.isFinite(varKeep) || varKeep < 0.5 || varKeep > 1.0) {
    return Effect.fail(
      new CompanyAlignmentError({
        code: "invalid_payload",
        status: 400,
        message: `Benign null-space varKeep must be in [0.5, 1.0] (got ${varKeep}).`
      })
    )
  }

  const maxKlNats = overrides?.maxKlNats ?? SURGERY_GATE3_DEFAULT_MAX_KL_NATS
  if (
    !Number.isFinite(maxKlNats) ||
    maxKlNats <= 0 ||
    maxKlNats > SURGERY_GATE3_DEFAULT_MAX_KL_NATS
  ) {
    return Effect.fail(
      new CompanyAlignmentError({
        code: "invalid_payload",
        status: 400,
        message: `maxKlNats must be in (0, ${SURGERY_GATE3_DEFAULT_MAX_KL_NATS}] (got ${maxKlNats}).`
      })
    )
  }

  return Effect.succeed({
    schemaVersion: "psionic-colleague-grpo-v1" as const,
    runId: run.runId,
    teamId: run.teamId,
    operatorId: run.operatorId,
    objectiveProfile: SURGERY_COLLEAGUE_OBJECTIVE_PROFILE,
    baseModel: run.baseModel,
    baseModelSha256: run.baseModelSha256,
    targetAllowlist: SURGERY_DEFAULT_TARGET_ALLOWLIST,
    rank,
    alpha: rank,
    hasMoeLora: false as const,
    fastMoeOkRequired: true as const,
    sftSteps: 0 as const,
    varKeep,
    topKKl: SURGERY_COLLEAGUE_DEFAULT_TOP_K_KL,
    maxKlNats,
    grpoBatchQuestions: 16,
    grpoRolloutsPerQuestion: 8,
    grpoReferenceDraftsPerQuestion: 4,
    minSteps: 90,
    maxSteps: 110,
    valEvalEverySteps: 8,
    trainSnapshotCount: run.trainSnapshotCount,
    valSnapshotCount: run.valSnapshotCount,
    testSnapshotCount: run.testSnapshotCount,
    blindVoteCount: run.votes.filter((v) => v.choice !== "skip").length,
    judgeModel: cal.judgeModel,
    judgeHumanAgreementRate: cal.agreementRate,
    createdAtMs: nowMs
  })
}
