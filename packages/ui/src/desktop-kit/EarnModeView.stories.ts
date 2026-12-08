import { control, defineStories } from "../library/story.ts"
import { EarnModeView, type EarnModeClassItem } from "./EarnModeView.ts"

const sampleClasses = (
  allActive: boolean,
  tierLabel: string
): ReadonlyArray<EarnModeClassItem> => [
  {
    xpClass: "pirate",
    label: "Pirate",
    level: 3,
    xp: 540,
    enabled: true
  },
  {
    xpClass: "pylon",
    label: "Pylon",
    level: 2,
    xp: 320,
    enabled: true,
    postureLabel: tierLabel
  },
  {
    xpClass: "wizard",
    label: "Wizard",
    level: 1,
    xp: 150,
    enabled: allActive
  },
  {
    xpClass: "rogue",
    label: "Rogue",
    level: 1,
    xp: 120,
    enabled: false
  },
  {
    xpClass: "builder",
    label: "Builder",
    level: 2,
    xp: 290,
    enabled: true
  }
]

export default defineStories({
  group: "Patterns",
  title: "EarnModeView",
  covers: ["EarnModeView"],
  spec: "DESIGN-BIBLE.md#part-5-screens",
  status: "stable",
  layout: "fill",
  tokens: [
    "--oa-void",
    "--oa-surface-1",
    "--oa-hairline",
    "--oa-hairline-subtle",
    "--oa-ink-primary",
    "--oa-ink-muted",
    "--oa-sem-ok",
    "--oa-sem-warn"
  ],
  args: {
    state: control.select(["idle", "active", "claimable", "bare-metal", "error"], "active"),
    loading: control.boolean(false)
  },
  render: (h, args, ctx) => {
    const enabled = args.state !== "idle"
    const isClaimable = args.state === "claimable"
    const isBare = args.state === "bare-metal"
    const verifiedTier = isBare
      ? "measured-bare-metal"
      : args.state === "idle"
        ? "open"
        : "hardened-os"
    const tierLabel = isBare ? "Tier 3" : args.state === "idle" ? "Tier 1" : "Tier 2"

    return h.div.style({ padding: "24px 16px" }).children(
      EarnModeView(h, {
        enabled,
        mode: isBare ? "overnight_bare" : "both_me_first",
        overallLevel: enabled ? 5 : 1,
        totalXp: enabled ? 1420 : 120,
        nextLevelThresholdXp: enabled ? 1469 : 282,
        progressRatio: enabled ? 0.86 : 0.11,
        todayCreditsFormatted: enabled ? "$4.20" : "$0.00",
        balanceFormatted: "$12.40",
        claimableFormatted: isClaimable ? "$5.00" : null,
        verifiedTier,
        hoursLabel: isBare ? "22-06 UTC" : "00-24 UTC",
        linkedKeyPrefix: "62fb3991b705",
        classes: sampleClasses(isBare, tierLabel),
        loading: args.loading,
        notice: isClaimable
          ? "Verified rewards are ready to claim."
          : isBare
            ? "Overnight bare schedule armed for tonight."
            : null,
        error: args.state === "error" ? "Could not reach local device check." : null,
        onStart: ctx.set("state", "active"),
        onPause: ctx.set("state", "idle"),
        onClaimCredits: ctx.set("state", "active"),
        onToggleClass: (xpClass, checked) => ctx.action(`Toggle ${xpClass}:${checked}`),
        onRunDoctor: ctx.action("Check device")
      })
    )
  },
  stories: {
    Active: {
      args: { state: "active" },
      play: ({ play, Locator }) => play.expect(Locator.testId("earn-mode-kpi-strip")).toExist()
    },
    Idle: {
      args: { state: "idle" },
      play: ({ play, Locator }) => play.expect(Locator.testId("earn-mode-primary-cta")).toExist()
    },
    Claimable: {
      args: { state: "claimable" },
      play: ({ play, Locator }) => play.expect(Locator.testId("earn-mode-notice")).toExist()
    },
    BareMetalTier: {
      args: { state: "bare-metal" },
      play: ({ play, Locator }) => play.expect(Locator.testId("earn-mode-tier-pill")).toExist()
    },
    Error: {
      args: { state: "error" },
      play: ({ play, Locator }) => play.expect(Locator.testId("earn-mode-error")).toExist()
    }
  }
})
