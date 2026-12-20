import { Command, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Effect, Schema } from "effect"
import { copyTextToClipboard } from "../dom/clipboard.ts"
import { Icon } from "../Icon.ts"
import {
  Button,
  RingGlyph,
  type RingGlyphOptions,
  Row,
  RowList,
  SegmentedControl
} from "../primitives/index.ts"
import {
  formatPaymentMethodLabel,
  formatRoyaltySourceLabel,
  formatSats,
  formatSatsNumber,
  formatWalletRelativeTime,
  truncateWalletMiddle,
  WalletPaymentItemView
} from "./contracts.ts"

export const WalletHistoryFilter = Schema.Literals([
  "all",
  "receive",
  "send",
  "pending"
])
export type WalletHistoryFilter = typeof WalletHistoryFilter.Type

export const WalletHistoryListProps = Schema.Struct({
  payments: Schema.Array(WalletPaymentItemView),
  initialFilter: Schema.optional(WalletHistoryFilter),
  nowMs: Schema.optional(Schema.Number),
  testId: Schema.optional(Schema.String)
})
export type WalletHistoryListProps = typeof WalletHistoryListProps.Type

export const WalletHistoryListModel = Schema.Struct({
  filter: WalletHistoryFilter,
  expandedId: Schema.NullOr(Schema.String),
  copiedId: Schema.NullOr(Schema.String)
})
export type WalletHistoryListModel = typeof WalletHistoryListModel.Type

export const WalletHistoryListMessage = UiSchema.TaggedEnum({
  PickedFilter: { filter: WalletHistoryFilter },
  ToggledExpanded: { id: Schema.String },
  ClickedCopyRef: { id: Schema.String, value: Schema.String },
  ResetCopied: { id: Schema.String }
})
export type WalletHistoryListMessage = typeof WalletHistoryListMessage.Type

export const WalletHistoryListEvents = UiSchema.TaggedEnum({
  CopiedReference: { value: Schema.String }
})
export type WalletHistoryListEvents = typeof WalletHistoryListEvents.Type

const CopyHistoryReferenceCmd = Command.make(
  "ui/WalletHistoryCopyRef",
  { args: { id: Schema.String, value: Schema.String }, mode: "switch" },
  ({ id, value }) =>
    Effect.gen(function*() {
      yield* Effect.sync(() => {
        void copyTextToClipboard(value)
      })
      yield* Effect.sleep("1300 millis")
      return WalletHistoryListMessage.ResetCopied({ id })
    })
)

const toHistoryFilter = (raw: string): WalletHistoryFilter =>
  raw === "receive" || raw === "send" || raw === "pending" ? raw : "all"

const matchesHistoryFilter = (
  item: WalletPaymentItemView,
  filter: WalletHistoryFilter
): boolean => {
  switch (filter) {
    case "all":
      return true
    case "receive":
      return item.direction === "receive"
    case "send":
      return item.direction === "send"
    case "pending":
      return item.status === "pending" || item.status === "pending_unknown"
  }
}

const statusRingOptions = (
  status: WalletPaymentItemView["status"]
): RingGlyphOptions => {
  switch (status) {
    case "completed":
      return { state: "semantic", tone: "ok", size: 10, label: "Completed" }
    case "pending":
      return { state: "working", size: 10, label: "Pending" }
    case "pending_unknown":
      return {
        state: "semantic",
        tone: "warn",
        size: 10,
        label: "Unconfirmed timeout"
      }
    case "failed":
      return { state: "semantic", tone: "alert", size: 10, label: "Failed" }
  }
}

const formatPaymentMutedSummary = (item: WalletPaymentItemView): string => {
  const methodLabel = formatPaymentMethodLabel(item.method)
  if (item.royaltySource !== undefined) {
    return `${methodLabel} · ${formatRoyaltySourceLabel(item.royaltySource)}`
  }
  if (item.status === "pending_unknown") {
    return `${methodLabel} · Unconfirmed timeout`
  }
  if (item.status === "failed") {
    return `${methodLabel} · Failed`
  }
  return methodLabel
}

export const WalletHistoryList = Html.component({
  name: "WalletHistoryList",
  props: WalletHistoryListProps,
  model: WalletHistoryListModel,
  message: WalletHistoryListMessage,
  events: WalletHistoryListEvents,
  restore: false
}).make({
  init: ($) => ({
    filter: $.props.initialFilter ?? "all",
    expandedId: null,
    copiedId: null
  }),
  update: {
    PickedFilter: ($, { filter }) => $.evolve({ filter }),
    ToggledExpanded: ($, { id }) =>
      $.evolve({ expandedId: $.model.expandedId === id ? null : id }),
    ClickedCopyRef: ($, { id, value }) =>
      $.evolve({ copiedId: id })
        .emit(WalletHistoryListEvents.CopiedReference({ value }))
        .run(CopyHistoryReferenceCmd.make({ id, value })),
    ResetCopied: ($, { id }) =>
      $.model.copiedId === id ? $.evolve({ copiedId: null }) : $.model
  },
  view: (h, model) => {
    const props = h.props
    const testId = props.testId ?? "wallet-history-list"
    const nowMs = props.nowMs
    const filtered = props.payments.filter((item) =>
      matchesHistoryFilter(item, model.filter)
    )

    return h.section
      .class("oa-wallet-panel")
      .attrs({
        "data-testid": testId,
        "data-filter": model.filter
      })
      .children(
        h.div.class("oa-wallet-head").children(
          h.h2.class("oa-wallet-heading").children("History"),
          SegmentedControl(h, {
            key: `${testId}-filter`,
            value: model.filter,
            ariaLabel: "Filter payments",
            testId: `${testId}-filter`,
            size: "sm",
            options: [
              { value: "all", label: "All" },
              { value: "receive", label: "Received" },
              { value: "send", label: "Sent" },
              { value: "pending", label: "Pending" }
            ],
            onChange: (value) =>
              WalletHistoryListMessage.PickedFilter({
                filter: toHistoryFilter(value)
              })
          })
        ),
        filtered.length === 0
          ? h.div
              .class("oa-wallet-empty")
              .attrs({ "data-testid": `${testId}-empty` })
              .children(
                RingGlyph(h, { state: "idle", size: 10, decorative: true }),
                h.span("No payments")
              )
          : RowList(h, {
              label: "Payments",
              testId: `${testId}-rows`,
              children: filtered.flatMap((item) => {
                const isExpanded = model.expandedId === item.id
                const detailId = `${testId}-detail-${item.id}`
                const copyTarget = item.txId ?? item.idempotencyUuid ?? item.id
                const isCopied = model.copiedId === item.id
                const sign = item.direction === "receive" ? "+" : "−"

                const rowNode = Row(h, {
                  key: `row-${item.id}`,
                  size: "settings",
                  ring: statusRingOptions(item.status),
                  pair: {
                    primary: `${sign}${formatSats(item.amountSats)}`,
                    muted: formatPaymentMutedSummary(item)
                  },
                  control: h.span
                    .class("oa-wallet-history-meta")
                    .children(
                      item.feeSats > 0
                        ? h.span(`${formatSatsNumber(item.feeSats)} fee`)
                        : null,
                      h.span(formatWalletRelativeTime(item.timestamp, nowMs))
                    ),
                  expanded: isExpanded,
                  controls: detailId,
                  onSelect: WalletHistoryListMessage.ToggledExpanded({
                    id: item.id
                  }),
                  testId: `${testId}-row-${item.id}`,
                  mainTestId: `${testId}-toggle-${item.id}`
                })

                if (!isExpanded) return [rowNode]

                const detailNode = h.div
                  .key(`detail-${item.id}`)
                  .class("oa-wallet-history-detail")
                  .attrs({
                    id: detailId,
                    "data-testid": detailId
                  })
                  .children(
                    h.div.class("oa-wallet-kv-line").children(
                      h.span.class("oa-wallet-kv-label").children("Payment"),
                      h.span
                        .class("oa-wallet-mono")
                        .attrs({
                          "data-words": "skip",
                          "data-testid": `${testId}-payment-id-${item.id}`,
                          title: item.id
                        })
                        .children(truncateWalletMiddle(item.id, 14, 10))
                    ),
                    item.txId !== undefined
                      ? h.div.class("oa-wallet-kv-line").children(
                          h.span.class("oa-wallet-kv-label").children("Tx"),
                          h.span
                            .class("oa-wallet-mono")
                            .attrs({
                              "data-words": "skip",
                              "data-testid": `${testId}-tx-id-${item.id}`,
                              title: item.txId
                            })
                            .children(truncateWalletMiddle(item.txId, 14, 10))
                        )
                      : null,
                    item.idempotencyUuid !== undefined
                      ? h.div.class("oa-wallet-kv-line").children(
                          h.span.class("oa-wallet-kv-label").children("Reservation"),
                          h.span
                            .class("oa-wallet-mono")
                            .attrs({
                              "data-words": "skip",
                              "data-testid": `${testId}-reservation-${item.id}`,
                              title: item.idempotencyUuid
                            })
                            .children(truncateWalletMiddle(item.idempotencyUuid, 14, 10))
                        )
                      : null,
                    item.description !== undefined && item.description.trim().length > 0
                      ? h.div.class("oa-wallet-kv-line").children(
                          h.span.class("oa-wallet-kv-label").children("Memo"),
                          h.span(item.description)
                        )
                      : null,
                    h.div.class("oa-wallet-actions").children(
                      Button(h, {
                        color: "secondary",
                        variant: "outline",
                        size: "sm",
                        onClick: WalletHistoryListMessage.ClickedCopyRef({
                          id: item.id,
                          value: copyTarget
                        }),
                        attrs: {
                          "data-testid": `${testId}-copy-${item.id}`,
                          "data-copied": isCopied ? "true" : undefined
                        },
                        children: [
                          Icon(h, { name: isCopied ? "check" : "copy", size: 14 }),
                          h.span(isCopied ? "Copied" : "Copy")
                        ]
                      })
                    )
                  )

                return [rowNode, detailNode]
              })
            })
      )
  }
})
