import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Schema } from "effect"
import {
  Button,
  Input,
  RingGlyph,
  SegmentedControl
} from "../primitives/index.ts"
import {
  classifyWalletDestination,
  formatDestinationKindLabel,
  formatSats,
  formatSatsNumber,
  OnchainConfirmationSpeed,
  truncateWalletMiddle,
  WalletSendQuoteView
} from "./contracts.ts"

export const WalletSendPanelProps = Schema.Struct({
  initialDestination: Schema.optional(Schema.String),
  initialAmount: Schema.optional(Schema.String),
  initialMemo: Schema.optional(Schema.String),
  initialSpeed: Schema.optional(OnchainConfirmationSpeed),
  quote: Schema.optional(Schema.NullOr(WalletSendQuoteView)),
  busy: Schema.optional(Schema.Boolean),
  sending: Schema.optional(Schema.Boolean),
  sentPaymentId: Schema.optional(Schema.NullOr(Schema.String)),
  errorMessage: Schema.optional(Schema.String),
  testId: Schema.optional(Schema.String)
})
export type WalletSendPanelProps = typeof WalletSendPanelProps.Type

export const WalletSendPanelModel = Schema.Struct({
  destination: Schema.String,
  amountDraft: Schema.String,
  memoDraft: Schema.String,
  speed: OnchainConfirmationSpeed,
  idempotencyKey: Schema.String
})
export type WalletSendPanelModel = typeof WalletSendPanelModel.Type

export const WalletSendPanelMessage = UiSchema.TaggedEnum({
  UpdatedDestination: { value: Schema.String },
  UpdatedAmount: { value: Schema.String },
  UpdatedMemo: { value: Schema.String },
  PickedSpeed: { speed: OnchainConfirmationSpeed },
  ClickedReviewQuote: {},
  ClickedConfirmSend: {},
  ClickedReset: {}
})
export type WalletSendPanelMessage = typeof WalletSendPanelMessage.Type

export const WalletSendPanelEvents = UiSchema.TaggedEnum({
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
  RequestedReset: {}
})
export type WalletSendPanelEvents = typeof WalletSendPanelEvents.Type

let sendIdempotencySeq = 0

const nextSendIdempotencyKey = (): string => {
  if (
    typeof globalThis !== "undefined" &&
    typeof globalThis.crypto?.randomUUID === "function"
  ) {
    return globalThis.crypto.randomUUID()
  }
  sendIdempotencySeq += 1
  return `oa-send-${sendIdempotencySeq}`
}

const toConfirmationSpeed = (raw: string): OnchainConfirmationSpeed =>
  raw === "slow" || raw === "fast" ? raw : "medium"

const parseOptionalSats = (raw: string): number | undefined => {
  const cleaned = raw.replace(/[,\s_]/g, "")
  if (cleaned.length === 0 || !/^\d+$/.test(cleaned)) return undefined
  const parsed = Number.parseInt(cleaned, 10)
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : undefined
}

const parseOptionalText = (raw: string): string | undefined => {
  const trimmed = raw.trim()
  return trimmed.length > 0 ? trimmed : undefined
}

const isQuoteExceeded = (quote: WalletSendQuoteView | null): boolean =>
  Boolean(
    quote !== null &&
      (quote.quoteExceeded === true || quote.policyEvaluation.code === "quote_exceeded")
  )

export const WalletSendPanel = Html.component({
  name: "WalletSendPanel",
  props: WalletSendPanelProps,
  model: WalletSendPanelModel,
  message: WalletSendPanelMessage,
  events: WalletSendPanelEvents,
  restore: false
}).make({
  init: ($) => ({
    destination: $.props.initialDestination ?? "",
    amountDraft: $.props.initialAmount ?? "",
    memoDraft: $.props.initialMemo ?? "",
    speed: $.props.initialSpeed ?? "medium",
    idempotencyKey: nextSendIdempotencyKey()
  }),
  update: {
    UpdatedDestination: ($, { value }) =>
      $.evolve({
        destination: value,
        idempotencyKey: nextSendIdempotencyKey()
      }),
    UpdatedAmount: ($, { value }) =>
      $.evolve({
        amountDraft: value,
        idempotencyKey: nextSendIdempotencyKey()
      }),
    UpdatedMemo: ($, { value }) => $.evolve({ memoDraft: value }),
    PickedSpeed: ($, { speed }) =>
      $.evolve({
        speed,
        idempotencyKey: nextSendIdempotencyKey()
      }),
    ClickedReviewQuote: ($) => {
      if ($.props.busy || $.props.sending) return $.model
      const destination = $.model.destination.trim()
      if (destination.length === 0) return $.model
      return $.emit(
        WalletSendPanelEvents.RequestedQuote({
          destination,
          amountSats: parseOptionalSats($.model.amountDraft),
          confirmationSpeed: $.model.speed,
          comment: parseOptionalText($.model.memoDraft)
        })
      )
    },
    ClickedConfirmSend: ($) => {
      const quote = $.props.quote ?? null
      if (
        $.props.busy ||
        $.props.sending ||
        quote === null ||
        isQuoteExceeded(quote) ||
        !quote.policyEvaluation.allowed ||
        Boolean($.props.sentPaymentId)
      ) {
        return $.model
      }
      const destination = $.model.destination.trim() || quote.destination
      return $.emit(
        WalletSendPanelEvents.RequestedConfirmSend({
          destination,
          amountSats: quote.amountSats,
          confirmationSpeed: $.model.speed,
          comment: parseOptionalText($.model.memoDraft),
          idempotencyKey: $.model.idempotencyKey,
          maxApprovedTotalSats: quote.totalSats,
          maxApprovedFeeSats: quote.feeSats
        })
      )
    },
    ClickedReset: ($) =>
      $.evolve({
        destination: "",
        amountDraft: "",
        memoDraft: "",
        speed: $.props.initialSpeed ?? "medium",
        idempotencyKey: nextSendIdempotencyKey()
      }).emit(WalletSendPanelEvents.RequestedReset())
  },
  view: (h, model) => {
    const props = h.props
    const testId = props.testId ?? "wallet-send-panel"
    const busy = props.busy === true
    const sending = props.sending === true
    const locked = busy || sending
    const quote = props.quote ?? null
    const sentPaymentId = props.sentPaymentId?.trim() ?? ""
    const errorMessage = props.errorMessage?.trim() ?? ""

    const trimmedDest = model.destination.trim()
    const detectedKind = classifyWalletDestination(trimmedDest)
    const showOnchainSpeed =
      detectedKind === "bitcoin_onchain" ||
      detectedKind === "bip21" ||
      quote?.isOnchain === true

    const exceeded = isQuoteExceeded(quote)
    const policyBlocked = Boolean(
      quote !== null && !exceeded && !quote.policyEvaluation.allowed
    )
    const showConfirm = quote !== null && !exceeded

    const feeQuote = quote?.onchainFeeQuote
    const speedOptions = [
      {
        value: "slow",
        label:
          feeQuote !== undefined
            ? `Slow (${formatSatsNumber(feeQuote.slowSats)})`
            : "Slow"
      },
      {
        value: "medium",
        label:
          feeQuote !== undefined
            ? `Medium (${formatSatsNumber(feeQuote.mediumSats)})`
            : "Medium"
      },
      {
        value: "fast",
        label:
          feeQuote !== undefined
            ? `Fast (${formatSatsNumber(feeQuote.fastSats)})`
            : "Fast"
      }
    ]

    return h.section
      .class("oa-wallet-panel")
      .attrs({
        "data-testid": testId,
        "data-dest-kind": trimmedDest.length > 0 ? detectedKind : undefined
      })
      .children(
        h.div.class("oa-wallet-head").children(
          h.div.class("oa-wallet-title-group").children(
            RingGlyph(h, {
              state: locked ? "working" : "active",
              size: 10,
              decorative: true
            }),
            h.h2.class("oa-wallet-heading").children("Send")
          ),
          trimmedDest.length > 0
            ? h.span
                .class("oa-wallet-chip")
                .attrs({
                  "data-testid": `${testId}-dest-kind`,
                  "data-kind": detectedKind
                })
                .children(formatDestinationKindLabel(detectedKind))
            : null
        ),
        h.div.class("oa-wallet-fields").children(
          h.div.class("oa-wallet-field").children(
            h.label
              .class("oa-wallet-field-label")
              .attrs({ for: `${testId}-destination-input` })
              .children("Destination"),
            Input(h, {
              id: `${testId}-destination-input`,
              value: model.destination,
              placeholder: "Invoice, address, or Spark",
              type: "text",
              ariaLabel: "Payment destination",
              testId: `${testId}-destination`,
              disabled: locked,
              onInput: (value) => WalletSendPanelMessage.UpdatedDestination({ value })
            })
          ),
          h.div.class("oa-wallet-field-row").children(
            h.div.class("oa-wallet-field").children(
              h.label
                .class("oa-wallet-field-label")
                .attrs({ for: `${testId}-amount-input` })
                .children("Amount (sats)"),
              Input(h, {
                id: `${testId}-amount-input`,
                value: model.amountDraft,
                placeholder: "5,000",
                type: "text",
                ariaLabel: "Amount in sats",
                testId: `${testId}-amount`,
                disabled: locked,
                attrs: { inputmode: "numeric" },
                onInput: (value) => WalletSendPanelMessage.UpdatedAmount({ value })
              })
            ),
            h.div.class("oa-wallet-field").children(
              h.label
                .class("oa-wallet-field-label")
                .attrs({ for: `${testId}-memo-input` })
                .children("Memo"),
              Input(h, {
                id: `${testId}-memo-input`,
                value: model.memoDraft,
                placeholder: "Note",
                type: "text",
                ariaLabel: "Payment memo",
                testId: `${testId}-memo`,
                disabled: locked,
                onInput: (value) => WalletSendPanelMessage.UpdatedMemo({ value })
              })
            )
          ),
          showOnchainSpeed
            ? SegmentedControl(h, {
                key: `${testId}-speed`,
                value: model.speed,
                ariaLabel: "Confirmation speed",
                testId: `${testId}-speed`,
                size: "sm",
                disabled: locked,
                options: speedOptions,
                onChange: (value) =>
                  WalletSendPanelMessage.PickedSpeed({
                    speed: toConfirmationSpeed(value)
                  })
              })
            : null
        ),
        quote !== null
          ? h.div
              .class("oa-wallet-quote-box")
              .attrs({ "data-testid": `${testId}-quote` })
              .children(
                h.div.class("oa-wallet-kv-line").children(
                  h.span.class("oa-wallet-kv-label").children("Amount"),
                  h.span
                    .class("oa-wallet-kv-value")
                    .attrs({ "data-testid": `${testId}-quote-amount` })
                    .children(formatSats(quote.amountSats))
                ),
                h.div.class("oa-wallet-kv-line").children(
                  h.span.class("oa-wallet-kv-label").children("Fee"),
                  h.span
                    .class("oa-wallet-kv-value")
                    .attrs({ "data-testid": `${testId}-quote-fee` })
                    .children(formatSats(quote.feeSats))
                ),
                h.div.class("oa-wallet-divider"),
                h.div.class("oa-wallet-kv-line").children(
                  h.span.class("oa-wallet-kv-label").children("Total"),
                  h.span
                    .class("oa-wallet-kv-value")
                    .attrs({ "data-testid": `${testId}-quote-total` })
                    .children(formatSats(quote.totalSats))
                )
              )
          : null,
        exceeded
          ? h.div
              .class("oa-wallet-alert")
              .attrs({ role: "alert", "data-testid": `${testId}-quote-exceeded` })
              .children(
                RingGlyph(h, {
                  state: "semantic",
                  tone: "alert",
                  size: 10,
                  decorative: true
                }),
                h.span("Fee rose above quote — requote to send.")
              )
          : policyBlocked && quote !== null
          ? h.div
              .class("oa-wallet-alert")
              .attrs({ role: "alert", "data-testid": `${testId}-policy-alert` })
              .children(
                RingGlyph(h, {
                  state: "semantic",
                  tone: "warn",
                  size: 10,
                  decorative: true
                }),
                h.span(quote.policyEvaluation.reason ?? "Blocked by spend policy.")
              )
          : null,
        errorMessage.length > 0
          ? h.div
              .class("oa-wallet-alert")
              .attrs({ role: "alert", "data-testid": `${testId}-error` })
              .children(
                RingGlyph(h, {
                  state: "semantic",
                  tone: "alert",
                  size: 10,
                  decorative: true
                }),
                h.span(errorMessage)
              )
          : null,
        sentPaymentId.length > 0
          ? h.div
              .class("oa-wallet-alert")
              .attrs({ role: "status", "data-testid": `${testId}-receipt` })
              .children(
                RingGlyph(h, {
                  state: "semantic",
                  tone: "ok",
                  size: 10,
                  decorative: true
                }),
                h.span("Payment sent"),
                h.span
                  .class("oa-wallet-mono")
                  .attrs({
                    "data-words": "skip",
                    "data-testid": `${testId}-receipt-id`,
                    title: sentPaymentId
                  })
                  .children(truncateWalletMiddle(sentPaymentId, 10, 8))
              )
          : null,
        h.div.class("oa-wallet-actions").children(
          showConfirm
            ? Button(h, {
                color: "primary",
                variant: "solid",
                size: "md",
                loading: sending,
                disabled: busy || policyBlocked || sentPaymentId.length > 0,
                onClick: WalletSendPanelMessage.ClickedConfirmSend(),
                attrs: { "data-testid": `${testId}-confirm` },
                children: "Confirm send"
              })
            : Button(h, {
                color: "primary",
                variant: "solid",
                size: "md",
                loading: busy,
                disabled: sending || trimmedDest.length === 0,
                onClick: WalletSendPanelMessage.ClickedReviewQuote(),
                attrs: { "data-testid": `${testId}-review` },
                children: "Review quote"
              }),
          Button(h, {
            color: "secondary",
            variant: "ghost",
            size: "md",
            disabled: locked,
            onClick: WalletSendPanelMessage.ClickedReset(),
            attrs: { "data-testid": `${testId}-clear` },
            children: "Clear"
          })
        )
      )
  }
})
