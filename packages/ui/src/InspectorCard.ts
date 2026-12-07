import type { Html } from "effect/ui/html"
import { Icon } from "./Icon.ts"
import { RingGlyph, type RingGlyphOptions } from "./RingGlyph.ts"
import { checkWordBudget, countWords, warnDarklitLimit } from "./WordBudget.ts"

/**
 * The inspector card (docs/design/DESIGN-SYSTEM.md §5.4,
 * docs/design/COMPONENT-LIBRARY.md §4.17).
 *
 * The 260px Layer-1 card for a selected node: `○ Name`, a divider, at most 4
 * bullets, one summary line and one full-width state button. It appears on
 * selection, never by default. At most 35 words in all.
 */
export interface InspectorCardAction<Msg> {
  /** At most 3 words: `Connect`, `Run`, `Added`. */
  readonly label: string
  /** The action is done: a check and a quiet label, as in `✓ Added`. */
  readonly done?: boolean | undefined
  readonly onPress?: Msg | undefined
  readonly disabled?: boolean | undefined
  readonly testId?: string | undefined
}

type UpTo4<T> =
  | readonly []
  | readonly [T]
  | readonly [T, T]
  | readonly [T, T, T]
  | readonly [T, T, T, T]

export interface InspectorCardOptions<Msg> {
  /** The node's name. At most 3 words. */
  readonly name: string
  /** The node's ring. Defaults to an idle ring. */
  readonly ring?: RingGlyphOptions | undefined
  /** At most 4 bullets of at most 5 words. The type refuses a fifth. */
  readonly bullets?: UpTo4<string> | undefined
  /** One line, at most 12 words. */
  readonly summary?: string | undefined
  /** The one state button. */
  readonly action?: InspectorCardAction<Msg> | undefined
  readonly className?: string | undefined
  readonly testId?: string | undefined
}

export const INSPECTOR_CARD_BULLETS = 4
export const INSPECTOR_CARD_BULLET_WORDS = 5
export const INSPECTOR_CARD_SUMMARY_WORDS = 12
export const INSPECTOR_CARD_WORDS = 35

export const InspectorCard = <Msg>(h: Html.H<Msg>, options: InspectorCardOptions<Msg>) => {
  const all: ReadonlyArray<string> = options.bullets ?? []
  if (all.length > INSPECTOR_CARD_BULLETS) {
    warnDarklitLimit(
      "InspectorCard",
      `has ${all.length} bullets, the limit is ${INSPECTOR_CARD_BULLETS}. The rest are not shown.`
    )
  }
  const bullets = all.slice(0, INSPECTOR_CARD_BULLETS)
  checkWordBudget("InspectorCard", "name", options.name, 3)
  for (const bullet of bullets) {
    checkWordBudget("InspectorCard", "bullet", bullet, INSPECTOR_CARD_BULLET_WORDS)
  }
  checkWordBudget("InspectorCard", "summary", options.summary, INSPECTOR_CARD_SUMMARY_WORDS)
  checkWordBudget("InspectorCard", "action", options.action?.label, 3)
  const total = countWords(
    [options.name, ...bullets, options.summary ?? "", options.action?.label ?? ""].join(" ")
  )
  if (total > INSPECTOR_CARD_WORDS) {
    warnDarklitLimit("InspectorCard", `has ${total} words, the budget is ${INSPECTOR_CARD_WORDS}.`)
  }
  const action = options.action
  const done = action?.done === true
  const button = action !== undefined
    ? h.button
      .class("oa-inspector-card-action")
      .attrs({
        type: "button",
        "data-done": done ? "true" : undefined,
        "data-testid": action.testId,
        disabled: action.disabled ? "" : undefined
      })
      .children(
        done ? Icon(h, { name: "check", size: 14, className: "oa-inspector-card-check" }) : null,
        h.span(action.label)
      )
    : null
  return h.aside
    .class(options.className ? `oa-inspector-card ${options.className}` : "oa-inspector-card")
    .attrs({ "aria-label": options.name, "data-testid": options.testId })
    .children(
      h.header.class("oa-inspector-card-header").children(
        RingGlyph(h, options.ring ?? {}),
        h.h3.class("oa-inspector-card-name").children(options.name)
      ),
      bullets.length > 0
        ? h.ul
          .class("oa-inspector-card-bullets")
          .children(...bullets.map((bullet, index) => h.li.key(`bullet-${index}`).children(bullet)))
        : null,
      options.summary !== undefined
        ? h.p.class("oa-inspector-card-summary").children(options.summary)
        : null,
      button !== null && action?.onPress !== undefined ? button.on("click", action.onPress) : button
    )
}
