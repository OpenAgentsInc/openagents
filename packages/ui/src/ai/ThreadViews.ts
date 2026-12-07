import type { Html } from "effect/ui/html"
import type { IconName } from "../Icon.ts"
import { type MenuActionItem, MoreMenu } from "../Menu.ts"
import { PanelHeader } from "../PanelHeader.ts"
import type { UiSlot } from "../types.ts"
import { ViewDock, type ViewDockItem, type ViewDockItems } from "../ViewDock.ts"

/**
 * The views of one thread (docs/design/DESIGN-SYSTEM.md §5.9).
 *
 * A dock of glyph tiles switches the view. Each view replaces the stream, or
 * sits beside it as a column at 1440px and wider when `Split` is on. A view
 * is another way to look at the one conversation, so the composer stays.
 */
export type ThreadViewName = "thread" | "structure" | "changes" | "files" | "terminal" | "preview" | "doc"

export const threadViewWords: Record<
  ThreadViewName,
  { readonly title: string; readonly icon: IconName }
> = {
  thread: { title: "Thread", icon: "message-square" },
  structure: { title: "Structure", icon: "rail" },
  changes: { title: "Changes", icon: "diff" },
  files: { title: "Files", icon: "folder" },
  terminal: { title: "Terminal", icon: "terminal" },
  preview: { title: "Preview", icon: "play" },
  doc: { title: "Doc", icon: "file-text" }
}

const dockItem = (view: ThreadViewName): ViewDockItem<ThreadViewName> => ({
  value: view,
  icon: threadViewWords[view].icon,
  label: threadViewWords[view].title
})

export interface ThreadViewDockOptions<Msg> {
  readonly view: ThreadViewName
  readonly onSelect: (view: ThreadViewName) => Msg
  /**
   * The views this host can show. A view the host cannot back has no tile.
   * Thread is always there. Default: all five tiles and Preview.
   */
  readonly views?: ReadonlyArray<ThreadViewName> | undefined
  /** Shows `Split`: the view sits beside the stream. Offer it at 1440px and wider only. */
  readonly canSplit?: boolean | undefined
  readonly split?: boolean | undefined
  readonly onToggleSplit?: Msg | undefined
  /** More actions for the dock's `···`, after Preview and Split. */
  readonly more?: ReadonlyArray<MenuActionItem> | undefined
  readonly onMore?: ((value: string) => Msg | undefined) | undefined
  /** False where the host's own `···` holds Preview and Split, as the header does. */
  readonly menu?: boolean | undefined
  /** Opens the menu upward, for a dock above the composer. */
  readonly menuSide?: "top" | "bottom" | undefined
  readonly testId?: string | undefined
}

/** Five tiles and `···`. Preview and Split are behind `···`, the dock's own or the host's. */
export const ThreadViewDock = <Msg>(h: Html.H<Msg>, options: ThreadViewDockOptions<Msg>) => {
  const prefix = options.testId ?? "thread-view"
  const { view } = options
  const has = (name: ThreadViewName): boolean =>
    name === "thread" || options.views === undefined || options.views.includes(name)
  const [a, b, c, d] = (["structure", "changes", "files", "terminal"] as const).filter(has).map(dockItem)
  const thread = dockItem("thread")
  // At most five: Thread and the four the host backs.
  const tiles: ViewDockItems<ThreadViewName> =
    a === undefined
      ? [thread]
      : b === undefined
        ? [thread, a]
        : c === undefined
          ? [thread, a, b]
          : d === undefined
            ? [thread, a, b, c]
            : [thread, a, b, c, d]
  const menuItems: ReadonlyArray<MenuActionItem> = [
    ...(has("doc")
      ? [
          {
            value: "doc",
            label: "Doc",
            icon: "file-text" as const,
            ...(view === "doc" ? { checked: true } : {}),
            testId: `${prefix}-doc`
          }
        ]
      : []),
    ...(has("preview")
      ? [
          {
            value: "preview",
            label: "Preview",
            icon: "play" as const,
            ...(view === "preview" ? { checked: true } : {}),
            testId: `${prefix}-preview`
          }
        ]
      : []),
    ...(options.canSplit === true && options.onToggleSplit !== undefined
      ? [
          {
            value: "split",
            label: "Split",
            icon: "columns" as const,
            ...(options.split === true ? { checked: true } : {}),
            testId: `${prefix}-split`
          }
        ]
      : []),
    ...(options.more ?? [])
  ]
  return h.div.class("oa-thread-view-dock").attrs({ "data-testid": `${prefix}-dock-slot` }).children(
    ViewDock(h, {
      key: `${prefix}-dock`,
      label: "Views",
      items: tiles,
      value: view,
      size: "dock",
      testId: `${prefix}-dock`,
      onSelect: options.onSelect
    }),
    // An empty `···` would be a dead control.
    options.menu === false || menuItems.length === 0 ? null : MoreMenu(h, {
      key: `${prefix}-more`,
      label: "More",
      align: "end",
      ...(options.menuSide !== undefined ? { side: options.menuSide } : {}),
      testId: `${prefix}-more`,
      items: menuItems,
      onPick: (value) =>
        value === "doc"
          ? options.onSelect(view === "doc" ? "thread" : "doc")
          : value === "preview"
            ? options.onSelect(view === "preview" ? "thread" : "preview")
            : value === "split"
              ? options.onToggleSplit
              : options.onMore?.(value)
    })
  )
}

export interface ThreadViewPaneOptions<Msg, R = never> {
  readonly view: Exclude<ThreadViewName, "thread">
  /** True when the view sits beside the stream. */
  readonly column?: boolean | undefined
  /** `×` returns to the stream. */
  readonly onClose: Msg
  readonly children: UiSlot<Msg, R>
  readonly testId?: string | undefined
}

/** One view: a panel header (glyph, one word, `×`) over its content. */
export const ThreadViewPane = <Msg, R = never>(
  h: Html.H<Msg>,
  options: ThreadViewPaneOptions<Msg, R>
) => {
  const words = threadViewWords[options.view]
  const prefix = options.testId ?? "thread-view"
  return h.section
    .key(`thread-view-${options.view}`)
    .class("oa-thread-view")
    .attrs({
      "aria-label": words.title,
      "data-view": options.view,
      "data-column": options.column === true ? "true" : undefined,
      "data-testid": `${prefix}-pane`
    })
    .children(
      PanelHeader(h, {
        icon: words.icon,
        title: words.title,
        onClose: options.onClose,
        testId: `${prefix}-header`
      }),
      options.children
    )
}
