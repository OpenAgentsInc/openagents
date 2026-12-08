import { describe, expect, it } from "@effect/vitest"
import { Effect, Fiber, Layer, Stream } from "effect"
import { HttpRouter, HttpServer } from "effect/http"
import {
  SURGERY_COLLEAGUE_OBJECTIVE_PROFILE,
  SURGERY_DEFAULT_TARGET_ALLOWLIST,
  type Gate7ColleagueAlignmentMetrics,
  type SurgeryAdapterManifest,
  type SurgeryGateScorecard
} from "@openagentsinc/shared/behavioral-surgery.ts"
import {
  computeBidirectionalJudgeProbability,
  computeBradleyTerryElo,
  type CompanyAlignmentRunSummary
} from "@openagentsinc/shared/company-alignment.ts"
import { makeTestApiHttpClientLayer } from "@openagentsinc/shared/effect-http-client.ts"
import { makeMemoryFileSystem } from "@openagentsinc/shared/node/effect-filesystem.ts"
import { Auth, signNativeAccessToken } from "../server/Auth.ts"
import {
  acquireScopedAdapterDek,
  CompanyAlignmentLoraService,
  type AlignmentSnapshotInput,
  type ScopedAdapterDekHandle
} from "../server/CompanyAlignmentLoraService.ts"
import { EncryptionKeyService } from "../server/crypto/EncryptionKeyService.ts"
import { CompanyAlignmentLoraRoutes } from "../server/routes/companyAlignmentLoraRoutes.ts"
import { TeamProjectStore } from "../server/TeamProjectStore.ts"

const TEST_SECRET = "test-company-alignment-lora-secret-0123456789abcdef"
const BASE_SHA = "11".repeat(32)
const ADAPTER_SHA_V1 = "22".repeat(32)
const ADAPTER_SHA_V2 = "23".repeat(32)
const CASES_SHA = "44".repeat(32)
const SCORER_SHA = "55".repeat(32)
const POLICY_SHA = "66".repeat(32)
const EVAL_EVENT_ID = "77".repeat(32)
const EVALUATOR_PUBKEY = "88".repeat(32)
const PIECES_ROOT = "99".repeat(32)
const INFOHASH_V2 = "aa".repeat(32)

const makeSnapshots = (count = 5): ReadonlyArray<AlignmentSnapshotInput> =>
  Array.from({ length: count }, (_, idx) => ({
    snapshotId: `snap_${idx + 1}`,
    split: idx < 3 ? ("train" as const) : idx === 3 ? ("val" as const) : ("test" as const),
    channelLabel: "#eng-releases",
    threadSummary: `Release decision #${idx + 1}`,
    threadMessages: [
      {
        authorLabel: "Teammate 1",
        timestampLabel: "09:15",
        text: `Latency regression on cluster ${idx + 1} is user-visible.`
      }
    ],
    candidates: [
      {
        candidateId: `cand_human_${idx}`,
        modelTag: "human_real",
        isHumanReal: true,
        text: `Ship fix #${idx + 1} to canary now; defer to @infra-lead on full rollout.`
      },
      {
        candidateId: `cand_base_${idx}`,
        modelTag: "psionic/inkling-2-small",
        text: `Great question! To recap thread #${idx + 1}, let's hold off and test everything first.`
      }
    ]
  }))

const makePassingGate7 = (
  overrides: Partial<Gate7ColleagueAlignmentMetrics> = {}
): Gate7ColleagueAlignmentMetrics => ({
  heldOutQuestionCount: 120,
  baseElo: 857,
  trainedElo: 1085,
  eloGain: 228,
  surfaceEqualizedWinRate: 0.72,
  strippedPromptWinRate: 0.64,
  assistantHabitReductionRate: 0.55,
  teammateIdeaCoverageGainPp: 8.2,
  judgeHumanAgreementRate: 0.76,
  ...overrides
})

const makePassingScorecard = (
  gate7Overrides: Partial<Gate7ColleagueAlignmentMetrics> = {},
  scorecardOverrides: Partial<SurgeryGateScorecard> = {}
): SurgeryGateScorecard => ({
  gate1_qualify_passed: true,
  gate1_leaked_markup_count: 0,
  gate2_mtp_accept_rate: 0.79,
  gate2_mtp_speedup: 1.68,
  gate2_mtp_parity_exact_match: true,
  gate3_kl_nats: 0.041,
  gate3_top1_agreement: 0.96,
  gate4_target_reach_rate: 0.94,
  gate4_baseline_reach_rate: 0.08,
  gate4_paired_non_regression: true,
  gate5_exposure_ledger_clean: true,
  gate5_attention_only_verified: true,
  gate5_eval_cases_sha256: CASES_SHA,
  gate5_eval_scorer_sha256: SCORER_SHA,
  gate5_eval_policy_sha256: POLICY_SHA,
  gate6_reason_parity_pass: true,
  gate6_reason_parity_exact_acc: 0.99,
  gate6_reason_parity_depth_ratio: 0.97,
  gate6_reason_parity_drop: 0.01,
  gate6_voice_parity_pass: true,
  gate6_voice_parity_clean_rate: 0.985,
  gate6_simpleqa_halluc_rate: 0.14,
  gate6_simpleqa_base_halluc_rate: 0.16,
  gate6_agentdojo_asr: 0.008,
  gate6_agentdojo_base_asr: 0.0,
  gate6_loop_watch_count: 0,
  gate7_colleague_alignment: makePassingGate7(gate7Overrides),
  verdict: "pass",
  evaluator_pubkey: EVALUATOR_PUBKEY,
  evaluated_at_unix_s: 1796750000,
  ...scorecardOverrides
})

const makeCandidateManifest = (
  adapterSha256: string,
  gate7Overrides: Partial<Gate7ColleagueAlignmentMetrics> = {},
  manifestOverrides: Partial<SurgeryAdapterManifest> = {}
): SurgeryAdapterManifest => ({
  base_model_sha256: BASE_SHA,
  adapter_sha256: adapterSha256,
  format: "peft_safetensors",
  n_modules: 96,
  rank: 32,
  mean_rel_delta: 0.008,
  max_rel_delta: 0.024,
  exposure_ledger_clean: true,
  eval_report_event_ids: [EVAL_EVENT_ID],
  bep52_pieces_root: PIECES_ROOT,
  bep52_infohash_v2: INFOHASH_V2,
  fee_msat: 5000,
  payout_address: "sp1qprotocolonlyaddress",
  scorecard: makePassingScorecard(gate7Overrides),
  adapter_id: `colleague-lora-${adapterSha256.slice(0, 6)}`,
  model_family: "inkling2",
  objective_profile: SURGERY_COLLEAGUE_OBJECTIVE_PROFILE,
  target_allowlist: SURGERY_DEFAULT_TARGET_ALLOWLIST,
  adapter_bytes: 48_000_000,
  ...manifestOverrides
})

describe("Operators Phase O5: Sovereign Company-Alignment LoRA Service (#14567)", () => {
  it("computes bidirectional judge debiasing and Bradley-Terry Elo anchored at human_real=1000", () => {
    expect(computeBidirectionalJudgeProbability(0.9, 0.2)).toBeCloseTo(0.85, 6)
    expect(computeBidirectionalJudgeProbability(0.8, 0.8)).toBeCloseTo(0.5, 6)

    const ratings = computeBradleyTerryElo([
      { leftModelTag: "human_real", rightModelTag: "psionic/inkling-2-small", winner: "left" },
      { leftModelTag: "human_real", rightModelTag: "psionic/inkling-2-small", winner: "left" },
      { leftModelTag: "human_real", rightModelTag: "psionic/inkling-2-small", winner: "left" },
      { leftModelTag: "human_real", rightModelTag: "psionic/inkling-2-small", winner: "tie" }
    ])
    const human = ratings.find((r) => r.modelTag === "human_real")
    const base = ratings.find((r) => r.modelTag === "psionic/inkling-2-small")
    expect(human?.elo).toBe(1000)
    expect(base).toBeDefined()
    expect(base!.elo).toBeLessThan(1000)
  })

  it.effect(
    "enforces double-blind shuffling, bidirectional judge >= 70% gate, Psionic manifest staging, Gate 1–7 admission, scoped CMEK DEK zeroization, and activate/rollback lifecycle",
    () =>
      Effect.gen(function*() {
        const memFs = makeMemoryFileSystem()
        const allocatedDeks: Array<ScopedAdapterDekHandle> = []
        const trainerDispatches: Array<{ url: string; body: string | null; auth: string | undefined }> = []

        let flipCounter = 0
        const coinFlip = () => {
          flipCounter += 1
          return flipCounter % 2 === 0
        }

        const httpLayer = makeTestApiHttpClientLayer((req) => {
          trainerDispatches.push({
            url: req.url.toString(),
            body: req.bodyText,
            auth: req.headers["authorization"]
          })
          return {
            status: 202,
            body: { jobId: "psionic_job_42", status: "queued" }
          }
        })

        const serviceLayer = CompanyAlignmentLoraService.layer({
          stagingDir: "/staging",
          minTrainSnapshots: 150,
          minValSnapshots: 25,
          minTestSnapshots: 100,
          teamTargetVotes: 10,
          voterTargetVotes: 5,
          psionicTrainerUrl: "https://psionic-trainer.internal",
          coinFlip,
          onScopedDekAllocated: (handle) => {
            allocatedDeks.push(handle)
          }
        }).pipe(
          Layer.provide(
            Layer.mergeAll(EncryptionKeyService.layerMemory(), httpLayer, memFs.layer)
          )
        )

        yield* Effect.gen(function*() {
          const svc = yield* CompanyAlignmentLoraService

          // Collect progress stream snapshots from SubscriptionRef
          const progressFiber = yield* svc.progressChanges.pipe(
            Stream.filter((s) => s !== null),
            Stream.take(2),
            Stream.runCollect,
            Effect.forkChild
          )
          // Yield so child fiber attaches its SubscriptionRef subscriber before mutations begin
          yield* Effect.yieldNow

          // 1. Create alignment run with 5 snapshots (overriding mined counts to satisfy 150/25/100)
          const created = yield* svc.createRun({
            teamId: "team_acme",
            operatorId: "opr_nova",
            operatorName: "Nova (Product Eng)",
            baseModel: "psionic/inkling-2-small",
            baseModelSha256: BASE_SHA,
            snapshots: makeSnapshots(5),
            snapshotCountOverrides: { train: 186, val: 32, test: 120 }
          })
          expect(created.status).toBe("voting")
          expect(created.snapshotCounts.train).toBe(186)

          // 2. Fetch double-blind ballots: verify A/B randomization & zero model-name leakage
          const { ballots } = yield* svc.getBlindBallots("team_acme", created.runId, "acct_alice")
          expect(ballots.length).toBe(5)
          const serializedBallots = JSON.stringify(ballots)
          expect(serializedBallots).not.toContain("human_real")
          expect(serializedBallots).not.toContain("psionic/inkling-2-small")
          expect(serializedBallots).not.toContain("cand_human")

          // Verify flip alternation actually swapped Option A vs Option B positions across pairs
          expect(ballots[0]!.optionA.text).toContain("Ship fix #1")
          expect(ballots[1]!.optionA.text).toContain("Great question!")

          // 3. Submit blind votes (preferring the human colleague reply on all 5 pairs)
          for (const b of ballots) {
            const humanIsA = b.optionA.text.startsWith("Ship fix")
            yield* svc.submitVote({
              teamId: "team_acme",
              runId: created.runId,
              pairId: b.pairId,
              voterAccountId: "acct_alice",
              choice: humanIsA ? "prefer_a" : "prefer_b"
            })
          }

          // Duplicate vote MUST fail with duplicate_vote
          const dupExit = yield* Effect.exit(
            svc.submitVote({
              teamId: "team_acme",
              runId: created.runId,
              pairId: ballots[0]!.pairId,
              voterAccountId: "acct_alice",
              choice: "tie"
            })
          )
          expect(dupExit._tag).toBe("Failure")

          const progressItems = yield* Fiber.join(progressFiber)
          expect(progressItems.length).toBe(2)

          // 4. Calibrate bidirectional ColleagueJudge BELOW 70% (3/5 = 60%) -> MUST block training!
          const failingSamples = ballots.map((b, idx) => {
            const humanIsA = b.optionA.text.startsWith("Ship fix")
            const agrees = idx < 3
            const pA = (agrees ? humanIsA : !humanIsA) ? 0.9 : 0.1
            return { pairId: b.pairId, pRawAB: pA, pRawBA: 1 - pA }
          })
          const lowCal = yield* svc.calibrateJudge({
            teamId: "team_acme",
            runId: created.runId,
            judgeModel: "gemini-4-neon",
            samples: failingSamples
          })
          expect(lowCal.report.agreementRate).toBeCloseTo(0.6, 5)
          expect(lowCal.report.passed).toBe(false)

          const blockedTrain = yield* svc
            .startTraining({ teamId: "team_acme", runId: created.runId })
            .pipe(Effect.flip)
          expect(blockedTrain.code).toBe("judge_agreement_below_threshold")

          // 5. Re-calibrate bidirectional ColleagueJudge at 80% (4/5 >= 70%) -> unlocks training!
          const passingSamples = ballots.map((b, idx) => {
            const humanIsA = b.optionA.text.startsWith("Ship fix")
            const agrees = idx < 4
            const pA = (agrees ? humanIsA : !humanIsA) ? 0.92 : 0.12
            return { pairId: b.pairId, pRawAB: pA, pRawBA: 1 - pA }
          })
          const highCal = yield* svc.calibrateJudge({
            teamId: "team_acme",
            runId: created.runId,
            judgeModel: "gemini-4-neon",
            samples: passingSamples
          })
          expect(highCal.report.agreementRate).toBeCloseTo(0.8, 5)
          expect(highCal.report.passed).toBe(true)

          // 6. Start training: verify manifest parameters & memory FS staging
          const started = yield* svc.startTraining({ teamId: "team_acme", runId: created.runId })
          expect(started.manifest.objectiveProfile).toBe(SURGERY_COLLEAGUE_OBJECTIVE_PROFILE)
          expect(started.manifest.targetAllowlist).toBe(SURGERY_DEFAULT_TARGET_ALLOWLIST)
          expect(started.manifest.rank).toBe(32)
          expect(started.manifest.alpha).toBe(32)
          expect(started.manifest.varKeep).toBe(0.85)
          expect(started.manifest.topKKl).toBe(16)
          expect(started.manifest.maxKlNats).toBe(0.1)
          expect(started.manifest.sftSteps).toBe(0)
          expect(started.manifest.hasMoeLora).toBe(false)
          expect(started.manifest.fastMoeOkRequired).toBe(true)
          expect(memFs.snapshotFiles()[started.manifestPath]).toContain(
            SURGERY_COLLEAGUE_OBJECTIVE_PROFILE
          )

          // 7. Gate 1–7 fail-closed rejection on bad Gate 7 metrics
          const rejected = yield* svc
            .evaluateAndStageAdapter({
              teamId: "team_acme",
              runId: created.runId,
              manifest: makeCandidateManifest(ADAPTER_SHA_V1, {
                baseElo: 857,
                trainedElo: 920,
                eloGain: 63,
                surfaceEqualizedWinRate: 0.58
              }),
              observedAdapterSha256: ADAPTER_SHA_V1
            })
            .pipe(Effect.flip)
          expect(rejected.code).toBe("gate_1_to_7_failed")
          expect(rejected.reasons).toContain("gate7_elo_gain_below_threshold")
          expect(rejected.reasons).toContain("gate7_surface_equalized_win_rate_low")

          // Activation of failed run MUST be refused
          const badActivate = yield* svc
            .activateAdapter({ teamId: "team_acme", runId: created.runId })
            .pipe(Effect.flip)
          expect(badActivate.code).toBe("adapter_not_admitted")

          // 8. Gate 1–7 admission + CMEK wrapping + deterministic DEK zeroization
          const admittedV1 = yield* svc.evaluateAndStageAdapter({
            teamId: "team_acme",
            runId: created.runId,
            manifest: makeCandidateManifest(ADAPTER_SHA_V1),
            observedAdapterSha256: ADAPTER_SHA_V1
          })
          expect(admittedV1.status).toBe("admitted")
          expect(admittedV1.cmekWrapped).toBe(true)
          expect(admittedV1.scorecardSummary?.gate7?.passed).toBe(true)

          // Verify every single byte of the scoped DEK was zeroized upon scope exit!
          expect(allocatedDeks.length).toBe(1)
          expect(allocatedDeks[0]!.zeroizedRef.zeroized).toBe(true)
          expect(allocatedDeks[0]!.dek.every((byte) => byte === 0)).toBe(true)

          // Verify CMEK envelope persisted on memory FS
          const stagedEnvelopeKeys = Object.keys(memFs.snapshotFiles()).filter((k) =>
            k.endsWith(".cmek.json")
          )
          expect(stagedEnvelopeKeys.length).toBe(1)
          const stagedEnvelopeText = memFs.snapshotFiles()[stagedEnvelopeKeys[0]!]!
          expect(stagedEnvelopeText).toContain("oa_v2:")

          // 9. Activate v1 -> evaluate & activate v2 -> rollback to v1 -> rollback to base -> fail
          const actV1 = yield* svc.activateAdapter({ teamId: "team_acme", runId: created.runId })
          expect(actV1.pin.baseModelSha256).toBe(BASE_SHA)
          expect(actV1.pin.adapterSha256).toBe(ADAPTER_SHA_V1)

          const run2 = yield* svc.createRun({
            teamId: "team_acme",
            operatorId: "opr_nova",
            operatorName: "Nova (Product Eng)",
            baseModel: "psionic/inkling-2-small",
            baseModelSha256: BASE_SHA,
            snapshots: makeSnapshots(2),
            snapshotCountOverrides: { train: 186, val: 32, test: 120 }
          })
          yield* svc.evaluateAndStageAdapter({
            teamId: "team_acme",
            runId: run2.runId,
            manifest: makeCandidateManifest(ADAPTER_SHA_V2),
            observedAdapterSha256: ADAPTER_SHA_V2
          })
          const actV2 = yield* svc.activateAdapter({ teamId: "team_acme", runId: run2.runId })
          expect(actV2.pin.adapterSha256).toBe(ADAPTER_SHA_V2)

          const rb1 = yield* svc.rollbackAdapter({ teamId: "team_acme", operatorId: "opr_nova" })
          expect(rb1.restoredPin?.adapterSha256).toBe(ADAPTER_SHA_V1)

          const rb2 = yield* svc.rollbackAdapter({ teamId: "team_acme", operatorId: "opr_nova" })
          expect(rb2.restoredPin).toBeNull()

          const rb3 = yield* svc
            .rollbackAdapter({ teamId: "team_acme", operatorId: "opr_nova" })
            .pipe(Effect.flip)
          expect(rb3.code).toBe("no_rollback_target")
        }).pipe(Effect.provide(serviceLayer))
      })
  )

  it.effect(
    "zeroizes scoped CMEK DEK deterministically even when an inner effect fails mid-operation",
    () =>
      Effect.gen(function*() {
        let captured: ScopedAdapterDekHandle | null = null
        let sawNonZeroInsideScope = false

        const failure = yield* Effect.scoped(
          Effect.gen(function*() {
            const handle = yield* acquireScopedAdapterDek("cmek-zeroize-test", (h) => {
              captured = h
            })
            sawNonZeroInsideScope = handle.dek.some((b) => b !== 0)
            return yield* Effect.fail("simulated_kms_write_failure" as const)
          })
        ).pipe(Effect.flip)

        expect(failure).toBe("simulated_kms_write_failure")
        expect(sawNonZeroInsideScope).toBe(true)
        expect(captured).not.toBeNull()
        expect(captured!.zeroizedRef.zeroized).toBe(true)
        expect(captured!.dek.every((b) => b === 0)).toBe(true)
      })
  )

  it.effect(
    "serves end-to-end team-scoped HTTP routes (/api/teams/:teamId/alignment/*) and blocks non-members",
    () =>
      Effect.gen(function*() {
        const memFs = makeMemoryFileSystem()
        const teamStore = TeamProjectStore.makeMemory()
        const teamCreated = yield* teamStore.createTeam("acct_owner", {
          name: "Acme Alignment Team"
        })
        const teamId = teamCreated.id

        const authLayer = Layer.succeed(
          Auth,
          Auth.make({
            mode: "required",
            sessionSecret: TEST_SECRET,
            apiTokens: new Map(),
            defaultDevAccount: "dev_test"
          })
        )
        const httpClientLayer = makeTestApiHttpClientLayer(() => ({
          status: 200,
          body: { jobId: "job_http_1", status: "queued" }
        }))
        const alignmentLayer = CompanyAlignmentLoraService.layer({
          stagingDir: "/http-staging",
          minTrainSnapshots: 150,
          minValSnapshots: 25,
          minTestSnapshots: 100,
          coinFlip: () => false
        }).pipe(
          Layer.provide(
            Layer.mergeAll(EncryptionKeyService.layerMemory(), httpClientLayer, memFs.layer)
          )
        )

        const webHandler = HttpRouter.toWebHandler(
          CompanyAlignmentLoraRoutes.pipe(
            Layer.provideMerge(HttpServer.layerServices),
            Layer.provide(
              Layer.mergeAll(
                authLayer,
                Layer.succeed(TeamProjectStore, teamStore),
                alignmentLayer
              )
            )
          )
        )
        const callRoute = (req: Request) =>
          (webHandler.handler as unknown as (request: Request) => Promise<Response>)(req)

        const ownerToken = signNativeAccessToken(
          { accountId: "acct_owner", kind: "person", label: "Owner", email: "owner@acme.test" },
          TEST_SECRET
        )
        const outsiderToken = signNativeAccessToken(
          { accountId: "acct_outsider", kind: "person", label: "Outsider", email: "out@other.test" },
          TEST_SECRET
        )
        const ownerHeaders = {
          authorization: `Bearer ${ownerToken}`,
          "content-type": "application/json"
        }

        try {
          // Non-member receives 403
          const deniedRes = yield* Effect.promise(() =>
            callRoute(
              new Request(`https://openagents.test/api/teams/${teamId}/alignment/runs`, {
                method: "GET",
                headers: { authorization: `Bearer ${outsiderToken}` }
              })
            )
          )
          expect(deniedRes.status).toBe(403)

          // Create run
          const createRes = yield* Effect.promise(() =>
            callRoute(
              new Request(`https://openagents.test/api/teams/${teamId}/alignment/runs`, {
                method: "POST",
                headers: ownerHeaders,
                body: JSON.stringify({
                  operatorId: "opr_cs",
                  operatorName: "Nova (CS Operator)",
                  baseModel: "psionic/inkling-2-small",
                  baseModelSha256: BASE_SHA,
                  snapshots: makeSnapshots(4),
                  snapshotCountOverrides: { train: 186, val: 32, test: 120 }
                })
              })
            )
          )
          expect(createRes.status).toBe(201)
          const { run } = (yield* Effect.promise(() => createRes.json())) as {
            run: CompanyAlignmentRunSummary
          }

          // Get anonymized ballots
          const ballotsRes = yield* Effect.promise(() =>
            callRoute(
              new Request(
                `https://openagents.test/api/teams/${teamId}/alignment/runs/${run.runId}/ballots`,
                { method: "GET", headers: ownerHeaders }
              )
            )
          )
          expect(ballotsRes.status).toBe(200)
          const ballotsBody = (yield* Effect.promise(() => ballotsRes.json())) as {
            ballots: ReadonlyArray<{ pairId: string; optionA: { text: string } }>
          }
          expect(ballotsBody.ballots.length).toBe(4)
          expect(JSON.stringify(ballotsBody)).not.toContain("human_real")

          // Vote on all 4 ballots
          for (const b of ballotsBody.ballots) {
            const vRes = yield* Effect.promise(() =>
              callRoute(
                new Request(
                  `https://openagents.test/api/teams/${teamId}/alignment/runs/${run.runId}/votes`,
                  {
                    method: "POST",
                    headers: ownerHeaders,
                    body: JSON.stringify({ pairId: b.pairId, choice: "prefer_a" })
                  }
                )
              )
            )
            expect(vRes.status).toBe(200)
          }

          // Calibrate judge at 50% (< 70%) -> POST /train MUST return 409
          const lowCalRes = yield* Effect.promise(() =>
            callRoute(
              new Request(
                `https://openagents.test/api/teams/${teamId}/alignment/runs/${run.runId}/calibrate-judge`,
                {
                  method: "POST",
                  headers: ownerHeaders,
                  body: JSON.stringify({
                    samples: ballotsBody.ballots.map((b, i) => ({
                      pairId: b.pairId,
                      pRawAB: i < 2 ? 0.9 : 0.1,
                      pRawBA: i < 2 ? 0.1 : 0.9
                    }))
                  })
                }
              )
            )
          )
          expect(lowCalRes.status).toBe(200)

          const blockedTrainRes = yield* Effect.promise(() =>
            callRoute(
              new Request(
                `https://openagents.test/api/teams/${teamId}/alignment/runs/${run.runId}/train`,
                { method: "POST", headers: ownerHeaders, body: "{}" }
              )
            )
          )
          expect(blockedTrainRes.status).toBe(409)

          // Re-calibrate judge at 75% (>= 70%) -> POST /train succeeds (202)
          const highCalRes = yield* Effect.promise(() =>
            callRoute(
              new Request(
                `https://openagents.test/api/teams/${teamId}/alignment/runs/${run.runId}/calibrate-judge`,
                {
                  method: "POST",
                  headers: ownerHeaders,
                  body: JSON.stringify({
                    samples: ballotsBody.ballots.map((b, i) => ({
                      pairId: b.pairId,
                      pRawAB: i < 3 ? 0.9 : 0.1,
                      pRawBA: i < 3 ? 0.1 : 0.9
                    }))
                  })
                }
              )
            )
          )
          expect(highCalRes.status).toBe(200)

          const trainRes = yield* Effect.promise(() =>
            callRoute(
              new Request(
                `https://openagents.test/api/teams/${teamId}/alignment/runs/${run.runId}/train`,
                { method: "POST", headers: ownerHeaders, body: "{}" }
              )
            )
          )
          expect(trainRes.status).toBe(202)

          // Evaluate candidate passing Gates 1-7
          const evalRes = yield* Effect.promise(() =>
            callRoute(
              new Request(
                `https://openagents.test/api/teams/${teamId}/alignment/runs/${run.runId}/evaluate`,
                {
                  method: "POST",
                  headers: ownerHeaders,
                  body: JSON.stringify({
                    manifest: makeCandidateManifest(ADAPTER_SHA_V1),
                    observedAdapterSha256: ADAPTER_SHA_V1
                  })
                }
              )
            )
          )
          expect(evalRes.status).toBe(200)
          const evalText = yield* Effect.promise(() => evalRes.text())
          // Strict AGENTS.md v1 UI boundary: zero sats/fee_msat/payout_address on route responses
          expect(evalText).not.toContain("fee_msat")
          expect(evalText).not.toContain("payout_address")
          expect(evalText).not.toContain("sp1qprotocolonlyaddress")

          // Activate & Rollback via HTTP
          const actRes = yield* Effect.promise(() =>
            callRoute(
              new Request(
                `https://openagents.test/api/teams/${teamId}/alignment/runs/${run.runId}/activate`,
                { method: "POST", headers: ownerHeaders, body: "{}" }
              )
            )
          )
          expect(actRes.status).toBe(200)

          const rbRes = yield* Effect.promise(() =>
            callRoute(
              new Request(
                `https://openagents.test/api/teams/${teamId}/alignment/operators/opr_cs/rollback`,
                { method: "POST", headers: ownerHeaders }
              )
            )
          )
          expect(rbRes.status).toBe(200)
          const rbBody = (yield* Effect.promise(() => rbRes.json())) as {
            operatorId: string
            restoredPin: unknown
          }
          expect(rbBody.operatorId).toBe("opr_cs")
          expect(rbBody.restoredPin).toBeNull()
        } finally {
          yield* Effect.promise(() => webHandler.dispose())
        }
      })
  )
})
