import { Checkbox as KitCheckbox } from "@effect/ui-kit"
import type { Html } from "@effect/ui/html"
import { Icon } from "./Icon.ts"

export interface CheckboxOptions<Msg> {
  readonly key?: string | undefined
  readonly checked: boolean
  readonly indeterminate?: boolean | undefined
  readonly disabled?: boolean | undefined
  readonly readOnly?: boolean | undefined
  readonly required?: boolean | undefined
  readonly name?: string | undefined
  readonly value?: string | undefined
  readonly label?: string | undefined
  readonly orientation?: "left" | "right" | undefined
  readonly ariaLabel?: string | undefined
  readonly testId?: string | undefined
  readonly className?: string | undefined
  readonly onCheckedChange: (checked: boolean) => Msg | undefined
}

export const Checkbox = <Msg>(h: Html.H<Msg>, options: CheckboxOptions<Msg>) =>
  KitCheckbox(h, {
    ...(options.key !== undefined ? { key: options.key } : {}),
    props: {
      checked: options.checked,
      ...(options.indeterminate !== undefined ? { indeterminate: options.indeterminate } : {}),
      ...(options.disabled !== undefined ? { disabled: options.disabled } : {}),
      ...(options.readOnly !== undefined ? { readOnly: options.readOnly } : {}),
      ...(options.required !== undefined ? { required: options.required } : {}),
      ...(options.name !== undefined ? { name: options.name } : {}),
      ...(options.value !== undefined ? { value: options.value } : {})
    },
    onEmit: {
      Toggled: ({ checked }) => options.onCheckedChange(checked)
    },
    view: (checkbox) => {
      const box = checkbox
        .root(
          h.button.class("oa-checkbox").attrs({
            "aria-label": options.ariaLabel ?? options.label,
            "data-testid": options.testId
          })
        )
        .children(
          checkbox
            .indicator(h.span.class("oa-checkbox-indicator"))
            .children(
              checkbox.indeterminate
                ? Icon(h, { name: "minus", size: 12 })
                : checkbox.checked
                  ? Icon(h, { name: "check", size: 12 })
                  : null
            )
        )

      if (!options.label) return box

      return h.label
        .class(
          options.className
            ? `oa-checkbox-container ${options.className}`
            : "oa-checkbox-container"
        )
        .attrs({
          "data-orientation": options.orientation ?? "left",
          "data-disabled": checkbox.disabled ? "" : undefined
        })
        .children(box, h.span.class("oa-checkbox-label").children(options.label))
    }
  })
