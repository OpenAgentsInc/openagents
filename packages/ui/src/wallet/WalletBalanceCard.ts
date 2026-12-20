import { Effect, Schema } from "effect"
import { Command, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { copyTextToClipboard } from "../dom/clipboard.ts"
import { Icon } from "../Icon.ts"
import { Button, RingGlyph } from "../primitives/index.ts"
import {
  formatBtcEquivalent,
  formatCustodyBackendLabel,
  formatNetworkLabel,
  formatSats,
  truncateWalletMiddle,
  WalletStatusView
} from "./contracts.ts"

export const WalletBalanceCardProps = Schema.Struct({
  status: WalletStatusView,
  testId: Schema.optional(Schema.String)
})
export type WalletBalanceCardProps = typeof WalletBalanceCardProps.Type

export const WalletBalanceCardModel = Schema.Struct({
  copiedNpub: Schema.Boolean
})
export type WalletBalanceCardModel = typeof WalletBalanceCardModel.Type

export const WalletBalanceCardMessage = UiSchema.TaggedEnum({
  ClickedSync: {},
  ClickedReceive: {},
  ClickedSend: {},
  ClickedCopyNpub: { npub: Schema.String },
  ResetCopiedNpub: {}
})
export type WalletBalanceCardMessage = typeof WalletBalanceCardMessage.Type

export const WalletBalanceCardEvents = UiSchema.TaggedEnum({
  RequestedSync: {},
  RequestedReceive: {},
  RequestedSend: {},
  CopiedNpub: { npub: Schema.String }
})
export type WalletBalanceCardEvents = typeof WalletBalanceCardEvents.Type

const CopyNpubAndReset = Command.make(
  "ui/wallet/CopyNpubAndReset",
  { args: { npub: Schema.String }, mode: "switch" },
  ({ npub }) =>
    Effect.gen(function* () {
      yield* Effect.sync(() => {
        void copyTextToClipboard(npub)
      })
      yield* Effect.sleep("1300 millis")
      return WalletBalanceCardMessage.ResetCopiedNpub()
    })
)

export const WalletBalanceCard = Html.component({
  name: "WalletBalanceCard",
  props: WalletBalanceCardProps,
  model: WalletBalanceCardModel,
  message: WalletBalanceCardMessage,
  events: WalletBalanceCardEvents,
  restore: false
}).make({
  init: () => ({ copiedNpub: false }),
  update: {
    ClickedSync: ($) => $.emit(WalletBalanceCardEvents.RequestedSync()),
    ClickedReceive: ($) => $.emit(WalletBalanceCardEvents.RequestedReceive()),
    ClickedSend: ($) => $.emit(WalletBalanceCardEvents.RequestedSend()),
    ClickedCopyNpub: ($, { npub }) =>
      $.evolve({ copiedNpub: true })
        .emit(WalletBalanceCardEvents.CopiedNpub({ npub }))
        .run(CopyNpubAndReset.make({ npub })),
    ResetCopiedNpub: ($) => $.evolve({ copiedNpub: false })
  },
  view: (h, model) => {
    const { status, testId } = h.props
    const resolvedTestId = testId ?? "wallet-balance-card"
    const isSyncing = status.syncing === true

    const statusGlyph = isSyncing
      ? RingGlyph(h, { state: "working", size: 12, label: "Syncing" })
      : status.connected
        ? RingGlyph(h, { state: "semantic", tone: "ok", size: 12, label: "Connected" })
        : RingGlyph(h, { state: "semantic", tone: "warn", size: 12, label: "Offline" })

    return h.section
      .class("oa-wallet-card")
      .attrs({ "data-testid": resolvedTestId })
      .children(
        h.header.class("oa-wallet-head").children(
          h.div.class("oa-wallet-title-group").children(
            statusGlyph,
            h.h2.class("oa-wallet-heading").children("Balance")
          ),
          Button(h, {
            variant: "ghost",
            color: "secondary",
            size: "sm",
            loading: isSyncing,
            onClick: WalletBalanceCardMessage.ClickedSync(),
            attrs: { "data-testid": `${resolvedTestId}-sync` },
            children: "Sync"
          })
        ),
        h.div.class("oa-wallet-balance-block").children(
          h.p
            .class("oa-wallet-balance-value")
            .attrs({ "data-testid": `${resolvedTestId}-sats` })
            .children(formatSats(status.balanceSats)),
          h.p
            .class("oa-wallet-balance-sub")
            .attrs({ "data-testid": `${resolvedTestId}-btc` })
            .children(formatBtcEquivalent(status.balanceSats))
        ),
        h.div.class("oa-wallet-meta-row").children(
          h.span.class("oa-wallet-chip").children(formatNetworkLabel(status.network)),
          h.span
            .class("oa-wallet-chip")
            .children(formatCustodyBackendLabel(status.storageBackend)),
          status.npub !== null
            ? Button(h, {
                size: "xs",
                variant: "soft",
                color: "secondary",
                onClick: WalletBalanceCardMessage.ClickedCopyNpub({ npub: status.npub }),
                attrs: {
                  "data-testid": `${resolvedTestId}-copy-npub`,
                  "data-copied": model.copiedNpub ? "" : undefined,
                  "aria-label": model.copiedNpub ? "Copied npub" : "Copy npub"
                },
                children: [
                  h.span
                    .class("oa-wallet-mono")
                    .attrs({ "data-words": "skip" })
                    .children(truncateWalletMiddle(status.npub, 10, 6)),
                  Icon(h, { name: model.copiedNpub ? "check" : "copy", size: 14 }),
                  model.copiedNpub ? h.span("Copied") : null
                ]
              })
            : null
        ),
        h.div.class("oa-wallet-actions").children(
          Button(h, {
            variant: "solid",
            color: "primary",
            size: "md",
            onClick: WalletBalanceCardMessage.ClickedReceive(),
            attrs: { "data-testid": `${resolvedTestId}-receive` },
            children: "Receive"
          }),
          Button(h, {
            variant: "outline",
            color: "secondary",
            size: "md",
            onClick: WalletBalanceCardMessage.ClickedSend(),
            attrs: { "data-testid": `${resolvedTestId}-send` },
            children: "Send"
          })
        )
      )
  }
})
