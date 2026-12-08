// Firm reason: 6 (Effect v4.2.0 Sovereign Company-Alignment LoRA control-plane service for Operators Phase O5 #14567).
import { createHmac, randomBytes } from "node:crypto"
import {
  Clock,
  ConfigProvider,
  Context,
  Duration,
  Effect,
  FiberMap,
  FileSystem,
  Layer,
  Option,
  Path,
  Redacted,
  Ref,
  Schema,
  Semaphore,
  Stream,
  SubscriptionRef
} from "effect"
import {
  SURGERY_COLLEAGUE_MIN_BLIND_VOTES,
  SURGERY_COLLEAGUE_MIN_TEST_SNAPSHOTS,
  SURGERY_COLLEAGUE_MIN_TRAIN_SNAPSHOTS,
  SURGERY_COLLEAGUE_MIN_VAL_SNAPSHOTS,
  SURGERY_COLLEAGUE_OBJECTIVE_PROFILE,
  SURGERY_GATE7_MIN_JUDGE_HUMAN_AGREEMENT_RATE,
  admitColleagueAlignmentAdapter,
  isValidNonZeroSha256Hex
} from "@openagentsinc/shared/behavioral-surgery.ts"
import {
  type BlindVotingBallot,
  type BlindVotingProgress,
  type CompanyAlignmentRunStatus,
  type CompanyAlignmentRunSummary,
  type JudgeCalibrationReport,
  type OperatorLoraPin,
  type PsionicColleagueGrpoJobManifest,
  computeBidirectionalJudgeProbability
} from "@openagentsinc/shared/company-alignment.ts"
import {
  ApiHttpClient,
  ApiHttpClientFetchLayer
} from "@openagentsinc/shared/effect-http-client.ts"
import { NodePersistenceLayer } from "@openagentsinc/shared/node/effect-filesystem.ts"
import { EncryptionKeyService } from "./crypto/EncryptionKeyService.ts"
import {
  acquireScopedAdapterDek,
  buildManifestFromRun,
  CompanyAlignmentConfig,
  CompanyAlignmentError,
  CompanyAlignmentErrorCode,
  computeProgressForVoter,
  defaultCoinFlip,
  opaqueSlotToken,
  operatorPinKey,
  projectRunSummary,
  toBlindBallot,
  toProgressSnapshot,
  type ActivateAdapterInput,
  type AlignmentSnapshotCandidateInput,
  type AlignmentSnapshotInput,
  type CalibrateJudgeInput,
  type CompanyAlignmentLoraServiceOptions,
  type CompanyAlignmentProgressSnapshot,
  type CompanyAlignmentServiceState,
  type CreateAlignmentRunInput,
  type EvaluateAdapterInput,
  type InternalAlignmentRun,
  type InternalBallotPair,
  type RollbackAdapterInput,
  type ScopedAdapterDekHandle,
  type StartTrainingInput,
  type SubmitBlindVoteInput
} from "./companyAlignmentLoraHelpers.ts"

export {
  acquireScopedAdapterDek,
  CompanyAlignmentConfig,
  CompanyAlignmentError,
  CompanyAlignmentErrorCode,
  type ActivateAdapterInput,
  type AlignmentSnapshotCandidateInput,
  type AlignmentSnapshotInput,
  type CalibrateJudgeInput,
  type CompanyAlignmentLoraServiceOptions,
  type CompanyAlignmentProgressSnapshot,
  type CreateAlignmentRunInput,
  type EvaluateAdapterInput,
  type RollbackAdapterInput,
  type ScopedAdapterDekHandle,
  type StartTrainingInput,
  type SubmitBlindVoteInput
}

const PsionicDispatchAckSchema = Schema.Struct({
  jobId: Schema.String,
  status: Schema.String
})

export interface CompanyAlignmentLoraServiceApi {
  readonly createRun: (
    input: CreateAlignmentRunInput
  ) => Effect.Effect<CompanyAlignmentRunSummary, CompanyAlignmentError>
  readonly getRun: (
    teamId: string,
    runId: string
  ) => Effect.Effect<CompanyAlignmentRunSummary, CompanyAlignmentError>
  readonly listRuns: (
    teamId: string,
    operatorId?: string | undefined
  ) => Effect.Effect<{
    readonly runs: ReadonlyArray<CompanyAlignmentRunSummary>
    readonly activePins: ReadonlyArray<OperatorLoraPin>
  }>
  readonly getBlindBallots: (
    teamId: string,
    runId: string,
    voterAccountId: string
  ) => Effect.Effect<
    {
      readonly ballots: ReadonlyArray<BlindVotingBallot>
      readonly progress: BlindVotingProgress
    },
    CompanyAlignmentError
  >
  readonly submitVote: (
    input: SubmitBlindVoteInput
  ) => Effect.Effect<
    {
      readonly progress: BlindVotingProgress
      readonly run: CompanyAlignmentRunSummary
    },
    CompanyAlignmentError
  >
  readonly calibrateJudge: (
    input: CalibrateJudgeInput
  ) => Effect.Effect<
    {
      readonly report: JudgeCalibrationReport
      readonly run: CompanyAlignmentRunSummary
    },
    CompanyAlignmentError
  >
  readonly buildPsionicJobManifest: (
    teamId: string,
    runId: string,
    overrides?: {
      readonly rank?: number | undefined
      readonly varKeep?: number | undefined
      readonly maxKlNats?: number | undefined
    }
  ) => Effect.Effect<PsionicColleagueGrpoJobManifest, CompanyAlignmentError>
  readonly startTraining: (
    input: StartTrainingInput
  ) => Effect.Effect<
    {
      readonly manifest: PsionicColleagueGrpoJobManifest
      readonly manifestPath: string
      readonly run: CompanyAlignmentRunSummary
    },
    CompanyAlignmentError
  >
  readonly evaluateAndStageAdapter: (
    input: EvaluateAdapterInput
  ) => Effect.Effect<CompanyAlignmentRunSummary, CompanyAlignmentError>
  readonly activateAdapter: (
    input: ActivateAdapterInput
  ) => Effect.Effect<
    {
      readonly pin: OperatorLoraPin
      readonly run: CompanyAlignmentRunSummary
    },
    CompanyAlignmentError
  >
  readonly rollbackAdapter: (
    input: RollbackAdapterInput
  ) => Effect.Effect<
    {
      readonly operatorId: string
      readonly restoredPin: OperatorLoraPin | null
    },
    CompanyAlignmentError
  >
  readonly getOperatorPin: (
    teamId: string,
    operatorId: string
  ) => Effect.Effect<OperatorLoraPin | null>
  readonly progressChanges: Stream.Stream<CompanyAlignmentProgressSnapshot | null>
}

export class CompanyAlignmentLoraService extends Context.Service<
  CompanyAlignmentLoraService,
  CompanyAlignmentLoraServiceApi
>()("openagents/CompanyAlignmentLoraService") {
  static readonly layer = (
    options: CompanyAlignmentLoraServiceOptions = {}
  ): Layer.Layer<
    CompanyAlignmentLoraService,
    never,
    EncryptionKeyService | ApiHttpClient | FileSystem.FileSystem | Path.Path
  > =>
    Layer.effect(
      CompanyAlignmentLoraService,
      Effect.gen(function*() {
        const encryption = yield* EncryptionKeyService
        const http = yield* ApiHttpClient
        const fs = yield* FileSystem.FileSystem
        const pathSvc = yield* Path.Path

        const stagingDir = options.stagingDir ?? "/tmp/openagents-company-alignment"
        const defaultJudgeModel = options.defaultJudgeModel ?? "gemini-4-neon"
        const minTrainSnapshots = options.minTrainSnapshots ?? SURGERY_COLLEAGUE_MIN_TRAIN_SNAPSHOTS
        const minValSnapshots = options.minValSnapshots ?? SURGERY_COLLEAGUE_MIN_VAL_SNAPSHOTS
        const minTestSnapshots = options.minTestSnapshots ?? SURGERY_COLLEAGUE_MIN_TEST_SNAPSHOTS
        const defaultTeamTargetVotes = options.teamTargetVotes ?? SURGERY_COLLEAGUE_MIN_BLIND_VOTES
        const defaultVoterTargetVotes = options.voterTargetVotes ?? 40
        const coinFlip = options.coinFlip ?? defaultCoinFlip

        const stateRef = yield* Ref.make<CompanyAlignmentServiceState>({
          runs: new Map(),
          activePins: new Map(),
          pinHistory: new Map()
        })
        const writeLock = yield* Semaphore.make(1)
        const trainingFibers = yield* FiberMap.make<string>()
        const progressRef = yield* SubscriptionRef.make<CompanyAlignmentProgressSnapshot | null>(
          null
        )

        const requireRun = (
          state: CompanyAlignmentServiceState,
          teamId: string,
          runId: string
        ): Effect.Effect<InternalAlignmentRun, CompanyAlignmentError> => {
          const found = state.runs.get(runId)
          if (!found || found.teamId !== teamId) {
            return Effect.fail(
              new CompanyAlignmentError({
                code: "not_found",
                status: 404,
                message: `Company alignment run "${runId}" not found for team "${teamId}".`
              })
            )
          }
          return Effect.succeed(found)
        }

        const createRun = Effect.fn("CompanyAlignmentLoraService.createRun")(function*(
          input: CreateAlignmentRunInput
        ) {
          if (input.teamId.trim().length === 0 || input.operatorId.trim().length === 0) {
            return yield* Effect.fail(
              new CompanyAlignmentError({
                code: "invalid_payload",
                status: 400,
                message: "teamId and operatorId must be non-empty."
              })
            )
          }
          if (!isValidNonZeroSha256Hex(input.baseModelSha256)) {
            return yield* Effect.fail(
              new CompanyAlignmentError({
                code: "invalid_payload",
                status: 400,
                message: "baseModelSha256 must be a valid non-zero 64-hex SHA-256 digest."
              })
            )
          }

          const nowMs = yield* Clock.currentTimeMillis
          const runId = `alr_${randomBytes(8).toString("hex")}`
          const pairs: InternalBallotPair[] = []
          let trainCount = 0
          let valCount = 0
          let testCount = 0

          for (const snap of input.snapshots) {
            if (snap.split === "train") trainCount += 1
            else if (snap.split === "val") valCount += 1
            else testCount += 1

            for (let i = 0; i < snap.candidates.length; i += 1) {
              for (let j = i + 1; j < snap.candidates.length; j += 1) {
                const c1 = snap.candidates[i]!
                const c2 = snap.candidates[j]!
                const flipped = coinFlip()
                const left = flipped ? c2 : c1
                const right = flipped ? c1 : c2
                const pairId = `pair_${pairs.length + 1}_${randomBytes(4).toString("hex")}`
                pairs.push({
                  pairId,
                  snapshotId: snap.snapshotId,
                  channelLabel: snap.channelLabel,
                  threadSummary: snap.threadSummary,
                  threadMessages: snap.threadMessages,
                  optionAToken: opaqueSlotToken(runId, pairId, "a"),
                  optionBToken: opaqueSlotToken(runId, pairId, "b"),
                  optionAText: left.text,
                  optionBText: right.text,
                  optionAModelTag: left.isHumanReal ? "human_real" : left.modelTag,
                  optionBModelTag: right.isHumanReal ? "human_real" : right.modelTag,
                  orderFlipped: flipped
                })
              }
            }
          }

          const newRun: InternalAlignmentRun = {
            runId,
            teamId: input.teamId.trim(),
            operatorId: input.operatorId.trim(),
            operatorName: input.operatorName.trim() || input.operatorId.trim(),
            baseModel: input.baseModel.trim(),
            baseModelSha256: input.baseModelSha256.toLowerCase(),
            status: pairs.length > 0 ? "voting" : "collecting",
            trainSnapshotCount: input.snapshotCountOverrides?.train ?? trainCount,
            valSnapshotCount: input.snapshotCountOverrides?.val ?? valCount,
            testSnapshotCount: input.snapshotCountOverrides?.test ?? testCount,
            targetTrainSnapshots: minTrainSnapshots,
            targetValSnapshots: minValSnapshots,
            targetTestSnapshots: minTestSnapshots,
            teamTargetVotes: Math.max(1, input.teamTargetVotes ?? defaultTeamTargetVotes),
            voterTargetVotes: Math.max(1, input.voterTargetVotes ?? defaultVoterTargetVotes),
            pairs,
            votes: [],
            judgeCalibration: null,
            psionicManifest: null,
            psionicManifestPath: null,
            trainingNote: null,
            admittedAdapterId: null,
            admittedAdapterSha256: null,
            scorecardSummary: null,
            gateFailureReasons: [],
            cmekWrapped: false,
            cmekKeyId: null,
            cmekKeyEpoch: null,
            cmekEnvelopePath: null,
            createdAtMs: nowMs,
            updatedAtMs: nowMs
          }

          const summary = yield* writeLock.withPermits(1)(
            Effect.gen(function*() {
              const cur = yield* Ref.get(stateRef)
              const nextRuns = new Map(cur.runs)
              nextRuns.set(runId, newRun)
              const nextState: CompanyAlignmentServiceState = { ...cur, runs: nextRuns }
              yield* Ref.set(stateRef, nextState)
              yield* SubscriptionRef.set(progressRef, toProgressSnapshot(newRun))
              return projectRunSummary(newRun, nextState)
            })
          )

          yield* Effect.logInfo(
            `Created company alignment run with ${pairs.length} randomized double-blind ballot pair(s)`
          ).pipe(
            Effect.annotateLogs({
              teamId: newRun.teamId,
              operatorId: newRun.operatorId,
              runId: newRun.runId
            })
          )
          return summary
        })

        const getRun = Effect.fn("CompanyAlignmentLoraService.getRun")(function*(
          teamId: string,
          runId: string
        ) {
          const state = yield* Ref.get(stateRef)
          const run = yield* requireRun(state, teamId, runId)
          return projectRunSummary(run, state)
        })

        const listRuns = Effect.fn("CompanyAlignmentLoraService.listRuns")(function*(
          teamId: string,
          operatorId?: string | undefined
        ) {
          const state = yield* Ref.get(stateRef)
          const runs: CompanyAlignmentRunSummary[] = []
          for (const run of state.runs.values()) {
            if (run.teamId !== teamId) continue
            if (operatorId && run.operatorId !== operatorId) continue
            runs.push(projectRunSummary(run, state))
          }
          runs.sort((a, b) => b.updatedAtMs - a.updatedAtMs)
          const activePins: OperatorLoraPin[] = []
          for (const pin of state.activePins.values()) {
            if (pin.teamId !== teamId) continue
            if (operatorId && pin.operatorId !== operatorId) continue
            activePins.push(pin)
          }
          return { runs, activePins }
        })

        const getBlindBallots = Effect.fn("CompanyAlignmentLoraService.getBlindBallots")(function*(
          teamId: string,
          runId: string,
          voterAccountId: string
        ) {
          const state = yield* Ref.get(stateRef)
          const run = yield* requireRun(state, teamId, runId)
          const votedPairs = new Set(
            run.votes.filter((v) => v.voterAccountId === voterAccountId).map((v) => v.pairId)
          )
          return {
            ballots: run.pairs.filter((p) => !votedPairs.has(p.pairId)).map(toBlindBallot),
            progress: computeProgressForVoter(run, voterAccountId)
          }
        })

        const submitVote = Effect.fn("CompanyAlignmentLoraService.submitVote")(function*(
          input: SubmitBlindVoteInput
        ) {
          const nowMs = yield* Clock.currentTimeMillis
          return yield* writeLock.withPermits(1)(
            Effect.gen(function*() {
              const state = yield* Ref.get(stateRef)
              const run = yield* requireRun(state, input.teamId, input.runId)
              if (!run.pairs.some((p) => p.pairId === input.pairId)) {
                return yield* Effect.fail(
                  new CompanyAlignmentError({
                    code: "not_found",
                    status: 404,
                    message: `Ballot pair "${input.pairId}" not found in run "${input.runId}".`
                  })
                )
              }
              if (
                run.votes.some(
                  (v) => v.pairId === input.pairId && v.voterAccountId === input.voterAccountId
                )
              ) {
                return yield* Effect.fail(
                  new CompanyAlignmentError({
                    code: "duplicate_vote",
                    status: 409,
                    message: `Voter "${input.voterAccountId}" already voted on pair "${input.pairId}".`
                  })
                )
              }
              const updatedRun: InternalAlignmentRun = {
                ...run,
                status: run.status === "collecting" ? "voting" : run.status,
                votes: [
                  ...run.votes,
                  {
                    pairId: input.pairId,
                    voterAccountId: input.voterAccountId,
                    choice: input.choice,
                    votedAtMs: nowMs
                  }
                ],
                updatedAtMs: nowMs
              }
              const nextRuns = new Map(state.runs)
              nextRuns.set(updatedRun.runId, updatedRun)
              const nextState: CompanyAlignmentServiceState = { ...state, runs: nextRuns }
              yield* Ref.set(stateRef, nextState)
              yield* SubscriptionRef.set(progressRef, toProgressSnapshot(updatedRun))
              return {
                progress: computeProgressForVoter(updatedRun, input.voterAccountId),
                run: projectRunSummary(updatedRun, nextState)
              }
            })
          )
        })

        const calibrateJudge = Effect.fn("CompanyAlignmentLoraService.calibrateJudge")(function*(
          input: CalibrateJudgeInput
        ) {
          const nowMs = yield* Clock.currentTimeMillis
          return yield* writeLock.withPermits(1)(
            Effect.gen(function*() {
              const state = yield* Ref.get(stateRef)
              const run = yield* requireRun(state, input.teamId, input.runId)

              const humanVotesByPair = new Map<string, { a: number; b: number }>()
              for (const v of run.votes) {
                if (v.choice !== "prefer_a" && v.choice !== "prefer_b") continue
                const bucket = humanVotesByPair.get(v.pairId) ?? { a: 0, b: 0 }
                if (v.choice === "prefer_a") bucket.a += 1
                else bucket.b += 1
                humanVotesByPair.set(v.pairId, bucket)
              }

              let evaluatedPairs = 0
              let agreedPairs = 0
              for (const sample of input.samples) {
                const human = humanVotesByPair.get(sample.pairId)
                if (!human || human.a === human.b) continue
                const humanPrefersA = human.a > human.b
                const pJudgeA = computeBidirectionalJudgeProbability(sample.pRawAB, sample.pRawBA)
                evaluatedPairs += 1
                if ((humanPrefersA && pJudgeA > 0.5) || (!humanPrefersA && pJudgeA < 0.5)) {
                  agreedPairs += 1
                }
              }

              const agreementRate = evaluatedPairs > 0 ? agreedPairs / evaluatedPairs : 0
              const passed =
                evaluatedPairs > 0 && agreementRate >= SURGERY_GATE7_MIN_JUDGE_HUMAN_AGREEMENT_RATE

              const report: JudgeCalibrationReport = {
                judgeModel: (input.judgeModel ?? defaultJudgeModel).trim() || defaultJudgeModel,
                evaluatedPairs,
                agreedPairs,
                agreementRate,
                minRequiredAgreementRate: SURGERY_GATE7_MIN_JUDGE_HUMAN_AGREEMENT_RATE,
                passed,
                calibratedAtMs: nowMs
              }

              const hasEnoughSnapshots =
                run.trainSnapshotCount >= run.targetTrainSnapshots &&
                run.valSnapshotCount >= run.targetValSnapshots &&
                run.testSnapshotCount >= run.targetTestSnapshots

              const updatedRun: InternalAlignmentRun = {
                ...run,
                status: passed && hasEnoughSnapshots ? "ready_to_train" : "calibrating_judge",
                judgeCalibration: report,
                updatedAtMs: nowMs
              }
              const nextRuns = new Map(state.runs)
              nextRuns.set(updatedRun.runId, updatedRun)
              const nextState: CompanyAlignmentServiceState = { ...state, runs: nextRuns }
              yield* Ref.set(stateRef, nextState)
              yield* SubscriptionRef.set(progressRef, toProgressSnapshot(updatedRun))

              yield* (passed
                ? Effect.logInfo(
                    `ColleagueJudge calibrated at ${(agreementRate * 100).toFixed(1)}% agreement (${agreedPairs}/${evaluatedPairs})`
                  )
                : Effect.logWarning(
                    `ColleagueJudge calibration below 70% threshold: ${(agreementRate * 100).toFixed(1)}% (${agreedPairs}/${evaluatedPairs})`
                  )
              ).pipe(
                Effect.annotateLogs({
                  teamId: updatedRun.teamId,
                  operatorId: updatedRun.operatorId,
                  runId: updatedRun.runId
                })
              )
              return { report, run: projectRunSummary(updatedRun, nextState) }
            })
          )
        })

        const buildPsionicJobManifest = Effect.fn(
          "CompanyAlignmentLoraService.buildPsionicJobManifest"
        )(function*(
          teamId: string,
          runId: string,
          overrides?: {
            readonly rank?: number | undefined
            readonly varKeep?: number | undefined
            readonly maxKlNats?: number | undefined
          }
        ) {
          const nowMs = yield* Clock.currentTimeMillis
          const state = yield* Ref.get(stateRef)
          const run = yield* requireRun(state, teamId, runId)
          return yield* buildManifestFromRun(run, nowMs, overrides)
        })

        const startTraining = Effect.fn("CompanyAlignmentLoraService.startTraining")(function*(
          input: StartTrainingInput
        ) {
          const nowMs = yield* Clock.currentTimeMillis
          const state = yield* Ref.get(stateRef)
          const run = yield* requireRun(state, input.teamId, input.runId)
          const manifest = yield* buildManifestFromRun(run, nowMs, {
            rank: input.rank,
            varKeep: input.varKeep,
            maxKlNats: input.maxKlNats
          })

          const runDir = pathSvc.join(stagingDir, run.teamId, run.runId)
          const manifestPath = pathSvc.join(runDir, "psionic-colleague-grpo-manifest.json")

          yield* fs.makeDirectory(runDir, { recursive: true }).pipe(
            Effect.mapError(
              (err) =>
                new CompanyAlignmentError({
                  code: "psionic_train_failed",
                  status: 500,
                  message: `Failed to create alignment staging directory: ${String(err)}`
                })
            )
          )
          yield* fs.writeFileString(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`).pipe(
            Effect.mapError(
              (err) =>
                new CompanyAlignmentError({
                  code: "psionic_train_failed",
                  status: 500,
                  message: `Failed to write Psionic job manifest: ${String(err)}`
                })
            )
          )

          const trainerUrl = options.psionicTrainerUrl?.trim() ?? ""
          const initialStatus: CompanyAlignmentRunStatus =
            trainerUrl.length > 0 ? "training" : "awaiting_psionic_trainer"
          const initialNote =
            trainerUrl.length > 0
              ? `Dispatched ${SURGERY_COLLEAGUE_OBJECTIVE_PROFILE} job to Psionic trainer.`
              : "Manifest staged cleanly; configure OA_PSIONIC_TRAINER_URL on a Cloud TPU / GPU Psionic trainer host to execute live GRPO steps."

          const summary = yield* writeLock.withPermits(1)(
            Effect.gen(function*() {
              const latest = yield* Ref.get(stateRef)
              const latestRun = yield* requireRun(latest, input.teamId, input.runId)
              const updatedRun: InternalAlignmentRun = {
                ...latestRun,
                status: initialStatus,
                psionicManifest: manifest,
                psionicManifestPath: manifestPath,
                trainingNote: initialNote,
                updatedAtMs: nowMs
              }
              const nextRuns = new Map(latest.runs)
              nextRuns.set(updatedRun.runId, updatedRun)
              const nextState: CompanyAlignmentServiceState = { ...latest, runs: nextRuns }
              yield* Ref.set(stateRef, nextState)
              yield* SubscriptionRef.set(progressRef, toProgressSnapshot(updatedRun))
              return projectRunSummary(updatedRun, nextState)
            })
          )

          if (trainerUrl.length > 0) {
            const authHeaders: Record<string, string> = {}
            if (options.psionicTrainerToken) {
              authHeaders["authorization"] = `Bearer ${Redacted.value(options.psionicTrainerToken)}`
            }
            yield* FiberMap.run(
              trainingFibers,
              run.runId,
              http
                .requestJson(
                  {
                    method: "POST",
                    url: `${trainerUrl.replace(/\/+$/, "")}/v1/post-train/colleague-grpo`,
                    headers: authHeaders,
                    jsonBody: manifest,
                    timeoutMs: Duration.toMillis(Duration.seconds(15)),
                    retries: 2
                  },
                  PsionicDispatchAckSchema
                )
                .pipe(
                  Effect.flatMap((ack) =>
                    writeLock.withPermits(1)(
                      Effect.gen(function*() {
                        const tMs = yield* Clock.currentTimeMillis
                        const cur = yield* Ref.get(stateRef)
                        const curRun = cur.runs.get(run.runId)
                        if (!curRun) return
                        const updated: InternalAlignmentRun = {
                          ...curRun,
                          trainingNote: `Psionic trainer accepted job ${ack.jobId} (${ack.status}).`,
                          updatedAtMs: tMs
                        }
                        const nextRuns = new Map(cur.runs)
                        nextRuns.set(run.runId, updated)
                        yield* Ref.set(stateRef, { ...cur, runs: nextRuns })
                        yield* SubscriptionRef.set(progressRef, toProgressSnapshot(updated))
                      })
                    )
                  ),
                  Effect.catchTag("HttpApiError", (err) =>
                    writeLock.withPermits(1)(
                      Effect.gen(function*() {
                        const tMs = yield* Clock.currentTimeMillis
                        const cur = yield* Ref.get(stateRef)
                        const curRun = cur.runs.get(run.runId)
                        if (!curRun) return
                        const updated: InternalAlignmentRun = {
                          ...curRun,
                          status: "failed",
                          trainingNote: `Psionic trainer dispatch failed: ${err.message}`,
                          updatedAtMs: tMs
                        }
                        const nextRuns = new Map(cur.runs)
                        nextRuns.set(run.runId, updated)
                        yield* Ref.set(stateRef, { ...cur, runs: nextRuns })
                        yield* SubscriptionRef.set(progressRef, toProgressSnapshot(updated))
                        yield* Effect.logWarning(
                          `Psionic trainer dispatch failed for run ${run.runId}: ${err.message}`
                        )
                      })
                    )
                  )
                )
            )
          }

          return { manifest, manifestPath, run: summary }
        })

        const evaluateAndStageAdapter = Effect.fn(
          "CompanyAlignmentLoraService.evaluateAndStageAdapter"
        )(function*(input: EvaluateAdapterInput) {
          const nowMs = yield* Clock.currentTimeMillis
          const state = yield* Ref.get(stateRef)
          const run = yield* requireRun(state, input.teamId, input.runId)

          const admission = admitColleagueAlignmentAdapter({
            manifest: input.manifest,
            expectedBaseModelSha256: run.baseModelSha256,
            observedAdapterSha256: input.observedAdapterSha256,
            policy: input.policy
          })

          if (!admission.admitted) {
            yield* writeLock.withPermits(1)(
              Effect.gen(function*() {
                const cur = yield* Ref.get(stateRef)
                const curRun = yield* requireRun(cur, input.teamId, input.runId)
                const updated: InternalAlignmentRun = {
                  ...curRun,
                  status: "gate_failed",
                  gateFailureReasons: [...admission.reasons],
                  updatedAtMs: nowMs
                }
                const nextRuns = new Map(cur.runs)
                nextRuns.set(updated.runId, updated)
                yield* Ref.set(stateRef, { ...cur, runs: nextRuns })
                yield* SubscriptionRef.set(progressRef, toProgressSnapshot(updated))
              })
            )
            return yield* Effect.fail(
              new CompanyAlignmentError({
                code: "gate_1_to_7_failed",
                status: 422,
                message: `Candidate adapter failed Gate 1–7 quarantine admission: ${admission.details.join("; ")}`,
                reasons: [...admission.reasons]
              })
            )
          }

          const adapterId =
            input.manifest.adapter_id?.trim() || `lora_${run.operatorId}_${run.runId}`
          const runDir = pathSvc.join(stagingDir, run.teamId, run.runId)
          const cmekEnvelopePath = pathSvc.join(runDir, `${adapterId}.cmek.json`)

          const wrapped = yield* Effect.scoped(
            Effect.gen(function*() {
              const dekHandle = yield* acquireScopedAdapterDek(
                `company-lora:${run.teamId}:${adapterId}`,
                options.onScopedDekAllocated
              )
              yield* Effect.addFinalizer(() =>
                encryption.evictTeamDeks(run.teamId).pipe(Effect.asVoid)
              )

              const metadataPayload = JSON.stringify({
                runId: run.runId,
                teamId: run.teamId,
                operatorId: run.operatorId,
                adapterId,
                objectiveProfile: SURGERY_COLLEAGUE_OBJECTIVE_PROFILE,
                baseModel: run.baseModel,
                baseModelSha256: admission.baseModelSha256,
                adapterSha256: admission.adapterSha256,
                format: admission.format,
                evaluatedAtMs: nowMs
              })

              const metadataMacHex = createHmac("sha256", dekHandle.dek)
                .update(metadataPayload)
                .digest("hex")

              const encResult = yield* encryption
                .encryptRecordString({
                  tableName: "companyAlignmentAdapters",
                  tenantScope: "team",
                  tenantId: run.teamId,
                  recordId: adapterId,
                  subPurpose: "lora_metadata",
                  plaintext: JSON.stringify({
                    payload: metadataPayload,
                    macSha256: metadataMacHex
                  }),
                  teamId: run.teamId,
                  forceEncrypt: true
                })
                .pipe(
                  Effect.mapError(
                    (err) =>
                      new CompanyAlignmentError({
                        code: "cmek_unavailable",
                        status: err.status,
                        message: `Failed to CMEK-wrap adapter metadata: ${err.message}`
                      })
                  )
                )

              yield* fs.makeDirectory(runDir, { recursive: true }).pipe(
                Effect.mapError(
                  (err) =>
                    new CompanyAlignmentError({
                      code: "cmek_unavailable",
                      status: 500,
                      message: `Failed to prepare CMEK staging directory: ${String(err)}`
                    })
                )
              )
              yield* fs
                .writeFileString(
                  cmekEnvelopePath,
                  `${JSON.stringify(
                    {
                      version: 1,
                      teamId: run.teamId,
                      operatorId: run.operatorId,
                      adapterId,
                      encrypted: encResult.encrypted,
                      cmkKeyId: encResult.cmkKeyId ?? null,
                      keyEpoch: encResult.keyEpoch ?? null,
                      envelope: encResult.value,
                      stagedAtMs: nowMs
                    },
                    null,
                    2
                  )}\n`
                )
                .pipe(
                  Effect.mapError(
                    (err) =>
                      new CompanyAlignmentError({
                        code: "cmek_unavailable",
                        status: 500,
                        message: `Failed to persist CMEK adapter metadata envelope: ${String(err)}`
                      })
                  )
                )
              return encResult
            })
          )

          return yield* writeLock.withPermits(1)(
            Effect.gen(function*() {
              const cur = yield* Ref.get(stateRef)
              const curRun = yield* requireRun(cur, input.teamId, input.runId)
              const updated: InternalAlignmentRun = {
                ...curRun,
                status: "admitted",
                admittedAdapterId: adapterId,
                admittedAdapterSha256: admission.adapterSha256,
                scorecardSummary: admission.scorecardSummary,
                gateFailureReasons: [],
                cmekWrapped: wrapped.encrypted,
                cmekKeyId: wrapped.cmkKeyId ?? null,
                cmekKeyEpoch: wrapped.keyEpoch ?? null,
                cmekEnvelopePath,
                updatedAtMs: nowMs
              }
              const nextRuns = new Map(cur.runs)
              nextRuns.set(updated.runId, updated)
              const nextState: CompanyAlignmentServiceState = { ...cur, runs: nextRuns }
              yield* Ref.set(stateRef, nextState)
              yield* SubscriptionRef.set(progressRef, toProgressSnapshot(updated))
              return projectRunSummary(updated, nextState)
            })
          )
        })

        const activateAdapter = Effect.fn("CompanyAlignmentLoraService.activateAdapter")(function*(
          input: ActivateAdapterInput
        ) {
          const nowMs = yield* Clock.currentTimeMillis
          return yield* writeLock.withPermits(1)(
            Effect.gen(function*() {
              const state = yield* Ref.get(stateRef)
              const run = yield* requireRun(state, input.teamId, input.runId)
              if (
                (run.status !== "admitted" &&
                  run.status !== "active" &&
                  run.status !== "rolled_back") ||
                !run.admittedAdapterId ||
                !run.admittedAdapterSha256 ||
                !run.cmekWrapped ||
                !run.cmekEnvelopePath ||
                !run.scorecardSummary?.gate7?.passed
              ) {
                return yield* Effect.fail(
                  new CompanyAlignmentError({
                    code: "adapter_not_admitted",
                    status: 409,
                    message: `Run "${run.runId}" cannot be activated until Gate 1–7 admission and CMEK wrapping succeed.`
                  })
                )
              }

              const targetOperatorId = input.operatorId?.trim() || run.operatorId
              const pinKey = operatorPinKey(run.teamId, targetOperatorId)
              const previousPin = state.activePins.get(pinKey) ?? null
              const existingHistory = state.pinHistory.get(pinKey) ?? []

              const pin: OperatorLoraPin = {
                operatorId: targetOperatorId,
                teamId: run.teamId,
                runId: run.runId,
                adapterId: run.admittedAdapterId,
                objectiveProfile: SURGERY_COLLEAGUE_OBJECTIVE_PROFILE,
                baseModel: run.baseModel,
                baseModelSha256: run.baseModelSha256,
                adapterSha256: run.admittedAdapterSha256,
                ...(run.cmekKeyId ? { cmekKeyId: run.cmekKeyId } : {}),
                ...(run.cmekKeyEpoch !== null ? { cmekKeyEpoch: run.cmekKeyEpoch } : {}),
                cmekEnvelopePath: run.cmekEnvelopePath,
                activatedAtMs: nowMs
              }

              const updatedRun: InternalAlignmentRun = { ...run, status: "active", updatedAtMs: nowMs }
              const nextRuns = new Map(state.runs)
              nextRuns.set(updatedRun.runId, updatedRun)
              const nextPins = new Map(state.activePins)
              nextPins.set(pinKey, pin)
              const nextHistory = new Map(state.pinHistory)
              nextHistory.set(pinKey, [...existingHistory, previousPin])

              const nextState: CompanyAlignmentServiceState = {
                runs: nextRuns,
                activePins: nextPins,
                pinHistory: nextHistory
              }
              yield* Ref.set(stateRef, nextState)
              yield* SubscriptionRef.set(progressRef, toProgressSnapshot(updatedRun))

              yield* Effect.logInfo(
                `Activated sovereign LoRA adapter ${pin.adapterId} (sha256=${pin.adapterSha256.slice(0, 12)}...)`
              ).pipe(
                Effect.annotateLogs({
                  teamId: run.teamId,
                  operatorId: targetOperatorId,
                  runId: run.runId
                })
              )
              return { pin, run: projectRunSummary(updatedRun, nextState) }
            })
          )
        })

        const rollbackAdapter = Effect.fn("CompanyAlignmentLoraService.rollbackAdapter")(function*(
          input: RollbackAdapterInput
        ) {
          const nowMs = yield* Clock.currentTimeMillis
          return yield* writeLock.withPermits(1)(
            Effect.gen(function*() {
              const state = yield* Ref.get(stateRef)
              const pinKey = operatorPinKey(input.teamId, input.operatorId)
              const currentPin = state.activePins.get(pinKey) ?? null
              const history = state.pinHistory.get(pinKey) ?? []

              if (currentPin === null && history.length === 0) {
                return yield* Effect.fail(
                  new CompanyAlignmentError({
                    code: "no_rollback_target",
                    status: 409,
                    message: `Operator "${input.operatorId}" has no active LoRA pin or rollback history.`
                  })
                )
              }

              const nextHistoryList = history.slice(0, -1)
              const restoredPin = history.length > 0 ? (history[history.length - 1] ?? null) : null
              const nextPins = new Map(state.activePins)
              if (restoredPin !== null) nextPins.set(pinKey, restoredPin)
              else nextPins.delete(pinKey)

              const nextHistory = new Map(state.pinHistory)
              nextHistory.set(pinKey, nextHistoryList)
              const nextRuns = new Map(state.runs)
              if (currentPin) {
                const prevRun = nextRuns.get(currentPin.runId)
                if (prevRun) {
                  const rolledRun: InternalAlignmentRun = {
                    ...prevRun,
                    status: "rolled_back",
                    updatedAtMs: nowMs
                  }
                  nextRuns.set(rolledRun.runId, rolledRun)
                  yield* SubscriptionRef.set(progressRef, toProgressSnapshot(rolledRun))
                }
              }
              if (restoredPin) {
                const restoredRun = nextRuns.get(restoredPin.runId)
                if (restoredRun) {
                  nextRuns.set(restoredRun.runId, {
                    ...restoredRun,
                    status: "active",
                    updatedAtMs: nowMs
                  })
                }
              }

              yield* Ref.set(stateRef, {
                runs: nextRuns,
                activePins: nextPins,
                pinHistory: nextHistory
              })

              yield* Effect.logInfo(
                restoredPin
                  ? `Rolled back operator LoRA to ${restoredPin.adapterId}`
                  : "Rolled back operator LoRA to untouched base model"
              ).pipe(Effect.annotateLogs({ teamId: input.teamId, operatorId: input.operatorId }))

              return { operatorId: input.operatorId, restoredPin }
            })
          )
        })

        const getOperatorPin = Effect.fn("CompanyAlignmentLoraService.getOperatorPin")(function*(
          teamId: string,
          operatorId: string
        ) {
          const state = yield* Ref.get(stateRef)
          return state.activePins.get(operatorPinKey(teamId, operatorId)) ?? null
        })

        return CompanyAlignmentLoraService.of({
          createRun,
          getRun,
          listRuns,
          getBlindBallots,
          submitVote,
          calibrateJudge,
          buildPsionicJobManifest,
          startTraining,
          evaluateAndStageAdapter,
          activateAdapter,
          rollbackAdapter,
          getOperatorPin,
          progressChanges: SubscriptionRef.changes(progressRef)
        })
      })
    )

  static readonly layerFromEnv: Layer.Layer<
    CompanyAlignmentLoraService,
    never,
    EncryptionKeyService
  > = Layer.unwrap(
    Effect.gen(function*() {
      const cfg = yield* CompanyAlignmentConfig.parse(ConfigProvider.fromEnv()).pipe(
        Effect.orElseSucceed(() => ({
          psionicTrainerUrl: Option.none<string>(),
          psionicTrainerToken: Option.none<Redacted.Redacted<string>>(),
          stagingDir: "/tmp/openagents-company-alignment",
          defaultJudgeModel: "gemini-4-neon",
          minTrainSnapshots: SURGERY_COLLEAGUE_MIN_TRAIN_SNAPSHOTS,
          minValSnapshots: SURGERY_COLLEAGUE_MIN_VAL_SNAPSHOTS,
          minTestSnapshots: SURGERY_COLLEAGUE_MIN_TEST_SNAPSHOTS,
          teamTargetVotes: SURGERY_COLLEAGUE_MIN_BLIND_VOTES,
          voterTargetVotes: 40
        }))
      )
      return CompanyAlignmentLoraService.layer({
        psionicTrainerUrl: Option.getOrUndefined(cfg.psionicTrainerUrl),
        psionicTrainerToken: Option.getOrUndefined(cfg.psionicTrainerToken),
        stagingDir: cfg.stagingDir,
        defaultJudgeModel: cfg.defaultJudgeModel,
        minTrainSnapshots: cfg.minTrainSnapshots,
        minValSnapshots: cfg.minValSnapshots,
        minTestSnapshots: cfg.minTestSnapshots,
        teamTargetVotes: cfg.teamTargetVotes,
        voterTargetVotes: cfg.voterTargetVotes
      }).pipe(Layer.provide(Layer.mergeAll(ApiHttpClientFetchLayer, NodePersistenceLayer)))
    })
  )
}
