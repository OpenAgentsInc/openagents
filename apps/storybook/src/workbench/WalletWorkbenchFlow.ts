import { Schema } from "effect"
import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import {
  Button,
  classifyWalletDestination,
  DEFAULT_WALLET_SPEND_POLICY_VIEW,
  evaluateSpendPolicyView,
  MeshWorkspaceView,
  type MeshWorkspaceTab,
  RingGlyph,
  WalletPaymentItemView,
  WalletRailBadge,
  WalletReceiveMethod,
  WalletReceiveResultView,
  WalletSendApprovalView,
  WalletSendQuoteView,
  WalletSpendPolicyView,
  WalletStatusView,
  WalletUnclaimedDepositView,
  WalletWorkspacePanel,
  WalletWorkspaceTab,
  OnchainConfirmationSpeed
} from "@openagentsinc/ui"
import { WB_COLORS, wbStageStyle } from "./workbenchStyles.ts"

const NOW_MS = 1_797_792_000_000

const INITIAL_DEPOSITS: ReadonlyArray<WalletUnclaimedDepositView> = [
  {
    txid: "9a7f3c1e8b2d4f6a0c2e4a6b8d0f2c4e6a8b0d2f4e6a8c0b2d4f6a8c0e2b4d6f",
    vout: 0,
    amountSats: 14_800
  }
]

const INITIAL_PAYMENTS: ReadonlyArray<WalletPaymentItemView> = [
  {
    id: "pay-spark-royalty-01",
    direction: "receive",
    status: "completed",
    amountSats: 12_500,
    feeSats: 0,
    timestamp: Math.floor((NOW_MS - 180_000) / 1000),
    method: "spark",
    royaltySource: "trace_sale",
    description: "ATIF trace batch · public"
  },
  {
    id: "pay-x402-02",
    direction: "receive",
    status: "completed",
    amountSats: 8_900,
    feeSats: 0,
    timestamp: Math.floor((NOW_MS - 2_400_000) / 1000),
    method: "lightning",
    royaltySource: "x402",
    description: "x402 capability royalty"
  },
  {
    id: "pay-ln-out-03",
    direction: "send",
    status: "completed",
    amountSats: 4_200,
    feeSats: 12,
    timestamp: Math.floor((NOW_MS - 7_200_000) / 1000),
    method: "lightning",
    description: "Inference top-up"
  },
  {
    id: "pay-timeout-04",
    direction: "send",
    status: "pending_unknown",
    amountSats: 3_000,
    feeSats: 18,
    timestamp: Math.floor((NOW_MS - 14_400_000) / 1000),
    method: "lightning",
    idempotencyUuid: "c8e1a9d4-3b27-4f82-9a10-6e5f4d3c2b1a",
    description: "Timeout reservation"
  }
]

const SAMPLE_AGENT_APPROVAL: WalletSendApprovalView = {
  destination: "lnbc8500n1p3openagentsx402brokerpay9q2w4e6r8t0y2u4i6o8p0a2s4d6f8g0h2",
  destinationKind: "bolt11",
  amountSats: 8_500,
  feeSats: 14,
  totalSats: 8_514,
  method: "bolt11",
  memo: "Buy dataset slice via NIP-MKT",
  reason: "Exceeds 0 sats auto-approve cap.",
  agentName: "psionic-code",
  spentLast24hSats: 12_500,
  dailySpendLimitSats: 250_000
}

const makeReceiveResult = (
  method: WalletReceiveMethod,
  amountSats: number | undefined,
  description: string | undefined
): WalletReceiveResultView => {
  if (method === "spark") {
    return {
      method: "spark",
      paymentRequest: "sp1pgss88y6r3h6p0n2h5j8w3f4x6m9c0q2k5t7v8y1z3a5d7f9h2j4k6",
      feeSats: 0,
      amountSats,
      description
    }
  }
  if (method === "onchain") {
    return {
      method: "onchain",
      paymentRequest: "bc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh",
      feeSats: 0,
      amountSats,
      description
    }
  }
  const amtTag = amountSats !== undefined && amountSats > 0 ? `${amountSats * 10}n` : "100u"
  return {
    method: "lightning",
    paymentRequest: `lnbc${amtTag}1p3openagentsspark0q2w4e6r8t0y2u4i6o8p0a2s4d6f8g0h2j4k6l8z0x2c4`,
    feeSats: 0,
    amountSats,
    description
  }
}

export const SelfCustodialWalletFlowProps = Schema.Struct({
  startInitialized: Schema.optional(Schema.Boolean),
  initialTab: Schema.optional(WalletWorkspaceTab),
  withAgentApproval: Schema.optional(Schema.Boolean),
  simulateFeeSpike: Schema.optional(Schema.Boolean)
})
export type SelfCustodialWalletFlowProps = typeof SelfCustodialWalletFlowProps.Type

const SelfCustodialWalletFlowModel = Schema.Struct({
  status: WalletStatusView,
  tab: WalletWorkspaceTab,
  payments: Schema.Array(WalletPaymentItemView),
  deposits: Schema.Array(WalletUnclaimedDepositView),
  receiveResult: Schema.NullOr(WalletReceiveResultView),
  sendQuote: Schema.NullOr(WalletSendQuoteView),
  sentPaymentId: Schema.NullOr(Schema.String),
  pendingApproval: Schema.NullOr(WalletSendApprovalView),
  policySaved: Schema.Boolean,
  simulateFeeSpike: Schema.Boolean,
  eventLog: Schema.String
})

const SelfCustodialWalletFlowMsg = UiSchema.TaggedEnum({
  TabChanged: { tab: WalletWorkspaceTab },
  SyncRequested: {},
  CreatedWallet: { force: Schema.Boolean },
  ImportedWallet: { phrase: Schema.String, force: Schema.Boolean },
  ClaimedDeposit: { txid: Schema.String, vout: Schema.Number },
  ClaimedAllDeposits: {},
  GeneratedReceive: {
    method: WalletReceiveMethod,
    amountSats: Schema.UndefinedOr(Schema.Number),
    description: Schema.UndefinedOr(Schema.String)
  },
  QuotedSend: {
    destination: Schema.String,
    amountSats: Schema.UndefinedOr(Schema.Number),
    confirmationSpeed: OnchainConfirmationSpeed,
    comment: Schema.UndefinedOr(Schema.String)
  },
  ConfirmedSend: {
    destination: Schema.String,
    amountSats: Schema.Number,
    confirmationSpeed: OnchainConfirmationSpeed,
    comment: Schema.UndefinedOr(Schema.String),
    idempotencyKey: Schema.String,
    maxApprovedTotalSats: Schema.Number,
    maxApprovedFeeSats: Schema.Number
  },
  ResetSend: {},
  SavedPolicy: { policy: WalletSpendPolicyView },
  TriggeredAgentApproval: {},
  ApprovedAgentSend: { totalSats: Schema.Number, feeSats: Schema.Number },
  DeniedAgentSend: {},
  ToggledFeeSpike: {},
  ResetToOnboarding: {}
})

const makeFundedStatus = (initialized: boolean): WalletStatusView => ({
  initialized,
  connected: initialized,
  syncing: false,
  network: "mainnet",
  balanceSats: initialized ? 42_500 : 0,
  sparkAddress: initialized
    ? "sp1pgss88y6r3h6p0n2h5j8w3f4x6m9c0q2k5t7v8y1z3a5d7f9h2j4k6"
    : null,
  npub: initialized
    ? "npub1openagentswallet9z4q6w8e2r5t7y1u3i9o0p2a4s6d8f0g2h4j6k8"
    : null,
  pubkeyHex: initialized
    ? "a1b2c3d4e5f60718293a4b5c6d7e8f90123456789abcdef0123456789abcdef0"
    : null,
  storageBackend: initialized ? "keychain" : null,
  lastSyncedAtMs: initialized ? NOW_MS - 30_000 : null,
  policy: DEFAULT_WALLET_SPEND_POLICY_VIEW,
  spentLast24hSats: initialized ? 12_500 : 0,
  remainingDailySats: initialized ? 237_500 : 250_000
})

export const SelfCustodialWalletFlow = Html.component({
  name: "SelfCustodialWalletFlow",
  props: SelfCustodialWalletFlowProps,
  model: SelfCustodialWalletFlowModel,
  message: SelfCustodialWalletFlowMsg,
  restore: false
}).make({
  init: ($) => {
    const initialized = $.props.startInitialized ?? true
    return {
      status: makeFundedStatus(initialized),
      tab: $.props.initialTab ?? "overview",
      payments: initialized ? [...INITIAL_PAYMENTS] : [],
      deposits: initialized ? [...INITIAL_DEPOSITS] : [],
      receiveResult: makeReceiveResult("lightning", 10_000, "Trace payout"),
      sendQuote: null,
      sentPaymentId: null,
      pendingApproval: $.props.withAgentApproval ? SAMPLE_AGENT_APPROVAL : null,
      policySaved: false,
      simulateFeeSpike: $.props.simulateFeeSpike ?? false,
      eventLog: initialized ? "Ready on Mainnet (Keychain)" : "Awaiting self-custody setup"
    }
  },
  update: {
    TabChanged: ($, { tab }) => $.evolve({ tab, policySaved: false }),
    SyncRequested: ($) =>
      $.evolve({
        status: { ...$.model.status, lastSyncedAtMs: NOW_MS },
        eventLog: "Synced Spark state"
      }),
    CreatedWallet: ($) =>
      $.evolve({
        status: makeFundedStatus(true),
        tab: "overview",
        payments: [...INITIAL_PAYMENTS],
        deposits: [...INITIAL_DEPOSITS],
        eventLog: "Created 12-word wallet in Keychain"
      }),
    ImportedWallet: ($) =>
      $.evolve({
        status: { ...makeFundedStatus(true), storageBackend: "file" },
        tab: "overview",
        payments: [...INITIAL_PAYMENTS],
        deposits: [],
        eventLog: "Imported phrase to encrypted seed file"
      }),
    ClaimedDeposit: ($, { txid, vout }) => {
      const target = $.model.deposits.find((d) => d.txid === txid && d.vout === vout)
      if (!target) return $
      const remaining = $.model.deposits.filter((d) => !(d.txid === txid && d.vout === vout))
      const newPayment: WalletPaymentItemView = {
        id: `dep-${txid.slice(0, 8)}`,
        direction: "receive",
        status: "completed",
        amountSats: target.amountSats,
        feeSats: 0,
        timestamp: Math.floor(NOW_MS / 1000),
        method: "deposit",
        txId: txid,
        description: "Claimed on-chain deposit"
      }
      return $.evolve({
        deposits: remaining,
        status: {
          ...$.model.status,
          balanceSats: $.model.status.balanceSats + target.amountSats
        },
        payments: [newPayment, ...$.model.payments],
        eventLog: `Claimed +${target.amountSats.toLocaleString("en-US")} sats`
      })
    },
    ClaimedAllDeposits: ($) => {
      const added = $.model.deposits.reduce((sum, d) => sum + d.amountSats, 0)
      if (added <= 0) return $
      const newItems: Array<WalletPaymentItemView> = $.model.deposits.map((d) => ({
        id: `dep-${d.txid.slice(0, 8)}`,
        direction: "receive",
        status: "completed",
        amountSats: d.amountSats,
        feeSats: 0,
        timestamp: Math.floor(NOW_MS / 1000),
        method: "deposit",
        txId: d.txid,
        description: "Claimed on-chain deposit"
      }))
      return $.evolve({
        deposits: [],
        status: {
          ...$.model.status,
          balanceSats: $.model.status.balanceSats + added
        },
        payments: [...newItems, ...$.model.payments],
        eventLog: `Claimed +${added.toLocaleString("en-US")} sats`
      })
    },
    GeneratedReceive: ($, { method, amountSats, description }) =>
      $.evolve({
        receiveResult: makeReceiveResult(method, amountSats, description),
        eventLog: `Generated ${method} receive request`
      }),
    QuotedSend: ($, { destination, amountSats, confirmationSpeed, comment }) => {
      const kind = classifyWalletDestination(destination)
      const isOnchain = kind === "bitcoin_onchain" || kind === "bip21"
      const amt = amountSats ?? 5_000
      const onchainFeeQuote = isOnchain
        ? { slowSats: 420, mediumSats: 860, fastSats: 1_540 }
        : undefined
      const feeSats = isOnchain
        ? confirmationSpeed === "fast"
          ? 1_540
          : confirmationSpeed === "slow"
          ? 420
          : 860
        : kind === "spark_address" || kind === "spark_invoice"
        ? 0
        : 12
      const policyEvaluation = evaluateSpendPolicyView({
        policy: $.model.status.policy,
        spentLast24hSats: $.model.status.spentLast24hSats,
        amountSats: amt,
        feeSats,
        isOnchain,
        source: "user"
      })
      const quote: WalletSendQuoteView = {
        destination,
        destinationKind: kind,
        amountSats: amt,
        feeSats,
        totalSats: amt + feeSats,
        isOnchain,
        confirmationSpeed: isOnchain ? confirmationSpeed : undefined,
        onchainFeeQuote,
        description: comment,
        quoteExceeded: $.model.simulateFeeSpike,
        policyEvaluation
      }
      return $.evolve({
        sendQuote: quote,
        sentPaymentId: null,
        eventLog: $.model.simulateFeeSpike
          ? "Quote flagged quote_exceeded guard"
          : `Quoted ${amt + feeSats} sats total`
      })
    },
    ConfirmedSend: ($, { destination, amountSats, maxApprovedFeeSats, maxApprovedTotalSats, idempotencyKey, comment }) => {
      const kind = classifyWalletDestination(destination)
      const nextBal = Math.max(0, $.model.status.balanceSats - maxApprovedTotalSats)
      const paymentId = `pay-send-${idempotencyKey.slice(-6)}`
      const method =
        kind === "spark_address" || kind === "spark_invoice"
          ? "spark"
          : kind === "bitcoin_onchain" || kind === "bip21"
          ? "withdraw"
          : "lightning"
      const item: WalletPaymentItemView = {
        id: paymentId,
        direction: "send",
        status: "completed",
        amountSats,
        feeSats: maxApprovedFeeSats,
        timestamp: Math.floor(NOW_MS / 1000),
        method,
        idempotencyUuid: idempotencyKey,
        description: comment
      }
      return $.evolve({
        status: { ...$.model.status, balanceSats: nextBal },
        payments: [item, ...$.model.payments],
        sendQuote: null,
        sentPaymentId: paymentId,
        eventLog: `Sent ${amountSats.toLocaleString("en-US")} sats (${paymentId})`
      })
    },
    ResetSend: ($) =>
      $.evolve({ sendQuote: null, sentPaymentId: null, eventLog: "Cleared send form" }),
    SavedPolicy: ($, { policy }) =>
      $.evolve({
        status: {
          ...$.model.status,
          policy,
          remainingDailySats: Math.max(
            0,
            policy.dailySpendLimitSats - $.model.status.spentLast24hSats
          )
        },
        policySaved: true,
        eventLog: "Updated agent spend policy"
      }),
    TriggeredAgentApproval: ($) =>
      $.evolve({
        tab: "overview",
        pendingApproval: {
          ...SAMPLE_AGENT_APPROVAL,
          spentLast24hSats: $.model.status.spentLast24hSats,
          dailySpendLimitSats: $.model.status.policy.dailySpendLimitSats
        },
        eventLog: "Agent requested wallet_send approval"
      }),
    ApprovedAgentSend: ($, { totalSats, feeSats }) => {
      const amt = Math.max(0, totalSats - feeSats)
      const spent = $.model.status.spentLast24hSats + totalSats
      const remaining = Math.max(0, $.model.status.policy.dailySpendLimitSats - spent)
      const item: WalletPaymentItemView = {
        id: "pay-agent-approved-01",
        direction: "send",
        status: "completed",
        amountSats: amt,
        feeSats,
        timestamp: Math.floor(NOW_MS / 1000),
        method: "lightning",
        royaltySource: "nip_mkt",
        description: "Approved agent spend"
      }
      return $.evolve({
        pendingApproval: null,
        status: {
          ...$.model.status,
          balanceSats: Math.max(0, $.model.status.balanceSats - totalSats),
          spentLast24hSats: spent,
          remainingDailySats: remaining
        },
        payments: [item, ...$.model.payments],
        eventLog: `Approved agent spend (-${totalSats.toLocaleString("en-US")} sats)`
      })
    },
    DeniedAgentSend: ($) =>
      $.evolve({
        pendingApproval: null,
        eventLog: "Denied agent wallet_send request"
      }),
    ToggledFeeSpike: ($) =>
      $.evolve({
        simulateFeeSpike: !$.model.simulateFeeSpike,
        eventLog: !$.model.simulateFeeSpike
          ? "Fee spike guard armed"
          : "Fee spike guard disarmed"
      }),
    ResetToOnboarding: ($) =>
      $.evolve({
        status: makeFundedStatus(false),
        deposits: [],
        pendingApproval: null,
        sendQuote: null,
        sentPaymentId: null,
        eventLog: "Reset to self-custody onboarding"
      })
  },
  view: (h, model) =>
    h.div
      .style({
        ...wbStageStyle,
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        gap: "16px",
        padding: "24px"
      })
      .children(
        h.div
          .style({
            width: "100%",
            maxWidth: "640px",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: "10px",
            flexWrap: "wrap",
            paddingBottom: "12px",
            borderBottom: `1px solid ${WB_COLORS.hairline}`
          })
          .children(
            h.div
              .style({ display: "inline-flex", alignItems: "center", gap: "8px" })
              .children(
                RingGlyph(h, {
                  state: model.status.initialized ? "semantic" : "idle",
                  tone: "ok",
                  decorative: true
                }),
                h.span
                  .style({ color: WB_COLORS.inkPrimary, fontSize: "13px" })
                  .children(model.eventLog)
              ),
            h.div
              .style({ display: "inline-flex", alignItems: "center", gap: "8px", flexWrap: "wrap" })
              .children(
                Button(h, {
                  size: "xs",
                  variant: "outline",
                  color: "secondary",
                  disabled: !model.status.initialized,
                  onClick: SelfCustodialWalletFlowMsg.TriggeredAgentApproval(),
                  children: "Simulate agent send"
                }),
                Button(h, {
                  size: "xs",
                  variant: model.simulateFeeSpike ? "solid" : "outline",
                  color: "secondary",
                  onClick: SelfCustodialWalletFlowMsg.ToggledFeeSpike(),
                  children: model.simulateFeeSpike ? "Fee spike on" : "Fee spike off"
                }),
                Button(h, {
                  size: "xs",
                  variant: "ghost",
                  color: "secondary",
                  onClick: SelfCustodialWalletFlowMsg.ResetToOnboarding(),
                  children: "Reset setup"
                })
              )
          ),
        WalletWorkspacePanel(h, {
          key: `flow-wallet-${String(model.status.initialized)}-${model.tab}`,
          props: {
            status: model.status,
            initialTab: model.tab,
            payments: model.payments,
            unclaimedDeposits: model.deposits,
            receiveResult: model.receiveResult,
            sendQuote: model.sendQuote,
            sentPaymentId: model.sentPaymentId,
            pendingApproval: model.pendingApproval,
            royalties: {
              totalEarnedSats: 28_400,
              totalSoldTraces: 14,
              x402RoyaltySats: 8_900,
              nipMktRoyaltySats: 5_200
            },
            policySaved: model.policySaved,
            nowMs: NOW_MS,
            testId: "storybook-wallet-flow"
          },
          onEmit: {
            ChangedTab: ({ tab }) => SelfCustodialWalletFlowMsg.TabChanged({ tab }),
            RequestedSync: () => SelfCustodialWalletFlowMsg.SyncRequested(),
            RequestedCreate: ({ force }) =>
              SelfCustodialWalletFlowMsg.CreatedWallet({ force }),
            RequestedImport: ({ phrase, force }) =>
              SelfCustodialWalletFlowMsg.ImportedWallet({ phrase, force }),
            RequestedClaim: (payload) =>
              SelfCustodialWalletFlowMsg.ClaimedDeposit(payload),
            RequestedClaimAll: () => SelfCustodialWalletFlowMsg.ClaimedAllDeposits(),
            RequestedReceiveGenerate: (payload) =>
              SelfCustodialWalletFlowMsg.GeneratedReceive(payload),
            RequestedQuote: (payload) => SelfCustodialWalletFlowMsg.QuotedSend(payload),
            RequestedConfirmSend: (payload) =>
              SelfCustodialWalletFlowMsg.ConfirmedSend(payload),
            RequestedSendReset: () => SelfCustodialWalletFlowMsg.ResetSend(),
            SavedPolicy: ({ policy }) =>
              SelfCustodialWalletFlowMsg.SavedPolicy({ policy }),
            ApprovedAgentSend: (payload) =>
              SelfCustodialWalletFlowMsg.ApprovedAgentSend(payload),
            DeniedAgentSend: () => SelfCustodialWalletFlowMsg.DeniedAgentSend()
          }
        })
      )
})

const MeshOptInWalletProps = Schema.Struct({
  initialTab: Schema.optional(Schema.String)
})

const MeshOptInWalletModel = Schema.Struct({
  activeTab: Schema.String
})

const MeshOptInWalletMsg = UiSchema.TaggedEnum({
  SwitchedTab: { tab: Schema.String }
})

export const MeshWorkspaceOptInWalletFlow = Html.component({
  name: "MeshWorkspaceOptInWalletFlow",
  props: MeshOptInWalletProps,
  model: MeshOptInWalletModel,
  message: MeshOptInWalletMsg,
  restore: false
}).make({
  init: ($) => ({ activeTab: $.props.initialTab ?? "wallet" }),
  update: {
    SwitchedTab: ($, { tab }) => $.evolve({ activeTab: tab })
  },
  view: (h, model) =>
    h.div
      .style({ ...wbStageStyle, padding: "16px" })
      .children(
        MeshWorkspaceView(h, {
          authenticated: true,
          tab: model.activeTab as MeshWorkspaceTab,
          onlineNodes: 148,
          balanceCents: 2450,
          earning: true,
          overview: {
            onlineNodes: 148,
            seededModels: 23,
            supportedModels: [
              { id: "qwen4-32b", name: "Qwen4 32B Q4", detail: "Tier 2 Hardened OS" },
              { id: "inkling-2", name: "Inkling 2 Loop", detail: "Auto mesh" }
            ]
          },
          walletTabLabel: "Wallet",
          onTabChange: (tab) => MeshOptInWalletMsg.SwitchedTab({ tab }),
          walletSlot: WalletWorkspacePanel(h, {
            key: "mesh-opt-in-wallet",
            props: {
              status: makeFundedStatus(true),
              payments: INITIAL_PAYMENTS,
              unclaimedDeposits: INITIAL_DEPOSITS,
              royalties: {
                totalEarnedSats: 28_400,
                totalSoldTraces: 14,
                x402RoyaltySats: 8_900,
                nipMktRoyaltySats: 5_200
              },
              nowMs: NOW_MS,
              testId: "mesh-opt-in-wallet"
            }
          })
        })
      )
})

const ComposerRailProps = Schema.Struct({
  initialOpen: Schema.optional(Schema.Boolean)
})

const ComposerRailModel = Schema.Struct({
  mode: Schema.Literals(["funded", "syncing", "uninitialized"]),
  drawerOpen: Schema.Boolean
})

const ComposerRailMsg = UiSchema.TaggedEnum({
  SetMode: { mode: Schema.Literals(["funded", "syncing", "uninitialized"]) },
  ToggledDrawer: {}
})

export const ComposerWalletRailFlow = Html.component({
  name: "ComposerWalletRailFlow",
  props: ComposerRailProps,
  model: ComposerRailModel,
  message: ComposerRailMsg,
  restore: false
}).make({
  init: ($) => ({ mode: "funded" as const, drawerOpen: $.props.initialOpen ?? true }),
  update: {
    SetMode: ($, { mode }) => $.evolve({ mode }),
    ToggledDrawer: ($) => $.evolve({ drawerOpen: !$.model.drawerOpen })
  },
  view: (h, model) => {
    const initialized = model.mode !== "uninitialized"
    const syncing = model.mode === "syncing"
    return h.div
      .style({
        ...wbStageStyle,
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        gap: "16px",
        padding: "24px"
      })
      .children(
        h.div
          .style({
            width: "100%",
            maxWidth: "640px",
            display: "flex",
            flexDirection: "column",
            gap: "12px",
            padding: "16px",
            borderRadius: "18px",
            border: `1px solid ${WB_COLORS.hairline}`,
            backgroundColor: WB_COLORS.surface1
          })
          .children(
            h.div
              .style({
                color: WB_COLORS.inkMuted,
                fontSize: "14px",
                padding: "4px 2px"
              })
              .children("Ask anything"),
            h.div
              .style({
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: "10px",
                flexWrap: "wrap",
                paddingTop: "8px",
                borderTop: `1px solid ${WB_COLORS.hairlineSubtle}`
              })
              .children(
                h.div
                  .style({ display: "inline-flex", gap: "6px" })
                  .children(
                    Button(h, {
                      size: "xs",
                      variant: model.mode === "funded" ? "solid" : "ghost",
                      color: "secondary",
                      onClick: ComposerRailMsg.SetMode({ mode: "funded" }),
                      children: "Funded"
                    }),
                    Button(h, {
                      size: "xs",
                      variant: model.mode === "syncing" ? "solid" : "ghost",
                      color: "secondary",
                      onClick: ComposerRailMsg.SetMode({ mode: "syncing" }),
                      children: "Syncing"
                    }),
                    Button(h, {
                      size: "xs",
                      variant: model.mode === "uninitialized" ? "solid" : "ghost",
                      color: "secondary",
                      onClick: ComposerRailMsg.SetMode({ mode: "uninitialized" }),
                      children: "Uninitialized"
                    })
                  ),
                WalletRailBadge(h, {
                  key: `composer-rail-badge-${model.mode}`,
                  props: {
                    balanceSats: initialized ? 42_500 : 0,
                    initialized,
                    syncing,
                    testId: "composer-wallet-rail-badge"
                  },
                  onEmit: {
                    RequestedOpen: () => ComposerRailMsg.ToggledDrawer()
                  }
                })
              )
          ),
        model.drawerOpen
          ? WalletWorkspacePanel(h, {
              key: `drawer-wallet-${model.mode}`,
              props: {
                status: { ...makeFundedStatus(initialized), syncing },
                payments: INITIAL_PAYMENTS,
                nowMs: NOW_MS,
                testId: "composer-wallet-drawer"
              }
            })
          : null
      )
  }
})
