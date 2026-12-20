import { Command, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Effect, Schema } from "effect"
import { copyTextToClipboard } from "../dom/clipboard.ts"
import { Icon } from "../Icon.ts"
import {
  Button,
  InlinePair,
  Input,
  RingGlyph,
  SegmentedControl
} from "../primitives/index.ts"
import {
  formatSats,
  truncateWalletMiddle,
  WalletReceiveMethod,
  WalletReceiveResultView
} from "./contracts.ts"
import { encodeQrMatrix, qrMatrixToSvgPath } from "./qrMatrix.ts"

export const WalletReceivePanelProps = Schema.Struct({
  initialMethod: Schema.optional(WalletReceiveMethod),
  receiveResult: Schema.optional(Schema.NullOr(WalletReceiveResultView)),
  busy: Schema.optional(Schema.Boolean),
  errorMessage: Schema.optional(Schema.String),
  testId: Schema.optional(Schema.String)
})
export type WalletReceivePanelProps = typeof WalletReceivePanelProps.Type

export const WalletReceivePanelModel = Schema.Struct({
  method: WalletReceiveMethod,
  amountDraft: Schema.String,
  memoDraft: Schema.String,
  copied: Schema.Boolean
})
export type WalletReceivePanelModel = typeof WalletReceivePanelModel.Type

export const WalletReceivePanelMessage = UiSchema.TaggedEnum({
  PickedMethod: { method: WalletReceiveMethod },
  UpdatedAmount: { value: Schema.String },
  UpdatedMemo: { value: Schema.String },
  ClickedGenerate: {},
  ClickedCopy: { paymentRequest: Schema.String },
  ResetCopied: {}
})
export type WalletReceivePanelMessage = typeof WalletReceivePanelMessage.Type

export const WalletReceivePanelEvents = UiSchema.TaggedEnum({
  ChangedMethod: { method: WalletReceiveMethod },
  RequestedGenerate: {
    method: WalletReceiveMethod,
    amountSats: Schema.UndefinedOr(Schema.Number),
    description: Schema.UndefinedOr(Schema.String)
  },
  CopiedRequest: { paymentRequest: Schema.String }
})
export type WalletReceivePanelEvents = typeof WalletReceivePanelEvents.Type

const CopyReceiveRequestCmd = Command.make(
  "ui/WalletReceiveCopyRequest",
  { args: { value: Schema.String }, mode: "switch" },
  ({ value }) =>
    Effect.gen(function*() {
      yield* Effect.sync(() => {
        void copyTextToClipboard(value)
      })
      yield* Effect.sleep("1300 millis")
      return WalletReceivePanelMessage.ResetCopied()
    })
)

const toReceiveMethod = (raw: string): WalletReceiveMethod =>
  raw === "spark" || raw === "onchain" ? raw : "lightning"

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

export const WalletReceivePanel = Html.component({
  name: "WalletReceivePanel",
  props: WalletReceivePanelProps,
  model: WalletReceivePanelModel,
  message: WalletReceivePanelMessage,
  events: WalletReceivePanelEvents,
  restore: false
}).make({
  init: ($) => ({
    method: $.props.initialMethod ?? "lightning",
    amountDraft: "",
    memoDraft: "",
    copied: false
  }),
  update: {
    PickedMethod: ($, { method }) =>
      $.evolve({ method, copied: false }).emit(
        WalletReceivePanelEvents.ChangedMethod({ method })
      ),
    UpdatedAmount: ($, { value }) => $.evolve({ amountDraft: value }),
    UpdatedMemo: ($, { value }) => $.evolve({ memoDraft: value }),
    ClickedGenerate: ($) => {
      if ($.props.busy) return $.model
      return $.emit(
        WalletReceivePanelEvents.RequestedGenerate({
          method: $.model.method,
          amountSats: parseOptionalSats($.model.amountDraft),
          description: parseOptionalText($.model.memoDraft)
        })
      )
    },
    ClickedCopy: ($, { paymentRequest }) =>
      $.evolve({ copied: true })
        .emit(WalletReceivePanelEvents.CopiedRequest({ paymentRequest }))
        .run(CopyReceiveRequestCmd.make({ value: paymentRequest })),
    ResetCopied: ($) => $.evolve({ copied: false })
  },
  view: (h, model) => {
    const props = h.props
    const testId = props.testId ?? "wallet-receive-panel"
    const busy = props.busy === true
    const result = props.receiveResult ?? null
    const errorMessage = props.errorMessage?.trim() ?? ""

    const qrBlock =
      result !== null
        ? (() => {
            const matrix = encodeQrMatrix(result.paymentRequest)
            const { viewBoxSize, pathD } = qrMatrixToSvgPath(matrix)
            return h.div
              .class("oa-wallet-qr-stage")
              .attrs({ "data-testid": `${testId}-qr-stage` })
              .children(
                h.div
                  .class("oa-wallet-qr-frame")
                  .attrs({ "data-testid": `${testId}-qr-frame` })
                  .children(
                    h.svg
                      .class("oa-wallet-qr-svg")
                      .attrs({
                        viewBox: `0 0 ${viewBoxSize} ${viewBoxSize}`,
                        role: "img",
                        "aria-label": "Payment request QR code",
                        "data-testid": `${testId}-qr-svg`
                      })
                      .children(
                        h.path.attrs({
                          d: pathD,
                          fill: "currentColor"
                        })
                      )
                  ),
                h.div.class("oa-wallet-qr-details").children(
                  h.span
                    .class("oa-wallet-mono")
                    .attrs({
                      "data-words": "skip",
                      "data-testid": `${testId}-request`,
                      title: result.paymentRequest
                    })
                    .children(truncateWalletMiddle(result.paymentRequest, 18, 12)),
                  InlinePair(h, {
                    primary: "Fee",
                    muted: result.feeSats === 0 ? "0 sats" : formatSats(result.feeSats),
                    testId: `${testId}-fee`
                  }),
                  h.div.class("oa-wallet-actions").children(
                    Button(h, {
                      color: "secondary",
                      variant: "outline",
                      size: "sm",
                      onClick: WalletReceivePanelMessage.ClickedCopy({
                        paymentRequest: result.paymentRequest
                      }),
                      attrs: {
                        "data-testid": `${testId}-copy`,
                        "data-copied": model.copied ? "true" : undefined
                      },
                      children: [
                        Icon(h, { name: model.copied ? "check" : "copy", size: 14 }),
                        h.span(model.copied ? "Copied" : "Copy")
                      ]
                    })
                  )
                )
              )
          })()
        : null

    return h.section
      .class("oa-wallet-panel")
      .attrs({
        "data-testid": testId,
        "data-method": model.method
      })
      .children(
        h.div.class("oa-wallet-head").children(
          h.div.class("oa-wallet-title-group").children(
            RingGlyph(h, {
              state: busy ? "working" : "active",
              size: 10,
              decorative: true
            }),
            h.h2.class("oa-wallet-heading").children("Receive")
          ),
          SegmentedControl(h, {
            key: `${testId}-rail`,
            value: model.method,
            ariaLabel: "Receive rail",
            testId: `${testId}-rail`,
            size: "sm",
            disabled: busy,
            options: [
              { value: "lightning", label: "Lightning" },
              { value: "spark", label: "Spark" },
              { value: "onchain", label: "On-chain" }
            ],
            onChange: (value) =>
              WalletReceivePanelMessage.PickedMethod({
                method: toReceiveMethod(value)
              })
          })
        ),
        h.div.class("oa-wallet-fields").children(
          h.div.class("oa-wallet-field-row").children(
            h.div.class("oa-wallet-field").children(
              h.label
                .class("oa-wallet-field-label")
                .attrs({ for: `${testId}-amount-input` })
                .children("Amount (sats)"),
              Input(h, {
                id: `${testId}-amount-input`,
                value: model.amountDraft,
                placeholder: "10,000",
                type: "text",
                ariaLabel: "Amount in sats",
                testId: `${testId}-amount`,
                disabled: busy,
                attrs: { inputmode: "numeric" },
                onInput: (value) => WalletReceivePanelMessage.UpdatedAmount({ value })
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
                placeholder: "Trace payout",
                type: "text",
                ariaLabel: "Payment memo",
                testId: `${testId}-memo`,
                disabled: busy,
                onInput: (value) => WalletReceivePanelMessage.UpdatedMemo({ value })
              })
            )
          ),
          h.div.class("oa-wallet-actions").children(
            Button(h, {
              color: "primary",
              variant: "solid",
              size: "md",
              loading: busy,
              onClick: WalletReceivePanelMessage.ClickedGenerate(),
              attrs: { "data-testid": `${testId}-generate` },
              children: "Generate"
            })
          )
        ),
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
        qrBlock
      )
  }
})
