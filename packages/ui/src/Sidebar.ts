import { UiSchema } from "effect/ui"
import { Menu as KitMenu } from "effect/ui/kit"
import { Html } from "effect/ui/html"
import { Schema } from "effect"
import { Icon, type IconName } from "./Icon.ts"
import { Kbd } from "./Kbd.ts"
import { Menu } from "./Menu.ts"
import { RingGlyph, type RingGlyphOptions } from "./RingGlyph.ts"
import { Row, RowList } from "./Row.ts"
import type { UiSlot } from "./types.ts"
import { checkWordBudget, warnDarklitLimit } from "./WordBudget.ts"

// ---------------------------------------------------------------------------
// Sidebar (docs/design/DESIGN-SYSTEM.md §5.1, COMPONENT-LIBRARY.md §4.19)
// ---------------------------------------------------------------------------

/**
 * What a thread's ring says: `idle`, the `working` arc, `current`, amber for
 * `waiting` on you, coral for `failed`.
 */
export type SidebarThreadState = "idle" | "working" | "current" | "waiting" | "failed"

/** The ring of a sidebar thread row. A working thread keeps its arc when it is also current. */
export const sidebarThreadRing = (
  state: SidebarThreadState | undefined,
  current: boolean
): RingGlyphOptions => {
  switch (state ?? "idle") {
    case "working":
      return { state: "working" }
    case "waiting":
      return { state: "semantic", tone: "warn" }
    case "failed":
      return { state: "semantic", tone: "alert" }
    case "current":
      return { state: "active", activeForm: "ring" }
    case "idle":
      return current ? { state: "active", activeForm: "ring" } : { state: "idle" }
  }
}

export interface SidebarThread<Msg, R = never> {
  readonly key: string
  /** The title only. No age, model, workspace or count. */
  readonly title: string
  readonly state?: SidebarThreadState | undefined
  /** The thread on screen. */
  readonly current?: boolean | undefined
  /** A thread put away (settled, snoozed, archived): one step dimmer. */
  readonly quiet?: boolean | undefined
  /** Has something new: the title is bright. */
  readonly unread?: boolean | undefined
  readonly onSelect: Msg
  /** The row's `···`, shown on hover and focus. */
  readonly menu?: UiSlot<Msg, R> | undefined
  /** Layer 1 content that opens under the row. */
  readonly below?: UiSlot<Msg, R> | undefined
  readonly testId?: string | undefined
}

export interface SidebarProjectFolder<Msg, R = never> {
  readonly id: string
  readonly name: string
  readonly expanded: boolean
  readonly active?: boolean | undefined
  readonly threads: ReadonlyArray<SidebarThread<Msg, R>>
  readonly onToggle: Msg
  readonly onNewChat?: Msg | undefined
  readonly testId?: string | undefined
  readonly newChatTestId?: string | undefined
}

export interface SidebarNavItem<Msg, R = never> {
  readonly key: string
  /** One word. */
  readonly label: string
  readonly icon: IconName
  /** The row's `···`, such as a list of projects to pick from. */
  readonly menu?: UiSlot<Msg, R> | undefined
  readonly current?: boolean | undefined
  readonly onSelect?: Msg | undefined
  readonly href?: string | undefined
  readonly testId?: string | undefined
}

export interface SidebarOptions<Msg, R = never> {
  readonly key?: string | undefined
  /** The accessible name of the sidebar. */
  readonly label: string
  readonly testId?: string | undefined
  /** Marks the sidebar as a workspace landmark that F6 can focus. */
  readonly landmark?: boolean | undefined
  readonly onNew: Msg
  readonly newTestId?: string | undefined
  /** Quiet icon-only search toggle in the top header row. */
  readonly searchToggle?: {
    readonly open: boolean
    readonly onToggle: Msg
    readonly label?: string | undefined
    readonly testId?: string | undefined
  } | undefined
  /** The team switcher. With it, the top row is the team and New chat moves to its own row. */
  readonly team?: UiSlot<Msg> | undefined
  readonly menu?: UiSlot<Msg, R> | undefined
  /** A quiet group of places, at most 4, one word each. */
  readonly nav?: ReadonlyArray<SidebarNavItem<Msg, R>> | undefined
  /** Layer 1 content above the list, such as an inline search filter field. */
  readonly top?: UiSlot<Msg, R> | undefined
  /** Pinned threads shown at the top of the body. */
  readonly pinnedThreads?: ReadonlyArray<SidebarThread<Msg, R>> | undefined
  /** Collapsible project folders containing their chats. */
  readonly folders?: ReadonlyArray<SidebarProjectFolder<Msg, R>> | undefined
  /** Chronological recent threads. */
  readonly threads: ReadonlyArray<SidebarThread<Msg, R>>
  /** Shows skeleton rows in place of the list. */
  readonly loading?: boolean | undefined
  /** Two words for an empty list. Defaults to "No threads". */
  readonly emptyLabel?: string | undefined
  /** Replaces the list. */
  readonly body?: UiSlot<Msg, R> | undefined
  /** A last row that loads older threads. */
  readonly more?: { readonly onSelect: Msg; readonly testId?: string | undefined } | undefined
  /** One line above the footer, such as an update that is ready. */
  readonly notice?: UiSlot<Msg, R> | undefined
  /** The compact Account row: an account menu trigger, or a `SidebarProfileRow`. */
  readonly profile: UiSlot<Msg, R>
  readonly settings?: {
    readonly onSelect?: Msg | undefined
    readonly href?: string | undefined
    readonly current?: boolean | undefined
    readonly testId?: string | undefined
  } | undefined
  /** Credits in US dollars, such as `$48.72`. */
  readonly credits?: {
    readonly amount: string
    readonly onSelect?: Msg | undefined
    readonly href?: string | undefined
    readonly testId?: string | undefined
    readonly amountTestId?: string | undefined
  } | undefined
  readonly footerTestId?: string | undefined
}

export const SIDEBAR_MAX_NAV = 4

const skeletonRows = <Msg>(h: Html.H<Msg>, testId: string | undefined) =>
  h.div
    .class("oa-sidebar-skeleton")
    .attrs({
      role: "status",
      "aria-label": "Loading",
      "data-testid": testId !== undefined ? `${testId}-loading` : undefined
    })
    .children(...[0, 1, 2, 3].map((index) => h.span.key(`s${index}`).class("oa-sidebar-skeleton-row")))

/** A footer row for a signed-out person: `○ Log in`. */
export const SidebarProfileRow = <Msg>(
  h: Html.H<Msg>,
  options: {
    readonly label?: string | undefined
    readonly onSelect?: Msg | undefined
    readonly href?: string | undefined
    readonly testId?: string | undefined
  }
) =>
  Row(h, {
    label: options.label ?? "Profile",
    icon: "user",
    onSelect: options.onSelect,
    href: options.href,
    mainTestId: options.testId
  })

/**
 * The one sidebar. Top row `+ New` and `<`, a flat list of ring and title, and
 * a footer of Profile, Settings and Credits. Everything else is behind `···`.
 */
export const Sidebar = <Msg, R = never>(h: Html.H<Msg>, options: SidebarOptions<Msg, R>) => {
  const nav = options.nav ?? []
  if (nav.length > SIDEBAR_MAX_NAV) {
    warnDarklitLimit("Sidebar", `nav has ${nav.length} rows, the limit is ${SIDEBAR_MAX_NAV}. The rest are not shown.`)
  }
  for (const item of nav) checkWordBudget("Sidebar", "nav", item.label, 1)
  checkWordBudget("Sidebar", "emptyLabel", options.emptyLabel, 2)
  const pinnedThreads = options.pinnedThreads ?? []
  const folders = options.folders ?? []
  const credits = options.credits
  const settings = options.settings

  const renderThreadRow = (thread: SidebarThread<Msg, R>) => {
    const current = thread.current === true
    const row = Row(h, {
      key: thread.below !== undefined ? undefined : thread.key,
      ring: sidebarThreadRing(thread.state, current),
      selected: current,
      onSelect: thread.onSelect,
      control: thread.menu,
      className: [
        "oa-sidebar-thread",
        thread.quiet === true ? "oa-sidebar-thread-quiet" : "",
        thread.unread === true ? "oa-sidebar-thread-unread" : ""
      ].filter((part) => part.length > 0).join(" "),
      testId: thread.testId,
      mainTestId: thread.testId !== undefined ? `${thread.testId}-hit` : undefined,
      title: thread.title
    })
    return thread.below !== undefined
      ? h.div.key(thread.key).class("oa-sidebar-thread-group").children(row, thread.below)
      : row
  }

  const hasStructuredSections = pinnedThreads.length > 0 || folders.length > 0
  const isEmptyBody =
    pinnedThreads.length === 0 && folders.length === 0 && options.threads.length === 0

  const list = options.body !== undefined
    ? options.body
    : options.loading === true
    ? skeletonRows(h, options.testId)
    : isEmptyBody
    // An empty list shows nothing. The words are for assistive technology only.
    ? h.div
      .class("oa-sr-only")
      .attrs({
        role: "status",
        "data-testid": options.testId !== undefined ? `${options.testId}-empty` : undefined
      })
      .children(options.emptyLabel ?? "No threads")
    : h.div.class("oa-sidebar-body-sections").children(
        pinnedThreads.length > 0
          ? h.div.key("pinned-section").class("oa-sidebar-section").children(
              folders.length > 0 || options.threads.length > 0
                ? h.div.class("oa-sidebar-section-label").children("Pinned")
                : null,
              RowList(h, {
                label: "Pinned chats",
                dividers: false,
                className: "oa-sidebar-threads",
                children: pinnedThreads.map(renderThreadRow)
              })
            )
          : null,
        folders.length > 0
          ? h.div.key("folders-section").class("oa-sidebar-folders").children(
              ...folders.map((folder) =>
                h.div
                  .key(`folder-${folder.id}`)
                  .class("oa-sidebar-folder")
                  .attrs({
                    "data-expanded": folder.expanded ? "true" : "false",
                    "data-active": folder.active === true ? "true" : undefined
                  })
                  .children(
                    h.div.class("oa-sidebar-folder-row").children(
                      h.button
                        .class("oa-sidebar-folder-toggle")
                        .attrs({
                          type: "button",
                          "aria-label": `${folder.name} folder`,
                          "aria-expanded": folder.expanded ? "true" : "false",
                          "data-testid": folder.testId
                        })
                        .on("click", folder.onToggle)
                        .children(
                          Icon(h, {
                            name: folder.expanded ? "chevron-down" : "chevron-right",
                            size: 14,
                            className: "oa-sidebar-folder-chevron"
                          }),
                          h.span.class("oa-row-label").children(folder.name)
                        ),
                      folder.onNewChat !== undefined
                        ? h.button
                            .class("oa-sidebar-folder-add")
                            .attrs({
                              type: "button",
                              "aria-label": `New chat in ${folder.name}`,
                              title: `New chat in ${folder.name}`,
                              "data-testid": folder.newChatTestId
                            })
                            .on("click", folder.onNewChat)
                            .children(Icon(h, { name: "plus", size: 14 }))
                        : null
                    ),
                    folder.expanded
                      ? folder.threads.length > 0
                        ? RowList(h, {
                            label: `${folder.name} chats`,
                            dividers: false,
                            className: "oa-sidebar-threads oa-sidebar-folder-threads",
                            children: folder.threads.map(renderThreadRow)
                          })
                        : h.div.class("oa-sidebar-folder-empty").children("No chats")
                      : null
                  )
              )
            )
          : null,
        options.threads.length > 0
          ? h.div.key("recent-section").class("oa-sidebar-section").children(
              hasStructuredSections
                ? h.div.class("oa-sidebar-section-label").children("Recent")
                : null,
              RowList(h, {
                label: "Threads",
                dividers: false,
                className: "oa-sidebar-threads",
                children: options.threads.map(renderThreadRow)
              })
            )
          : null
      )

  const newButton = h.button
    .class("oa-sidebar-new")
    .attrs({ type: "button", "data-testid": options.newTestId })
    .on("click", options.onNew)
    .children(Icon(h, { name: "plus", size: 16 }), h.span("New chat"))
  const searchToggleButton =
    options.searchToggle !== undefined
      ? h.button
          .class("oa-sidebar-search-toggle")
          .attrs({
            type: "button",
            "aria-label": options.searchToggle.label ?? "Search chats",
            "aria-pressed": options.searchToggle.open ? "true" : "false",
            "data-active": options.searchToggle.open ? "true" : undefined,
            "data-testid": options.searchToggle.testId
          })
          .on("click", options.searchToggle.onToggle)
          .children(Icon(h, { name: "search", size: 16 }))
      : null
  const aside = h.aside
    .class("oa-sidebar")
    .attrs({
      "data-slot": "sidebar",
      ...(options.landmark === true ? { "data-workspace-landmark": "sidebar", tabindex: "-1" } : {}),
      "aria-label": options.label,
      "data-testid": options.testId
    })
  const keyed = options.key !== undefined ? aside.key(options.key) : aside
  return keyed.children(
    h.div.class("oa-sidebar-top").attrs({ "data-slot": "sidebar-header" }).children(
      h.div.class("oa-sidebar-top-row").children(
        options.team !== undefined && options.team !== null
          ? h.span.class("oa-sidebar-team").children(options.team)
          : newButton,
        searchToggleButton !== null || options.menu !== undefined
          ? h.span.class("oa-sidebar-top-actions").children(searchToggleButton, options.menu ?? null)
          : null
      ),
      options.team !== undefined && options.team !== null
        ? h.div.class("oa-sidebar-top-row").attrs({ "data-row": "new" }).children(newButton)
        : null,
      nav.length > 0
        ? RowList(h, {
          label: "Places",
          dividers: false,
          className: "oa-sidebar-nav",
          children: nav.slice(0, SIDEBAR_MAX_NAV).map((item) =>
            Row(h, {
              key: item.key,
              label: item.label,
              icon: item.icon,
              selected: item.current,
              onSelect: item.onSelect,
              href: item.href,
              control: item.menu,
              mainTestId: item.testId
            })
          )
        })
        : null
    ),
    h.div.attrs({ "data-slot": "sidebar-content-wrapper" }).children(
      h.div.class("oa-sidebar-scroll").attrs({ "data-slot": "sidebar-content" }).children(
        options.top ?? null,
        list,
        options.more !== undefined && options.body === undefined
          ? Row(h, {
            key: "more",
            label: "More",
            icon: "chevron-down",
            onSelect: options.more.onSelect,
            className: "oa-sidebar-more",
            mainTestId: options.more.testId
          })
          : null
      ),
      h.div.attrs({ "data-slot": "sidebar-fade-bottom", "aria-hidden": "true" })
    ),
    options.notice ?? null,
    h.div
      .class("oa-sidebar-footer")
      .attrs({ "data-slot": "sidebar-footer", "data-testid": options.footerTestId })
      .children(
        settings !== undefined
          ? Row(h, {
              label: "Settings",
              icon: "sliders",
              selected: settings.current,
              onSelect: settings.onSelect,
              href: settings.href,
              mainTestId: settings.testId
            })
          : null,
        credits !== undefined
          ? Row(h, {
            label: "Credits",
            icon: "gauge",
            onSelect: credits.onSelect,
            href: credits.href,
            control: h.span
              .class("oa-sidebar-credits")
              .attrs({ "data-testid": credits.amountTestId })
              .children(credits.amount),
            mainTestId: credits.testId
          })
          : null,
        options.profile
      )
  )
}

export interface ServiceRailButtonOptions<Msg> {
  readonly icon: IconName
  readonly label: string
  readonly active?: boolean | undefined
  readonly href?: string | undefined
  readonly native?: boolean | undefined
  readonly testId?: string | undefined
  readonly title?: string | undefined
  readonly onClick?: Msg | undefined
}

export const ServiceRailButton = <Msg>(
  h: Html.H<Msg>,
  options: ServiceRailButtonOptions<Msg>
) => {
  const attrs = {
    "data-slot": "rail-btn",
    "data-active": options.active ? "true" : undefined,
    "aria-label": options.label,
    "aria-current": (options.active && options.href ? "page" : undefined) as "page" | undefined,
    title: options.title ?? options.label,
    "data-testid": options.testId
  }
  const iconEl = Icon(h, { name: options.icon, size: 16 })
  if (options.href !== undefined) {
    const isNative =
      options.native ??
      (options.href.startsWith("/api/") ||
        options.href === "/chat" ||
        options.href.startsWith("/chat?"))
    return h.a
      .attrs({
        ...attrs,
        href: options.href,
        target: isNative ? "_top" : undefined,
        "data-native-nav": isNative ? "true" : undefined
      })
      .children(iconEl)
  }
  let btn = h.button.attrs({ ...attrs, type: "button" })
  if (options.onClick !== undefined) {
    btn = btn.on("click", options.onClick)
  }
  return btn.children(iconEl)
}

export const ServiceRail = <Msg>(
  h: Html.H<Msg>,
  options: {
    readonly top: ReadonlyArray<UiSlot<Msg>>
    readonly bottom?: ReadonlyArray<UiSlot<Msg>> | undefined
    readonly testId?: string | undefined
  }
) =>
  h.nav
    .attrs({
      "data-slot": "service-rail",
      "aria-label": "Workspace navigation",
      "data-testid": options.testId ?? "service-rail"
    })
    .children(
      h.div.class("flex flex-col items-center gap-0.5").children(...options.top),
      options.bottom && options.bottom.length > 0
        ? h.div.class("mt-auto flex flex-col items-center gap-0.5").children(...options.bottom)
        : null
    )

export const SidebarIconButton = <Msg>(
  h: Html.H<Msg>,
  options: {
    readonly icon: IconName
    readonly label: string
    readonly size?: "sm" | "xs" | undefined
    readonly active?: boolean | undefined
    readonly disabled?: boolean | undefined
    readonly mobileOnly?: boolean | undefined
    readonly className?: string | undefined
    readonly testId?: string | undefined
    readonly title?: string | undefined
    readonly onClick?: Msg | undefined
  }
) => {
  const iconSize = options.size === "xs" ? 13 : 15
  let btn = h.button
    .class(options.className ?? "")
    .attrs({
      type: "button",
      "data-slot": "sidebar-icon-btn",
      "data-size": options.size ?? "sm",
      "data-active": options.active ? "true" : undefined,
      "data-mobile-only": options.mobileOnly ? "true" : undefined,
      "aria-label": options.label,
      title: options.title ?? options.label,
      "data-testid": options.testId
    })
    .prop("disabled", Boolean(options.disabled))
  if (options.onClick !== undefined && !options.disabled) {
    btn = btn.on("click", options.onClick)
  }
  return btn.children(Icon(h, { name: options.icon, size: iconSize }))
}

export const SidebarBackdrop = <Msg>(
  h: Html.H<Msg>,
  options: {
    readonly testId?: string | undefined
    readonly onClose: Msg
  }
) =>
  h.button
    .attrs({
      type: "button",
      "data-slot": "sidebar-backdrop",
      "aria-label": "Close sidebar",
      "data-testid": options.testId ?? "mobile-sidebar-backdrop"
    })
    .on("click", options.onClose)

export const SidebarPrimaryAction = <Msg>(
  h: Html.H<Msg>,
  options: {
    readonly icon: IconName
    readonly label: string
    readonly subtitle?: string | undefined
    readonly shortcut?: string | undefined
    readonly trailing?: UiSlot<Msg> | undefined
    readonly active?: boolean | undefined
    readonly disabled?: boolean | undefined
    readonly testId?: string | undefined
    readonly onClick?: Msg | undefined
  }
) => {
  const hasSubtitle = Boolean(options.subtitle && options.subtitle.trim().length > 0)
  let hit = h.button
    .attrs({
      type: "button",
      "data-slot": "sidebar-row-hit",
      "aria-label": options.label,
      "data-testid": options.testId
    })
    .prop("disabled", Boolean(options.disabled))
  if (options.onClick !== undefined && !options.disabled) {
    hit = hit.on("click", options.onClick)
  }
  return h.li.attrs({ "data-slot": "sidebar-menu-item" }).children(
    h.div
      .attrs({
        "data-slot": "sidebar-menu-button",
        "data-two-line": hasSubtitle ? "true" : undefined,
        "data-active": options.active ? "true" : undefined
      })
      .children(
        hit,
        h.div.attrs({ "data-slot": "sidebar-menu-button-content" }).children(
          h.span
            .attrs({ "data-slot": "sidebar-menu-button-icon" })
            .children(Icon(h, { name: options.icon, size: 16 })),
          hasSubtitle
            ? h.div.attrs({ "data-slot": "sidebar-menu-button-two-line-content" }).children(
                h.div
                  .class("oa-text-13 truncate")
                  .attrs({ "data-slot": "sidebar-row-title" })
                  .children(options.label),
                h.div
                  .class("oa-text-12 truncate")
                  .attrs({ "data-slot": "sidebar-row-meta" })
                  .children(options.subtitle!)
              )
            : h.span
                .class("oa-text-13 min-w-0 flex-1 truncate")
                .children(options.label),
          options.trailing ?? null,
          options.shortcut
            ? h.span
              .attrs({ "data-slot": "sidebar-row-kbd" })
              .children(Kbd(h, options.shortcut))
            : null
        )
      )
  )
}

export const SidebarGroup = <Msg>(
  h: Html.H<Msg>,
  options: {
    readonly key: string
    readonly label: string
    readonly icon?: IconName | undefined
    readonly count?: number | undefined
    readonly collapsed?: boolean | undefined
    readonly onToggle?: Msg | undefined
    readonly actions?: ReadonlyArray<UiSlot<Msg>> | undefined
    readonly actionsAlwaysVisible?: boolean | undefined
    readonly belowHeader?: UiSlot<Msg> | undefined
    readonly emptyState?: UiSlot<Msg> | undefined
    readonly children: ReadonlyArray<UiSlot<Msg>>
  }
) => {
  const isCollapsed = Boolean(options.collapsed)
  let toggleBtn = h.button.attrs({
    type: "button",
    "data-slot": "sidebar-group-toggle",
    "aria-expanded": !isCollapsed ? "true" : "false"
  })
  if (options.onToggle !== undefined) {
    toggleBtn = toggleBtn.on("click", options.onToggle)
  }
  return h.div
    .key(options.key)
    .attrs({ "data-slot": "sidebar-group" })
    .children(
      h.div.attrs({ "data-slot": "sidebar-label-row" }).children(
        toggleBtn.children(
          options.icon
            ? h.span
              .attrs({ "data-slot": "sidebar-group-icon" })
              .class("inline-flex w-5 shrink-0 items-center justify-center")
              .children(Icon(h, { name: options.icon, size: 14 }))
            : null,
          h.span.class("oa-text-12 font-medium truncate").children(options.label),
          h.span
            .attrs({
              "data-slot": "sidebar-group-chevron",
              "data-collapsed": String(isCollapsed)
            })
            .children(Icon(h, { name: "chevron-right", size: 14 }))
        ),
        options.actions && options.actions.length > 0
          ? h.div
            .attrs({
              "data-slot": "sidebar-group-actions",
              "data-always-visible": options.actionsAlwaysVisible ? "true" : undefined
            })
            .children(...options.actions)
          : null,
        options.count !== undefined
          ? h.span
            .attrs({ "data-slot": "sidebar-group-count" })
            .class("oa-text-12 tabular-nums text-tertiary shrink-0")
            .children(String(options.count))
          : null
      ),
      options.belowHeader ?? null,
      isCollapsed
        ? null
        : options.children.length === 0 && options.emptyState !== undefined
          ? options.emptyState
          : h.ul.attrs({ "data-slot": "sidebar-menu" }).children(...options.children)
    )
}

export interface SidebarSessionRowOptions<Msg> {
  readonly key: string
  readonly title: string
  readonly meta: string
  readonly badge?: string | undefined
  readonly statusTag?: string | undefined
  readonly unread?: boolean | undefined
  readonly muted?: boolean | undefined
  readonly active?: boolean | undefined
  readonly state?: "idle" | "active" | "running" | undefined
  readonly testId?: string | undefined
  readonly onSelect: Msg
  readonly actions?: ReadonlyArray<UiSlot<Msg>> | undefined
}

/**
 * Two-line 44px borderless session row with stretched hit-target, left status
 * dot, monochrome unread indicator, smooth right-edge hover title fade mask,
 * and hover-revealed actions.
 */
export const SidebarSessionRow = <Msg>(
  h: Html.H<Msg>,
  options: SidebarSessionRowOptions<Msg>
) => {
  const hasActions = Boolean(options.actions && options.actions.length > 0)
  const dotState = options.state ?? "idle"
  const isUnread = Boolean(options.unread)
  return h.li
    .key(options.key)
    .attrs({
      "data-slot": "sidebar-menu-item",
      "data-active": String(Boolean(options.active)),
      "data-unread": isUnread ? "true" : undefined,
      "data-muted": options.muted ? "true" : undefined,
      "data-testid": options.testId
    })
    .children(
      h.div
        .attrs({
          "data-slot": "sidebar-menu-button",
          "data-two-line": "true",
          "data-active": options.active ? "true" : undefined
        })
        .children(
          h.button
            .attrs({
              type: "button",
              "data-slot": "sidebar-row-hit",
              "data-testid": options.testId ? `${options.testId}-hit` : undefined,
              "aria-label": isUnread ? `${options.title} (unread)` : options.title,
              "aria-current": options.active ? "page" : undefined
            })
            .on("click", options.onSelect),
          h.div.attrs({ "data-slot": "sidebar-menu-button-content" }).children(
            h.span
              .attrs({ "data-slot": "sidebar-menu-button-icon" })
              .children(
                isUnread && dotState !== "running"
                  ? h.span.attrs({
                      "data-slot": "session-unread-dot",
                      "data-testid": options.testId
                        ? `${options.testId}-unread`
                        : "session-unread-dot",
                      "aria-hidden": "true"
                    })
                  : h.span.attrs({
                      "data-slot": "session-state-dot",
                      "data-state": dotState,
                      "aria-hidden": "true"
                    })
              ),
            h.div.attrs({ "data-slot": "sidebar-menu-button-two-line-content" }).children(
              h.div
                .class(
                  isUnread
                    ? "oa-text-13 font-semibold text-primary"
                    : options.muted
                      ? "oa-text-13 text-secondary"
                      : "oa-text-13"
                )
                .attrs({
                  "data-slot": "sidebar-row-title",
                  "data-has-actions": hasActions ? "true" : undefined
                })
                .children(options.title),
              h.div
                .class("oa-text-12")
                .attrs({ "data-slot": "sidebar-row-meta" })
                .children(
                  h.span.class("truncate").children(options.meta),
                  options.statusTag
                    ? h.span
                        .class("text-xs text-tertiary border border-subtle rounded px-1 leading-4 shrink-0")
                        .attrs({ "data-slot": "sidebar-row-status-tag" })
                        .children(options.statusTag)
                    : null,
                  options.badge
                    ? h.span.class("opacity-80 shrink-0").children(options.badge)
                    : null
                )
            )
          ),
          hasActions
            ? h.div.attrs({ "data-slot": "sidebar-menu-actions" }).children(...options.actions!)
            : null
        )
    )
}

export const AccountMenuAction = Schema.Literals([
  "billing",
  "privacy",
  "version",
  "settings",
  "credits",
  "environments",
  "teams",
  "sign-out",
  "sign-in"
])
export type AccountMenuAction = typeof AccountMenuAction.Type

export const SidebarWorkspaceOption = Schema.Struct({
  id: Schema.String,
  label: Schema.String
})
export type SidebarWorkspaceOption = typeof SidebarWorkspaceOption.Type

export const SidebarAccountMenuProps = Schema.Struct({
  userLabel: Schema.String,
  userEmail: Schema.optional(Schema.NullOr(Schema.String)),
  initials: Schema.String,
  theme: Schema.optional(Schema.Literals(["dark", "light"])),
  creditsBadge: Schema.optional(Schema.NullOr(Schema.String)),
  creditsTestId: Schema.optional(Schema.String),
  envCount: Schema.optional(Schema.Number),
  appVersion: Schema.optional(Schema.NullOr(Schema.String)),
  updateAvailable: Schema.optional(Schema.Boolean),
  showSettings: Schema.optional(Schema.Boolean),
  showCredits: Schema.optional(Schema.Boolean),
  showEnvironments: Schema.optional(Schema.Boolean),
  showTeams: Schema.optional(Schema.Boolean),
  authAction: Schema.optional(Schema.Literals(["sign-out", "sign-in"])),
  workspaces: Schema.optional(Schema.Array(SidebarWorkspaceOption)),
  activeWorkspaceId: Schema.optional(Schema.NullOr(Schema.String)),
  testId: Schema.optional(Schema.String)
})
export type SidebarAccountMenuProps = typeof SidebarAccountMenuProps.Type

export const SidebarAccountMenuEvents = UiSchema.TaggedEnum({
  Picked: { action: AccountMenuAction },
  PickedWorkspace: { workspaceId: Schema.NullOr(Schema.String) }
})
export type SidebarAccountMenuEvents = typeof SidebarAccountMenuEvents.Type

const SidebarAccountMenuModel = Schema.Struct({
  open: Schema.Boolean
})

const SidebarAccountMenuMessage = UiSchema.TaggedEnum({
  RequestedOpen: {},
  RequestedClose: {},
  PickedItem: { value: Schema.String }
})

const toAccountMenuAction = (value: string): AccountMenuAction | null => {
  switch (value) {
    case "billing":
    case "privacy":
    case "version":
    case "settings":
    case "credits":
    case "environments":
    case "teams":
    case "sign-out":
    case "sign-in":
      return value
    default:
      return null
  }
}

const WORKSPACE_MENU_PREFIX = "__ws__:"
const WORKSPACE_PERSONAL_ID = "__personal__"

export const SidebarAccountMenu = Html.component({
  name: "SidebarAccountMenu",
  props: SidebarAccountMenuProps,
  model: SidebarAccountMenuModel,
  message: SidebarAccountMenuMessage,
  events: SidebarAccountMenuEvents,
  restore: false
}).make({
  init: () => ({ open: false }),
  update: {
    RequestedOpen: ($) => $.evolve({ open: true }),
    RequestedClose: ($) => $.evolve({ open: false }),
    PickedItem: ($, { value }) => {
      if (value.startsWith(WORKSPACE_MENU_PREFIX)) {
        const raw = value.slice(WORKSPACE_MENU_PREFIX.length)
        return $.evolve({ open: false }).emit(
          SidebarAccountMenuEvents.PickedWorkspace({
            workspaceId: raw === WORKSPACE_PERSONAL_ID ? null : raw
          })
        )
      }
      const action = toAccountMenuAction(value)
      if (action === null) return $.evolve({ open: false })
      return $.evolve({ open: false }).emit(SidebarAccountMenuEvents.Picked({ action }))
    }
  },
  view: (h, model) => {
    const props = h.props
    const displayName = props.userLabel.trim() || props.userEmail?.trim() || "Account"
    const emailLine =
      props.userEmail && props.userEmail.trim().length > 0 && props.userEmail.trim() !== displayName
        ? props.userEmail.trim()
        : null
    const versionLabel =
      props.appVersion && props.appVersion.trim().length > 0 ? props.appVersion.trim() : null
    const workspaces = props.workspaces ?? []
    const hasWorkspaceSwitcher = workspaces.length > 0
    const activeWorkspaceId = props.activeWorkspaceId ?? null
    const activeWorkspace =
      activeWorkspaceId !== null
        ? (workspaces.find((w) => w.id === activeWorkspaceId) ?? null)
        : null
    const triggerLabel = activeWorkspace ? activeWorkspace.label : displayName
    const headerTitle = activeWorkspace ? activeWorkspace.label : displayName
    const headerSubtitle = activeWorkspace
      ? emailLine
        ? `${displayName} · ${emailLine}`
        : displayName
      : emailLine
    const workspaceMenuItems = hasWorkspaceSwitcher
      ? [
          {
            value: `${WORKSPACE_MENU_PREFIX}${WORKSPACE_PERSONAL_ID}`,
            id: null as string | null,
            label: "Personal",
            icon: "user" as IconName,
            active: activeWorkspace === null
          },
          ...workspaces.map((w) => ({
            value: `${WORKSPACE_MENU_PREFIX}${w.id}`,
            id: w.id as string | null,
            label: w.label,
            icon: "users" as IconName,
            active: activeWorkspace?.id === w.id
          }))
        ]
      : []
    const creditsText =
      props.creditsBadge && props.creditsBadge.trim().length > 0 ? props.creditsBadge.trim() : null
    const rawMenuItems: Array<{
      readonly value: AccountMenuAction
      readonly label: string
      readonly icon: IconName
      readonly trailing?: string | null | undefined
      readonly separatorBefore?: boolean | undefined
      readonly danger?: boolean | undefined
    }> = [
      {
        value: "settings",
        label: "Open Settings in chat",
        icon: "sliders"
      },
      {
        value: "billing",
        label: "Account & Billing",
        icon: "credit-card",
        trailing: creditsText
      },
      {
        value: "privacy",
        label: "Recovery Key / Privacy",
        icon: "shield"
      },
      {
        value: "version",
        label: "Version / Update",
        icon: "refresh",
        trailing: props.updateAvailable === true ? "Update" : versionLabel
      },
      props.authAction === "sign-in"
        ? {
            value: "sign-in",
            label: "Sign in",
            icon: "cloud",
            separatorBefore: true
          }
        : {
            value: "sign-out",
            label: "Sign out",
            icon: "log-out",
            separatorBefore: true,
            danger: true
          }
    ]
    const menuItems = rawMenuItems

    return KitMenu(h, {
      props: {
        open: model.open,
        items: [
          ...workspaceMenuItems.map((item) => ({
            value: item.value,
            label: item.label
          })),
          ...menuItems.map((item) => ({
            value: item.value,
            label: item.label
          }))
        ],
        side: "top",
        align: "start",
        sideOffset: 6
      },
      onEmit: {
        RequestedOpen: () => SidebarAccountMenuMessage.RequestedOpen(),
        RequestedClose: () => SidebarAccountMenuMessage.RequestedClose(),
        Picked: ({ value }) => SidebarAccountMenuMessage.PickedItem({ value }),
        Highlighted: () => undefined,
        RequestedQuery: () => undefined,
        Settled: () => undefined
      },
      view: (menu) =>
        h.div.class("w-full").children(
          menu
            .trigger({
              element: h.button.class("oa-sidebar-profile").attrs({
                type: "button",
                "data-testid": props.testId ?? "sidebar-account-menu-trigger",
                "aria-label": creditsText ? `${triggerLabel} (${creditsText})` : triggerLabel,
                title: headerSubtitle ?? triggerLabel
              })
            })
            .children(
              RingGlyph(h, { state: "idle", size: 10 }),
              h.span.class("oa-row-label").children(triggerLabel),
              creditsText !== null
                ? h.span
                    .class("oa-sidebar-credits")
                    .attrs({ "data-testid": props.creditsTestId })
                    .children(creditsText)
                : null
            ),
          menu.positioner(h.div.class("oa-positioner")).children(
            menu
              .popup(
                h.div
                  .class("oa-menu-popup oa-account-menu-popup")
                  .attrs({ "data-testid": "sidebar-account-menu-popup" })
              )
              .children(
                h.div.class("oa-account-menu-header").children(
                  h.div.class("oa-text-13 truncate font-medium text-primary").children(headerTitle),
                  headerSubtitle
                    ? h.div.class("oa-text-12 truncate text-secondary").children(headerSubtitle)
                    : null
                ),
                ...(workspaceMenuItems.length > 0
                  ? [
                      ...workspaceMenuItems.map((ws) =>
                        menu
                          .item({
                            element: h.div
                              .class("oa-menu-item")
                              .attrs({
                                "data-testid": `account-menu-workspace-${ws.id ?? "personal"}`,
                                "data-active": ws.active ? "true" : undefined
                              }),
                            value: ws.value
                          })
                          .children(
                            h.span.class("inline-flex min-w-0 items-center gap-2").children(
                              Icon(h, {
                                name: ws.icon,
                                size: 14,
                                className: "shrink-0 text-secondary"
                              }),
                              h.span.class("truncate").children(ws.label)
                            ),
                            ws.active
                              ? Icon(h, {
                                  name: "check",
                                  size: 14,
                                  className: "shrink-0 text-primary"
                                })
                              : null
                          )
                      ),
                      menu.separator(h.div.class("oa-menu-separator").key("sep-workspaces"))
                    ]
                  : []),
                ...menuItems.flatMap((item) => [
                  item.separatorBefore
                    ? menu.separator(h.div.class("oa-menu-separator").key(`sep-${item.value}`))
                    : null,
                  menu
                    .item({
                      element: h.div
                        .class(item.danger ? "oa-menu-item oa-menu-item-danger" : "oa-menu-item")
                        .attrs({ "data-testid": `account-menu-item-${item.value}` }),
                      value: item.value
                    })
                    .children(
                      h.span.class("inline-flex min-w-0 items-center gap-2").children(
                        Icon(h, {
                          name: item.icon,
                          size: 14,
                          className: item.danger ? "shrink-0" : "shrink-0 text-secondary"
                        }),
                        h.span.class("truncate").children(item.label)
                      ),
                      item.trailing
                        ? h.span
                          .class("oa-menu-item-detail")
                          .children(item.trailing)
                        : null
                    )
                ]),
                versionLabel
                  ? h.div
                    .class("oa-account-menu-footer")
                    .attrs({
                      "data-testid": "sidebar-account-menu-version",
                      title: versionLabel
                    })
                    .children(
                      h.span.class("oa-account-menu-version truncate").children(versionLabel)
                    )
                  : null
              )
          )
        )
    })
  }
})


/**
 * The team switcher at the top left of the sidebar: the mark, the current
 * team and a chevron. The menu lists Personal and each team, then the team
 * actions.
 */
export type SidebarTeamAction = "settings" | "teams" | "sign-out"

export interface SidebarTeamSwitcherOptions<Msg> {
  readonly key: string
  readonly teams: ReadonlyArray<{ readonly id: string; readonly label: string }>
  /** `null` is Personal. */
  readonly activeTeamId: string | null
  /** True while the final team context is still resolving; never shows a provisional "Personal" label. */
  readonly loading?: boolean | undefined
  readonly onPickTeam: (teamId: string | null) => Msg
  readonly onAction: (action: SidebarTeamAction) => Msg
  readonly testId?: string | undefined
}

const TEAM_VALUE_PREFIX = "team:"
const TEAM_PERSONAL_VALUE = "team-personal"

export const SidebarTeamSwitcher = <Msg>(h: Html.H<Msg>, options: SidebarTeamSwitcherOptions<Msg>) => {
  const active = options.teams.find((team) => team.id === options.activeTeamId) ?? null
  const unresolved = options.loading === true || (options.activeTeamId !== null && active === null)
  if (unresolved) {
    return h.span
      .key(options.key)
      .class("oa-btn")
      .attrs({
        "data-color": "secondary",
        "data-variant": "ghost",
        "data-size": "md",
        "data-team-loading": "true",
        "aria-busy": "true",
        ...(options.testId !== undefined ? { "data-testid": options.testId } : {})
      })
      .children(
        h.span.class("oa-btn-inner").children(
          Icon(h, { name: "openagents", size: 14 })
        )
      )
  }
  return Menu(h, {
    key: options.key,
    props: {
      triggerLabel: active?.label ?? "Personal",
      triggerIcon: "openagents",
      triggerColor: "secondary",
      triggerVariant: "ghost",
      triggerSize: "md",
      align: "start",
      items: [
        { value: TEAM_PERSONAL_VALUE, label: "Personal", ...(active === null ? { checked: true } : {}) },
        ...options.teams.map((team) => ({
          value: `${TEAM_VALUE_PREFIX}${team.id}`,
          label: team.label,
          ...(team.id === active?.id ? { checked: true } : {})
        })),
        { value: "teams", label: "Manage teams", separatorBefore: true },
        { value: "settings", label: "Settings" },
        { value: "sign-out", label: "Log out", separatorBefore: true }
      ],
      ...(options.testId !== undefined ? { testId: options.testId } : {})
    },
    onEmit: {
      Picked: ({ value }) =>
        value === TEAM_PERSONAL_VALUE
          ? options.onPickTeam(null)
          : value.startsWith(TEAM_VALUE_PREFIX)
            ? options.onPickTeam(value.slice(TEAM_VALUE_PREFIX.length))
            : options.onAction(value as SidebarTeamAction)
    }
  })
}
