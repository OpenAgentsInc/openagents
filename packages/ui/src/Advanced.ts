import { Collapsible as KitCollapsible } from "effect/ui/kit"
import type { Html } from "effect/ui/html"
import { Icon } from "./Icon.ts"
import type { UiSlot } from "./types.ts"
import { checkWordBudget } from "./WordBudget.ts"

/**
 * The `Advanced` disclosure (docs/design/DESIGN-SYSTEM.md §5.5).
 *
 * Technical fields stay closed behind one word at the end of a section: URLs,
 * environment variables, limits, protocol names. Built on the kit's
 * `Collapsible`, so it has the button, `aria-expanded` and the panel wiring.
 */
export interface AdvancedOptions<Msg, R = never> {
  readonly key?: string | undefined
  readonly open: boolean
  readonly onOpenChange: (open: boolean) => Msg | undefined
  /** One word. Defaults to `Advanced`. */
  readonly label?: string | undefined
  readonly disabled?: boolean | undefined
  readonly testId?: string | undefined
  readonly children: UiSlot<Msg, R>
}

export const Advanced = <Msg, R = never>(
  h: Html.H<Msg>,
  options: AdvancedOptions<Msg, R>
) => {
  const label = options.label ?? "Advanced"
  checkWordBudget("Advanced", "label", label, 1)
  return KitCollapsible(h, {
    ...(options.key !== undefined ? { key: options.key } : {}),
    props: {
      open: options.open,
      ...(options.disabled !== undefined ? { disabled: options.disabled } : {})
    },
    onEmit: {
      Toggled: ({ open }) => options.onOpenChange(open),
      Settled: () => undefined
    },
    view: (collapsible) =>
      collapsible
        .root(
          // The kit marks the root `data-open` or `data-closed`.
          h.div.class("oa-advanced").attrs({ "data-testid": options.testId })
        )
        .children(
          collapsible
            .trigger(h.button.class("oa-advanced-trigger").attr("type", "button"))
            .children(
              Icon(h, { name: "chevron-right", size: 14, className: "oa-advanced-chevron" }),
              h.span(label)
            ),
          collapsible.panel(
            h.div.class("oa-advanced-panel").children(options.children)
          )
        )
  })
}
