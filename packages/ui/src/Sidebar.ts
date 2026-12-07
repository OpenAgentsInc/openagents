import { UiSchema } from "effect/ui"
import { Menu as KitMenu } from "effect/ui/kit"
import { Html } from "effect/ui/html"
import { Schema } from "effect"
import { Icon, type IconName } from "./Icon.ts"
import { Kbd } from "./Kbd.ts"
import type { RingGlyphOptions } from "./RingGlyph.ts"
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
  readonly onCollapse: Msg
  readonly collapseTestId?: string | undefined
  /** The sidebar's own `···`. */
  readonly menu?: UiSlot<Msg, R> | undefined
  /** A quiet group of places, at most 4, one word each. */
  readonly nav?: ReadonlyArray<SidebarNavItem<Msg, R>> | undefined
  /** Layer 1 content above the list, such as a filter field opened from `···`. */
  readonly top?: UiSlot<Msg, R> | undefined
  /** Pinned threads come first. The caller orders them. */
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
  /** The Profile row: an account menu trigger, or a `SidebarProfileRow`. */
  readonly profile: UiSlot<Msg, R>
  readonly settings: {
    readonly onSelect?: Msg | undefined
    readonly href?: string | undefined
    readonly current?: boolean | undefined
    readonly testId?: string | undefined
  }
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
  const credits = options.credits

  const list = options.body !== undefined
    ? options.body
    : options.loading === true
    ? skeletonRows(h, options.testId)
    : options.threads.length === 0
    // An empty list shows nothing. The words are for assistive technology only.
    ? h.div
      .class("oa-sr-only")
      .attrs({
        role: "status",
        "data-testid": options.testId !== undefined ? `${options.testId}-empty` : undefined
      })
      .children(options.emptyLabel ?? "No threads")
    : RowList(h, {
      label: "Threads",
      dividers: false,
      className: "oa-sidebar-threads",
      children: options.threads.map((thread) => {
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
      })
    })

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
        h.button
          .class("oa-sidebar-new")
          .attrs({ type: "button", "data-testid": options.newTestId })
          .on("click", options.onNew)
          .children(Icon(h, { name: "plus", size: 16 }), h.span("New")),
        h.span.class("oa-sidebar-top-actions").children(
          options.menu ?? null,
          h.button
            .class("oa-sidebar-collapse")
            .attrs({
              type: "button",
              "aria-label": "Hide sidebar",
              "data-testid": options.collapseTestId
            })
            .on("click", options.onCollapse)
            .children(Icon(h, { name: "chevron-left", size: 16 }))
        )
      ),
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
        options.profile,
        Row(h, {
          label: "Settings",
          icon: "sliders",
          selected: options.settings.current,
          onSelect: options.settings.onSelect,
          href: options.settings.href,
          mainTestId: options.settings.testId
        }),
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
          : null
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
            .children(Icon(h, { name: options.icon, size: 15 })),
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
              .children(Icon(h, { name: options.icon, size: 13 }))
            : null,
          h.span.class("oa-text-12 font-medium truncate").children(options.label),
          h.span
            .attrs({
              "data-slot": "sidebar-group-chevron",
              "data-collapsed": String(isCollapsed)
            })
            .children(Icon(h, { name: "chevron-right", size: 12 }))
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

export interface SidebarLifecycleShelfItem<Msg> {
  readonly value: string
  readonly label: string
  readonly icon: IconName
  readonly count: number
  readonly active: boolean
  readonly testId: string
  readonly onClick: Msg
}

/**
 * Quiet monochrome bottom shelf stack for Active / Snoozed / Settled / Archive
 * threads above the sidebar footer. Never overflows horizontally inside a 260px sidebar.
 */
export const SidebarLifecycleShelf = <Msg>(
  h: Html.H<Msg>,
  options: {
    readonly items: ReadonlyArray<SidebarLifecycleShelfItem<Msg>>
    readonly testId?: string | undefined
    readonly ariaLabel?: string | undefined
  }
) =>
  h.nav
    .attrs({
      "data-slot": "sidebar-lifecycle-shelves",
      "aria-label": options.ariaLabel ?? "Thread lifecycle filter",
      "data-testid": options.testId ?? "sidebar-lifecycle-filter"
    })
    .children(
      ...options.items.map((item) =>
        h.button
          .key(item.value)
          .attrs({
            type: "button",
            "data-slot": "sidebar-shelf-btn",
            "data-active": item.active ? "true" : undefined,
            "aria-pressed": item.active ? "true" : "false",
            "data-testid": item.testId
          })
          .on("click", item.onClick)
          .children(
            h.span.class("inline-flex min-w-0 flex-1 items-center gap-2 truncate").children(
              Icon(h, {
                name: item.icon,
                size: 13,
                className: item.active ? "shrink-0 text-primary" : "shrink-0 text-tertiary"
              }),
              h.span.class("truncate").children(item.label)
            ),
            h.span.class("inline-flex shrink-0 items-center gap-1 text-tertiary").children(
              h.span
                .class("tabular-nums text-xs")
                .attrs({ "data-testid": `${item.testId}-count` })
                .children(String(item.count)),
              Icon(h, {
                name: item.active ? "chevron-down" : "chevron-right",
                size: 12,
                className: "shrink-0 opacity-65"
              })
            )
          )
      )
    )

export const SidebarFooterRow = <Msg>(
  h: Html.H<Msg>,
  options: {
    readonly href?: string | undefined
    readonly native?: boolean | undefined
    readonly onClick?: Msg | undefined
    readonly testId?: string | undefined
    readonly title?: string | undefined
    readonly children: ReadonlyArray<UiSlot<Msg>>
  }
) => {
  const interactive = options.href !== undefined || options.onClick !== undefined
  const baseAttrs = {
    "data-slot": "sidebar-footer-row",
    "data-interactive": interactive ? "true" : undefined,
    "data-testid": options.testId,
    title: options.title
  }
  if (options.href !== undefined) {
    const isNative =
      options.native ??
      (options.href.startsWith("/api/") ||
        options.href === "/chat" ||
        options.href.startsWith("/chat?"))
    return h.a
      .attrs({
        ...baseAttrs,
        href: options.href,
        target: isNative ? "_top" : undefined,
        "data-native-nav": isNative ? "true" : undefined
      })
      .children(...options.children)
  }
  if (options.onClick !== undefined) {
    return h.button
      .attrs({ ...baseAttrs, type: "button" })
      .on("click", options.onClick)
      .children(...options.children)
  }
  return h.div.attrs(baseAttrs).children(...options.children)
}

export const AccountMenuAction = Schema.Literals([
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
  envCount: Schema.optional(Schema.Number),
  appVersion: Schema.optional(Schema.NullOr(Schema.String)),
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
    const rawMenuItems: Array<{
      readonly value: AccountMenuAction
      readonly label: string
      readonly icon: IconName
      readonly trailing?: string | null | undefined
      readonly separatorBefore?: boolean | undefined
      readonly danger?: boolean | undefined
    }> = []
    if (props.showSettings !== false) {
      rawMenuItems.push({ value: "settings", label: "Settings", icon: "settings" })
    }
    if (props.showCredits !== false) {
      rawMenuItems.push({
        value: "credits",
        label: "Credits",
        icon: "credit-card",
        trailing: props.creditsBadge ?? null
      })
    }
    if (props.showEnvironments !== false) {
      rawMenuItems.push({
        value: "environments",
        label: "Environments",
        icon: "git-branch",
        trailing:
          props.envCount !== undefined && props.envCount > 0 ? String(props.envCount) : null,
        separatorBefore: rawMenuItems.length > 0
      })
    }
    if (props.showTeams !== false) {
      rawMenuItems.push({
        value: "teams",
        label: "Teams",
        icon: "users",
        separatorBefore: props.showEnvironments === false && rawMenuItems.length > 0
      })
    }
    if (props.authAction === "sign-in") {
      rawMenuItems.push({
        value: "sign-in",
        label: "Log in",
        icon: "cloud",
        separatorBefore: rawMenuItems.length > 0
      })
    } else {
      rawMenuItems.push({
        value: "sign-out",
        label: "Log out",
        icon: "log-out",
        separatorBefore: rawMenuItems.length > 0,
        danger: true
      })
    }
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
                "aria-label": `Profile: ${triggerLabel}`,
                title: headerSubtitle ?? triggerLabel
              })
            })
            .children(
              Icon(h, { name: "user", size: 16, className: "oa-row-icon" }),
              h.span.class("oa-row-label").children("Profile")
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
                                size: 13,
                                className: "shrink-0 text-secondary"
                              }),
                              h.span.class("truncate").children(ws.label)
                            ),
                            ws.active
                              ? Icon(h, {
                                  name: "check",
                                  size: 13,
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
