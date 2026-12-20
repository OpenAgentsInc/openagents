import { Effect } from "effect"
import { control, defineStories } from "../library/story.ts"
import {
  DEFAULT_WALLET_SPEND_POLICY_VIEW,
  type WalletCustodyBackend,
  type WalletNetwork,
  type WalletStatusView
} from "./contracts.ts"
import { WalletBalanceCard } from "./WalletBalanceCard.ts"

const SAMPLE_NPUB =
  "npub1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq2s9q3k"

const makeStatus = (args: {
  readonly balanceSats: number
  readonly network: WalletNetwork
  readonly storageBackend: WalletCustodyBackend
  readonly connected: boolean
  readonly syncing: boolean
}): WalletStatusView => ({
  initialized: true,
  connected: args.connected,
  syncing: args.syncing,
  network: args.network,
  balanceSats: args.balanceSats,
  sparkAddress: "sp1pgss88x79h7f3h6w7h9q2j4l5m6n7p8q9r0s1t2u3v4w5x6y7z",
  npub: SAMPLE_NPUB,
  pubkeyHex: "0000000000000000000000000000000000000000000000000000000000000001",
  storageBackend: args.storageBackend,
  lastSyncedAtMs: 1_765_200_000_000,
  policy: DEFAULT_WALLET_SPEND_POLICY_VIEW,
  spentLast24hSats: 15_000,
  remainingDailySats: 235_000
})

export default defineStories({
  group: "Patterns",
  title: "WalletBalanceCard",
  covers: ["WalletBalanceCard"],
  status: "stable",
  budget: { words: 35 },
  args: {
    balanceSats: control.number(42_500, { min: 0, step: 1_000 }),
    network: control.select(["mainnet", "regtest"] as const, "mainnet"),
    storageBackend: control.select(["keychain", "file", "env"] as const, "keychain"),
    connected: control.boolean(true),
    syncing: control.boolean(false)
  },
  render: (h, args, ctx) =>
    WalletBalanceCard(h, {
      key: `${ctx.key}-wallet-balance-card`,
      props: {
        status: makeStatus(args)
      },
      onEmit: {
        RequestedSync: () => ctx.action("Sync"),
        RequestedReceive: () => ctx.action("Receive"),
        RequestedSend: () => ctx.action("Send"),
        CopiedNpub: ({ npub }) => ctx.action("Copy", npub)
      }
    }),
  stories: {
    Mainnet: {
      args: {
        balanceSats: 42_500,
        network: "mainnet",
        storageBackend: "keychain",
        connected: true,
        syncing: false
      },
      play: ({ play, Locator }) =>
        Effect.gen(function* () {
          yield* play.expect(Locator.testId("wallet-balance-card")).toExist()
          yield* play.click(Locator.testId("wallet-balance-card-receive"))
          yield* play
            .expect(Locator.testId("library-story"))
            .toHaveAttribute("data-last-action", "Receive")
          yield* play.click(Locator.testId("wallet-balance-card-send"))
          yield* play
            .expect(Locator.testId("library-story"))
            .toHaveAttribute("data-last-action", "Send")
          yield* play.click(Locator.testId("wallet-balance-card-sync"))
          yield* play
            .expect(Locator.testId("library-story"))
            .toHaveAttribute("data-last-action", "Sync")
          yield* play.click(Locator.testId("wallet-balance-card-copy-npub"))
          yield* play
            .expect(Locator.testId("library-story"))
            .toHaveAttribute("data-last-action", `Copy ${SAMPLE_NPUB}`)
          yield* play
            .expect(Locator.testId("wallet-balance-card-copy-npub"))
            .toHaveAttribute("data-copied", "")
        })
    },
    RegtestSyncing: {
      args: {
        balanceSats: 1_250_000,
        network: "regtest",
        storageBackend: "env",
        connected: true,
        syncing: true
      }
    },
    EncryptedFile: {
      args: {
        balanceSats: 88_000,
        network: "mainnet",
        storageBackend: "file",
        connected: false,
        syncing: false
      }
    }
  }
})
