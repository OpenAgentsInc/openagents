/**
 * The frame every showcase screen stands in: the sidebar, the one header and
 * a main pane, at 1440 by 900 on the void. The screens are fixtures: they
 * show how a feature could look with the kit as it is, and every name in them
 * is invented.
 */
import type { IconName } from "../../Icon.ts"
import type { StoryH, StoryMessage } from "../../library/story.ts"
import { PanelHeader } from "../../PanelHeader.ts"
import type { RingGlyphOptions } from "../../RingGlyph.ts"
import { ShellHeader } from "../../ShellHeader.ts"
import { Sidebar, SidebarProfileRow, type SidebarThreadState } from "../../Sidebar.ts"
import type { UiSlot } from "../../types.ts"

/** Anything a screen puts in a slot. */
export type ScreenNode = UiSlot<StoryMessage>

/** What a screen needs from the story that hosts it. */
export interface ScreenHost {
  /** A prefix unique to this render, for the keys of component children. */
  readonly key: string
  /** Records an event that changes no arg. */
  readonly action: (name: string, detail?: string) => StoryMessage
}

export type ScreenPlace = "asks" | "memory" | "teams" | "projects" | "settings"

const places: ReadonlyArray<readonly [ScreenPlace, string, IconName]> = [
  ["asks", "Asks", "inbox"],
  ["memory", "Memory", "brain"],
  ["teams", "Teams", "rings"],
  ["projects", "Projects", "layers"]
]

/** The sessions in the sidebar. The Asks screen lists the same ones. */
export const screenThreads: ReadonlyArray<readonly [string, string, SidebarThreadState]> = [
  ["refund-rules", "Refund rules", "idle"],
  ["invoice-export", "Invoice export", "waiting"],
  ["signup-flow", "Signup flow", "waiting"],
  ["search-index", "Search index", "working"],
  ["rate-limits", "Rate limits", "waiting"],
  ["audit-log", "Audit log", "working"],
  ["price-rounding", "Price rounding", "idle"],
  ["seat-map", "Seat map", "idle"],
  ["email-digest", "Email digest", "idle"]
]

export interface ScreenFrameOptions {
  /** The screen's name in `data-screen`, which the export script finds. */
  readonly name: string
  /** At most 4 words when it is a place. A thread title truncates. */
  readonly title: string
  readonly ring?: RingGlyphOptions | undefined
  /** The place in the sidebar this screen is. */
  readonly place?: ScreenPlace | undefined
  /** The session on screen, by its key in `screenThreads`. */
  readonly thread?: string | undefined
  /** Controls at the right of the header. */
  readonly dock?: ScreenNode | undefined
  readonly children: ReadonlyArray<ScreenNode>
}

export const ScreenFrame = (h: StoryH, host: ScreenHost, options: ScreenFrameOptions) =>
  h.div
    .class("oa-screen")
    .attrs({ "data-screen": options.name, "data-testid": `screen-${options.name}` })
    .children(
      Sidebar(h, {
        key: `${host.key}-sidebar`,
        label: "Threads",
        onNew: host.action("New"),
        nav: places.map(([key, label, icon]) => ({
          key,
          label,
          icon,
          current: options.place === key,
          onSelect: host.action("Opened", key)
        })),
        threads: screenThreads.map(([key, title, state]) => ({
          key,
          title,
          state,
          current: options.thread === key,
          onSelect: host.action("Selected", key)
        })),
        profile: SidebarProfileRow(h, { onSelect: host.action("Opened", "profile") }),
        settings: { onSelect: host.action("Opened", "settings"), current: options.place === "settings" }
      }),
      h.div.class("oa-screen-main").children(
        ShellHeader(h, {
          title: options.title,
          ring: options.ring,
          dock: options.dock
        }),
        h.div.class("oa-screen-body").children(...options.children)
      )
    )

/** The main pane. `narrow` centres a reading column, as a thread does. */
export const ScreenPane = (
  h: StoryH,
  options: { readonly narrow?: boolean | undefined; readonly children: ReadonlyArray<ScreenNode> }
) =>
  h.div
    .class("oa-screen-pane")
    .attrs({ "data-narrow": options.narrow === true ? "true" : undefined })
    .children(h.div.class("oa-screen-column").children(...options.children))

/** The panel at the right of a pane: what is selected, or a sheet. */
export const ScreenSide = (
  h: StoryH,
  options: {
    readonly title: string
    readonly ring?: RingGlyphOptions | undefined
    readonly icon?: IconName | undefined
    readonly onClose: StoryMessage
    readonly children: ReadonlyArray<ScreenNode>
    readonly foot?: ReadonlyArray<ScreenNode> | undefined
  }
) =>
  h.aside
    .class("oa-screen-side")
    .attrs({ "aria-label": options.title })
    .children(
      PanelHeader(h, { title: options.title, ring: options.ring, icon: options.icon, onClose: options.onClose, level: 2 }),
      h.div.class("oa-screen-side-body").children(...options.children),
      options.foot !== undefined ? h.div.class("oa-screen-actions").children(...options.foot) : null
    )

/** A quiet word above a group of rows or a block of text. */
export const ScreenLabel = (h: StoryH, text: string) => h.h3.class("oa-screen-label").children(text)

/** A paragraph. `lead` is the person's or the question's ink, the default is body ink. */
export const ScreenText = (
  h: StoryH,
  text: string,
  options?: { readonly lead?: boolean | undefined; readonly by?: string | undefined; readonly quiet?: boolean | undefined }
) =>
  h.p
    .class("oa-screen-text")
    .attrs({
      "data-lead": options?.lead === true ? "true" : undefined,
      "data-quiet": options?.quiet === true ? "true" : undefined
    })
    .children(
      options?.by !== undefined ? h.span.class("oa-screen-by").children(options.by) : null,
      text
    )

/** Muted text at the right of a row: an age, a size, a name. Numbers line up. */
export const ScreenMeta = (h: StoryH, text: string) => h.span.class("oa-screen-meta").children(text)
