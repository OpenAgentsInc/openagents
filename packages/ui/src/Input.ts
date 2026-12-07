import type { Html } from "effect/ui/html"
import { Button } from "./Button.ts"
import { Icon } from "./Icon.ts"
import type { ControlSize, InputVariant, UiSlot } from "./types.ts"

export interface InputOptions<Msg, R = never> {
  readonly value: string
  readonly placeholder?: string | undefined
  readonly type?: string | undefined
  readonly name?: string | undefined
  readonly id?: string | undefined
  readonly variant?: InputVariant | undefined
  readonly size?: ControlSize | undefined
  readonly pill?: boolean | undefined
  readonly invalid?: boolean | undefined
  readonly disabled?: boolean | undefined
  readonly readOnly?: boolean | undefined
  readonly clearable?: boolean | undefined
  readonly startAdornment?: UiSlot<Msg, R> | undefined
  readonly endAdornment?: UiSlot<Msg, R> | undefined
  readonly className?: string | undefined
  readonly ariaLabel?: string | undefined
  readonly testId?: string | undefined
  readonly attrs?: Record<string, string | undefined> | undefined
  readonly onInput?: ((value: string) => Msg | undefined) | undefined
  readonly onClear?: Msg | undefined
  readonly onKeyDown?:
    | ((event: {
      readonly key: string
      readonly shift: boolean
      readonly meta: boolean
      readonly ctrl: boolean
      readonly alt: boolean
      readonly composing: boolean
    }) => Msg | undefined)
    | undefined
}

export const Input = <Msg, R = never>(
  h: Html.H<Msg>,
  options: InputOptions<Msg, R>
) => {
  const showClear = Boolean(
    options.clearable &&
      options.value.length > 0 &&
      !options.disabled &&
      !options.readOnly &&
      options.onClear !== undefined
  )
  const hasStart = options.startAdornment !== undefined && options.startAdornment !== null
  const hasEnd =
    showClear || (options.endAdornment !== undefined && options.endAdornment !== null)

  let inputEl = h.input
    .class("oa-input")
    .attrs({
      type: options.type ?? "text",
      name: options.name,
      id: options.id,
      placeholder: options.placeholder,
      "aria-label": options.ariaLabel,
      "data-testid": options.testId,
      "aria-invalid": options.invalid ? "true" : undefined,
      ...options.attrs
    })
    .prop("disabled", Boolean(options.disabled))
    .prop("readOnly", Boolean(options.readOnly))
    .value(options.value)

  if (options.onInput !== undefined) {
    const onInput = options.onInput
    inputEl = inputEl.on("input", ({ value }) => onInput(value))
  }

  if (options.onKeyDown !== undefined) {
    const onKeyDown = options.onKeyDown
    inputEl = inputEl.on("keydown", (evt) => onKeyDown(evt))
  }

  return h.div
    .class(options.className ? `oa-input-container ${options.className}` : "oa-input-container")
    .attrs({
      "data-variant": options.variant ?? "outline",
      "data-size": options.size ?? "md",
      "data-pill": options.pill ? "" : undefined,
      "data-invalid": options.invalid ? "" : undefined,
      "data-disabled": options.disabled ? "" : undefined,
      "data-has-start-adornment": hasStart ? "" : undefined,
      "data-has-end-adornment": hasEnd ? "" : undefined
    })
    .children(
      hasStart ? h.span.class("oa-input-adornment").children(options.startAdornment) : null,
      inputEl,
      showClear && options.onClear !== undefined
        ? Button(h, {
          color: "secondary",
          variant: "ghost",
          size: "3xs",
          uniform: true,
          pill: true,
          onClick: options.onClear,
          attrs: { "aria-label": "Clear input" },
          children: Icon(h, { name: "x", size: 12 })
        })
        : null,
      options.endAdornment !== undefined && options.endAdornment !== null
        ? h.span.class("oa-input-adornment").children(options.endAdornment)
        : null
    )
}
