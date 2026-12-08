import type { Html } from "effect/ui/html"
import { Icon } from "./Icon.ts"
import { checkWordBudget, warnDarklitLimit } from "./WordBudget.ts"

/**
 * Suggestion cards (docs/design/DESIGN-SYSTEM.md §5.11,
 * docs/design/COMPONENT-LIBRARY.md §4.26).
 *
 * `×` on the left, a title, `>` on the right and one muted line. Always
 * dismissable and always sourced: the stack names where the cards come from.
 * At most 4 show. A card arrives as a skeleton and leaves by sliding out
 * while the stack closes.
 */
export interface SuggestionCardOptions<Msg> {
  readonly key?: string | undefined
  /** At most 8 words. */
  readonly title: string
  /** One line, at most 16 words. */
  readonly body?: string | undefined
  readonly onOpen: Msg
  readonly onDismiss: Msg
  /** The accessible name of `×`. Defaults to `Dismiss`. */
  readonly dismissLabel?: string | undefined
  /** Arriving: a skeleton block in place of the content. */
  readonly loading?: boolean | undefined
  /** Dismissed: slides out. Remove it from the list after 220ms. */
  readonly leaving?: boolean | undefined
  readonly className?: string | undefined
  readonly testId?: string | undefined
}

export const SUGGESTION_TITLE_WORDS = 8
export const SUGGESTION_BODY_WORDS = 16
export const SUGGESTION_SOURCE_WORDS = 3
export const SUGGESTION_MAX_VISIBLE = 4

export const SuggestionCard = <Msg>(h: Html.H<Msg>, options: SuggestionCardOptions<Msg>) => {
  const loading = options.loading === true
  const base = h.div
    .class(options.className ? `oa-suggestion-card ${options.className}` : "oa-suggestion-card")
    .attrs({
      "data-loading": loading ? "true" : undefined,
      "data-leaving": options.leaving ? "true" : undefined,
      "aria-busy": loading ? "true" : undefined,
      "data-testid": options.testId
    })
  const card = options.key !== undefined ? base.key(options.key) : base
  if (loading) {
    return card.children(h.span.class("sr-only oa-sr-only").children("Loading"))
  }
  checkWordBudget("SuggestionCard", "title", options.title, SUGGESTION_TITLE_WORDS)
  checkWordBudget("SuggestionCard", "body", options.body, SUGGESTION_BODY_WORDS)
  return card.children(
    h.button
      .class("oa-suggestion-card-dismiss")
      .attrs({
        type: "button",
        "aria-label": options.dismissLabel ?? "Dismiss",
        "data-testid": options.testId ? `${options.testId}-dismiss` : undefined
      })
      .on("click", options.onDismiss)
      .children(Icon(h, { name: "x", size: 14 })),
    h.button
      .class("oa-suggestion-card-main")
      .attrs({
        type: "button",
        "data-testid": options.testId ? `${options.testId}-open` : undefined
      })
      .on("click", options.onOpen)
      .children(
        h.span.class("oa-suggestion-card-title").children(options.title),
        Icon(h, { name: "chevron-right", size: 14, className: "oa-suggestion-card-chevron" }),
        options.body !== undefined
          ? h.span.class("oa-suggestion-card-body").children(options.body)
          : null
      )
  )
}

export interface SuggestionStackCard<Msg> extends SuggestionCardOptions<Msg> {
  readonly id: string
}

export interface SuggestionStackOptions<Msg> {
  /** Where the suggestions come from, in at most 3 words: `From this repo`. */
  readonly source: string
  /** The cards, most relevant first. At most 4 show. */
  readonly cards: ReadonlyArray<SuggestionStackCard<Msg>>
  readonly className?: string | undefined
  readonly testId?: string | undefined
}

/** A sourced stack of at most 4 suggestion cards. Renders nothing when empty. */
export const SuggestionStack = <Msg>(h: Html.H<Msg>, options: SuggestionStackOptions<Msg>) => {
  if (options.cards.length === 0) return null
  checkWordBudget("SuggestionStack", "source", options.source, SUGGESTION_SOURCE_WORDS)
  if (options.cards.length > SUGGESTION_MAX_VISIBLE) {
    warnDarklitLimit(
      "SuggestionStack",
      `has ${options.cards.length} cards, at most ${SUGGESTION_MAX_VISIBLE} show.`
    )
  }
  const cards = options.cards.slice(0, SUGGESTION_MAX_VISIBLE)
  return h.section
    .class(options.className ? `oa-suggestions ${options.className}` : "oa-suggestions")
    .attrs({ "aria-label": options.source, "data-testid": options.testId })
    .children(
      h.p.class("oa-suggestions-source").children(options.source),
      h.ul.class("oa-suggestions-list").children(
        ...cards.map(({ id, ...card }) =>
          h.li
            .key(id)
            .class("oa-suggestions-item")
            .attrs({ "data-leaving": card.leaving ? "true" : undefined })
            .children(
              SuggestionCard(h, {
                ...card,
                dismissLabel: card.dismissLabel ?? `Dismiss ${card.title}`,
                testId: card.testId ?? `suggestion-card-${id}`
              })
            )
        )
      )
    )
}
