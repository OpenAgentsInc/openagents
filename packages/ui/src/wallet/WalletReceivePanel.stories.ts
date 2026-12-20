import { Effect } from "effect"
import { control, defineStories } from "../library/story.ts"
import type { WalletReceiveMethod, WalletReceiveResultView } from "./contracts.ts"
import { WalletReceivePanel } from "./WalletReceivePanel.ts"

const SAMPLE_LIGHTNING_RESULT: WalletReceiveResultView = {
  method: "lightning",
  paymentRequest:
    "lnbc100u1pn4q8k2pp5x8s7d9f2g4h6j8k0l2m4n6p8q0r2s4t6u8v0w2x4y6z8a0b2c4sdqqcqzzsxqyz5vqsp5k8m3n7p9q2r4s6t8u0v2w4x6y8z0a2c4e6g8j0l2n4p6q9qyyssq4t6u8v0w2x4y6z8",
  feeSats: 0,
  amountSats: 10_000,
  description: "Trace payout"
}

const SAMPLE_SPARK_RESULT: WalletReceiveResultView = {
  method: "spark",
  paymentRequest:
    "sp1pgss88y6r3m9v4x7c2k5n8q1t6w0z3b5d7f9h2j4l6n8p0r2t4v6x8z0a2c4e6g8j",
  feeSats: 0,
  amountSats: 25_000
}

const SAMPLE_ONCHAIN_RESULT: WalletReceiveResultView = {
  method: "onchain",
  paymentRequest: "bc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh",
  feeSats: 280
}

const resolveReceiveResult = (
  mode: "lightning" | "spark" | "onchain" | "empty"
): WalletReceiveResultView | null => {
  switch (mode) {
    case "lightning":
      return SAMPLE_LIGHTNING_RESULT
    case "spark":
      return SAMPLE_SPARK_RESULT
    case "onchain":
      return SAMPLE_ONCHAIN_RESULT
    case "empty":
      return null
  }
}

const resolveInitialMethod = (
  mode: "lightning" | "spark" | "onchain" | "empty"
): WalletReceiveMethod => (mode === "empty" ? "lightning" : mode)

export default defineStories({
  group: "Patterns",
  title: "WalletReceivePanel",
  covers: ["WalletReceivePanel"],
  status: "stable",
  budget: { words: 45 },
  args: {
    mode: control.select(["lightning", "spark", "onchain", "empty"], "lightning"),
    busy: control.boolean(false)
  },
  render: (h, args, ctx) =>
    WalletReceivePanel(h, {
      key: `${ctx.key}-wallet-receive-${args.mode}`,
      props: {
        initialMethod: resolveInitialMethod(args.mode),
        receiveResult: resolveReceiveResult(args.mode),
        busy: args.busy,
        testId: "wallet-receive-panel"
      },
      onEmit: {
        ChangedMethod: ({ method }) => ctx.action("ChangedMethod", method),
        RequestedGenerate: ({ method, amountSats }) =>
          ctx.action("RequestedGenerate", `${method}:${amountSats ?? "any"}`),
        CopiedRequest: ({ paymentRequest }) =>
          ctx.action("CopiedRequest", paymentRequest.slice(0, 12))
      }
    }),
  stories: {
    LightningInvoice: {
      args: { mode: "lightning" },
      play: ({ play, Locator }) =>
        Effect.gen(function*() {
          yield* play.expect(Locator.testId("wallet-receive-panel")).toExist()
          yield* play.expect(Locator.testId("wallet-receive-panel-qr-svg")).toExist()
          yield* play.click(Locator.testId("wallet-receive-panel-rail-spark"))
          yield* play
            .expect(Locator.testId("wallet-receive-panel"))
            .toHaveAttribute("data-method", "spark")
          yield* play
            .expect(Locator.testId("library-story"))
            .toHaveAttribute("data-last-action", "ChangedMethod spark")
          yield* play.click(Locator.testId("wallet-receive-panel-copy"))
          yield* play
            .expect(Locator.testId("wallet-receive-panel-copy"))
            .toHaveAttribute("data-copied", "true")
          yield* play
            .expect(Locator.testId("library-story"))
            .toHaveAttribute(
              "data-last-action",
              `CopiedRequest ${SAMPLE_LIGHTNING_RESULT.paymentRequest.slice(0, 12)}`
            )
        })
    },
    SparkAddress: {
      args: { mode: "spark" }
    },
    OnchainAddress: {
      args: { mode: "onchain" }
    },
    EmptyForm: {
      args: { mode: "empty" },
      play: ({ play, Locator }) =>
        Effect.gen(function*() {
          yield* play.expect(Locator.testId("wallet-receive-panel")).toExist()
          yield* play.type(Locator.testId("wallet-receive-panel-amount"), "10,000")
          yield* play.click(Locator.testId("wallet-receive-panel-generate"))
          yield* play
            .expect(Locator.testId("library-story"))
            .toHaveAttribute("data-last-action", "RequestedGenerate lightning:10000")
        })
    }
  }
})
