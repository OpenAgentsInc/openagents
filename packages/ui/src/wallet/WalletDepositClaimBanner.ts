import { Schema } from "effect"
import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Icon } from "../Icon.ts"
import { Button, InlinePair, RingGlyph } from "../primitives/index.ts"
import {
  formatSats,
  truncateWalletMiddle,
  WalletUnclaimedDepositView
} from "./contracts.ts"

export const WalletDepositClaimBannerProps = Schema.Struct({
  deposits: Schema.Array(WalletUnclaimedDepositView),
  claimingKey: Schema.optional(Schema.NullOr(Schema.String)),
  testId: Schema.optional(Schema.String)
})
export type WalletDepositClaimBannerProps = typeof WalletDepositClaimBannerProps.Type

export const WalletDepositClaimBannerModel = Schema.Struct({
  claimedKeys: Schema.Array(Schema.String)
})
export type WalletDepositClaimBannerModel = typeof WalletDepositClaimBannerModel.Type

export const WalletDepositClaimBannerMessage = UiSchema.TaggedEnum({
  ClickedClaim: {
    txid: Schema.String,
    vout: Schema.Number
  },
  ClickedClaimAll: {}
})
export type WalletDepositClaimBannerMessage = typeof WalletDepositClaimBannerMessage.Type

export const WalletDepositClaimBannerEvents = UiSchema.TaggedEnum({
  RequestedClaim: {
    txid: Schema.String,
    vout: Schema.Number
  },
  RequestedClaimAll: {}
})
export type WalletDepositClaimBannerEvents = typeof WalletDepositClaimBannerEvents.Type

const depositKey = (txid: string, vout: number): string => `${txid}:${vout}`

export const WalletDepositClaimBanner = Html.component({
  name: "WalletDepositClaimBanner",
  props: WalletDepositClaimBannerProps,
  model: WalletDepositClaimBannerModel,
  message: WalletDepositClaimBannerMessage,
  events: WalletDepositClaimBannerEvents,
  restore: false
}).make({
  init: () => ({ claimedKeys: [] }),
  update: {
    ClickedClaim: ($, { txid, vout }) => {
      const key = depositKey(txid, vout)
      if (
        $.model.claimedKeys.includes(key) ||
        $.props.claimingKey === "all" ||
        $.props.claimingKey === key
      ) {
        return $.model
      }
      return $.evolve({ claimedKeys: [...$.model.claimedKeys, key] }).emit(
        WalletDepositClaimBannerEvents.RequestedClaim({ txid, vout })
      )
    },
    ClickedClaimAll: ($) => {
      if ($.props.claimingKey === "all") return $.model
      const allKeys = $.props.deposits.map((item) => depositKey(item.txid, item.vout))
      const nextClaimed = Array.from(new Set([...$.model.claimedKeys, ...allKeys]))
      return $.evolve({ claimedKeys: nextClaimed }).emit(
        WalletDepositClaimBannerEvents.RequestedClaimAll()
      )
    }
  },
  view: (h, model) => {
    const { deposits, claimingKey, testId } = h.props
    const resolvedTestId = testId ?? "wallet-deposit-claim-banner"
    const claimedSet = new Set(model.claimedKeys)
    const unclaimedDeposits = deposits.filter(
      (item) => !claimedSet.has(depositKey(item.txid, item.vout))
    )
    const totalUnclaimedSats = unclaimedDeposits.reduce(
      (sum, item) => sum + item.amountSats,
      0
    )
    const isClaimingAll = claimingKey === "all"
    const showClaimAll = unclaimedDeposits.length > 1 || isClaimingAll

    return h.section
      .class("oa-wallet-banner")
      .attrs({ "data-testid": resolvedTestId })
      .children(
        h.header.class("oa-wallet-head").children(
          h.div.class("oa-wallet-title-group").children(
            RingGlyph(h, {
              state: isClaimingAll ? "working" : "semantic",
              tone: "warn",
              size: 12,
              label: isClaimingAll ? "Claiming deposits" : "Unclaimed deposits"
            }),
            h.h2.class("oa-wallet-heading").children("Unclaimed deposits"),
            InlinePair(h, {
              primary: formatSats(totalUnclaimedSats),
              muted:
                unclaimedDeposits.length === 0
                  ? "Claimed"
                  : `${unclaimedDeposits.length} pending`,
              testId: `${resolvedTestId}-total`
            })
          ),
          showClaimAll
            ? Button(h, {
                variant: "solid",
                color: "primary",
                size: "sm",
                loading: isClaimingAll,
                disabled: unclaimedDeposits.length === 0,
                onClick: WalletDepositClaimBannerMessage.ClickedClaimAll(),
                attrs: { "data-testid": `${resolvedTestId}-claim-all` },
                children: "Claim all"
              })
            : null
        ),
        h.div
          .class("oa-wallet-deposit-list")
          .attrs({ role: "list", "aria-label": "Unclaimed deposits" })
          .children(
            ...deposits.map((deposit) => {
              const key = depositKey(deposit.txid, deposit.vout)
              const isClaimed = claimedSet.has(key)
              const isClaiming = isClaimingAll || claimingKey === key

              return h.div
                .key(key)
                .class("oa-wallet-deposit-item")
                .attrs({
                  role: "listitem",
                  "data-testid": `${resolvedTestId}-item-${key}`
                })
                .children(
                  h.div.class("oa-wallet-field").children(
                    h.div.class("oa-wallet-meta-row").children(
                      h.span
                        .class("oa-wallet-mono")
                        .attrs({
                          "data-words": "skip",
                          "data-testid": `${resolvedTestId}-outpoint-${key}`
                        })
                        .children(`${truncateWalletMiddle(deposit.txid, 8, 6)}:${deposit.vout}`),
                      h.span
                        .class("oa-wallet-history-amount")
                        .children(formatSats(deposit.amountSats))
                    ),
                    deposit.claimError !== undefined && deposit.claimError.length > 0
                      ? h.div
                          .class("oa-wallet-meta-row")
                          .attrs({
                            role: "alert",
                            "data-testid": `${resolvedTestId}-error-${key}`
                          })
                          .children(
                            RingGlyph(h, {
                              state: "semantic",
                              tone: "alert",
                              size: 10,
                              label: "Claim error"
                            }),
                            h.span
                              .class("oa-wallet-field-label")
                              .children(deposit.claimError)
                          )
                      : null
                  ),
                  Button(h, {
                    variant: isClaimed ? "ghost" : "outline",
                    color: "secondary",
                    size: "sm",
                    loading: isClaiming,
                    disabled: isClaimed || isClaimingAll,
                    onClick: WalletDepositClaimBannerMessage.ClickedClaim({
                      txid: deposit.txid,
                      vout: deposit.vout
                    }),
                    attrs: {
                      "data-testid": `${resolvedTestId}-claim-${key}`,
                      "data-claimed": isClaimed ? "" : undefined
                    },
                    children: isClaimed
                      ? [Icon(h, { name: "check", size: 14 }), h.span("Claimed")]
                      : "Claim"
                  })
                )
            })
          )
      )
  }
})
