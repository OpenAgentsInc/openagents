import { Slider as KitSlider } from "@effect/ui-kit"
import type { Html } from "@effect/ui/html"

export interface SliderOptions<Msg> {
  readonly key?: string | undefined
  readonly value: number
  readonly min?: number | undefined
  readonly max?: number | undefined
  readonly step?: number | undefined
  readonly disabled?: boolean | undefined
  readonly label?: string | undefined
  readonly unit?: string | undefined
  readonly ariaLabel?: string | undefined
  readonly testId?: string | undefined
  readonly className?: string | undefined
  readonly onChange: (value: number) => Msg | undefined
}

export const Slider = <Msg>(h: Html.H<Msg>, options: SliderOptions<Msg>) =>
  KitSlider(h, {
    ...(options.key !== undefined ? { key: options.key } : {}),
    props: {
      value: options.value,
      ...(options.min !== undefined ? { min: options.min } : {}),
      ...(options.max !== undefined ? { max: options.max } : {}),
      ...(options.step !== undefined ? { step: options.step } : {}),
      ...(options.disabled !== undefined ? { disabled: options.disabled } : {})
    },
    onEmit: {
      Moved: ({ value }) =>
        typeof value === "number" ? options.onChange(value) : undefined,
      Committed: () => undefined
    },
    view: (slider) =>
      slider
        .root(
          h.div
            .class(options.className ? `oa-slider-wrap ${options.className}` : "oa-slider-wrap")
            .attrs({ "data-testid": options.testId })
        )
        .children(
          options.label !== undefined
            ? h.div.class("oa-slider-header").children(
              h.span(options.label),
              slider
                .value(h.output.class("oa-slider-output"))
                .children(`${options.value}${options.unit ?? ""}`)
            )
            : null,
          slider.control(h.div.class("oa-slider-control")).children(
            slider.track(h.div.class("oa-slider-track")).children(
              slider.indicator(h.div.class("oa-slider-range")),
              slider.thumb({
                element: h.div.class("oa-slider-thumb"),
                input: h.input.attr(
                  "aria-label",
                  options.ariaLabel ?? options.label ?? "Slider"
                )
              })
            )
          )
        )
  })
