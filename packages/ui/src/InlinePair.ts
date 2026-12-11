import type { Html } from "effect/ui/html"
import { checkWordBudget } from "./WordBudget.ts"

/**
 * The two-tone inline pair (docs/design/COMPONENT-LIBRARY.md §4.2).
 *
 * States a thing and its value on one line: bright for the thing, gray for the
 * value. It replaces a title stacked on a description. It never wraps. The
 * muted part truncates first.
 */
export interface InlinePairOptions {
  /** The thing. At most 3 words. */
  readonly primary: string
  /** Its value. At most 6 words. */
  readonly muted?: string | undefined
  /** One quiet separator between the parts, such as a mid-dot. */
  readonly separator?: string | undefined
  /** `ui` is 13px for rows and controls. `body` is 14px for statements. */
  readonly size?: "ui" | "body" | undefined
  readonly className?: string | undefined
  readonly testId?: string | undefined
  /** Optional `data-testid` placed directly on the muted value span. */
  readonly mutedTestId?: string | undefined
}

export const INLINE_PAIR_PRIMARY_WORDS = 3
export const INLINE_PAIR_MUTED_WORDS = 6

export const InlinePair = <Msg>(h: Html.H<Msg>, options: InlinePairOptions) => {
  checkWordBudget("InlinePair", "primary", options.primary, INLINE_PAIR_PRIMARY_WORDS)
  checkWordBudget("InlinePair", "muted", options.muted, INLINE_PAIR_MUTED_WORDS)
  return h.span
    .class(options.className ? `oa-inline-pair ${options.className}` : "oa-inline-pair")
    .attrs({
      "data-size": options.size ?? "ui",
      "data-testid": options.testId
    })
    .children(
      h.span.class("oa-inline-pair-primary").children(options.primary),
      options.muted !== undefined && options.separator !== undefined
        ? h.span
          .class("oa-inline-pair-separator")
          .attr("aria-hidden", "true")
          .children(options.separator)
        : null,
      options.muted !== undefined
        ? h.span
          .class("oa-inline-pair-muted")
          .attrs({ "data-testid": options.mutedTestId })
          .children(options.muted)
        : null
    )
}
