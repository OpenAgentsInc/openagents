import { Command, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Effect, Schema } from "effect"
import { Button } from "../ui/Button.ts"
import { Icon } from "../ui/Icon.ts"
import { Textarea } from "../ui/Textarea.ts"

interface NativeDesktopMessageHandler {
  readonly postMessage: (payload: unknown) => void
}

interface NativeDesktopWindow {
  readonly webkit?: {
    readonly messageHandlers?: {
      readonly oaDesktop?: NativeDesktopMessageHandler | undefined
    } | undefined
  } | undefined
  __oaBareAck?: ((id: string, accepted: boolean) => void) | undefined
}

const pendingAcks = new Map<string, (accepted: boolean) => void>()
let nextRequestSeq = 0

const getNativeHandler = (): NativeDesktopMessageHandler | undefined => {
  if (typeof window === "undefined") return undefined
  return (window as unknown as NativeDesktopWindow).webkit?.messageHandlers?.oaDesktop
}

const ensureAckDispatcher = (): void => {
  if (typeof window === "undefined") return
  const win = window as unknown as NativeDesktopWindow
  if (win.__oaBareAck === undefined) {
    win.__oaBareAck = (id: string, accepted: boolean) => {
      const resolve = pendingAcks.get(id)
      if (resolve) {
        pendingAcks.delete(id)
        resolve(accepted)
      }
    }
  }
}

export const startNativeWindowDrag = (): void => {
  getNativeHandler()?.postMessage({ method: "drag" })
}

export const BareMsg = UiSchema.TaggedEnum({
  DraftChanged: { value: Schema.String },
  Submit: {},
  SubmitAck: { accepted: Schema.Boolean }
})
export type BareMsg = typeof BareMsg.Type

export class SubmitBarePrompt extends Command.Service<SubmitBarePrompt>()(
  "openagents/SubmitBarePrompt",
  {
    args: { text: Schema.String },
    success: BareMsg
  }
) {
  static readonly layer = this.toLayer(({ text }) =>
    Effect.promise<BareMsg>(
      () =>
        new Promise((resolve) => {
          const trimmed = text.trim()
          if (trimmed.length === 0) {
            resolve(BareMsg.SubmitAck({ accepted: false }))
            return
          }
          const handler = getNativeHandler()
          if (!handler) {
            resolve(BareMsg.SubmitAck({ accepted: true }))
            return
          }
          ensureAckDispatcher()
          const id = `bare_${++nextRequestSeq}`
          pendingAcks.set(id, (accepted) => resolve(BareMsg.SubmitAck({ accepted })))
          handler.postMessage({ id, method: "submit", text })
        })
    )
  )
}

export const BareModel = Schema.Struct({
  draft: Schema.String,
  submitting: Schema.Boolean
})
export type BareModel = typeof BareModel.Type

export const BareApp = Html.component({
  name: "BareApp",
  model: BareModel,
  message: BareMsg,
  restore: false
}).make({
  init: () => ({ draft: "", submitting: false }),
  update: {
    DraftChanged: ($, msg) =>
      $.model.submitting ? $.model : $.evolve({ draft: msg.value }),
    Submit: ($) => {
      if ($.model.submitting || $.model.draft.trim().length === 0) {
        return $.model
      }
      return $.evolve({ submitting: true }).run(
        SubmitBarePrompt.make({ text: $.model.draft })
      )
    },
    SubmitAck: ($, msg) =>
      $.evolve({
        draft: msg.accepted ? "" : $.model.draft,
        submitting: false
      })
  },
  view: (h, model) => {
    const canSubmit = !model.submitting && model.draft.trim().length > 0
    return h.main
      .class("oa-bare-shell")
      .children(
        h.form
          .class("oa-bare-form")
          .on("submit", () => BareMsg.Submit(), { preventDefault: true })
          .children(
            h.div.class("oa-bare-bar").children(
              Textarea(h, {
                value: model.draft,
                rows: 1,
                maxRows: 6,
                autoResize: true,
                autoFocus: true,
                variant: "outline",
                attrs: {
                  "aria-label": "Message",
                  "data-testid": "bare-input"
                },
                onInput: (value): BareMsg => BareMsg.DraftChanged({ value }),
                onKeyDown: (evt): BareMsg | undefined => {
                  if (evt.key === "Enter" && !evt.shift && !evt.composing) {
                    return BareMsg.Submit()
                  }
                  return undefined
                }
              }),
              Button(h, {
                type: "submit",
                color: "primary",
                variant: "solid",
                size: "sm",
                pill: true,
                uniform: true,
                disabled: !canSubmit,
                className: "oa-bare-submit",
                attrs: {
                  "aria-label": "Submit",
                  "data-testid": "bare-submit"
                },
                children: Icon(h, { name: "arrow-up", size: 16 })
              })
            )
          )
      )
  }
})
