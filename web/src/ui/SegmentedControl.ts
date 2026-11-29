import { ToggleGroup as KitToggleGroup } from "@effect/ui-kit"
import type { Html } from "@effect/ui/html"
import { Icon, type IconName } from "./Icon.ts"

export interface SegmentedOption {
  readonly value: string
  readonly label: string
  readonly icon?: IconName | undefined
  readonly disabled?: boolean | undefined
}

export interface SegmentedControlOptions<Msg> {
  readonly key?: string | undefined
  readonly value: string
  readonly options: ReadonlyArray<SegmentedOption>
  readonly size?: "sm" | "md" | "lg" | undefined
  readonly pill?: boolean | undefined
  readonly block?: boolean | undefined
  readonly disabled?: boolean | undefined
  readonly ariaLabel: string
  readonly testId?: string | undefined
  readonly className?: string | undefined
  readonly onChange: (value: string) => Msg | undefined
}

export const SegmentedControl = <Msg>(
  h: Html.H<Msg>,
  options: SegmentedControlOptions<Msg>
) =>
  KitToggleGroup(h, {
    ...(options.key !== undefined ? { key: options.key } : {}),
    props: {
      value: [options.value],
      items: options.options.map((opt) => ({
        value: opt.value,
        ...(opt.disabled !== undefined ? { disabled: opt.disabled } : {})
      })),
      multiple: false,
      ...(options.disabled !== undefined ? { disabled: options.disabled } : {})
    },
    onEmit: {
      Toggled: ({ value }) => {
        const next = value[0]
        return next !== undefined && next !== options.value ? options.onChange(next) : undefined
      }
    },
    view: (toggleGroup) =>
      toggleGroup
        .root(
          h.div
            .class(options.className ? `oa-segmented ${options.className}` : "oa-segmented")
            .attrs({
              "aria-label": options.ariaLabel,
              "data-size": options.size ?? "md",
              "data-pill": options.pill ? "" : undefined,
              "data-block": options.block ? "" : undefined,
              "data-testid": options.testId
            })
        )
        .children(
          options.options.map((opt) =>
            toggleGroup
              .item({
                element: h.button
                  .class("oa-segmented-option")
                  .attrs({
                    "data-testid":
                      options.testId !== undefined ? `${options.testId}-${opt.value}` : undefined
                  }),
                value: opt.value
              })
              .children(
                opt.icon ? Icon(h, { name: opt.icon, size: 14 }) : null,
                h.span(opt.label)
              )
          )
        )
  })
