import { RadioGroup as KitRadioGroup } from "effect/ui/kit"
import type { Html } from "effect/ui/html"
import { RingGlyph, type RingGlyphOptions } from "./RingGlyph.ts"

export interface RadioGroupOption {
  readonly value: string
  readonly label: string
  readonly disabled?: boolean | undefined
  /**
   * A ring after the label that marks this option, such as the one an agent
   * recommends. Give it a `label`: the ring is the only sign of the mark.
   */
  readonly ring?: RingGlyphOptions | undefined
}

export interface RadioGroupOptions<Msg> {
  readonly key?: string | undefined
  readonly value: string | null
  readonly options: ReadonlyArray<RadioGroupOption>
  readonly direction?: "row" | "col" | undefined
  readonly disabled?: boolean | undefined
  readonly readOnly?: boolean | undefined
  readonly required?: boolean | undefined
  readonly name?: string | undefined
  readonly ariaLabel: string
  readonly testId?: string | undefined
  readonly className?: string | undefined
  readonly onChange: (value: string) => Msg | undefined
}

export const RadioGroup = <Msg>(h: Html.H<Msg>, options: RadioGroupOptions<Msg>) =>
  KitRadioGroup(h, {
    ...(options.key !== undefined ? { key: options.key } : {}),
    props: {
      value: options.value,
      items: options.options.map((opt) => ({
        value: opt.value,
        ...(opt.disabled !== undefined ? { disabled: opt.disabled } : {})
      })),
      ...(options.disabled !== undefined ? { disabled: options.disabled } : {}),
      ...(options.readOnly !== undefined ? { readOnly: options.readOnly } : {}),
      ...(options.required !== undefined ? { required: options.required } : {}),
      ...(options.name !== undefined ? { name: options.name } : {})
    },
    onEmit: {
      Picked: ({ value }) => options.onChange(value)
    },
    view: (radioGroup) =>
      radioGroup
        .root(
          h.div
            .class(options.className ? `oa-radio-group ${options.className}` : "oa-radio-group")
            .attrs({
              "aria-label": options.ariaLabel,
              "data-direction": options.direction ?? "row",
              "data-testid": options.testId
            })
        )
        .children(
          options.options.map((opt) =>
            h.label
              .key(opt.value)
              .class("oa-radio-label")
              .attr("data-disabled", options.disabled || opt.disabled ? "" : undefined)
              .children(
                radioGroup
                  .radio({
                    element: h.button
                      .class("oa-radio-item")
                      .attr("aria-label", opt.label),
                    value: opt.value
                  })
                  .children(
                    radioGroup.indicator({
                      element: h.span.class("oa-radio-indicator"),
                      value: opt.value
                    })
                  ),
                h.span(opt.label),
                opt.ring !== undefined ? RingGlyph(h, opt.ring) : null
              )
          )
        )
  })
