import { Effect } from "effect"
import { control, defineStories } from "../library/story.ts"
import {
  DEFAULT_WALLET_SPEND_POLICY_VIEW,
  type WalletPaymentItemView,
  type WalletStatusView
} from "./contracts.ts"
import {
  WalletWorkspacePanel,
  type WalletWorkspaceTab
} from "./WalletWorkspacePanel.ts"

const NOW_MS = 1_797_792_000_000

const FUNDED_STATUS: WalletStatusView = {
  initialized: true,
  connected: true,
  syncing: false,
  network: "mainnet",
  balanceSats: 42_500,
  sparkAddress: "sp1pgss88y6r3h6p0n2h5j8w3f4x6m9c0q2k5t7v8y1z3a5d7f9h2j4k6",
  npub: "npub1openagentswallet9z4q6w8e2r5t7y1u3i9o0p2a4s6d8f0g2h4j6k8",
  pubkeyHex: "a1b2c3d4e5f60718293a4b5c6d7e8f90123456789abcdef0123456789abcdef0",
  storageBackend: "keychain",
  lastSyncedAtMs: NOW_MS - 30_000,
  policy: DEFAULT_WALLET_SPEND_POLICY_VIEW,
  spentLast24hSats: 12_500,
  remainingDailySats: 237_500
}

const UNINITIALIZED_STATUS: WalletStatusView = {
  ...FUNDED_STATUS,
  initialized: false,
  connected: false,
  balanceSats: 0,
  sparkAddress: null,
  npub: null,
  pubkeyHex: null,
  storageBackend: null,
  lastSyncedAtMs: null,
  spentLast24hSats: 0,
  remainingDailySats: 250_000
}

const SAMPLE_PAYMENTS: ReadonlyArray<WalletPaymentItemView> = [
  {
    id: "pay-spark-01",
    direction: "receive",
    status: "completed",
    amountSats: 12_500,
    feeSats: 0,
    timestamp: Math.floor((NOW_MS - 180_000) / 1000),
    method: "spark",
    royaltySource: "trace_sale",
    description: "ATIF trace batch"
  },
  {
    id: "pay-ln-02",
    direction: "send",
    status: "completed",
    amountSats: 4_200,
    feeSats: 12,
    timestamp: Math.floor((NOW_MS - 3_600_000) / 1000),
    method: "lightning"
  }
]

export default defineStories({
  group: "Screens",
  title: "WalletWorkspacePanel",
  status: "stable",
  layout: "fill",
  tokens: [
    "--oa-void",
    "--oa-surface-0",
    "--oa-surface-1",
    "--oa-hairline",
    "--oa-ink-primary",
    "--oa-ink-muted",
    "--oa-sem-ok",
    "--oa-sem-warn"
  ],
  args: {
    initialized: control.boolean(true),
    tab: control.select(
      ["overview", "receive", "send", "history", "policy"],
      "overview"
    ),
    withDeposit: control.boolean(false),
    withRoyalties: control.boolean(true)
  },
  render: (h, args, ctx) =>
    WalletWorkspacePanel(h, {
      key: `${ctx.key}-wallet-workspace-${String(args.initialized)}-${args.tab}`,
      props: {
        status: args.initialized ? FUNDED_STATUS : UNINITIALIZED_STATUS,
        initialTab: args.tab as WalletWorkspaceTab,
        payments: SAMPLE_PAYMENTS,
        unclaimedDeposits: args.withDeposit
          ? [
              {
                txid: "9a7f3c1e8b2d4f6a0c2e4a6b8d0f2c4e6a8b0d2f4e6a8c0b2d4f6a8c0e2b4d6f",
                vout: 0,
                amountSats: 14_800
              }
            ]
          : [],
        royalties: args.withRoyalties
          ? {
              totalEarnedSats: 28_400,
              totalSoldTraces: 14,
              x402RoyaltySats: 8_900,
              nipMktRoyaltySats: 5_200
            }
          : null,
        receiveResult:
          args.tab === "receive"
            ? {
                method: "spark",
                paymentRequest:
                  "sp1pgss88y6r3h6p0n2h5j8w3f4x6m9c0q2k5t7v8y1z3a5d7f9h2j4k6",
                feeSats: 0
              }
            : null,
        nowMs: NOW_MS,
        testId: "wallet-workspace-panel"
      },
      onEmit: {
        ChangedTab: ({ tab }) => ctx.action("Tab", tab),
        RequestedSync: () => ctx.action("Sync"),
        RequestedCreate: () => ctx.action("Create"),
        RequestedImport: () => ctx.action("Import"),
        RequestedClaim: ({ txid }) => ctx.action("Claim", txid.slice(0, 8)),
        RequestedClaimAll: () => ctx.action("Claim all"),
        RequestedReceiveGenerate: ({ method }) => ctx.action("Receive", method),
        RequestedQuote: ({ destination }) => ctx.action("Quote", destination.slice(0, 12)),
        RequestedConfirmSend: ({ amountSats }) => ctx.action("Send", `${amountSats}`),
        RequestedSendReset: () => ctx.action("Reset"),
        SavedPolicy: () => ctx.action("Save policy"),
        ApprovedAgentSend: ({ totalSats }) => ctx.action("Approve", `${totalSats}`),
        DeniedAgentSend: () => ctx.action("Deny")
      }
    }),
  stories: {
    Overview: {
      play: ({ play, Locator }) =>
        Effect.gen(function* () {
          yield* play.expect(Locator.testId("wallet-workspace-panel")).toExist()
          yield* play.click(Locator.testId("wallet-workspace-panel-tabs-history"))
          yield* play.expect(Locator.testId("wallet-workspace-panel-history")).toExist()
          yield* play.expect(Locator.testId("library-story")).toHaveAttribute(
            "data-last-action",
            "Tab history"
          )
        })
    },
    Uninitialized: {
      args: { initialized: false, withRoyalties: false }
    },
    Receive: {
      args: { tab: "receive", withRoyalties: false }
    },
    Policy: {
      args: { tab: "policy", withRoyalties: false }
    }
  },
  budget: { words: 45 }
})
