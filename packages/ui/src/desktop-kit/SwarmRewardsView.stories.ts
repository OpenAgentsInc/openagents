import { control, defineStories } from "../library/story.ts"
import {
  SwarmRewardsView,
  type SwarmRewardsGrantItem,
  type SwarmRewardsQuestItem
} from "./SwarmRewardsView.ts"

const baseQuests = (awardedFirst: boolean): ReadonlyArray<SwarmRewardsQuestItem> => [
  {
    questId: "swarm.deepseek-v3.2026-w50",
    title: "DeepSeek-V3.1 Q4_K_M",
    btmh: "11".repeat(32),
    awardXp: 180,
    passCount: awardedFirst ? 2 : 0,
    minPasses: 2,
    awarded: awardedFirst
  },
  {
    questId: "swarm.qwen4.2026-w50",
    title: "Qwen4-35B-A3B Q4_K_M",
    btmh: "d30bc8b84bbc05d88bded31c856bb75260608c24f26e2ef253946a7f351ffa6c",
    awardXp: 180,
    passCount: 0,
    minPasses: 2,
    awarded: false
  },
  {
    questId: "swarm.inkling2.2026-w50",
    title: "Inkling-2-Mini IQ4_NL",
    btmh: "d42ed89f2fcc53c10eb110b9f240b3a651f45c0ecf316181e31a040a73744727",
    awardXp: 120,
    passCount: 0,
    minPasses: 2,
    awarded: false
  },
  {
    questId: "swarm.parakeet.2026-w50",
    title: "Parakeet TDT",
    btmh: "c45e82eef22177cd4689736b18cb45291bb85217a07074e5de390fe24843d899",
    awardXp: 60,
    passCount: 0,
    minPasses: 2,
    awarded: false
  }
]

const claimedGrants: ReadonlyArray<SwarmRewardsGrantItem> = [
  {
    grantId: "swarm_xp:milestone:first_verified_seed:demo",
    title: "First Verified Seed",
    amountFormatted: "$2.00",
    expiryLabel: "30 days",
    revoked: false
  },
  {
    grantId: "swarm_xp:epoch:2026-W50:demo",
    title: "Weekly stipend",
    amountFormatted: "$3.00",
    expiryLabel: "30 days",
    revoked: false
  }
]

export default defineStories({
  group: "Patterns",
  title: "SwarmRewardsView",
  covers: ["SwarmRewardsView"],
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
    state: control.select(["unlinked", "linked", "claimable", "claimed", "error"], "claimable"),
    loading: control.boolean(false)
  },
  render: (h, args, ctx) => {
    const isLinked = args.state !== "unlinked"
    const hasAward = args.state === "claimable" || args.state === "claimed"
    const isClaimed = args.state === "claimed"
    const isClaimable = args.state === "claimable"
    return h.div.style({ padding: "24px 16px" }).children(
      SwarmRewardsView(h, {
        epoch: "2026-W50",
        level: hasAward ? 1 : 0,
        totalXp: hasAward ? 180 : 0,
        nextLevelThresholdXp: hasAward ? 282 : 100,
        progressRatio: hasAward ? 0.44 : 0,
        balanceFormatted: isClaimed ? "$5.00" : "$0.00",
        claimableFormatted: isClaimable ? "$5.00" : null,
        monthlyEarnedFormatted: isClaimed ? "$5.00" : "$0.00",
        monthlyCapFormatted: "$25.00",
        linkedKeyPrefix: isLinked ? "62fb3991b705" : null,
        verifiedAwardsCount: hasAward ? 1 : 0,
        quests: baseQuests(hasAward),
        grants: isClaimed ? claimedGrants : [],
        loading: args.loading,
        notice:
          args.state === "linked"
            ? "Seeder key linked to this machine."
            : args.state === "claimable"
              ? "Check passed and earned 180 XP."
              : args.state === "claimed"
                ? "Granted $5.00 in Pro credits for 30 days."
                : null,
        error: args.state === "error" ? "Could not reach rewards verifier." : null,
        onLinkKey: ctx.set("state", "linked"),
        onVerifyQuest: () => ctx.set("state", "claimable"),
        onClaimCredits: ctx.set("state", "claimed"),
        onRefresh: ctx.action("Refresh")
      })
    )
  },
  stories: {
    Claimable: {
      args: { state: "claimable" },
      play: ({ play, Locator }) => play.expect(Locator.testId("swarm-xp-claim-btn")).toExist()
    },
    Claimed: {
      args: { state: "claimed" },
      play: ({ play, Locator }) => play.expect(Locator.testId("swarm-xp-grants-section")).toExist()
    },
    Unlinked: {
      args: { state: "unlinked" },
      play: ({ play, Locator }) => play.expect(Locator.testId("swarm-xp-link-btn")).toExist()
    },
    Linked: {
      args: { state: "linked" },
      play: ({ play, Locator }) => play.expect(Locator.testId("swarm-xp-verify-btn")).toExist()
    },
    Error: {
      args: { state: "error" },
      play: ({ play, Locator }) => play.expect(Locator.testId("swarm-xp-error")).toExist()
    }
  }
})
