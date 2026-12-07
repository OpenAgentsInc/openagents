import { Tabs as KitTabs } from "effect/ui/kit"
import type { Html } from "effect/ui/html"
import { checkWordBudget, warnDarklitLimit } from "./WordBudget.ts"

/**
 * The word switcher (docs/design/DESIGN-SYSTEM.md §5.10,
 * docs/design/COMPONENT-LIBRARY.md §4.7).
 *
 * 2 or 3 one-word modes of a single surface, such as `Text` and `Voice`. The
 * active word is bright and the rest are faint. It is never a global mode
 * switch: OpenAgents has one conversation surface.
 *
 * Built on the kit's `Tabs`, so it is a `tablist` with arrow-key movement and
 * a roving tab stop.
 */
export interface WordSwitcherWord<Value extends string = string> {
  readonly value: Value
  /** One word. */
  readonly word: string
  readonly disabled?: boolean | undefined
}

/** Two or three words. The type refuses one, and four or more. */
export type WordSwitcherWords<Value extends string = string> =
  | readonly [WordSwitcherWord<Value>, WordSwitcherWord<Value>]
  | readonly [WordSwitcherWord<Value>, WordSwitcherWord<Value>, WordSwitcherWord<Value>]

export interface WordSwitcherOptions<Msg, Value extends string = string> {
  readonly key?: string | undefined
  /** The accessible name of the group: what the words switch. */
  readonly label: string
  readonly words: WordSwitcherWords<Value>
  readonly value: Value
  readonly onSelect: (value: Value) => Msg
  readonly className?: string | undefined
  readonly testId?: string | undefined
}

export const WordSwitcher = <Msg, Value extends string = string>(
  h: Html.H<Msg>,
  options: WordSwitcherOptions<Msg, Value>
) => {
  const all: ReadonlyArray<WordSwitcherWord<Value>> = options.words
  if (all.length < 2 || all.length > 3) {
    warnDarklitLimit(
      "WordSwitcher",
      `takes 2 or 3 words, got ${all.length}. Use Tabs or a ViewDock for more.`
    )
  }
  const words = all.slice(0, 3)
  for (const entry of words) checkWordBudget("WordSwitcher", "word", entry.word, 1)
  return KitTabs(h, {
    ...(options.key !== undefined ? { key: options.key } : {}),
    props: {
      value: options.value,
      activateOnFocus: true,
      tabs: words.map((entry) => ({
        value: entry.value,
        ...(entry.disabled !== undefined ? { disabled: entry.disabled } : {})
      }))
    },
    onEmit: {
      Selected: ({ value }) => options.onSelect(value as Value)
    },
    view: (tabs) =>
      tabs
        .list(
          h.div
            .class(options.className ? `oa-word-switcher ${options.className}` : "oa-word-switcher")
            .attrs({ "aria-label": options.label, "data-testid": options.testId })
        )
        .children(
          ...words.map((entry) =>
            tabs
              .tab({
                element: h.button
                  .key(`word-${entry.value}`)
                  .class("oa-word-switcher-word")
                  .attrs({ "data-testid": options.testId ? `${options.testId}-${entry.value}` : undefined }),
                value: entry.value
              })
              .children(entry.word)
          )
        )
  })
}
