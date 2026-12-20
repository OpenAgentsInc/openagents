import { Effect } from "effect"
import { control, defineStories } from "../library/story.ts"
import type { WalletPaymentItemView } from "./contracts.ts"
import { WalletHistoryList } from "./WalletHistoryList.ts"

const FIXED_NOW_MS = 1_765_200_000_000
const FIXED_NOW_SEC = Math.floor(FIXED_NOW_MS / 1000)

const MIXED_PAYMENTS: ReadonlyArray<WalletPaymentItemView> = [
  {
    id: "pay_spark_01j9k8m4x7v2p6q3r5t8w0y1",
    direction: "receive",
    status: "completed",
    amountSats: 12_500,
    feeSats: 0,
    timestamp: FIXED_NOW_SEC - 240,
    method: "spark",
    royaltySource: "trace_sale",
    description: "Trace 408 royalty"
  },
  {
    id: "pay_ln_02j9k8m4x7v2p6q3r5t8w0y2",
    direction: "send",
    status: "completed",
    amountSats: 4_200,
    feeSats: 12,
    timestamp: FIXED_NOW_SEC - 1_320,
    method: "lightning",
    description: "Inference top-up"
  },
  {
    id: "pay_btc_03j9k8m4x7v2p6q3r5t8w0y3",
    direction: "send",
    status: "pending",
    amountSats: 50_000,
    feeSats: 980,
    timestamp: FIXED_NOW_SEC - 3_900,
    method: "onchain",
    txId: "9b8c7d6e5f4a3b2c1d0e9f8a7b6c5d4e3f2a1b0c9d8e7f6a5b4c3d2e1f0a9b8c"
  },
  {
    id: "pay_x402_04j9k8m4x7v2p6q3r5t8w0y4",
    direction: "receive",
    status: "completed",
    amountSats: 850,
    feeSats: 0,
    timestamp: FIXED_NOW_SEC - 10_800,
    method: "spark",
    royaltySource: "x402"
  }
]

const PENDING_TIMEOUT_PAYMENTS: ReadonlyArray<WalletPaymentItemView> = [
  {
    id: "pay_timeout_01j9k8m4x7v2p6q3r5t8",
    direction: "send",
    status: "pending_unknown",
    amountSats: 15_000,
    feeSats: 0,
    timestamp: FIXED_NOW_SEC - 120,
    method: "lightning",
    idempotencyUuid: "7a8b9c0d-1e2f-4a3b-8c4d-5e6f7a8b9c0d",
    description: "Awaiting route settle"
  },
  {
    id: "pay_withdraw_02j9k8m4x7v2p6q3r5t8",
    direction: "send",
    status: "pending",
    amountSats: 80_000,
    feeSats: 640,
    timestamp: FIXED_NOW_SEC - 1_080,
    method: "withdraw",
    txId: "1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b1c2d3e4f5a6b7c8d9e0f1a2b"
  }
]

type HistoryMode = "mixed" | "timeout" | "empty"

const resolvePayments = (mode: HistoryMode): ReadonlyArray<WalletPaymentItemView> => {
  switch (mode) {
    case "mixed":
      return MIXED_PAYMENTS
    case "timeout":
      return PENDING_TIMEOUT_PAYMENTS
    case "empty":
      return []
  }
}

export default defineStories({
  group: "Patterns",
  title: "WalletHistoryList",
  covers: ["WalletHistoryList"],
  status: "stable",
  budget: { words: 45 },
  args: {
    mode: control.select(["mixed", "timeout", "empty"], "mixed")
  },
  render: (h, args, ctx) =>
    WalletHistoryList(h, {
      key: `${ctx.key}-wallet-history-${args.mode}`,
      props: {
        payments: resolvePayments(args.mode),
        initialFilter: args.mode === "timeout" ? "pending" : "all",
        nowMs: FIXED_NOW_MS,
        testId: "wallet-history-list"
      },
      onEmit: {
        CopiedReference: ({ value }) => ctx.action("CopiedReference", value.slice(0, 14))
      }
    }),
  stories: {
    MixedRails: {
      args: { mode: "mixed" },
      play: ({ play, Locator }) =>
        Effect.gen(function*() {
          yield* play.expect(Locator.testId("wallet-history-list")).toExist()
          yield* play
            .expect(
              Locator.testId("wallet-history-list-row-pay_spark_01j9k8m4x7v2p6q3r5t8w0y1")
            )
            .toExist()
          yield* play.click(Locator.testId("wallet-history-list-filter-pending"))
          yield* play
            .expect(Locator.testId("wallet-history-list"))
            .toHaveAttribute("data-filter", "pending")
          yield* play.click(
            Locator.testId("wallet-history-list-toggle-pay_btc_03j9k8m4x7v2p6q3r5t8w0y3")
          )
          yield* play
            .expect(
              Locator.testId("wallet-history-list-detail-pay_btc_03j9k8m4x7v2p6q3r5t8w0y3")
            )
            .toExist()
          yield* play.click(
            Locator.testId("wallet-history-list-copy-pay_btc_03j9k8m4x7v2p6q3r5t8w0y3")
          )
          yield* play
            .expect(
              Locator.testId("wallet-history-list-copy-pay_btc_03j9k8m4x7v2p6q3r5t8w0y3")
            )
            .toHaveAttribute("data-copied", "true")
          yield* play
            .expect(Locator.testId("library-story"))
            .toHaveAttribute(
              "data-last-action",
              "CopiedReference 9b8c7d6e5f4a3b"
            )
        })
    },
    PendingTimeout: {
      args: { mode: "timeout" }
    },
    Empty: {
      args: { mode: "empty" }
    }
  }
})
