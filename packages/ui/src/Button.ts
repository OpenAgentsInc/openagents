import { Command, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Effect, Schema } from "effect"
import { copyTextToClipboard } from "./dom/clipboard.ts"
import { Icon } from "./Icon.ts"
import { LoadingIndicator } from "./Indicator.ts"
import {
  ButtonVariant,
  ControlSize,
  SemanticColor,
  type UiChild
} from "./types.ts"

export interface BaseButtonOptions<Msg, C extends UiChild<Msg>> {
  readonly key?: string | undefined
  readonly color?: SemanticColor | undefined
  readonly variant?: ButtonVariant | undefined
  readonly size?: ControlSize | undefined
  readonly pill?: boolean | undefined
  readonly uniform?: boolean | undefined
  readonly block?: boolean | undefined
  readonly disabled?: boolean | undefined
  readonly selected?: boolean | undefined
  readonly className?: string | undefined
  readonly attrs?: Record<string, string | undefined> | undefined
  readonly onClick?: Msg | (() => Msg | undefined) | undefined
  readonly children: C
}

export type ButtonOptions<Msg, C extends UiChild<Msg>> =
  | (BaseButtonOptions<Msg, C> & {
      readonly type?: "button" | "reset" | undefined
      readonly loading?: boolean | undefined
    })
  | (BaseButtonOptions<Msg, C> & {
      readonly type: "submit"
      /** Every submit button MUST bind its in-flight state so it disables and shows a loading spinner. */
      readonly loading: boolean
    })

export interface SubmitButtonOptions<Msg, C extends UiChild<Msg>>
  extends BaseButtonOptions<Msg, C> {
  readonly type?: "button" | "submit" | undefined
  /** Required in-flight state: disables the button, blocks re-clicks, and renders the working spinner. */
  readonly loading: boolean
}

export const Button = <Msg, C extends UiChild<Msg>>(
  h: Html.H<Msg>,
  options: ButtonOptions<Msg, C>
) => {
  const isLoading = options.loading === true
  const isInert = Boolean(options.disabled || isLoading)
  let el = h.button
    .class(options.className ? `oa-btn ${options.className}` : "oa-btn")
    .attrs({
      type: options.type ?? "button",
      "data-color": options.color ?? "primary",
      "data-variant": options.variant ?? "solid",
      "data-size": options.size ?? "md",
      "data-pill": options.pill ? "" : undefined,
      "data-uniform": options.uniform ? "" : undefined,
      "data-block": options.block ? "" : undefined,
      "data-loading": isLoading ? "" : undefined,
      "data-selected": options.selected ? "" : undefined,
      "data-disabled": options.disabled && !isLoading ? "" : undefined,
      "aria-disabled": isInert ? "true" : undefined,
      "aria-busy": isLoading ? "true" : undefined,
      ...options.attrs
    })
    .prop("disabled", isInert)

  if (options.key !== undefined) {
    el = el.key(options.key)
  }

  if (options.onClick !== undefined && !isInert) {
    const handler = options.onClick
    el =
      typeof handler === "function"
        ? el.on("click", () => (handler as () => Msg | undefined)())
        : el.on("click", handler)
  }

  return el.children(
    isLoading
      ? h.span.class("oa-btn-working").children(LoadingIndicator(h, { size: 14 }))
      : null,
    h.span.class("oa-btn-inner").children(options.children)
  )
}

/**
 * Primary async/form submission button with mandatory `loading: boolean` feedback.
 * Disables, blocks repeat clicks, sets `aria-busy`, and renders the working spinner while `loading` is true.
 */
export const SubmitButton = <Msg, C extends UiChild<Msg>>(
  h: Html.H<Msg>,
  options: SubmitButtonOptions<Msg, C>
) =>
  Button(h, {
    ...options,
    color: options.color ?? "primary",
    variant: options.variant ?? "solid",
    type: options.type ?? "button",
    loading: options.loading
  } as ButtonOptions<Msg, C>)

export interface ButtonLinkOptions<Msg, C extends UiChild<Msg>> {
  readonly href: string
  readonly external?: boolean | undefined
  readonly native?: boolean | undefined
  readonly color?: SemanticColor | undefined
  readonly variant?: ButtonVariant | undefined
  readonly size?: ControlSize | undefined
  readonly pill?: boolean | undefined
  readonly uniform?: boolean | undefined
  readonly block?: boolean | undefined
  readonly selected?: boolean | undefined
  readonly disabled?: boolean | undefined
  readonly className?: string | undefined
  readonly attrs?: Record<string, string | undefined> | undefined
  readonly onClick?: Msg | undefined
  readonly children: C
}

export const ButtonLink = <Msg, C extends UiChild<Msg>>(
  h: Html.H<Msg>,
  options: ButtonLinkOptions<Msg, C>
) => {
  const isExternal = options.external ?? /^https?:\/\//.test(options.href)
  const isNativeServerRoute =
    options.native ??
    (options.href.startsWith("/api/") ||
      options.href === "/chat" ||
      options.href === "/chat/" ||
      options.href.startsWith("/chat?"))
  let el = h.a
    .class(options.className ? `oa-btn ${options.className}` : "oa-btn")
    .attrs({
      href: options.disabled ? undefined : options.href,
      target: isExternal ? "_blank" : isNativeServerRoute ? "_top" : undefined,
      rel: isExternal ? "noopener noreferrer" : undefined,
      "data-native-nav": isNativeServerRoute ? "true" : undefined,
      "data-color": options.color ?? "primary",
      "data-variant": options.variant ?? "solid",
      "data-size": options.size ?? "md",
      "data-pill": options.pill ? "" : undefined,
      "data-uniform": options.uniform ? "" : undefined,
      "data-block": options.block ? "" : undefined,
      "data-selected": options.selected ? "" : undefined,
      "data-disabled": options.disabled ? "" : undefined,
      "aria-disabled": options.disabled ? "true" : undefined,
      ...options.attrs
    })

  if (options.onClick !== undefined && !options.disabled) {
    const msg = options.onClick
    el = el.on(
      "click",
      (ev) => (ev.button === 0 && !ev.meta && !ev.ctrl && !ev.shift && !ev.alt ? msg : undefined),
      { preventDefault: true }
    )
  }

  return el.children(h.span.class("oa-btn-inner").children(options.children))
}

export const CopyButtonProps = Schema.Struct({
  copyValue: Schema.String,
  label: Schema.optional(Schema.String),
  copiedLabel: Schema.optional(Schema.String),
  color: Schema.optional(SemanticColor),
  variant: Schema.optional(ButtonVariant),
  size: Schema.optional(ControlSize),
  pill: Schema.optional(Schema.Boolean),
  uniform: Schema.optional(Schema.Boolean),
  disabled: Schema.optional(Schema.Boolean),
  ariaLabel: Schema.optional(Schema.String),
  testId: Schema.optional(Schema.String)
})
export type CopyButtonProps = typeof CopyButtonProps.Type

const CopyButtonModel = Schema.Struct({
  copied: Schema.Boolean
})

const CopyButtonMessage = UiSchema.TaggedEnum({
  ClickedCopy: {},
  ResetCopied: {}
})

const WriteClipboardAndReset = Command.make(
  "ui/WriteClipboardAndReset",
  { args: { value: Schema.String }, mode: "switch" },
  ({ value }) =>
    Effect.gen(function*() {
      yield* Effect.sync(() => {
        void copyTextToClipboard(value)
      })
      yield* Effect.sleep("1300 millis")
      return CopyButtonMessage.ResetCopied()
    })
)

export const CopyButton = Html.component({
  name: "CopyButton",
  props: CopyButtonProps,
  model: CopyButtonModel,
  message: CopyButtonMessage,
  restore: false
}).make({
  init: () => ({ copied: false }),
  update: {
    ClickedCopy: ($) => {
      if ($.props.disabled) return $.model
      return $.evolve({ copied: true }).run(
        WriteClipboardAndReset.make({ value: $.props.copyValue })
      )
    },
    ResetCopied: ($) => $.evolve({ copied: false })
  },
  view: (h, model) => {
    const props = h.props
    const hasLabel = props.label !== undefined || props.copiedLabel !== undefined
    const labelText = model.copied
      ? (props.copiedLabel ?? "Copied")
      : (props.label ?? "Copy")
    return Button(h, {
      color: props.color ?? "secondary",
      variant: props.variant ?? "ghost",
      size: props.size ?? "sm",
      pill: props.pill ?? false,
      uniform: props.uniform ?? !hasLabel,
      disabled: props.disabled,
      onClick: CopyButtonMessage.ClickedCopy(),
      attrs: {
        "aria-label": model.copied
          ? (props.copiedLabel ?? "Copied")
          : (props.ariaLabel ?? labelText),
        "data-copied": model.copied ? "" : undefined,
        "data-testid": props.testId
      },
      children: hasLabel
        ? [
          Icon(h, { name: model.copied ? "check" : "copy", size: 14 }),
          h.span(labelText)
        ]
        : Icon(h, { name: model.copied ? "check" : "copy", size: 14 })
    })
  }
})
