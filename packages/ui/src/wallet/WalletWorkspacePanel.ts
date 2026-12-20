import { Schema } from "effect"
import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import {
  RingGlyph,
  Row,
  RowList,
  SegmentedControl
} from "../primitives/index.ts"
import {
  formatSats,
  OnchainConfirmationSpeed,
  WalletPaymentItemView,
  WalletReceiveMethod,
  WalletReceiveResultView,
  WalletRoyaltyInflowView,
  WalletSendApprovalView,
  WalletSendQuoteView,
  WalletSpendPolicyView,
  WalletStatusView,
  WalletUnclaimedDepositView
} from "./contracts.ts"
import { WalletBalanceCard } from "./WalletBalanceCard.ts"
import { WalletDepositClaimBanner } from "./WalletDepositClaimBanner.ts"
import { WalletHistoryList } from "./WalletHistoryList.ts"
import { WalletOnboardingCard } from "./WalletOnboardingCard.ts"
import { WalletReceivePanel } from "./WalletReceivePanel.ts"
import { WalletSendApprovalCard } from "./WalletSendApprovalCard.ts"
import { WalletSendPanel } from "./WalletSendPanel.ts"
import { WalletSpendPolicyCard } from "./WalletSpendPolicyCard.ts"

export const WalletWorkspaceTab = Schema.Literals([
  "overview",
  "receive",
  "send",
  "history",
  "policy"
])
export type WalletWorkspaceTab = typeof WalletWorkspaceTab.Type

export const WalletWorkspacePanelProps = Schema.Struct({
  status: WalletStatusView,
  initialTab: Schema.optional(WalletWorkspaceTab),
  payments: Schema.optional(Schema.Array(WalletPaymentItemView)),
  unclaimedDeposits: Schema.optional(Schema.Array(WalletUnclaimedDepositView)),
  receiveResult: Schema.optional(Schema.NullOr(WalletReceiveResultView)),
  sendQuote: Schema.optional(Schema.NullOr(WalletSendQuoteView)),
  sentPaymentId: Schema.optional(Schema.NullOr(Schema.String)),
  pendingApproval: Schema.optional(Schema.NullOr(WalletSendApprovalView)),
  royalties: Schema.optional(Schema.NullOr(WalletRoyaltyInflowView)),
  busy: Schema.optional(Schema.Boolean),
  sending: Schema.optional(Schema.Boolean),
  claimingKey: Schema.optional(Schema.NullOr(Schema.String)),
  policySaving: Schema.optional(Schema.Boolean),
  policySaved: Schema.optional(Schema.Boolean),
  nowMs: Schema.optional(Schema.Number),
  errorMessage: Schema.optional(Schema.String),
  testId: Schema.optional(Schema.String)
})
export type WalletWorkspacePanelProps = typeof WalletWorkspacePanelProps.Type

export const WalletWorkspacePanelModel = Schema.Struct({
  tab: WalletWorkspaceTab
})
export type WalletWorkspacePanelModel = typeof WalletWorkspacePanelModel.Type

export const WalletWorkspacePanelMessage = UiSchema.TaggedEnum({
  PickedTab: { tab: WalletWorkspaceTab },
  ForwardedSync: {},
  ForwardedCreate: { words: Schema.Array(Schema.String), force: Schema.Boolean },
  ForwardedImport: { phrase: Schema.String, force: Schema.Boolean },
  ForwardedClaim: { txid: Schema.String, vout: Schema.Number },
  ForwardedClaimAll: {},
  ForwardedReceiveGenerate: {
    method: WalletReceiveMethod,
    amountSats: Schema.UndefinedOr(Schema.Number),
    description: Schema.UndefinedOr(Schema.String)
  },
  ForwardedQuote: {
    destination: Schema.String,
    amountSats: Schema.UndefinedOr(Schema.Number),
    confirmationSpeed: OnchainConfirmationSpeed,
    comment: Schema.UndefinedOr(Schema.String)
  },
  ForwardedConfirmSend: {
    destination: Schema.String,
    amountSats: Schema.Number,
    confirmationSpeed: OnchainConfirmationSpeed,
    comment: Schema.UndefinedOr(Schema.String),
    idempotencyKey: Schema.String,
    maxApprovedTotalSats: Schema.Number,
    maxApprovedFeeSats: Schema.Number
  },
  ForwardedSendReset: {},
  ForwardedSavePolicy: { policy: WalletSpendPolicyView },
  ForwardedApproveAgentSend: { totalSats: Schema.Number, feeSats: Schema.Number },
  ForwardedDenyAgentSend: {}
})
export type WalletWorkspacePanelMessage = typeof WalletWorkspacePanelMessage.Type

export const WalletWorkspacePanelEvents = UiSchema.TaggedEnum({
  ChangedTab: { tab: WalletWorkspaceTab },
  RequestedSync: {},
  RequestedCreate: { words: Schema.Array(Schema.String), force: Schema.Boolean },
  RequestedImport: { phrase: Schema.String, force: Schema.Boolean },
  RequestedClaim: { txid: Schema.String, vout: Schema.Number },
  RequestedClaimAll: {},
  RequestedReceiveGenerate: {
    method: WalletReceiveMethod,
    amountSats: Schema.UndefinedOr(Schema.Number),
    description: Schema.UndefinedOr(Schema.String)
  },
  RequestedQuote: {
    destination: Schema.String,
    amountSats: Schema.UndefinedOr(Schema.Number),
    confirmationSpeed: OnchainConfirmationSpeed,
    comment: Schema.UndefinedOr(Schema.String)
  },
  RequestedConfirmSend: {
    destination: Schema.String,
    amountSats: Schema.Number,
    confirmationSpeed: OnchainConfirmationSpeed,
    comment: Schema.UndefinedOr(Schema.String),
    idempotencyKey: Schema.String,
    maxApprovedTotalSats: Schema.Number,
    maxApprovedFeeSats: Schema.Number
  },
  RequestedSendReset: {},
  SavedPolicy: { policy: WalletSpendPolicyView },
  ApprovedAgentSend: { totalSats: Schema.Number, feeSats: Schema.Number },
  DeniedAgentSend: {}
})
export type WalletWorkspacePanelEvents = typeof WalletWorkspacePanelEvents.Type

const TAB_OPTIONS = [
  { value: "overview", label: "Overview" },
  { value: "receive", label: "Receive" },
  { value: "send", label: "Send" },
  { value: "history", label: "History" },
  { value: "policy", label: "Policy" }
] as const

const isTab = (value: string): value is WalletWorkspaceTab =>
  value === "overview" ||
  value === "receive" ||
  value === "send" ||
  value === "history" ||
  value === "policy"

export const WalletWorkspacePanel = Html.component({
  name: "WalletWorkspacePanel",
  props: WalletWorkspacePanelProps,
  model: WalletWorkspacePanelModel,
  message: WalletWorkspacePanelMessage,
  events: WalletWorkspacePanelEvents,
  restore: false
}).make({
  init: ($) => ({
    tab: $.props.initialTab ?? "overview"
  }),
  update: {
    PickedTab: ($, { tab }) =>
      $.evolve({ tab }).emit(WalletWorkspacePanelEvents.ChangedTab({ tab })),
    ForwardedSync: ($) => $.emit(WalletWorkspacePanelEvents.RequestedSync()),
    ForwardedCreate: ($, payload) =>
      $.emit(WalletWorkspacePanelEvents.RequestedCreate(payload)),
    ForwardedImport: ($, payload) =>
      $.emit(WalletWorkspacePanelEvents.RequestedImport(payload)),
    ForwardedClaim: ($, payload) =>
      $.emit(WalletWorkspacePanelEvents.RequestedClaim(payload)),
    ForwardedClaimAll: ($) => $.emit(WalletWorkspacePanelEvents.RequestedClaimAll()),
    ForwardedReceiveGenerate: ($, payload) =>
      $.emit(WalletWorkspacePanelEvents.RequestedReceiveGenerate(payload)),
    ForwardedQuote: ($, payload) =>
      $.emit(WalletWorkspacePanelEvents.RequestedQuote(payload)),
    ForwardedConfirmSend: ($, payload) =>
      $.emit(WalletWorkspacePanelEvents.RequestedConfirmSend(payload)),
    ForwardedSendReset: ($) => $.emit(WalletWorkspacePanelEvents.RequestedSendReset()),
    ForwardedSavePolicy: ($, { policy }) =>
      $.emit(WalletWorkspacePanelEvents.SavedPolicy({ policy })),
    ForwardedApproveAgentSend: ($, payload) =>
      $.emit(WalletWorkspacePanelEvents.ApprovedAgentSend(payload)),
    ForwardedDenyAgentSend: ($) =>
      $.emit(WalletWorkspacePanelEvents.DeniedAgentSend())
  },
  view: (h, model) => {
    const props = h.props
    const testId = props.testId ?? "wallet-workspace-panel"
    const deposits = props.unclaimedDeposits ?? []
    const payments = props.payments ?? []
    const pendingUnknownCount = payments.filter((p) => p.status === "pending_unknown").length

    if (!props.status.initialized) {
      return h.section
        .class("oa-wallet-workspace")
        .attrs({ "data-testid": testId })
        .children(
          WalletOnboardingCard(h, {
            key: `${testId}-onboarding`,
            props: {
              busy: props.busy,
              errorMessage: props.errorMessage,
              testId: `${testId}-onboarding`
            },
            onEmit: {
              RequestedCreate: (payload) =>
                WalletWorkspacePanelMessage.ForwardedCreate(payload),
              RequestedImport: (payload) =>
                WalletWorkspacePanelMessage.ForwardedImport(payload)
            }
          })
        )
    }

    const royaltiesCard =
      props.royalties !== undefined && props.royalties !== null
        ? h.section
            .class("oa-wallet-card")
            .attrs({ "data-testid": `${testId}-royalties` })
            .children(
              h.div.class("oa-wallet-head").children(
                h.div.class("oa-wallet-title-group").children(
                  RingGlyph(h, { state: "semantic", tone: "info", decorative: true }),
                  h.h3.class("oa-wallet-heading").children("Royalties")
                )
              ),
              RowList(h, {
                label: "Royalty inflows",
                children: [
                  Row(h, {
                    key: "trace-sales",
                    pair: {
                      primary: "Trace sales",
                      muted: `${props.royalties.totalSoldTraces} sold`
                    },
                    control: h.span
                      .class("oa-wallet-history-amount")
                      .children(formatSats(props.royalties.totalEarnedSats))
                  }),
                  Row(h, {
                    key: "x402",
                    pair: {
                      primary: "x402 clearing",
                      muted: "Spark"
                    },
                    control: h.span
                      .class("oa-wallet-history-amount")
                      .children(formatSats(props.royalties.x402RoyaltySats))
                  }),
                  Row(h, {
                    key: "nip-mkt",
                    pair: {
                      primary: "NIP-MKT",
                      muted: "Direct"
                    },
                    control: h.span
                      .class("oa-wallet-history-amount")
                      .children(formatSats(props.royalties.nipMktRoyaltySats))
                  })
                ]
              })
            )
        : null

    const body =
      model.tab === "overview"
        ? h.div.class("oa-wallet-section-stack").children(
            props.pendingApproval !== undefined && props.pendingApproval !== null
              ? WalletSendApprovalCard(h, {
                  key: `${testId}-approval`,
                  props: {
                    request: props.pendingApproval,
                    busy: props.busy,
                    testId: `${testId}-approval`
                  },
                  onEmit: {
                    Approved: (payload) =>
                      WalletWorkspacePanelMessage.ForwardedApproveAgentSend(payload),
                    Denied: () => WalletWorkspacePanelMessage.ForwardedDenyAgentSend()
                  }
                })
              : null,
            deposits.length > 0
              ? WalletDepositClaimBanner(h, {
                  key: `${testId}-deposits`,
                  props: {
                    deposits,
                    claimingKey: props.claimingKey,
                    testId: `${testId}-deposits`
                  },
                  onEmit: {
                    RequestedClaim: (payload) =>
                      WalletWorkspacePanelMessage.ForwardedClaim(payload),
                    RequestedClaimAll: () =>
                      WalletWorkspacePanelMessage.ForwardedClaimAll()
                  }
                })
              : null,
            WalletBalanceCard(h, {
              key: `${testId}-balance`,
              props: {
                status: props.status,
                testId: `${testId}-balance`
              },
              onEmit: {
                RequestedSync: () => WalletWorkspacePanelMessage.ForwardedSync(),
                RequestedReceive: () =>
                  WalletWorkspacePanelMessage.PickedTab({ tab: "receive" }),
                RequestedSend: () =>
                  WalletWorkspacePanelMessage.PickedTab({ tab: "send" }),
                CopiedNpub: () => undefined
              }
            }),
            royaltiesCard
          )
        : model.tab === "receive"
        ? WalletReceivePanel(h, {
            key: `${testId}-receive`,
            props: {
              receiveResult: props.receiveResult,
              busy: props.busy,
              errorMessage: props.errorMessage,
              testId: `${testId}-receive`
            },
            onEmit: {
              ChangedMethod: () => undefined,
              RequestedGenerate: (payload) =>
                WalletWorkspacePanelMessage.ForwardedReceiveGenerate(payload),
              CopiedRequest: () => undefined
            }
          })
        : model.tab === "send"
        ? WalletSendPanel(h, {
            key: `${testId}-send`,
            props: {
              quote: props.sendQuote,
              busy: props.busy,
              sending: props.sending,
              sentPaymentId: props.sentPaymentId,
              errorMessage: props.errorMessage,
              testId: `${testId}-send`
            },
            onEmit: {
              RequestedQuote: (payload) =>
                WalletWorkspacePanelMessage.ForwardedQuote(payload),
              RequestedConfirmSend: (payload) =>
                WalletWorkspacePanelMessage.ForwardedConfirmSend(payload),
              RequestedReset: () => WalletWorkspacePanelMessage.ForwardedSendReset()
            }
          })
        : model.tab === "history"
        ? WalletHistoryList(h, {
            key: `${testId}-history`,
            props: {
              payments,
              nowMs: props.nowMs,
              testId: `${testId}-history`
            },
            onEmit: {
              CopiedReference: () => undefined
            }
          })
        : WalletSpendPolicyCard(h, {
            key: `${testId}-policy`,
            props: {
              policy: props.status.policy,
              spentLast24hSats: props.status.spentLast24hSats,
              pendingUnknownCount: pendingUnknownCount > 0 ? pendingUnknownCount : undefined,
              saving: props.policySaving,
              saved: props.policySaved,
              testId: `${testId}-policy`
            },
            onEmit: {
              SavedPolicy: (payload) =>
                WalletWorkspacePanelMessage.ForwardedSavePolicy(payload)
            }
          })

    return h.section
      .class("oa-wallet-workspace")
      .attrs({ "data-testid": testId, "data-tab": model.tab })
      .children(
        h.div.class("oa-wallet-workspace-bar").children(
          SegmentedControl(h, {
            key: `${testId}-tabs`,
            value: model.tab,
            options: TAB_OPTIONS,
            size: "sm",
            ariaLabel: "Wallet sections",
            testId: `${testId}-tabs`,
            onChange: (next) =>
              isTab(next) ? WalletWorkspacePanelMessage.PickedTab({ tab: next }) : undefined
          })
        ),
        body
      )
  }
})
