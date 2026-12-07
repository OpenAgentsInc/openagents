import type { Html } from "effect/ui/html"
import { Icon, type IconName } from "./Icon.ts"
import { RingGlyph, type RingGlyphOptions } from "./RingGlyph.ts"
import { checkWordBudget } from "./WordBudget.ts"

/**
 * The panel header (docs/design/DESIGN-SYSTEM.md §5.9).
 *
 * Glyph, one word, `×`. Nothing else.
 */
export interface PanelHeaderOptions<Msg> {
  /** The feature's glyph, from DESIGN-SYSTEM §3.4. */
  readonly icon?: IconName | undefined
  /** A ring in place of the icon, for a thread or an agent. */
  readonly ring?: RingGlyphOptions | undefined
  /** One word. */
  readonly title: string
  /** Shows `×` when set. */
  readonly onClose?: Msg | undefined
  /** The accessible name of `×`. Defaults to `Close`. */
  readonly closeLabel?: string | undefined
  /** Heading level. Defaults to 2. */
  readonly level?: 2 | 3 | 4 | undefined
  /** An id for the title, so the panel can use `aria-labelledby`. */
  readonly titleId?: string | undefined
  readonly className?: string | undefined
  readonly testId?: string | undefined
}

export const PanelHeader = <Msg>(h: Html.H<Msg>, options: PanelHeaderOptions<Msg>) => {
  checkWordBudget("PanelHeader", "title", options.title, 1)
  const level = options.level ?? 2
  const heading = level === 2 ? h.h2 : level === 3 ? h.h3 : h.h4
  return h.header
    .class(options.className ? `oa-panel-header ${options.className}` : "oa-panel-header")
    .attrs({ "data-testid": options.testId })
    .children(
      options.ring !== undefined
        ? RingGlyph(h, { decorative: true, ...options.ring })
        : options.icon !== undefined
        ? Icon(h, { name: options.icon, size: 16, className: "oa-panel-header-glyph" })
        : null,
      heading
        .class("oa-panel-header-title")
        .attrs({ id: options.titleId })
        .children(options.title),
      options.onClose !== undefined
        ? h.button
          .class("oa-panel-header-close")
          .attrs({ type: "button", "aria-label": options.closeLabel ?? "Close" })
          .on("click", options.onClose)
          .children(Icon(h, { name: "x", size: 16 }))
        : null
    )
}
