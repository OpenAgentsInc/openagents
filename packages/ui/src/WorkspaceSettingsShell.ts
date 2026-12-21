import type { Html } from "effect/ui/html"
import { Button, ButtonLink } from "./Button.ts"
import { Icon, type IconName } from "./Icon.ts"
import type { UiSlot } from "./types.ts"

/**
 * Reusable Darklit v2 Settings Shell (Linear-style settings mode):
 * Replaces the workspace sidebar content with a dedicated settings sidebar
 * featuring a top Settings title, grouped settings navigation + Log out action,
 * and a bottom "Back to chat" footer action replacing the workspace Settings
 * link in the exact same position, paired with a centered single-column
 * settings canvas on `#000000`.
 */

export type SettingsNavId =
  | "console"
  | "playground"
  | "general"
  | "api-keys"
  | "usage"
  | "billing"
  | "rate-limits"
  | "members"
  | "workspaces"
  | "privacy"
  | "accounts"
  | "notifications"
  | "extensions"
  | "keybindings"
  | "diagnostics"

export interface SettingsNavItemSpec {
  readonly id: SettingsNavId
  readonly label: string
  readonly icon: IconName
  readonly href: string
}

export interface SettingsNavGroupSpec {
  readonly label: string
  readonly items: ReadonlyArray<SettingsNavItemSpec>
}

export const DEFAULT_SETTINGS_NAV_GROUPS: ReadonlyArray<SettingsNavGroupSpec> = [
  {
    label: "API & Billing",
    items: [
      { id: "api-keys", label: "API keys", icon: "key", href: "/settings/api-keys" },
      { id: "usage", label: "Usage", icon: "gauge", href: "/settings/usage" },
      { id: "billing", label: "Billing", icon: "credit-card", href: "/settings/billing" },
      { id: "rate-limits", label: "Rate limits", icon: "activity", href: "/settings/rate-limits" }
    ]
  },
  {
    label: "Workspace",
    items: [
      { id: "general", label: "Overview", icon: "user", href: "/settings" },
      { id: "members", label: "Members", icon: "users", href: "/settings/members" },
      { id: "workspaces", label: "Workspaces", icon: "layers", href: "/settings/workspaces" },
      { id: "privacy", label: "Data & privacy", icon: "shield", href: "/settings/privacy" },
      { id: "accounts", label: "Accounts", icon: "git-branch", href: "/settings/accounts" }
    ]
  },
  {
    label: "Preferences",
    items: [
      {
        id: "notifications",
        label: "Notifications",
        icon: "bell",
        href: "/settings/notifications"
      },
      { id: "extensions", label: "Extensions", icon: "plug", href: "/settings/extensions" },
      { id: "keybindings", label: "Shortcuts", icon: "keyboard", href: "/settings/keybindings" },
      { id: "diagnostics", label: "Diagnostics", icon: "terminal", href: "/settings/diagnostics" }
    ]
  }
]

export const API_CONSOLE_NAV_GROUPS: ReadonlyArray<SettingsNavGroupSpec> = [
  {
    label: "Console",
    items: [
      { id: "console", label: "Home", icon: "home", href: "/console" },
      { id: "playground", label: "Playground", icon: "terminal", href: "/playground" }
    ]
  },
  {
    label: "API & Billing",
    items: [
      { id: "api-keys", label: "API keys", icon: "key", href: "/settings/api-keys" },
      { id: "usage", label: "Usage", icon: "gauge", href: "/settings/usage" },
      { id: "billing", label: "Billing", icon: "credit-card", href: "/settings/billing" },
      { id: "rate-limits", label: "Rate limits", icon: "activity", href: "/settings/rate-limits" }
    ]
  },
  {
    label: "Workspace",
    items: [
      { id: "general", label: "Overview", icon: "user", href: "/settings" },
      { id: "members", label: "Members", icon: "users", href: "/settings/members" },
      { id: "workspaces", label: "Workspaces", icon: "layers", href: "/settings/workspaces" },
      { id: "privacy", label: "Data & privacy", icon: "shield", href: "/settings/privacy" },
      { id: "accounts", label: "Accounts", icon: "git-branch", href: "/settings/accounts" }
    ]
  }
]

export interface WorkspaceSettingsShellOptions<Msg> {
  readonly activeNav: SettingsNavId
  readonly pageTitle: string
  readonly sidebarOpen: boolean
  readonly brandLabel?: string | undefined
  readonly navGroups?: ReadonlyArray<SettingsNavGroupSpec> | undefined
  readonly backLabel?: string | undefined
  readonly backHref?: string | undefined
  readonly hideBackLink?: boolean | undefined
  readonly creditsLabel?: string | undefined
  readonly wide?: boolean | undefined
  readonly standalone?: boolean | undefined
  readonly testId?: string | undefined
  readonly onBack?: Msg | undefined
  readonly onToggleSidebar?: Msg | undefined
  readonly onSelectNav?: ((nav: SettingsNavId) => Msg) | undefined
  readonly onLogOut?: Msg | undefined
  readonly children: UiSlot<Msg>
}

export const WorkspaceSettingsShell = <Msg>(h: Html.H<Msg>, options: WorkspaceSettingsShellOptions<Msg>) => {
  const groups = options.navGroups ?? DEFAULT_SETTINGS_NAV_GROUPS
  const brandLabel = options.brandLabel ?? "Settings"
  const backLabel = options.backLabel ?? "Back to chat"
  const backHref = options.backHref ?? "/"

  return h.div
    .class("oa-dash-shell")
    .attrs({
      "data-standalone": options.standalone === true ? "true" : undefined,
      "data-sidebar-open": options.sidebarOpen ? "true" : "false",
      "data-testid": options.testId ?? "settings-page"
    })
    .children(
      h.aside
        .class("oa-dash-sidebar")
        .attrs({
          "aria-label": "Settings navigation",
          "aria-hidden": options.sidebarOpen ? undefined : "true"
        })
        .children(
          h.div.class("oa-dash-sidebar-top").children(
            h.div.class("oa-dash-brand").children(
              Icon(h, { name: options.brandLabel ? "terminal" : "settings", size: 16 }),
              h.span.class("oa-dash-brand-name").children(brandLabel)
            ),
            h.div.class("oa-dash-sidebar-top-actions").children(
              Button(h, {
                variant: "ghost",
                color: "secondary",
                size: "xs",
                className: "oa-dash-icon-btn",
                attrs: {
                  "aria-label": "Toggle sidebar",
                  "data-testid": options.sidebarOpen ? "settings-sidebar-toggle" : undefined
                },
                ...(options.onToggleSidebar !== undefined
                  ? { onClick: options.onToggleSidebar }
                  : {}),
                children: Icon(h, { name: "panel-left", size: 16 })
              })
            )
          ),

          h.nav
            .class("oa-settings-nav-groups")
            .attrs({ "aria-label": "Settings sections" })
            .children(
              ...groups.map((group) =>
                h.div.key(group.label).class("oa-settings-nav-group").children(
                  h.span.class("oa-settings-nav-label").children(group.label),
                  ...group.items.map((item) => {
                    const active = options.activeNav === item.id
                    const className = active
                      ? "oa-dash-nav-item oa-dash-nav-item-active"
                      : "oa-dash-nav-item"
                    return ButtonLink(h, {
                      href: item.href,
                      variant: "ghost",
                      color: "secondary",
                      size: "sm",
                      className,
                      ...(options.onSelectNav !== undefined
                        ? { onClick: options.onSelectNav(item.id) }
                        : {}),
                      attrs: {
                        "aria-current": active ? "page" : undefined,
                        "data-testid": `settings-nav-${item.id}`
                      },
                      children: [Icon(h, { name: item.icon, size: 16 }), h.span(item.label)]
                    }).key(item.id)
                  })
                )
              ),
              h.div.class("oa-settings-nav-actions").children(
                options.onLogOut !== undefined
                  ? Button(h, {
                      variant: "ghost",
                      color: "secondary",
                      size: "sm",
                      className: "oa-dash-nav-item",
                      onClick: options.onLogOut,
                      attrs: { "data-testid": "settings-logout-btn" },
                      children: [Icon(h, { name: "log-out", size: 16 }), h.span("Log out")]
                    })
                  : ButtonLink(h, {
                      href: "/api/auth/logout",
                      variant: "ghost",
                      color: "secondary",
                      size: "sm",
                      className: "oa-dash-nav-item",
                      attrs: { "data-testid": "settings-logout-btn" },
                      children: [Icon(h, { name: "log-out", size: 16 }), h.span("Log out")]
                    })
              )
            ),

          h.div.class("oa-dash-sidebar-footer").children(
            options.creditsLabel !== undefined
              ? h.a
                  .class("oa-dash-balance-card")
                  .attrs({
                    href: "/settings/billing",
                    "data-testid": "settings-balance-card"
                  })
                  .children(
                    h.span.class("oa-dash-balance-label").children("Balance"),
                    h.span
                      .class("oa-dash-balance-amount")
                      .attrs({ "data-testid": "sidebar-credits-amount" })
                      .children(options.creditsLabel)
                  )
              : null,
            options.hideBackLink === true
              ? null
              : h.div.class("oa-dash-footer-row").children(
                  ButtonLink(h, {
                    href: backHref,
                    variant: "ghost",
                    color: "secondary",
                    size: "xs",
                    className: "oa-dash-footer-link",
                    ...(options.onBack !== undefined ? { onClick: options.onBack } : {}),
                    attrs: { "data-testid": "settings-back-btn" },
                    children: [Icon(h, { name: "chevron-left", size: 14 }), h.span(backLabel)]
                  })
                )
          )
        ),

      h.main.class("oa-dash-main oa-settings-main").children(
        h.div
          .class("oa-dash-collapsed-trigger")
          .attrs({ "aria-hidden": options.sidebarOpen ? "true" : undefined })
          .children(
            Button(h, {
              variant: "ghost",
              color: "secondary",
              size: "xs",
              className: "oa-dash-icon-btn",
              attrs: {
                "aria-label": "Show sidebar",
                "data-testid": options.sidebarOpen ? undefined : "settings-sidebar-toggle"
              },
              ...(options.onToggleSidebar !== undefined
                ? { onClick: options.onToggleSidebar }
                : {}),
              children: Icon(h, { name: "panel-left", size: 16 })
            })
          ),
        h.div
          .class("oa-settings-body")
          .attrs({ "data-wide": options.wide === true ? "true" : undefined })
          .children(
          h.h1
            .class("oa-settings-page-title")
            .attrs({ "data-testid": "settings-page-title" })
            .children(options.pageTitle),
          options.children
        )
      )
    )
}
