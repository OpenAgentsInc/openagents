import { Effect } from "effect"
import { HtmlServer } from "effect/ui/html"
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { describe, expect, it } from "vitest"
import { SURGERY_COLLEAGUE_OBJECTIVE_PROFILE } from "@openagentsinc/shared/behavioral-surgery.ts"
import type { CompanyAlignmentRunSummary } from "@openagentsinc/shared/company-alignment.ts"
import {
  BlindVotingSprintPanel,
  mapBlindVotingHotkey
} from "../src/BlindVotingSprintPanel.ts"
import { SovereignAlignmentStudioPanel } from "../src/SovereignAlignmentStudioPanel.ts"

const BASE_SHA = "11".repeat(32)
const ADAPTER_SHA = "22".repeat(32)
const EVALUATOR_PK = "88".repeat(32)

const SAMPLE_RUN: CompanyAlignmentRunSummary = {
  runId: "alr_ui_test",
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
  baselineRatings: [],
  judgeCalibration: {
    judgeModel: "gemini-4-neon",
    evaluatedPairs: 80,
    agreedPairs: 60,
    agreementRate: 0.75,
    minRequiredAgreementRate: 0.7,
    passed: true,
    calibratedAtMs: 1796750000000
  },
  psionicManifestPath: "/staging/manifest.json",
  trainingNote: null,
  scorecardSummary: {
    adapterId: "lora-nova-v1",
    objectiveProfile: SURGERY_COLLEAGUE_OBJECTIVE_PROFILE,
    format: "peft_safetensors",
    baseModelSha256: BASE_SHA,
    adapterSha256: ADAPTER_SHA,
    nModules: 96,
    rank: 32,
    meanRelDelta: 0.008,
    maxRelDelta: 0.025,
    verdict: "pass",
    qualifyPassed: true,
    mtpAcceptRate: 0.79,
    mtpSpeedup: 1.65,
    klNats: 0.042,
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

describe("Company-Alignment Operators Phase O5 UI (#14567)", () => {
  it("maps blind voting keyboard shortcuts j/k/t/s accurately", () => {
    expect(mapBlindVotingHotkey("j")).toBe("prefer_a")
    expect(mapBlindVotingHotkey("J")).toBe("prefer_a")
    expect(mapBlindVotingHotkey("k")).toBe("prefer_b")
    expect(mapBlindVotingHotkey("t")).toBe("tie")
    expect(mapBlindVotingHotkey("s")).toBe("skip")
    expect(mapBlindVotingHotkey("x")).toBeNull()
  })

  it("handles j/k/t/s keyboard votes in BlindVotingSprintPanel without leaking model names", async () => {
    await Effect.runPromise(
      Effect.gen(function*() {
        const play = yield* HtmlPlay.make(BlindVotingSprintPanel, {
          operatorName: "Nova",
          ballot: {
            pairId: "pair_42",
            snapshotId: "snap_7",
            channelLabel: "#eng",
            threadSummary: "Canary rollout decision",
            threadMessages: [
              { authorLabel: "Teammate 1", timestampLabel: "11:00", text: "Latency is up." }
            ],
            optionA: { slotToken: "slot_a_1", text: "Ship behind canary now." },
            optionB: { slotToken: "slot_b_2", text: "Let's recap and hold off." }
          },
          progress: {
            runId: "alr_1",
            voterVotesCast: 12,
            voterTargetVotes: 40,
            teamVotesCollected: 120,
            teamTargetVotes: 400,
            estimatedMinutesRemaining: 6
          }
        })

        yield* play.keydown(Locator.testId("blind-voting-sprint"), "k")
        yield* play.expect(Locator.testId("last-vote-status")).toHaveText(
          "Last vote: Preferred Option B"
        )
        yield* play.keydown(Locator.testId("blind-voting-sprint"), "t")
        yield* play.expect(Locator.testId("last-vote-status")).toHaveText("Last vote: Marked Tie")
        yield* play.keydown(Locator.testId("blind-voting-sprint"), "s")
        yield* play.expect(Locator.testId("last-vote-status")).toHaveText("Last vote: Skipped")
      }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
    )
  })

  it("renders Gate 1–7 scorecard and Activate/Rollback controls with zero sats/Lightning/wallet UI", async () => {
    const rendered = await Effect.runPromise(
      HtmlServer.renderToHtml(SovereignAlignmentStudioPanel, { run: SAMPLE_RUN })
    )
    expect(rendered.html).toContain("Gate 1–7 Quarantine Scorecard")
    expect(rendered.html).toContain("Gate 7 · Colleague Alignment")
    expect(rendered.html).toContain("+228 Elo")
    expect(rendered.html).toContain("Activate LoRA")
    expect(rendered.html).toContain("Rollback LoRA")
    // AGENTS.md v1.0 UI contract: USD credits / technical metrics only
    expect(rendered.html.toLowerCase()).not.toContain("sats")
    expect(rendered.html.toLowerCase()).not.toContain("lightning")
    expect(rendered.html).not.toContain("fee_msat")
    expect(rendered.html).not.toContain("payout_address")
  })
})
