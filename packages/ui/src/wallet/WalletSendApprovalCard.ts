import { Schema } from "effect"
import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Icon } from "../Icon.ts"
import { Button, InlinePair, RingGlyph } from "../primitives/index.ts"
import {
  WalletDestinationKind,
  WalletSendApprovalView,
  formatDestinationKindLabel,
  formatSats,
  truncateWalletMiddle
} from "./contracts.ts"

const ApprovalDecision = Schema.Literals(["pending", "approved", "denied"])
type ApprovalDecision = typeof ApprovalDecision.Type

export const WalletSendApprovalCardProps = Schema.Struct({
  request: WalletSendApprovalView,
  busy: Schema.optional(Schema.Boolean),
  decision: Schema.optional(ApprovalDecision),
  testId: Schema.optional(Schema.String)
})
export type WalletSendApprovalCardProps = typeof WalletSendApprovalCardProps.Type

export const WalletSendApprovalCardEvents = UiSchema.TaggedEnum({
  Approved: { totalSats: Schema.Number, feeSats: Schema.Number },
  Denied: {}
})
export type WalletSendApprovalCardEvents = typeof WalletSendApprovalCardEvents.Type

const WalletSendApprovalCardModel = Schema.Struct({
  localDecision: ApprovalDecision
})

const WalletSendApprovalCardMessage = UiSchema.TaggedEnum({
  ClickedApprove: {},
  ClickedDeny: {}
})

const KNOWN_DESTINATION_KINDS: ReadonlySet<string> = new Set([
  "bolt11",
  "lightning_address",
  "lnurl",
  "spark_address",
  "spark_invoice",
  "bitcoin_onchain",
  "bip21"
])

const resolveRailLabel = (request: WalletSendApprovalView): string => {
  if (request.destinationKind !== undefined) {
    return formatDestinationKindLabel(request.destinationKind)
  }
  if (KNOWN_DESTINATION_KINDS.has(request.method)) {
    return formatDestinationKindLabel(request.method as WalletDestinationKind)
  }
  return request.method
}

const resolveDecision = (
  propDecision: ApprovalDecision | undefined,
  localDecision: ApprovalDecision
): ApprovalDecision =>
  propDecision !== undefined && propDecision !== "pending"
    ? propDecision
    : localDecision

export const WalletSendApprovalCard = Html.component({
  name: "WalletSendApprovalCard",
  props: WalletSendApprovalCardProps,
  model: WalletSendApprovalCardModel,
  message: WalletSendApprovalCardMessage,
  events: WalletSendApprovalCardEvents,
  restore: false
}).make({
  init: ($) => ({
    localDecision: $.props.decision ?? "pending"
  }),
  update: {
    ClickedApprove: ($) => {
      const current = resolveDecision($.props.decision, $.model.localDecision)
      if (current !== "pending" || $.props.busy) return $.model
      return $.evolve({ localDecision: "approved" as const }).emit(
        WalletSendApprovalCardEvents.Approved({
          totalSats: $.props.request.totalSats,
          feeSats: $.props.request.feeSats
        })
      )
    },
    ClickedDeny: ($) => {
      const current = resolveDecision($.props.decision, $.model.localDecision)
      if (current !== "pending" || $.props.busy) return $.model
      return $.evolve({ localDecision: "denied" as const }).emit(
        WalletSendApprovalCardEvents.Denied()
      )
    }
  },
  view: (h, model) => {
    const props = h.props
    const { request } = props
    const baseTestId = props.testId ?? "wallet-send-approval-card"
    const decision = resolveDecision(props.decision, model.localDecision)
    const busy = Boolean(props.busy)
    const railLabel = resolveRailLabel(request)
    const ringTone =
      decision === "approved"
        ? "ok"
        : decision === "denied"
          ? "alert"
          : "warn"
    const remainingDailySats =
      request.spentLast24hSats !== undefined &&
      request.dailySpendLimitSats !== undefined
        ? Math.max(0, request.dailySpendLimitSats - request.spentLast24hSats)
        : undefined

    return h.section
      .class("oa-wallet-card")
      .attrs({
        "data-testid": baseTestId,
        "data-decision": decision
      })
      .children(
        h.header.class("oa-wallet-head").children(
          h.div.class("oa-wallet-title-group").children(
            RingGlyph(h, {
              state: "semantic",
              tone: ringTone,
              size: 12,
              label:
                decision === "approved"
                  ? "Approved"
                  : decision === "denied"
                    ? "Denied"
                    : "Pending approval"
            }),
            h.h3.class("oa-wallet-heading").children("Approve spend")
          ),
          request.agentName !== undefined && request.agentName.length > 0
            ? h.span
                .class("oa-wallet-chip")
                .attrs({ "data-testid": `${baseTestId}-agent` })
                .children(
                  Icon(h, { name: "bot", size: 14 }),
                  h.span(request.agentName)
                )
            : null
        ),
        h.div.class("oa-wallet-quote-box").children(
          h.div.class("oa-wallet-kv-line").children(
            h.span.class("oa-wallet-kv-label").children(railLabel),
            h.span
              .class("oa-wallet-kv-value oa-wallet-mono")
              .attrs({
                "data-words": "skip",
                "data-testid": `${baseTestId}-destination`,
                title: request.destination
              })
              .children(truncateWalletMiddle(request.destination, 16, 10))
          ),
          h.div.class("oa-wallet-kv-line").children(
            h.span.class("oa-wallet-kv-label").children("Amount"),
            h.span
              .class("oa-wallet-kv-value")
              .children(formatSats(request.amountSats))
          ),
          h.div.class("oa-wallet-kv-line").children(
            h.span.class("oa-wallet-kv-label").children("Fee"),
            h.span
              .class("oa-wallet-kv-value")
              .children(formatSats(request.feeSats))
          ),
          h.div.class("oa-wallet-divider"),
          h.div.class("oa-wallet-kv-line").children(
            h.span.class("oa-wallet-kv-label").children("Total"),
            h.span
              .class("oa-wallet-kv-value")
              .attrs({ "data-testid": `${baseTestId}-total` })
              .children(formatSats(request.totalSats))
          ),
          request.memo !== undefined && request.memo.length > 0
            ? h.div.class("oa-wallet-kv-line").children(
                h.span.class("oa-wallet-kv-label").children("Memo"),
                h.span.class("oa-wallet-kv-value").children(request.memo)
              )
            : null
        ),
        h.div.class("oa-wallet-fields").children(
          h.p
            .class("oa-wallet-balance-sub")
            .attrs({ "data-testid": `${baseTestId}-reason` })
            .children(request.reason),
          remainingDailySats !== undefined
            ? InlinePair(h, {
                primary: "Daily left",
                muted: formatSats(remainingDailySats),
                separator: "·",
                testId: `${baseTestId}-headroom`
              })
            : null
        ),
        decision === "pending"
          ? h.footer.class("oa-wallet-actions").children(
              Button(h, {
                variant: "solid",
                color: "primary",
                size: "sm",
                loading: busy,
                onClick: WalletSendApprovalCardMessage.ClickedApprove(),
                attrs: { "data-testid": `${baseTestId}-approve` },
                children: "Approve"
              }),
              Button(h, {
                variant: "outline",
                color: "secondary",
                size: "sm",
                disabled: busy,
                onClick: WalletSendApprovalCardMessage.ClickedDeny(),
                attrs: { "data-testid": `${baseTestId}-deny` },
                children: "Deny"
              })
            )
          : h.footer.class("oa-wallet-actions").children(
              h.span
                .class("oa-wallet-chip")
                .attrs({
                  "data-testid": `${baseTestId}-status`,
                  "data-decision": decision
                })
                .children(
                  Icon(h, {
                    name: decision === "approved" ? "check" : "x",
                    size: 14
                  }),
                  h.span(decision === "approved" ? "Approved" : "Denied")
                )
            )
      )
  }
})
