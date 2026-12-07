import type { Html } from "effect/ui/html"
import { Icon } from "./Icon.ts"
import { checkWordBudget } from "./WordBudget.ts"

/**
 * The value chip (docs/design/DESIGN-SYSTEM.md §5.10,
 * docs/design/COMPONENT-LIBRARY.md §4.6).
 *
 * A control that shows its own value: `Weekly`, `Opus`, `main`. It has no
 * visible label and no colour, and it opens a menu. Use it when the value
 * names itself. Otherwise use a labelled `Row`.
 */
export interface ValueChipOptions<Msg> {
  readonly key?: string | undefined
  /** The value. At most 2 words. */
  readonly value: string
  /**
   * The value is a name the person or a catalogue chose (a model, a folder, a
   * branch), not copy we wrote. It truncates and is not checked against the
   * word budget.
   */
  readonly named?: boolean | undefined
  /**
   * What the value is, for assistive technology only: `Model`, `Branch`.
   * The accessible name becomes `Model: Opus`.
   */
  readonly label?: string | undefined
  /** Whether its menu is open. */
  readonly expanded?: boolean | undefined
  /** The id of the menu it opens. */
  readonly controls?: string | undefined
  readonly onPress?: Msg | undefined
  readonly disabled?: boolean | undefined
  readonly className?: string | undefined
  readonly testId?: string | undefined
}

export const VALUE_CHIP_WORDS = 2

export const ValueChip = <Msg>(h: Html.H<Msg>, options: ValueChipOptions<Msg>) => {
  if (options.named !== true) {
    checkWordBudget("ValueChip", "value", options.value, VALUE_CHIP_WORDS)
  }
  const expanded = options.expanded === true
  const button = h.button
    .class(options.className ? `oa-value-chip ${options.className}` : "oa-value-chip")
    .attrs({
      type: "button",
      "aria-haspopup": "menu",
      "aria-expanded": expanded ? "true" : "false",
      "aria-controls": options.controls,
      "aria-label": options.label !== undefined ? `${options.label}: ${options.value}` : undefined,
      "data-named": options.named === true ? "true" : undefined,
      disabled: options.disabled ? "" : undefined,
      "data-testid": options.testId
    })
    .children(
      h.span.class("oa-value-chip-value").children(options.value),
      Icon(h, { name: "chevron-down", size: 12, className: "oa-value-chip-chevron" })
    )
  const keyed = options.key !== undefined ? button.key(options.key) : button
  return options.onPress !== undefined ? keyed.on("click", options.onPress) : keyed
}
