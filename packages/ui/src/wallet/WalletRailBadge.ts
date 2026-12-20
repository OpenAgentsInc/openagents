import { Schema } from "effect"
import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Button, RingGlyph } from "../primitives/index.ts"
import { formatSats } from "./contracts.ts"

export const WalletRailBadgeProps = Schema.Struct({
  balanceSats: Schema.Number,
  initialized: Schema.Boolean,
  syncing: Schema.optional(Schema.Boolean),
  testId: Schema.optional(Schema.String)
})
export type WalletRailBadgeProps = typeof WalletRailBadgeProps.Type

export const WalletRailBadgeModel = Schema.Struct({})
export type WalletRailBadgeModel = typeof WalletRailBadgeModel.Type

export const WalletRailBadgeMessage = UiSchema.TaggedEnum({
  ClickedOpen: {}
})
export type WalletRailBadgeMessage = typeof WalletRailBadgeMessage.Type

export const WalletRailBadgeEvents = UiSchema.TaggedEnum({
  RequestedOpen: {}
})
export type WalletRailBadgeEvents = typeof WalletRailBadgeEvents.Type

export const WalletRailBadge = Html.component({
  name: "WalletRailBadge",
  props: WalletRailBadgeProps,
  model: WalletRailBadgeModel,
  message: WalletRailBadgeMessage,
  events: WalletRailBadgeEvents,
  restore: false
}).make({
  init: () => ({}),
  update: {
    ClickedOpen: ($) => $.emit(WalletRailBadgeEvents.RequestedOpen())
  },
  view: (h) => {
    const { balanceSats, initialized, syncing, testId } = h.props
    const isSyncing = syncing === true
    const resolvedTestId = testId ?? "wallet-rail-badge"
    const balanceLabel = initialized ? formatSats(balanceSats) : "0 sats"

    const glyph = isSyncing
      ? RingGlyph(h, { state: "working", size: 10, label: "Syncing wallet" })
      : initialized
        ? RingGlyph(h, { state: "semantic", tone: "ok", size: 10, label: "Wallet ready" })
        : RingGlyph(h, { state: "idle", size: 10, label: "Wallet idle" })

    return Button(h, {
      variant: "ghost",
      color: "secondary",
      size: "sm",
      className: "oa-wallet-rail-badge",
      onClick: WalletRailBadgeMessage.ClickedOpen(),
      attrs: {
        "data-testid": resolvedTestId,
        "aria-label": initialized
          ? `Open wallet (${balanceLabel})`
          : "Set up wallet"
      },
      children: initialized
        ? [glyph, h.span(balanceLabel)]
        : [
            glyph,
            h.span(balanceLabel),
            h.span.class("oa-wallet-rail-badge-muted").children("Set up")
          ]
    })
  }
})
