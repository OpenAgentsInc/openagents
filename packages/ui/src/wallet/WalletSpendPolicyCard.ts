import { Schema } from "effect"
import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Icon } from "../Icon.ts"
import {
  Button,
  InlinePair,
  RingGlyph,
  Row,
  RowList,
  Select,
  Switch
} from "../primitives/index.ts"
import {
  WALLET_AUTO_APPROVE_TIERS,
  WALLET_DAILY_TIERS,
  WALLET_PER_TX_TIERS,
  WalletSpendPolicyView,
  formatSats,
  formatSatsNumber
} from "./contracts.ts"

export const WalletSpendPolicyCardProps = Schema.Struct({
  policy: WalletSpendPolicyView,
  spentLast24hSats: Schema.Number,
  pendingUnknownCount: Schema.optional(Schema.Number),
  saving: Schema.optional(Schema.Boolean),
  saved: Schema.optional(Schema.Boolean),
  testId: Schema.optional(Schema.String)
})
export type WalletSpendPolicyCardProps = typeof WalletSpendPolicyCardProps.Type

export const WalletSpendPolicyCardEvents = UiSchema.TaggedEnum({
  SavedPolicy: { policy: WalletSpendPolicyView }
})
export type WalletSpendPolicyCardEvents = typeof WalletSpendPolicyCardEvents.Type

const WalletSpendPolicyCardModel = Schema.Struct({
  autoApproveMaxSats: Schema.Number,
  maxSingleSendSats: Schema.Number,
  dailySpendLimitSats: Schema.Number,
  allowOnchainWithdraw: Schema.Boolean,
  dirty: Schema.Boolean
})

const WalletSpendPolicyCardMessage = UiSchema.TaggedEnum({
  PickedAutoApprove: { value: Schema.String },
  PickedPerSend: { value: Schema.String },
  PickedDaily: { value: Schema.String },
  ToggledOnchainWithdraw: { checked: Schema.Boolean },
  ClickedSave: {}
})

const isPolicyDirty = (
  next: WalletSpendPolicyView,
  base: WalletSpendPolicyView
): boolean =>
  next.autoApproveMaxSats !== base.autoApproveMaxSats ||
  next.maxSingleSendSats !== base.maxSingleSendSats ||
  next.dailySpendLimitSats !== base.dailySpendLimitSats ||
  next.allowOnchainWithdraw !== base.allowOnchainWithdraw

const parseTierValue = (raw: string, fallback: number): number => {
  const parsed = Number(raw)
  return Number.isFinite(parsed) && parsed >= 0 ? Math.floor(parsed) : fallback
}

const buildTierItems = (
  tiers: ReadonlyArray<number>,
  current: number,
  zeroLabel?: string
): Array<{ readonly value: string; readonly label: string }> => {
  const merged = tiers.includes(current)
    ? [...tiers]
    : [...tiers, current].sort((a, b) => a - b)
  return merged.map((tier) => ({
    value: String(tier),
    label: tier === 0 && zeroLabel !== undefined ? zeroLabel : formatSats(tier)
  }))
}

export const WalletSpendPolicyCard = Html.component({
  name: "WalletSpendPolicyCard",
  props: WalletSpendPolicyCardProps,
  model: WalletSpendPolicyCardModel,
  message: WalletSpendPolicyCardMessage,
  events: WalletSpendPolicyCardEvents,
  restore: false
}).make({
  init: ($) => ({
    autoApproveMaxSats: $.props.policy.autoApproveMaxSats,
    maxSingleSendSats: $.props.policy.maxSingleSendSats,
    dailySpendLimitSats: $.props.policy.dailySpendLimitSats,
    allowOnchainWithdraw: $.props.policy.allowOnchainWithdraw,
    dirty: false
  }),
  update: {
    PickedAutoApprove: ($, { value }) => {
      const autoApproveMaxSats = parseTierValue(value, $.model.autoApproveMaxSats)
      const next: WalletSpendPolicyView = {
        autoApproveMaxSats,
        maxSingleSendSats: $.model.maxSingleSendSats,
        dailySpendLimitSats: $.model.dailySpendLimitSats,
        allowOnchainWithdraw: $.model.allowOnchainWithdraw
      }
      return $.evolve({
        autoApproveMaxSats,
        dirty: isPolicyDirty(next, $.props.policy)
      })
    },
    PickedPerSend: ($, { value }) => {
      const maxSingleSendSats = parseTierValue(value, $.model.maxSingleSendSats)
      const next: WalletSpendPolicyView = {
        autoApproveMaxSats: $.model.autoApproveMaxSats,
        maxSingleSendSats,
        dailySpendLimitSats: $.model.dailySpendLimitSats,
        allowOnchainWithdraw: $.model.allowOnchainWithdraw
      }
      return $.evolve({
        maxSingleSendSats,
        dirty: isPolicyDirty(next, $.props.policy)
      })
    },
    PickedDaily: ($, { value }) => {
      const dailySpendLimitSats = parseTierValue(value, $.model.dailySpendLimitSats)
      const next: WalletSpendPolicyView = {
        autoApproveMaxSats: $.model.autoApproveMaxSats,
        maxSingleSendSats: $.model.maxSingleSendSats,
        dailySpendLimitSats,
        allowOnchainWithdraw: $.model.allowOnchainWithdraw
      }
      return $.evolve({
        dailySpendLimitSats,
        dirty: isPolicyDirty(next, $.props.policy)
      })
    },
    ToggledOnchainWithdraw: ($, { checked }) => {
      const next: WalletSpendPolicyView = {
        autoApproveMaxSats: $.model.autoApproveMaxSats,
        maxSingleSendSats: $.model.maxSingleSendSats,
        dailySpendLimitSats: $.model.dailySpendLimitSats,
        allowOnchainWithdraw: checked
      }
      return $.evolve({
        allowOnchainWithdraw: checked,
        dirty: isPolicyDirty(next, $.props.policy)
      })
    },
    ClickedSave: ($) => {
      if (!$.model.dirty || $.props.saving) return $.model
      const policy: WalletSpendPolicyView = {
        autoApproveMaxSats: $.model.autoApproveMaxSats,
        maxSingleSendSats: $.model.maxSingleSendSats,
        dailySpendLimitSats: $.model.dailySpendLimitSats,
        allowOnchainWithdraw: $.model.allowOnchainWithdraw
      }
      return $.evolve({ dirty: false }).emit(
        WalletSpendPolicyCardEvents.SavedPolicy({ policy })
      )
    }
  },
  view: (h, model) => {
    const props = h.props
    const baseTestId = props.testId ?? "wallet-spend-policy-card"
    const spent = Math.max(0, Math.floor(props.spentLast24hSats))
    const daily = Math.max(0, Math.floor(model.dailySpendLimitSats))
    const pct = daily > 0 ? Math.min(100, Math.max(0, Math.round((spent / daily) * 100))) : 0
    const pendingUnknownCount = Math.max(0, Math.floor(props.pendingUnknownCount ?? 0))
    const saving = Boolean(props.saving)
    const showSaved = Boolean(props.saved) && !model.dirty && !saving

    return h.section
      .class("oa-wallet-card")
      .attrs({ "data-testid": baseTestId })
      .children(
        h.header.class("oa-wallet-head").children(
          h.div.class("oa-wallet-title-group").children(
            RingGlyph(h, {
              state: "semantic",
              tone: model.autoApproveMaxSats === 0 ? "ok" : "info",
              size: 12,
              label: model.autoApproveMaxSats === 0 ? "Ask always" : "Auto-approve active"
            }),
            h.h3.class("oa-wallet-heading").children("Agent policy")
          )
        ),
        h.div.class("oa-wallet-fields").children(
          h.div.class("oa-wallet-kv-line").children(
            h.span.class("oa-wallet-kv-label").children("24h spend"),
            h.span
              .class("oa-wallet-kv-value")
              .attrs({ "data-testid": `${baseTestId}-spend-meter-value` })
              .children(`${formatSatsNumber(spent)} / ${formatSats(daily)}`)
          ),
          h.div
            .class("oa-wallet-meter-track")
            .attrs({
              role: "progressbar",
              "aria-label": "Rolling 24h spend",
              "aria-valuemin": "0",
              "aria-valuemax": String(daily),
              "aria-valuenow": String(Math.min(spent, daily)),
              "data-testid": `${baseTestId}-meter`
            })
            .children(
              h.div.class("oa-wallet-meter-fill").attrs({
                style: `width: ${pct}%`
              })
            ),
          pendingUnknownCount > 0
            ? InlinePair(h, {
                primary: `${pendingUnknownCount} pending`,
                muted:
                  pendingUnknownCount === 1
                    ? "timeout reservation"
                    : "timeout reservations",
                separator: "·",
                testId: `${baseTestId}-pending-reservations`
              })
            : null
        ),
        RowList(h, {
          label: "Spend limits",
          testId: `${baseTestId}-limits`,
          children: [
            Row(h, {
              key: "auto-approve",
              label: "Auto-approve",
              size: "settings",
              control: h.span.attr("data-words", "skip").children(
                Select(h, {
                  key: "auto-approve-select",
                  props: {
                    value: String(model.autoApproveMaxSats),
                    items: buildTierItems(
                      WALLET_AUTO_APPROVE_TIERS,
                      model.autoApproveMaxSats,
                      "Ask always"
                    ),
                    variant: "outline",
                    size: "sm",
                    disabled: saving,
                    ariaLabel: "Auto-approve",
                    testId: `${baseTestId}-auto-approve`
                  },
                  onEmit: {
                    Picked: ({ value }) =>
                      WalletSpendPolicyCardMessage.PickedAutoApprove({ value })
                  }
                })
              )
            }),
            Row(h, {
              key: "per-send",
              label: "Per-send cap",
              size: "settings",
              control: h.span.attr("data-words", "skip").children(
                Select(h, {
                  key: "per-send-select",
                  props: {
                    value: String(model.maxSingleSendSats),
                    items: buildTierItems(WALLET_PER_TX_TIERS, model.maxSingleSendSats),
                    variant: "outline",
                    size: "sm",
                    disabled: saving,
                    ariaLabel: "Per-send cap",
                    testId: `${baseTestId}-per-send`
                  },
                  onEmit: {
                    Picked: ({ value }) =>
                      WalletSpendPolicyCardMessage.PickedPerSend({ value })
                  }
                })
              )
            }),
            Row(h, {
              key: "daily-cap",
              label: "Daily cap",
              size: "settings",
              control: h.span.attr("data-words", "skip").children(
                Select(h, {
                  key: "daily-cap-select",
                  props: {
                    value: String(model.dailySpendLimitSats),
                    items: buildTierItems(WALLET_DAILY_TIERS, model.dailySpendLimitSats),
                    variant: "outline",
                    size: "sm",
                    disabled: saving,
                    ariaLabel: "Daily cap",
                    testId: `${baseTestId}-daily-cap`
                  },
                  onEmit: {
                    Picked: ({ value }) =>
                      WalletSpendPolicyCardMessage.PickedDaily({ value })
                  }
                })
              )
            }),
            Row(h, {
              key: "onchain-withdraw",
              label: "On-chain withdraw",
              size: "settings",
              control: Switch(h, {
                checked: model.allowOnchainWithdraw,
                disabled: saving,
                ariaLabel: "On-chain withdraw",
                testId: `${baseTestId}-onchain-switch`,
                onCheckedChange: (checked) =>
                  WalletSpendPolicyCardMessage.ToggledOnchainWithdraw({ checked })
              })
            })
          ]
        }),
        h.footer.class("oa-wallet-actions").children(
          Button(h, {
            variant: "solid",
            color: "primary",
            size: "sm",
            loading: saving,
            disabled: !model.dirty && !saving,
            onClick: WalletSpendPolicyCardMessage.ClickedSave(),
            attrs: { "data-testid": `${baseTestId}-save` },
            children: "Save policy"
          }),
          showSaved
            ? h.span
                .class("oa-wallet-chip")
                .attrs({ "data-testid": `${baseTestId}-saved` })
                .children(Icon(h, { name: "check", size: 14 }), h.span("Saved"))
            : null
        )
      )
  }
})
