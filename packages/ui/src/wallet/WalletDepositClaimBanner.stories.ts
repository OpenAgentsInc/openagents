import { Effect } from "effect"
import { control, defineStories } from "../library/story.ts"
import type { WalletUnclaimedDepositView } from "./contracts.ts"
import { WalletDepositClaimBanner } from "./WalletDepositClaimBanner.ts"

const DEPOSIT_ONE: WalletUnclaimedDepositView = {
  txid: "a1b2c3d4e5f60718293a4b5c6d7e8f90123456789abcdef0123456789abcdef0",
  vout: 0,
  amountSats: 50_000
}

const DEPOSIT_TWO: WalletUnclaimedDepositView = {
  txid: "f0e1d2c3b4a5968778695a4b3c2d1e0f9876543210fedcba9876543210fedcba",
  vout: 1,
  amountSats: 25_000,
  claimError: "Fee cap exceeded"
}

const DEPOSIT_ONE_KEY = `${DEPOSIT_ONE.txid}:${DEPOSIT_ONE.vout}`

export default defineStories({
  group: "Patterns",
  title: "WalletDepositClaimBanner",
  covers: ["WalletDepositClaimBanner"],
  status: "stable",
  budget: { words: 40 },
  args: {
    variant: control.select(["single", "multiple", "claiming"] as const, "single")
  },
  render: (h, args, ctx) => {
    const deposits =
      args.variant === "single" ? [DEPOSIT_ONE] : [DEPOSIT_ONE, DEPOSIT_TWO]
    const claimingKey = args.variant === "claiming" ? DEPOSIT_ONE_KEY : null
    return WalletDepositClaimBanner(h, {
      key: `${ctx.key}-wallet-deposit-claim-banner`,
      props: {
        deposits,
        claimingKey
      },
      onEmit: {
        RequestedClaim: ({ txid, vout }) => ctx.action("Claim", `${txid}:${vout}`),
        RequestedClaimAll: () => ctx.action("ClaimAll")
      }
    })
  },
  stories: {
    SingleDeposit: {
      args: { variant: "single" },
      play: ({ play, Locator }) =>
        Effect.gen(function* () {
          yield* play.expect(Locator.testId("wallet-deposit-claim-banner")).toExist()
          yield* play.click(
            Locator.testId(`wallet-deposit-claim-banner-claim-${DEPOSIT_ONE_KEY}`)
          )
          yield* play
            .expect(Locator.testId("library-story"))
            .toHaveAttribute("data-last-action", `Claim ${DEPOSIT_ONE_KEY}`)
          yield* play
            .expect(
              Locator.testId(`wallet-deposit-claim-banner-claim-${DEPOSIT_ONE_KEY}`)
            )
            .toHaveAttribute("data-claimed", "")
        })
    },
    MultipleWithError: {
      args: { variant: "multiple" }
    },
    Claiming: {
      args: { variant: "claiming" }
    }
  }
})
