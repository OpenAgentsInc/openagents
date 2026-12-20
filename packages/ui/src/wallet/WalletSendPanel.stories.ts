import { Effect } from "effect"
import { control, defineStories } from "../library/story.ts"
import {
  DEFAULT_WALLET_SPEND_POLICY_VIEW,
  type OnchainConfirmationSpeed,
  type WalletSendQuoteView
} from "./contracts.ts"
import { WalletSendPanel } from "./WalletSendPanel.ts"

const SAMPLE_LIGHTNING_DEST =
  "lnbc125u1pn4q8k2pp5x8s7d9f2g4h6j8k0l2m4n6p8q0r2s4t6u8v0w2x4y6z8"
const SAMPLE_ONCHAIN_DEST = "bc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh"
const SAMPLE_SPARK_DEST =
  "sp1pgss88y6r3m9v4x7c2k5n8q1t6w0z3b5d7f9h2j4l6n8p0r2t4v6x8z0a2c4e6g8j"

const SAMPLE_LIGHTNING_QUOTE: WalletSendQuoteView = {
  destination: SAMPLE_LIGHTNING_DEST,
  destinationKind: "bolt11",
  amountSats: 12_500,
  feeSats: 12,
  totalSats: 12_512,
  isOnchain: false,
  policyEvaluation: {
    allowed: true,
    requiresInteractiveApproval: false,
    spentLast24hSats: 18_000,
    remainingDailySats: 232_000,
    policy: DEFAULT_WALLET_SPEND_POLICY_VIEW
  }
}

const SAMPLE_ONCHAIN_QUOTE: WalletSendQuoteView = {
  destination: SAMPLE_ONCHAIN_DEST,
  destinationKind: "bitcoin_onchain",
  amountSats: 50_000,
  feeSats: 980,
  totalSats: 50_980,
  isOnchain: true,
  confirmationSpeed: "medium",
  onchainFeeQuote: {
    slowSats: 420,
    mediumSats: 980,
    fastSats: 1_850
  },
  policyEvaluation: {
    allowed: true,
    requiresInteractiveApproval: true,
    spentLast24hSats: 18_000,
    remainingDailySats: 232_000,
    policy: DEFAULT_WALLET_SPEND_POLICY_VIEW
  }
}

const SAMPLE_EXCEEDED_QUOTE: WalletSendQuoteView = {
  destination: SAMPLE_LIGHTNING_DEST,
  destinationKind: "bolt11",
  amountSats: 12_500,
  feeSats: 340,
  totalSats: 12_840,
  isOnchain: false,
  maxApprovedTotalSats: 12_520,
  maxApprovedFeeSats: 20,
  quoteExceeded: true,
  policyEvaluation: {
    allowed: false,
    requiresInteractiveApproval: true,
    spentLast24hSats: 18_000,
    remainingDailySats: 232_000,
    policy: DEFAULT_WALLET_SPEND_POLICY_VIEW,
    code: "quote_exceeded",
    reason: "Fee rose above quote. Requote to send."
  }
}

type SendScenario = "lightning" | "onchain" | "exceeded" | "confirmed"

const resolveScenario = (
  scenario: SendScenario
): {
  readonly destination: string
  readonly amount: string
  readonly speed: OnchainConfirmationSpeed
  readonly quote: WalletSendQuoteView | null
  readonly sentPaymentId: string | null
} => {
  switch (scenario) {
    case "lightning":
      return {
        destination: SAMPLE_LIGHTNING_DEST,
        amount: "12,500",
        speed: "medium",
        quote: SAMPLE_LIGHTNING_QUOTE,
        sentPaymentId: null
      }
    case "onchain":
      return {
        destination: SAMPLE_ONCHAIN_DEST,
        amount: "50,000",
        speed: "medium",
        quote: SAMPLE_ONCHAIN_QUOTE,
        sentPaymentId: null
      }
    case "exceeded":
      return {
        destination: SAMPLE_LIGHTNING_DEST,
        amount: "12,500",
        speed: "medium",
        quote: SAMPLE_EXCEEDED_QUOTE,
        sentPaymentId: null
      }
    case "confirmed":
      return {
        destination: SAMPLE_LIGHTNING_DEST,
        amount: "12,500",
        speed: "medium",
        quote: SAMPLE_LIGHTNING_QUOTE,
        sentPaymentId: "pay_01j9k8m4x7v2p6q3r5t8w0y1z2"
      }
  }
}

export default defineStories({
  group: "Patterns",
  title: "WalletSendPanel",
  covers: ["WalletSendPanel"],
  status: "stable",
  budget: { words: 45 },
  args: {
    scenario: control.select(["lightning", "onchain", "exceeded", "confirmed"], "lightning"),
    busy: control.boolean(false),
    sending: control.boolean(false)
  },
  render: (h, args, ctx) => {
    const config = resolveScenario(args.scenario)
    return WalletSendPanel(h, {
      key: `${ctx.key}-wallet-send-${args.scenario}`,
      props: {
        initialDestination: config.destination,
        initialAmount: config.amount,
        initialSpeed: config.speed,
        quote: config.quote,
        busy: args.busy,
        sending: args.sending,
        sentPaymentId: config.sentPaymentId,
        testId: "wallet-send-panel"
      },
      onEmit: {
        RequestedQuote: ({ confirmationSpeed, amountSats }) =>
          ctx.action("RequestedQuote", `${confirmationSpeed}:${amountSats ?? "invoice"}`),
        RequestedConfirmSend: ({ amountSats, maxApprovedFeeSats }) =>
          ctx.action("RequestedConfirmSend", `${amountSats}+${maxApprovedFeeSats}`),
        RequestedReset: () => ctx.action("RequestedReset")
      }
    })
  },
  stories: {
    LightningQuote: {
      args: { scenario: "lightning" },
      play: ({ play, Locator }) =>
        Effect.gen(function*() {
          yield* play.expect(Locator.testId("wallet-send-panel")).toExist()
          yield* play
            .expect(Locator.testId("wallet-send-panel-dest-kind"))
            .toHaveText("Lightning invoice")
          yield* play.click(Locator.testId("wallet-send-panel-confirm"))
          yield* play
            .expect(Locator.testId("library-story"))
            .toHaveAttribute("data-last-action", "RequestedConfirmSend 12500+12")
          yield* play.type(
            Locator.testId("wallet-send-panel-destination"),
            SAMPLE_SPARK_DEST
          )
          yield* play
            .expect(Locator.testId("wallet-send-panel-dest-kind"))
            .toHaveText("Spark")
          yield* play.type(
            Locator.testId("wallet-send-panel-destination"),
            SAMPLE_ONCHAIN_DEST
          )
          yield* play
            .expect(Locator.testId("wallet-send-panel-dest-kind"))
            .toHaveText("On-chain")
          yield* play.expect(Locator.testId("wallet-send-panel-speed")).toExist()
        })
    },
    OnchainFeeSpeeds: {
      args: { scenario: "onchain" }
    },
    QuoteExceededGuard: {
      args: { scenario: "exceeded" },
      play: ({ play, Locator }) =>
        Effect.gen(function*() {
          yield* play.expect(Locator.testId("wallet-send-panel-quote-exceeded")).toExist()
          yield* play.click(Locator.testId("wallet-send-panel-review"))
          yield* play
            .expect(Locator.testId("library-story"))
            .toHaveAttribute("data-last-action", "RequestedQuote medium:12500")
        })
    },
    ConfirmedReceipt: {
      args: { scenario: "confirmed" }
    }
  }
})
