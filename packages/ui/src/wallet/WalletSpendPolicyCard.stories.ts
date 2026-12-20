import { Effect } from "effect"
import { control, defineStories } from "../library/story.ts"
import {
  WALLET_AUTO_APPROVE_TIERS,
  WALLET_DAILY_TIERS,
  WALLET_PER_TX_TIERS
} from "./contracts.ts"
import { WalletSpendPolicyCard } from "./WalletSpendPolicyCard.ts"

export default defineStories({
  group: "Patterns",
  title: "WalletSpendPolicyCard",
  tokens: [
    "--oa-surface-1",
    "--oa-surface-2",
    "--oa-hairline",
    "--oa-radius-card",
    "--oa-ink-primary"
  ],
  args: {
    autoApproveMaxSats: control.select([...WALLET_AUTO_APPROVE_TIERS], 0),
    maxSingleSendSats: control.select([...WALLET_PER_TX_TIERS], 100_000),
    dailySpendLimitSats: control.select([...WALLET_DAILY_TIERS], 250_000),
    allowOnchainWithdraw: control.boolean(true),
    spentLast24hSats: control.number(14_200, { min: 0, max: 5_000_000, step: 1_000 }),
    pendingUnknownCount: control.number(0, { min: 0, max: 10, step: 1 }),
    saving: control.boolean(false),
    saved: control.boolean(false)
  },
  render: (h, args, ctx) =>
    WalletSpendPolicyCard(h, {
      key: `${ctx.key}-${args.autoApproveMaxSats}-${args.maxSingleSendSats}-${args.dailySpendLimitSats}-${args.allowOnchainWithdraw}`,
      props: {
        policy: {
          autoApproveMaxSats: args.autoApproveMaxSats,
          maxSingleSendSats: args.maxSingleSendSats,
          dailySpendLimitSats: args.dailySpendLimitSats,
          allowOnchainWithdraw: args.allowOnchainWithdraw
        },
        spentLast24hSats: args.spentLast24hSats,
        pendingUnknownCount: args.pendingUnknownCount,
        saving: args.saving,
        saved: args.saved,
        testId: "story-wallet-policy"
      },
      onEmit: {
        SavedPolicy: ({ policy }) =>
          ctx.action(
            "SavedPolicy",
            `${policy.autoApproveMaxSats}/${policy.maxSingleSendSats}/${policy.dailySpendLimitSats}/${policy.allowOnchainWithdraw ? "onchain" : "no-onchain"}`
          )
      }
    }),
  stories: {
    DefaultAskAlways: {
      args: {
        autoApproveMaxSats: 0,
        maxSingleSendSats: 100_000,
        dailySpendLimitSats: 250_000,
        allowOnchainWithdraw: true,
        spentLast24hSats: 0,
        pendingUnknownCount: 0,
        saved: false
      },
      play: ({ play, Locator }) =>
        Effect.gen(function*() {
          yield* play.expect(Locator.testId("story-wallet-policy-save")).toHaveAttribute(
            "aria-disabled",
            "true"
          )
          yield* play.click(Locator.testId("story-wallet-policy-onchain-switch"))
          yield* play.click(Locator.testId("story-wallet-policy-save"))
          yield* play.expect(Locator.testId("library-story")).toHaveAttribute(
            "data-last-action",
            "SavedPolicy 0/100000/250000/no-onchain"
          )
        })
    },
    AgentAllowance: {
      args: {
        autoApproveMaxSats: 5_000,
        maxSingleSendSats: 50_000,
        dailySpendLimitSats: 250_000,
        allowOnchainWithdraw: false,
        spentLast24hSats: 38_500,
        pendingUnknownCount: 0,
        saved: true
      }
    },
    NearDailyCap: {
      args: {
        autoApproveMaxSats: 1_000,
        maxSingleSendSats: 100_000,
        dailySpendLimitSats: 250_000,
        allowOnchainWithdraw: true,
        spentLast24hSats: 228_400,
        pendingUnknownCount: 2,
        saved: false
      }
    }
  },
  budget: { words: 45 }
})
