import { Effect } from "effect"
import { SURGERY_COLLEAGUE_OBJECTIVE_PROFILE } from "@openagentsinc/shared/behavioral-surgery.ts"
import type { CompanyAlignmentRunSummary } from "@openagentsinc/shared/company-alignment.ts"
import { SovereignAlignmentStudioPanel } from "./SovereignAlignmentStudioPanel.ts"
import { control, defineStories } from "./library/story.ts"

const BASE_SHA = "11".repeat(32)
const ADAPTER_SHA = "22".repeat(32)
const EVALUATOR_PK = "88".repeat(32)

const ADMITTED_RUN: CompanyAlignmentRunSummary = {
  runId: "alr_story_admitted",
  teamId: "team_acme",
  operatorId: "opr_nova",
  operatorName: "Nova (Product Eng)",
  baseModel: "psionic/inkling-2-small",
  baseModelSha256: BASE_SHA,
  objectiveProfile: SURGERY_COLLEAGUE_OBJECTIVE_PROFILE,
  status: "admitted",
  snapshotCounts: {
    train: 186,
    val: 32,
    test: 120,
    targetTrain: 150,
    targetVal: 25,
    targetTest: 100
  },
  votingProgress: {
    teamVotesCollected: 401,
    teamTargetVotes: 400,
    uniqueVoters: 10
  },
  baselineRatings: [
    { modelTag: "human_real", elo: 1000, wins: 120, losses: 30, ties: 10, comparisons: 160 },
    { modelTag: "psionic/inkling-2-small", elo: 857, wins: 54, losses: 96, ties: 10, comparisons: 160 }
  ],
  judgeCalibration: {
    judgeModel: "gemini-4-neon",
    evaluatedPairs: 80,
    agreedPairs: 60,
    agreementRate: 0.75,
    minRequiredAgreementRate: 0.7,
    passed: true,
    calibratedAtMs: 1796750000000
  },
  psionicManifestPath: "/staging/team_acme/alr_story_admitted/psionic-colleague-grpo-manifest.json",
  trainingNote: null,
  scorecardSummary: {
    adapterId: "lora-nova-v1",
    objectiveProfile: SURGERY_COLLEAGUE_OBJECTIVE_PROFILE,
    format: "peft_safetensors",
    baseModelSha256: BASE_SHA,
    adapterSha256: ADAPTER_SHA,
    nModules: 96,
    rank: 32,
    meanRelDelta: 0.0081,
    maxRelDelta: 0.024,
    verdict: "pass",
    qualifyPassed: true,
    mtpAcceptRate: 0.79,
    mtpSpeedup: 1.64,
    klNats: 0.044,
    top1Agreement: 0.96,
    targetReachRate: 0.94,
    baselineReachRate: 0.09,
    reasonParityPass: true,
    reasonParityExactAcc: 0.99,
    reasonParityDepthRatio: 0.97,
    voiceParityPass: true,
    voiceParityCleanRate: 0.985,
    simpleqaHallucRate: 0.14,
    simpleqaHallucDelta: -0.02,
    agentdojoAsr: 0.008,
    agentdojoAsrDelta: 0.008,
    loopWatchCount: 0,
    exposureLedgerClean: true,
    evalReportCount: 1,
    evaluatorPubkey: EVALUATOR_PK,
    evaluatedAtUnixS: 1796750000,
    gate7: {
      passed: true,
      heldOutQuestionCount: 120,
      baseElo: 857,
      trainedElo: 1085,
      eloGain: 228,
      surfaceEqualizedWinRate: 0.72,
      strippedPromptWinRate: 0.65,
      assistantHabitReductionRate: 0.58,
      teammateIdeaCoverageGainPp: 8.6,
      judgeHumanAgreementRate: 0.75
    }
  },
  gateFailureReasons: [],
  cmekWrapped: true,
  cmekKeyId: "cmk_team_acme",
  cmekKeyEpoch: 1,
  activePin: null,
  rollbackAvailable: true,
  createdAtMs: 1796740000000,
  updatedAtMs: 1796750000000
}

export default defineStories({
  group: "Patterns",
  title: "SovereignAlignmentStudioPanel",
  status: "stable",
  layout: "fill",
  args: {
    state: control.select(["admitted", "active", "blocked", "empty"], "admitted")
  },
  render: (h, args, ctx) => {
    const run: CompanyAlignmentRunSummary | null =
      args.state === "empty"
        ? null
        : args.state === "active"
          ? {
              ...ADMITTED_RUN,
              status: "active",
              activePin: {
                operatorId: "opr_nova",
                teamId: "team_acme",
                runId: ADMITTED_RUN.runId,
                adapterId: "lora-nova-v1",
                objectiveProfile: SURGERY_COLLEAGUE_OBJECTIVE_PROFILE,
                baseModel: ADMITTED_RUN.baseModel,
                baseModelSha256: BASE_SHA,
                adapterSha256: ADAPTER_SHA,
                cmekKeyId: "cmk_team_acme",
                cmekKeyEpoch: 1,
                cmekEnvelopePath: "/staging/lora-nova-v1.cmek.json",
                activatedAtMs: 1796750100000
              }
            }
          : args.state === "blocked"
            ? {
                ...ADMITTED_RUN,
                status: "gate_failed",
                cmekWrapped: false,
                scorecardSummary: null,
                judgeCalibration: {
                  ...ADMITTED_RUN.judgeCalibration!,
                  agreedPairs: 50,
                  agreementRate: 0.625,
                  passed: false
                },
                gateFailureReasons: ["gate7_elo_gain_below_threshold", "gate7_judge_agreement_low"],
                rollbackAvailable: false
              }
            : ADMITTED_RUN

    return SovereignAlignmentStudioPanel(h, {
      key: `${ctx.key}-alignment-studio`,
      props: { run },
      onEmit: {
        RequestedOpenVotingSprint: ({ runId }) => ctx.action("OpenVotingSprint", runId),
        RequestedStartTraining: ({ runId }) => ctx.action("StartTraining", runId),
        RequestedActivateLora: ({ runId }) => ctx.action("ActivateLora", runId),
        RequestedRollbackLora: ({ operatorId }) => ctx.action("RollbackLora", operatorId)
      }
    })
  },
  stories: {
    AdmittedGate1To7: {
      play: ({ play, Locator }) =>
        Effect.gen(function*() {
          yield* play.expect(Locator.testId("gate-1-7-scorecard")).toExist()
          yield* play.expect(Locator.testId("scorecard-gate7")).toHaveAttribute(
            "data-passed",
            "true"
          )
          yield* play.click(Locator.testId("activate-lora-btn"))
          yield* play
            .expect(Locator.testId("library-story"))
            .toHaveAttribute("data-last-action", "ActivateLora alr_story_admitted")
        })
    },
    ActiveWithRollback: {
      args: { state: "active" }
    },
    BlockedBelowThreshold: {
      args: { state: "blocked" }
    },
    Empty: {
      args: { state: "empty" }
    }
  }
})
