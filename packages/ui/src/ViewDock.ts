import { Tabs as KitTabs } from "effect/ui/kit"
import type { Html } from "effect/ui/html"
import { Icon, type IconName } from "./Icon.ts"
import { warnDarklitLimit } from "./WordBudget.ts"

/**
 * The view dock (docs/design/DESIGN-SYSTEM.md §5.9,
 * docs/design/COMPONENT-LIBRARY.md §4.25).
 *
 * A row of glyph tiles that switch the views of one thread: Thread,
 * Structure, Canvas, Changes, Files, Terminal. Each view replaces the content
 * area. At most 6 tiles, 8px apart. The active tile is inverted.
 *
 * Built on the kit's `Tabs`, so it is a `tablist`: arrow keys move between
 * tiles and Enter or Space opens a view.
 */
export interface ViewDockItem<Value extends string = string> {
  readonly value: Value
  /** The feature glyph, from DESIGN-SYSTEM §3.4. */
  readonly icon: IconName
  /** The accessible name: the view's one word. */
  readonly label: string
  readonly disabled?: boolean | undefined
  /** The id of the hint that explains the view. */
  readonly describedBy?: string | undefined
}

type UpTo6<T> =
  | readonly [T]
  | readonly [T, T]
  | readonly [T, T, T]
  | readonly [T, T, T, T]
  | readonly [T, T, T, T, T]
  | readonly [T, T, T, T, T, T]

/** One to six tiles. The type refuses a seventh. */
export type ViewDockItems<Value extends string = string> = UpTo6<ViewDockItem<Value>>

export const VIEW_DOCK_MAX_TILES = 6

export interface ViewDockOptions<Msg, Value extends string = string> {
  readonly key?: string | undefined
  /** The accessible name of the dock. */
  readonly label: string
  readonly items: ViewDockItems<Value>
  readonly value: Value
  readonly onSelect: (value: Value) => Msg
  /** 36px tiles (default), or 32px in a dense header. */
  readonly size?: "tile" | "dock" | undefined
  readonly className?: string | undefined
  readonly testId?: string | undefined
}

export const ViewDock = <Msg, Value extends string = string>(
  h: Html.H<Msg>,
  options: ViewDockOptions<Msg, Value>
) => {
  const all: ReadonlyArray<ViewDockItem<Value>> = options.items
  if (all.length > VIEW_DOCK_MAX_TILES) {
    warnDarklitLimit(
      "ViewDock",
      `has ${all.length} tiles, the limit is ${VIEW_DOCK_MAX_TILES}. The rest are not shown.`
    )
  }
  const items = all.slice(0, VIEW_DOCK_MAX_TILES)
  const prefix = options.testId
  return KitTabs(h, {
    ...(options.key !== undefined ? { key: options.key } : {}),
    props: {
      value: options.value,
      tabs: items.map((item) => ({
        value: item.value,
        ...(item.disabled !== undefined ? { disabled: item.disabled } : {})
      }))
    },
    onEmit: {
      Selected: ({ value }) => options.onSelect(value as Value)
    },
    view: (tabs) =>
      tabs
        .list(
          h.div
            .class(options.className ? `oa-view-dock ${options.className}` : "oa-view-dock")
            .attrs({ "aria-label": options.label, "data-testid": options.testId })
        )
        .children(
          ...items.map((item) =>
            tabs
              .tab({
                element: h.button
                  .key(`view-${item.value}`)
                  .class("oa-glyph-tile")
                  .attrs({
                    "aria-label": item.label,
                    "aria-describedby": item.describedBy,
                    "data-size": options.size ?? "tile",
                    "data-testid": prefix ? `${prefix}-${item.value}` : undefined
                  }),
                value: item.value
              })
              .children(Icon(h, { name: item.icon, size: 16 }))
          )
        )
  })
}
