import type { Html } from "effect/ui/html"
import { RingGlyph } from "./RingGlyph.ts"
import type { UiChild } from "./types.ts"

/**
 * Navigation from the mark (docs/design/DESIGN-SYSTEM.md §5.7).
 *
 * On phone and in focus mode the mark at the top left opens the destination
 * tree. The content behind it dims to `--oa-dim`. There is no scrim colour,
 * blur or shadow. The mark, a press outside and Escape close it.
 */
export interface NavTreeOptions<Msg> {
  readonly key?: string | undefined
  readonly open: boolean
  readonly onClose: Msg
  /** The accessible name of the overlay. Defaults to "Navigation". */
  readonly label?: string | undefined
  /** A `ConnectorTree` of the destinations. */
  readonly tree: UiChild<Msg>
  readonly testId?: string | undefined
}

export const NavTree = <Msg>(h: Html.H<Msg>, options: NavTreeOptions<Msg>) => {
  if (!options.open) return null
  const prefix = options.testId ?? "nav-tree"
  const overlay = h.div
    .class("oa-nav-tree")
    .attrs({
      role: "dialog",
      "aria-modal": "true",
      "aria-label": options.label ?? "Navigation",
      "data-testid": prefix
    })
    .on("keydown", ({ key }) => (key === "Escape" ? options.onClose : undefined))
    .children(
      h.button
        .class("oa-nav-tree-dismiss")
        .attrs({
          type: "button",
          tabindex: "-1",
          "aria-label": "Close navigation",
          "data-testid": `${prefix}-dismiss`
        })
        .on("click", options.onClose),
      h.div.class("oa-nav-tree-panel").children(
        h.button
          .class("oa-shell-header-leading")
          .attrs({
            type: "button",
            "aria-label": "Close navigation",
            "aria-expanded": "true",
            "data-leading": "mark",
            "data-testid": `${prefix}-mark`
          })
          .on("click", options.onClose)
          .children(RingGlyph(h, { state: "mark", size: 14, decorative: true })),
        options.tree
      )
    )
  return options.key !== undefined ? overlay.key(options.key) : overlay
}
