import { Switch as KitSwitch } from "@effect/ui-kit"
import type { Html } from "@effect/ui/html"

export interface SwitchOptions<Msg> {
  readonly checked: boolean
  readonly disabled?: boolean | undefined
  readonly readOnly?: boolean | undefined
  readonly required?: boolean | undefined
  readonly name?: string | undefined
  readonly value?: string | undefined
  readonly label?: string | undefined
  readonly labelPosition?: "start" | "end" | undefined
  readonly ariaLabel?: string | undefined
  readonly testId?: string | undefined
  readonly className?: string | undefined
  readonly onCheckedChange: (checked: boolean) => Msg | undefined
}

export const Switch = <Msg>(h: Html.H<Msg>, options: SwitchOptions<Msg>) =>
  KitSwitch(h, {
    props: {
      checked: options.checked,
      ...(options.disabled !== undefined ? { disabled: options.disabled } : {}),
      ...(options.readOnly !== undefined ? { readOnly: options.readOnly } : {}),
      ...(options.required !== undefined ? { required: options.required } : {}),
      ...(options.name !== undefined ? { name: options.name } : {}),
      ...(options.value !== undefined ? { value: options.value } : {})
    },
    onToggle: ({ checked }) => options.onCheckedChange(checked),
    view: (parts) => {
      const track = parts
        .root(
          h.button.class("oa-switch-track").attrs({
            "aria-label": options.ariaLabel ?? options.label,
            "data-tone": "monochrome",
            "data-testid": options.testId
          })
        )
        .children(parts.thumb(h.span.class("oa-switch-thumb")))

      if (!options.label) return track

      return h.label
        .class(
          options.className
            ? `oa-switch-container ${options.className}`
            : "oa-switch-container"
        )
        .attrs({
          "data-label-position": options.labelPosition ?? "end",
          "data-disabled": parts.disabled ? "" : undefined
        })
        .children(track, h.span(options.label))
    }
  })
