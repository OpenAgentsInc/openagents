import { Effect } from "effect"
import { control, defineStories } from "./library/story.ts"
import {
  formatRsiPrLabel,
  RsiChatInfoSection,
  type RsiChatInfoLoopSnapshot,
  RsiOnboardingCalibrationCard,
  RsiPromotionReceiptCard
} from "./RsiLoopPrimitives.ts"

const sampleOutputs = [
  {
    id: "out_pr_418",
    kind: "pr" as const,
    label: formatRsiPrLabel(418),
    prNumber: 418,
    deltaFormatted: "−24%",
    href: "https://github.com/acme/checkout/pull/418",
    experimentId: "exp_014"
  },
  {
    id: "out_skill_1",
    kind: "skill" as const,
    label: "sql-batch-plan",
    deltaFormatted: "−9%",
    experimentId: "exp_017"
  },
  {
    id: "out_lora_1",
    kind: "lora" as const,
    label: "Opera-1 Adapter",
    sizeMiB: 64,
    deltaFormatted: "+6.2%",
    experimentId: "exp_019"
  }
]

const makeStoryLoop = (
  mode: "active" | "conserving_85" | "paused_cutoff"
): RsiChatInfoLoopSnapshot => ({
  loopId: "rsi_01JEYcheckout",
  title: "Checkout API Latency",
  status: mode,
  metricLabel: "p95 Latency",
  baselineFormatted: "142 ms",
  championFormatted: "89 ms",
  deltaFormatted: "−37.3%",
  promotionsCount: 4,
  totalRunsCount: 19,
  activeShift:
    mode === "paused_cutoff"
      ? null
      : {
          rungLabel: "Rung 3 Blind Judge",
          experimentId: "exp_020",
          lever: "L-C_repo_code_harness",
          summary: "Batch SQL preloader"
        },
  spentUsdMicros:
    mode === "paused_cutoff"
      ? 40_000_000
      : mode === "conserving_85"
        ? 34_800_000
        : 14_200_000,
  monthlyCapUsdMicros: 40_000_000,
  promotedOutputs: sampleOutputs,
  lessonsCount: 11
})

export default defineStories({
  group: "Screens",
  title: "RsiLoopPrimitives",
  covers: [
    "RsiOnboardingCalibrationCard",
    "RsiPromotionReceiptCard",
    "RsiChatInfoSection"
  ],
  spec: "docs/rsi/MASTER_SPEC.md#5-dirt-simple-onboarding--4-primitive-chat-centric-product-experience",
  status: "stable",
  tokens: [
    "--oa-surface-1",
    "--oa-surface-2",
    "--oa-hairline",
    "--oa-ink-primary",
    "--oa-ink-muted",
    "--oa-sem-ok",
    "--oa-sem-warn",
    "--oa-sem-alert"
  ],
  args: {
    surface: control.select(
      [
        "calibration",
        "promoted",
        "cutoff_paused",
        "rail_active",
        "rail_conserving_85",
        "rail_paused_cutoff",
        "rail_empty"
      ],
      "calibration"
    ),
    capMicros: control.select([10_000_000, 25_000_000, 40_000_000, 50_000_000, 200_000_000], 40_000_000),
    outputsExpanded: control.boolean(true)
  },
  render: (h, args, ctx) => {
    switch (args.surface) {
      case "calibration":
        return RsiOnboardingCalibrationCard(h, {
          loopId: "rsi_01JEYcheckout",
          title: "Improve Checkout API Latency",
          targetKind: "codebase",
          baselineFormatted: "142 ms",
          cvBps: 180,
          cvPassed: true,
          nullProbePassed: true,
          confirmHoldoutSealed: true,
          devCaseCount: 24,
          confirmCaseCount: 15,
          vaultCaseCount: 12,
          estimatedCycleUsdMicros: 850_000,
          selectedMonthlyCapUsdMicros: args.capMicros,
          reserveFloorUsdMicros: 5_000_000,
          confidentialityTier: "hardened_os",
          onSelectCapMicros: (nextCap) =>
            ctx.set("capMicros", nextCap as typeof args.capMicros),
          onStartLoop: (cap) => ctx.action("Start RSI Loop", String(cap)),
          onAdjustInChat: ctx.action("Adjust in chat")
        })

      case "promoted":
        return RsiPromotionReceiptCard(h, {
          kind: "promoted",
          loopId: "rsi_01JEYcheckout",
          experimentId: "exp_014",
          title: "Prepared statement cache",
          baselineFormatted: "142 ms",
          championFormatted: "89 ms",
          deltaFormatted: "−37.3%",
          lever: "L-C_repo_code_harness",
          confirmPValueFormatted: "0.004",
          regressionCount: 0,
          marginalSpendUsdMicros: 3_400_000,
          prNumber: 418,
          artifact: sampleOutputs[0],
          onOpenArtifact: (artifact) => ctx.action("Open artifact", artifact.id)
        })

      case "cutoff_paused":
        return RsiPromotionReceiptCard(h, {
          kind: "cutoff_paused",
          loopId: "rsi_01JEYcheckout",
          reasonKind: "monthly_cap",
          thresholdUsdMicros: 40_000_000,
          totalGainsSummary: "142 ms → 89 ms (−37.3%) across 4 wins",
          spentUsdMicros: 40_000_000,
          onRaiseCap: (loopId) => ctx.action("Raise Cap", loopId)
        })

      case "rail_active":
        return RsiChatInfoSection(h, {
          loop: makeStoryLoop("active"),
          outputsExpanded: args.outputsExpanded,
          onTogglePause: (action, loopId) => ctx.action(action, loopId),
          onOpenArtifact: (artifact) => ctx.action("Open output", artifact.id),
          onToggleOutputs: (expanded) => ctx.set("outputsExpanded", expanded)
        })

      case "rail_conserving_85":
        return RsiChatInfoSection(h, {
          loop: makeStoryLoop("conserving_85"),
          outputsExpanded: args.outputsExpanded,
          onTogglePause: (action, loopId) => ctx.action(action, loopId),
          onOpenArtifact: (artifact) => ctx.action("Open output", artifact.id),
          onToggleOutputs: (expanded) => ctx.set("outputsExpanded", expanded)
        })

      case "rail_paused_cutoff":
        return RsiChatInfoSection(h, {
          loop: makeStoryLoop("paused_cutoff"),
          outputsExpanded: args.outputsExpanded,
          onTogglePause: (action, loopId) => ctx.action(action, loopId),
          onRaiseCap: (loopId) => ctx.action("Raise Cap", loopId),
          onOpenArtifact: (artifact) => ctx.action("Open output", artifact.id),
          onToggleOutputs: (expanded) => ctx.set("outputsExpanded", expanded)
        })

      case "rail_empty":
        return RsiChatInfoSection(h, { loop: null })
    }
  },
  stories: {
    OnboardingCalibration: {
      args: { surface: "calibration", capMicros: 40_000_000 },
      play: ({ play, Locator }) =>
        Effect.gen(function*() {
          yield* play.expect(Locator.testId("rsi-onboarding-calibration-card")).toExist()
          yield* play.expect(Locator.testId("rsi-cal-cap-summary")).toHaveText("Monthly cap $40.00")
          yield* play.click(Locator.testId("rsi-cal-cap-50"))
          yield* play.expect(Locator.testId("rsi-cal-cap-summary")).toHaveText("Monthly cap $50.00")
        })
    },
    PromotedReceipt: {
      args: { surface: "promoted" },
      play: ({ play, Locator }) =>
        play.expect(Locator.testId("rsi-receipt-trajectory")).toHaveText("142 ms → 89 ms (−37.3%)")
    },
    CutoffPausedReceipt: {
      args: { surface: "cutoff_paused" },
      play: ({ play, Locator }) =>
        play.expect(Locator.testId("rsi-receipt-cutoff-reason")).toHaveText(
          "Monthly $40.00 cap reached"
        )
    },
    SidebarActive: {
      args: { surface: "rail_active" },
      play: ({ play, Locator }) =>
        play.expect(Locator.testId("rsi-rail-budget-readout")).toHaveText("$14.20 / $40.00")
    },
    SidebarConserving85: {
      args: { surface: "rail_conserving_85" },
      play: ({ play, Locator }) =>
        play.expect(Locator.testId("rsi-rail-budget-meter")).toHaveAttribute(
          "data-budget-tier",
          "conserve_85"
        )
    },
    SidebarPausedCutoff: {
      args: { surface: "rail_paused_cutoff" },
      play: ({ play, Locator }) =>
        play.expect(Locator.testId("rsi-rail-raise-cap-btn")).toExist()
    },
    SidebarEmptyDisclosure: {
      args: { surface: "rail_empty" },
      budget: { words: 0 },
      play: ({ play, Locator }) =>
        play.expect(Locator.testId("rsi-chat-info-section")).toBeAbsent()
    }
  }
})
