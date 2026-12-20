import { Effect } from "effect"
import { control, defineStories } from "../library/story.ts"
import type { WalletSendApprovalView } from "./contracts.ts"
import { WalletSendApprovalCard } from "./WalletSendApprovalCard.ts"

const LIGHTNING_REQUEST: WalletSendApprovalView = {
  destination:
    "lnbc125u1pns8x2qpp5k8j9m4n2v7c6x5z4l3k2j1h0g9f8d7s6a5p4o3i2u1y0t9r8e7w6q5s4d3f2g1h",
  destinationKind: "bolt11",
  amountSats: 12_500,
  feeSats: 18,
  totalSats: 12_518,
  method: "bolt11",
  memo: "x402 compute invoice",
  reason: "Exceeds 5,000 sats auto-approve cap.",
  agentName: "Psionic Code",
  spentLast24hSats: 54_000,
  dailySpendLimitSats: 250_000
}

const ONCHAIN_REQUEST: WalletSendApprovalView = {
  destination: "bc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh",
  destinationKind: "bitcoin_onchain",
  amountSats: 45_000,
  feeSats: 640,
  totalSats: 45_640,
  method: "bitcoin_onchain",
  memo: "Treasury withdrawal",
  reason: "Exceeds 5,000 sats auto-approve cap.",
  agentName: "Treasury agent",
  spentLast24hSats: 72_000,
  dailySpendLimitSats: 250_000
}

export default defineStories({
  group: "Patterns",
  title: "WalletSendApprovalCard",
  tokens: [
    "--oa-surface-0",
    "--oa-surface-1",
    "--oa-hairline",
    "--oa-radius-card",
    "--oa-ink-primary"
  ],
  args: {
    rail: control.select(["lightning", "onchain"], "lightning"),
    busy: control.boolean(false),
    decision: control.select(["pending", "approved", "denied"], "pending")
  },
  render: (h, args, ctx) =>
    WalletSendApprovalCard(h, {
      key: `${ctx.key}-${args.rail}-${args.decision}`,
      props: {
        request: args.rail === "onchain" ? ONCHAIN_REQUEST : LIGHTNING_REQUEST,
        busy: args.busy,
        decision: args.decision,
        testId: "story-wallet-approval"
      },
      onEmit: {
        Approved: ({ totalSats, feeSats }) =>
          ctx.action("Approved", `${totalSats}:${feeSats}`),
        Denied: () => ctx.action("Denied")
      }
    }),
  stories: {
    PendingLightning: {
      args: { rail: "lightning", decision: "pending", busy: false },
      play: ({ play, Locator }) =>
        Effect.gen(function*() {
          yield* play.click(Locator.testId("story-wallet-approval-approve"))
          yield* play.expect(Locator.testId("library-story")).toHaveAttribute(
            "data-last-action",
            "Approved 12518:18"
          )
          yield* play.expect(Locator.testId("story-wallet-approval-status")).toHaveAttribute(
            "data-decision",
            "approved"
          )
        })
    },
    PendingOnchain: {
      args: { rail: "onchain", decision: "pending", busy: false },
      play: ({ play, Locator }) =>
        Effect.gen(function*() {
          yield* play.click(Locator.testId("story-wallet-approval-deny"))
          yield* play.expect(Locator.testId("library-story")).toHaveAttribute(
            "data-last-action",
            "Denied"
          )
          yield* play.expect(Locator.testId("story-wallet-approval-status")).toHaveAttribute(
            "data-decision",
            "denied"
          )
        })
    },
    Approved: {
      args: { rail: "lightning", decision: "approved", busy: false }
    },
    Denied: {
      args: { rail: "onchain", decision: "denied", busy: false }
    }
  },
  budget: { words: 45 }
})
