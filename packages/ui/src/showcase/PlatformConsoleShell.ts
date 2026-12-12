import { Schema } from "effect"
import type { Html } from "effect/ui/html"
import { Icon, type IconName } from "../Icon.ts"
import { OpenAgentsMark } from "../icons/brand-marks.ts"
import { strokeForPx } from "../icons/openagents-mark.ts"
import { RingGlyph } from "../RingGlyph.ts"
import type { UiSlot } from "../types.ts"

export const PlatformConsoleNavItemSchema = Schema.Struct({
  label: Schema.String,
  href: Schema.String,
  icon: Schema.String,
  active: Schema.optional(Schema.Boolean),
  native: Schema.optional(Schema.Boolean),
  section: Schema.optional(Schema.String),
  testId: Schema.optional(Schema.String)
})
export type PlatformConsoleNavItemSpec = typeof PlatformConsoleNavItemSchema.Type

export interface PlatformConsoleNavItem<Msg> {
  readonly key?: string | undefined
  readonly label: string
  readonly icon: IconName
  readonly href?: string | undefined
  readonly onClick?: (() => Msg) | Msg | undefined
  readonly active?: boolean | undefined
  readonly native?: boolean | undefined
  readonly indicator?: "working" | "ok" | "idle" | undefined
  readonly testId?: string | undefined
}

export interface PlatformConsoleNavSection<Msg> {
  readonly key: string
  readonly label?: string | undefined
  readonly items: ReadonlyArray<PlatformConsoleNavItem<Msg>>
}

export interface PlatformConsoleShellOptions<Msg> {
  readonly orgLabel: string
  readonly orgHref?: string | undefined
  readonly orgTestId?: string | undefined
  readonly title: string
  readonly titleNote?: string | undefined
  readonly leftOpen: boolean
  readonly onToggleLeft?: (() => Msg) | Msg | undefined
  readonly leftToggleTestId?: string | undefined
  readonly rightOpen?: boolean | undefined
  readonly onToggleRight?: (() => Msg) | Msg | undefined
  readonly rightToggleTestId?: string | undefined
  /**
   * When `"drawer"` (default when `onToggleLeft` is provided), toggling left/right
   * on viewports `<= 960px` opens an overlay drawer with a dimmed backdrop.
   * When `"inline"`, the left rail collapses to a compact scrollable bar on mobile.
   */
  readonly mobileNavMode?: "drawer" | "inline" | undefined
  readonly navItems?: ReadonlyArray<PlatformConsoleNavItem<Msg>> | undefined
  readonly navSections?: ReadonlyArray<PlatformConsoleNavSection<Msg>> | undefined
  readonly bottomLinks?: ReadonlyArray<PlatformConsoleNavItem<Msg>> | undefined
  readonly topbarRight?: UiSlot<Msg> | undefined
  readonly banner?: UiSlot<Msg> | undefined
  readonly main: UiSlot<Msg>
  readonly rightPanel?: UiSlot<Msg> | undefined
  readonly rightPanelLabel?: string | undefined
  readonly testId?: string | undefined
  readonly dataAttrs?: Readonly<Record<string, string | undefined>> | undefined
  readonly className?: string | undefined
}

const invokeHandler = <Msg>(handler: (() => Msg) | Msg): Msg =>
  typeof handler === "function" ? (handler as () => Msg)() : handler

const renderIndicator = <Msg>(
  h: Html.H<Msg>,
  indicator: PlatformConsoleNavItem<Msg>["indicator"]
) => {
  if (indicator === undefined) return null
  if (indicator === "working") {
    return RingGlyph(h, { state: "working", size: 10, decorative: true })
  }
  if (indicator === "ok") {
    return RingGlyph(h, { state: "semantic", tone: "ok", size: 10, decorative: true })
  }
  return RingGlyph(h, { state: "idle", size: 10, decorative: true })
}

const renderNavItem = <Msg>(
  h: Html.H<Msg>,
  item: PlatformConsoleNavItem<Msg>
) => {
  const key = item.key ?? item.label
  const content = [
    Icon(h, { name: item.icon, size: 14 }),
    h.span(item.label),
    item.indicator !== undefined
      ? h.span.class("oa-pg-nav-indicator").children(renderIndicator(h, item.indicator))
      : null
  ]

  if (item.onClick !== undefined) {
    const onClick = item.onClick
    return h.button
      .key(key)
      .class("oa-pg-nav-item")
      .attrs({
        type: "button",
        "aria-current": item.active === true ? "page" : undefined,
        "data-testid": item.testId
      })
      .on("click", () => invokeHandler(onClick))
      .children(...content)
  }

  return h.a
    .key(key)
    .class("oa-pg-nav-item")
    .attrs({
      href: item.href ?? "#",
      "aria-current": item.active === true ? "page" : undefined,
      "data-native-nav": item.native === true ? "true" : undefined,
      "data-testid": item.testId
    })
    .children(...content)
}

/**
 * Shared Darklit v2 3-column workbench chrome (`@openagentsinc/ui/showcase`).
 *
 * Unifies `/playground` (`ModelPlaygroundView`) and authenticated `/mesh/*`
 * (`MeshWorkspaceView`) around one `#000000` void + `#09090B` collapsible rail,
 * `1px` white 8% hairlines, zero shadows/glows, and `Inter Variable >= 12px`.
 */
export const PlatformConsoleShell = <Msg>(
  h: Html.H<Msg>,
  options: PlatformConsoleShellOptions<Msg>
) => {
  const sections: ReadonlyArray<PlatformConsoleNavSection<Msg>> =
    options.navSections !== undefined && options.navSections.length > 0
      ? options.navSections
      : options.navItems !== undefined && options.navItems.length > 0
        ? [{ key: "default", items: options.navItems }]
        : []

  const mobileNavMode =
    options.mobileNavMode ?? (options.onToggleLeft !== undefined ? "drawer" : "inline")
  const hasRightPanel = options.rightPanel !== undefined && options.rightPanel !== null
  const rightOpen = options.rightOpen === true && hasRightPanel
  const showBackdrop =
    mobileNavMode === "drawer" &&
    ((options.leftOpen && options.onToggleLeft !== undefined) ||
      (rightOpen && options.onToggleRight !== undefined))

  const rootClass = options.className ? `oa-pg-shell ${options.className}` : "oa-pg-shell"

  return h.div
    .class(rootClass)
    .style({ background: "var(--oa-void)" })
    .attrs({
      "data-testid": options.testId ?? "platform-console-shell",
      "data-left-open": options.leftOpen ? "true" : "false",
      "data-right-open": hasRightPanel ? (rightOpen ? "true" : "false") : undefined,
      "data-mobile-nav": mobileNavMode,
      ...(options.dataAttrs ?? {})
    })
    .children(
      showBackdrop
        ? h.button
            .class("oa-pg-drawer-backdrop")
            .attrs({
              type: "button",
              "aria-label": "Close panel",
              "data-testid": "console-drawer-backdrop"
            })
            .on("click", () => {
              if (options.leftOpen && options.onToggleLeft !== undefined) {
                return invokeHandler(options.onToggleLeft)
              }
              if (rightOpen && options.onToggleRight !== undefined) {
                return invokeHandler(options.onToggleRight)
              }
              return undefined
            })
        : null,

      options.leftOpen
        ? h.aside
            .class("oa-pg-left")
            .attrs({ "aria-label": "Console navigation", "data-testid": "console-left-rail" })
            .children(
              h.a
                .class("oa-pg-org")
                .attrs({
                  href: options.orgHref ?? "/",
                  "data-testid": options.orgTestId
                })
                .children(
                  OpenAgentsMark(h, {
                    variant: "glyph",
                    size: 18,
                    stroke: strokeForPx(1.75, 18),
                    className: "oa-pg-org-mark"
                  }),
                  h.span.class("oa-pg-org-label").children(options.orgLabel)
                ),
              h.nav.class("oa-pg-nav").attrs({ "aria-label": "Workspace" }).children(
                ...sections.map((section) =>
                  h.div.key(section.key).class("oa-pg-nav-group").children(
                    section.label !== undefined
                      ? h.span.class("oa-pg-nav-group-label").children(section.label)
                      : null,
                    ...section.items.map((item) => renderNavItem(h, item))
                  )
                )
              ),
              options.bottomLinks !== undefined && options.bottomLinks.length > 0
                ? h.div.class("oa-pg-left-foot").children(
                    ...options.bottomLinks.map((item) => renderNavItem(h, item))
                  )
                : null
            )
        : null,

      h.div.class("oa-pg-center").children(
        h.header.class("oa-pg-topbar").children(
          h.div.class("oa-pg-topbar-left").children(
            options.onToggleLeft !== undefined
              ? h.button
                  .class("oa-pg-icon-btn")
                  .attrs({
                    type: "button",
                    "aria-label": "Toggle sidebar",
                    "data-testid": options.leftToggleTestId ?? "pg-toggle-left"
                  })
                  .on("click", () => invokeHandler(options.onToggleLeft!))
                  .children(Icon(h, { name: "panel-left", size: 16 }))
              : null,
            h.span.class("oa-pg-topbar-title").children(options.title),
            options.titleNote !== undefined && options.titleNote.length > 0
              ? h.span.class("oa-pg-topbar-note").children(options.titleNote)
              : null
          ),
          h.div.class("oa-pg-topbar-right").children(
            options.topbarRight ?? null,
            options.onToggleRight !== undefined
              ? h.button
                  .class("oa-pg-icon-btn")
                  .attrs({
                    type: "button",
                    "aria-label": "Toggle inspector",
                    "data-testid": options.rightToggleTestId ?? "pg-toggle-right"
                  })
                  .on("click", () => invokeHandler(options.onToggleRight!))
                  .children(Icon(h, { name: "panel-right", size: 16 }))
              : null
          )
        ),
        options.banner ?? null,
        options.main
      ),

      rightOpen
        ? h.aside
            .class("oa-pg-right")
            .attrs({ "aria-label": options.rightPanelLabel ?? "Inspector" })
            .children(options.rightPanel)
        : null
    )
}
