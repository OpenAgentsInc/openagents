import { Effect, Schema } from "effect"
import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { describe, expect, it } from "vitest"
import type { ChatMessage } from "@openagentsinc/shared/wire.ts"
import { renderMessageRow } from "@openagentsinc/ui/ai"
import {
  RsiChatInfoSection,
  type RsiChatInfoLoopSnapshot
} from "@openagentsinc/ui/rsi"
import { ChatInfoSidebar } from "@openagentsinc/ui/workbench"
import { renderView } from "./darklit-helpers.ts"

const FORBIDDEN_CRYPTO_RE = /\b(sats?|bitcoin|btc|lightning|wallet)\b/i

describe("RSI 4-Primitive Chat Stream & Sidebar UI Integration (#14591)", () => {
  it("renders RsiOnboardingCalibrationCard inline in MessageRow for openagents.rsi.calibrate tool output and handles interactive cap + Start clicks", async () => {
    const calibrateToolOutput = JSON.stringify({
      schema: "openagents.rsi.calibration.v1",
      receiptId: "rcpt_cal_01",
      loopId: "rsi_01JEYcheckout",
      benchmarkId: "rsib_01JEYcheckout",
      title: "Improve Checkout API Latency",
      targetKind: "codebase",
      unitLabel: "p95_ms",
      baselineFormatted: "142 ms",
      casesSha256: "a".repeat(64),
      scorerSha256: "b".repeat(64),
      policySha256: "c".repeat(64),
      devCaseCount: 24,
      canaryCaseCount: 8,
      confirmCaseCount: 15,
      vaultCaseCount: 12,
      nullProbeScoreBps: 0,
      nullProbeCaughtFailure: true,
      baselineScoreBps: 14200,
      baselineRepeatabilityCvBps: 180,
      maxRepeatabilityCvBps: 500,
      baselineHarnessErrors: 0,
      confirmProtected403Verified: true,
      estimatedCycleUsdMicros: 850_000,
      monthlyCapUsdMicros: 40_000_000,
      minAccountFloorUsdMicros: 5_000_000,
      confidentialityTier: "hardened_os",
      admitted: true,
      reason: "ok",
      calibratedAtMs: 1_765_200_000_000
    })

    const msg: ChatMessage = {
      id: "msg_rsi_cal_1",
      role: "assistant",
      turn: 1,
      thinking: "",
      text: "Synthesized a 3-split benchmark from `bench/load` and sealed `Confirm` behind HTTP 403.",
      tools: [
        {
          id: "tool_cal_1",
          kind: "command",
          command: "openagents.rsi.calibrate",
          path: "acme/checkout-service",
          found: true,
          exit: 0,
          timedOut: false,
          output: calibrateToolOutput
        }
      ],
      streaming: false,
      ending: "finished"
    }

    const HarnessMsg = UiSchema.TaggedEnum({
      SelectedCap: { loopId: Schema.String, capMicros: Schema.Number },
      StartedLoop: { loopId: Schema.String, selectedCapMicros: Schema.Number }
    })

    const Harness = Html.component({
      name: "MessageRowRsiCalibrationHarness",
      props: Schema.Struct({}),
      model: Schema.Struct({
        caps: Schema.Record(Schema.String, Schema.Number),
        startedLog: Schema.String
      }),
      message: HarnessMsg,
      restore: false
    }).make({
      init: () => ({ caps: {}, startedLog: "" }),
      update: {
        SelectedCap: ($, { loopId, capMicros }) =>
          $.evolve({ caps: { ...$.model.caps, [loopId]: capMicros } }),
        StartedLoop: ($, { loopId, selectedCapMicros }) =>
          $.evolve({ startedLog: `${loopId}:${selectedCapMicros}` })
      },
      view: (h, model) =>
        h.div.children(
          renderMessageRow(h, msg, {
            selectedRsiCapMicrosByLoopId: model.caps,
            onSelectRsiCapMicros: ({ loopId, capMicros }) =>
              HarnessMsg.SelectedCap({ loopId, capMicros }),
            onStartRsiLoop: ({ loopId, selectedCapMicros }) =>
              HarnessMsg.StartedLoop({ loopId, selectedCapMicros })
          }),
          h.span.attrs({ "data-testid": "started-log" }).children(model.startedLog)
        )
    })

    await Effect.runPromise(
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(Harness, {})
        yield* play.expect(Locator.testId("rsi-onboarding-calibration-card")).toExist()
        yield* play.expect(Locator.testId("rsi-cal-title")).toHaveText(
          "Improve Checkout API Latency"
        )
        yield* play.expect(Locator.text("142 ms")).toExist()
        yield* play.expect(Locator.text("1.8% PASS")).toExist()
        yield* play.expect(Locator.text("Confirm 403 Sealed")).toExist()
        yield* play.expect(Locator.testId("rsi-cal-cap-summary")).toHaveText("Monthly cap $40.00")
        yield* play.expect(Locator.testId("rsi-cal-reserve-floor")).toHaveText(
          "$5.00 kept for chat"
        )

        yield* play.click(Locator.testId("rsi-cal-cap-50"))
        yield* play.expect(Locator.testId("rsi-cal-cap-summary")).toHaveText("Monthly cap $50.00")

        yield* play.click(Locator.testId("rsi-cal-start-btn"))
        yield* play.expect(Locator.testId("started-log")).toHaveText(
          "rsi_01JEYcheckout:50000000"
        )
      }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
    )

    const ssrHtml = await renderView((h) => renderMessageRow(h, msg))
    expect(ssrHtml).toContain("Improve Checkout API Latency")
    expect(ssrHtml).not.toMatch(FORBIDDEN_CRYPTO_RE)
  })

  it("renders RsiPromotionReceiptCard for promoted & cutoff_paused results while staying silent on routine rollbacks", async () => {
    const promotedOutput = JSON.stringify({
      schema: "openagents.rsi.promotion-receipt.v1",
      promotionId: "promo_014",
      loopId: "rsi_01JEYcheckout",
      claimId: "exp_014",
      lever: "L-C_repo_code_harness",
      promotionMode: "draft_pr_human_merge",
      admitted: true,
      reason: "promoted",
      baselineFormatted: "142 ms",
      championFormatted: "108 ms",
      deltaFormatted: "−23.9%",
      previousScoreBps: 14200,
      newChampionScoreBps: 10800,
      confirmDeltaBps: -3400,
      devDeltaBps: -3600,
      generalizationGapBps: 200,
      rescuesN01: 6,
      regressionsN10: 0,
      pMcNemarOneSided: 0.004,
      bootstrapLow95Bps: -4100,
      bootstrapHigh95Bps: -2200,
      efficiencyGainBps: 2390,
      spentUsdMicros: 3_400_000,
      costPerBasisPointMicros: 10_000,
      promotedArtifactRef: "https://github.com/acme/checkout-service/pull/418",
      createdAtMs: 1_765_200_500_000
    })

    const promotedHtml = await renderView((h) =>
      renderMessageRow(h, {
        id: "msg_rsi_promo_1",
        role: "assistant",
        turn: 2,
        thinking: "",
        text: "Promoted prepared statement cache optimization after Confirm ABBA verification.",
        tools: [
          {
            id: "tool_promo_1",
            kind: "command",
            command: "openagents.rsi.promote_or_rollback",
            path: "acme/checkout-service",
            found: true,
            exit: 0,
            timedOut: false,
            output: promotedOutput
          }
        ],
        streaming: false,
        ending: "finished"
      })
    )

    expect(promotedHtml).toContain("data-testid=\"rsi-promotion-receipt-exp_014\"")
    expect(promotedHtml).toContain("142 ms → 108 ms (−23.9%)")
    expect(promotedHtml).toContain("Confirm p = 0.004")
    expect(promotedHtml).toContain("0 regressions")
    expect(promotedHtml).toContain("$3.40")
    expect(promotedHtml).toContain("Review PR #418")
    expect(promotedHtml).not.toMatch(FORBIDDEN_CRYPTO_RE)

    // Cutoff pause receipt renders cutoff_paused variant
    const cutoffHtml = await renderView((h) =>
      renderMessageRow(h, {
        id: "msg_rsi_cutoff_1",
        role: "assistant",
        turn: 3,
        thinking: "",
        text: "Monthly RSI Cloud USD Credit cap reached; shifts paused cleanly.",
        tools: [
          {
            id: "tool_cutoff_1",
            kind: "command",
            command: "openagents.rsi.promote_or_rollback",
            path: "acme/checkout-service",
            found: true,
            exit: 0,
            timedOut: false,
            output: JSON.stringify({
              loopId: "rsi_01JEYcheckout",
              admitted: false,
              reason: "cutoff_tripped",
              reasonKind: "monthly_cap",
              monthlyCapUsdMicros: 40_000_000,
              spentUsdMicros: 40_000_000,
              totalGainsSummary: "4 promotions (−37.3% p95) preserved"
            })
          }
        ],
        streaming: false,
        ending: "finished"
      })
    )
    expect(cutoffHtml).toContain("data-receipt-kind=\"cutoff_paused\"")
    expect(cutoffHtml).toContain("Monthly $40.00 cap reached")
    expect(cutoffHtml).toContain("Raise Cap")
    expect(cutoffHtml).not.toMatch(FORBIDDEN_CRYPTO_RE)

    // Routine non-promoted candidate rollback renders 0 promotion receipt cards
    const rollbackHtml = await renderView((h) =>
      renderMessageRow(h, {
        id: "msg_rsi_rb_1",
        role: "assistant",
        turn: 4,
        thinking: "",
        text: "Recorded negative lesson in lessons.md.",
        tools: [
          {
            id: "tool_rb_1",
            kind: "command",
            command: "openagents.rsi.promote_or_rollback",
            path: "acme/checkout-service",
            found: true,
            exit: 0,
            timedOut: false,
            output: JSON.stringify({
              schema: "openagents.rsi.promotion-receipt.v1",
              promotionId: "promo_015",
              loopId: "rsi_01JEYcheckout",
              claimId: "exp_015",
              admitted: false,
              reason: "no_verified_win"
            })
          }
        ],
        streaming: false,
        ending: "finished"
      })
    )
    expect(rollbackHtml).not.toContain("rsi-promotion-receipt")
    expect(rollbackHtml).not.toContain("data-receipt-kind=")
  })

  it("wires RsiChatInfoSection into ChatInfoSidebar extraSections with 0 RSI DOM nodes when loop === null", async () => {
    const normalSidebarHtml = await renderView((h) =>
      ChatInfoSidebar(h, {
        scope: { projectName: "Acme Backend" },
        context: { contextPct: 18, modelLabel: "Gemini 4 Neon" },
        extraSections: [RsiChatInfoSection(h, { loop: null })]
      })
    )
    expect(normalSidebarHtml).toContain("Acme Backend")
    expect(normalSidebarHtml).not.toContain("rsi-chat-info-section")
    expect(normalSidebarHtml).not.toContain("RSI Loop")

    const activeLoop: RsiChatInfoLoopSnapshot = {
      loopId: "rsi_01JEYcheckout",
      title: "Checkout API Latency",
      status: "active",
      metricLabel: "p95 Latency (Confirm)",
      baselineFormatted: "142 ms",
      championFormatted: "89 ms",
      deltaFormatted: "−37.3%",
      promotionsCount: 4,
      totalRunsCount: 19,
      activeShift: {
        rungLabel: "Rung 3 Blind Judge",
        experimentId: "exp_020",
        lever: "L-C_repo_code_harness",
        summary: "Batch SQL preloader"
      },
      spentUsdMicros: 14_200_000,
      monthlyCapUsdMicros: 40_000_000,
      promotedOutputs: [
        {
          id: "pr_418",
          kind: "pr",
          label: "PR #418",
          prNumber: 418,
          deltaFormatted: "−24%",
          href: "https://github.com/acme/checkout-service/pull/418"
        }
      ],
      lessonsCount: 11
    }

    const rsiSidebarHtml = await renderView((h) =>
      ChatInfoSidebar(h, {
        scope: { projectName: "Acme Backend" },
        context: { contextPct: 32, modelLabel: "Agent Q" },
        extraSections: [RsiChatInfoSection(h, { loop: activeLoop })]
      })
    )
    expect(rsiSidebarHtml).toContain("data-testid=\"rsi-chat-info-section\"")
    expect(rsiSidebarHtml).toContain("142 ms → 89 ms")
    expect(rsiSidebarHtml).toContain("Rung 3 Blind Judge")
    expect(rsiSidebarHtml).toContain("$14.20 / $40.00")
    expect(rsiSidebarHtml).toContain("PR #418")
    expect(rsiSidebarHtml).toContain("11 notes")
    expect(rsiSidebarHtml).not.toMatch(FORBIDDEN_CRYPTO_RE)
  })
})
