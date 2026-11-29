import type { Html } from "@effect/ui/html"
import { Icon, type IconName } from "./Icon.ts"
import type { SelectControlVariant } from "./types.ts"

export interface SelectControlTriggerOptions {
  readonly variant?: SelectControlVariant | undefined
  readonly size?: "2xs" | "xs" | "sm" | "md" | "lg" | undefined
  readonly pill?: boolean | undefined
  readonly block?: boolean | undefined
  readonly invalid?: boolean | undefined
  readonly disabled?: boolean | undefined
  readonly placeholder?: boolean | undefined
  readonly startIcon?: IconName | undefined
  readonly ariaLabel?: string | undefined
  readonly testId?: string | undefined
  readonly className?: string | undefined
}

export const selectControlButton = <Msg>(
  h: Html.H<Msg>,
  options: SelectControlTriggerOptions
) =>
  h.button
    .class(
      options.className ? `oa-select-control ${options.className}` : "oa-select-control"
    )
    .attrs({
      type: "button",
      "aria-label": options.ariaLabel,
      "data-variant": options.variant ?? "outline",
      "data-size": options.size ?? "sm",
      "data-pill": options.pill ? "" : undefined,
      "data-block": options.block ? "" : undefined,
      "data-invalid": options.invalid ? "" : undefined,
      "data-disabled": options.disabled ? "" : undefined,
      "data-placeholder": options.placeholder ? "" : undefined,
      "data-testid": options.testId
    })

export const SelectControl = <Msg>(
  h: Html.H<Msg>,
  options: SelectControlTriggerOptions & {
    readonly text: string
    readonly icon?: IconName | undefined
    readonly onClick?: Msg | undefined
  }
) => {
  let btn = selectControlButton(h, options).prop("disabled", Boolean(options.disabled))
  if (options.onClick !== undefined && !options.disabled) {
    btn = btn.on("click", options.onClick)
  }
  return btn.children(
    options.startIcon ? Icon(h, { name: options.startIcon, size: 14 }) : null,
    h.span.class("oa-select-value").children(options.text),
    h.span
      .class("oa-select-icon")
      .children(Icon(h, { name: options.icon ?? "chevrons-up-down", size: 14 }))
  )
}
