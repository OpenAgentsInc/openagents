import type { Html } from "effect/ui/html"
import { Button, ButtonLink } from "./Button.ts"
import { Icon, type IconName } from "./Icon.ts"
import { OpenAgentsMark, strokeForPx } from "./icons/index.ts"
import { Input } from "./Input.ts"
import { RingGlyph } from "./RingGlyph.ts"
import type { UiSlot } from "./types.ts"

/**
 * Reusable Darklit v2 Workspace Home Dashboard primitives:
 *   - `WorkspaceDashboard`: 3-zone calm editorial home (left sidebar with
 *     `Needs you` + `Projects`, center greeting + queue/empty state + active
 *     projects, right interactive action cards stream, floating bottom composer).
 *   - `DashboardActionCard`: framed Darklit action card for onboarding setup,
 *     command approvals, questions, decisions, and PR reviews.
 */

export type WorkspaceDashboardNavId =
  | "home"
  | "projects"
  | "playground"
  | "api-keys"
  | "usage"
  | "billing"
export type WorkspaceDashboardLayout = "briefing" | "welcome"
export type DashboardCardKind = "setup" | "command" | "question" | "decision" | "pr"

export interface DashboardQuickAction {
  readonly id: string
  readonly label: string
  readonly icon?: IconName | undefined
  readonly href?: string | undefined
  readonly prompt?: string | undefined
}

export interface DashboardActionSpec {
  readonly label: string
  readonly href?: string | undefined
  readonly primary?: boolean | undefined
  readonly icon?: IconName | undefined
}

export interface DashboardQueueItem {
  readonly id: string
  readonly title: string
  readonly project: string
  readonly reason: string
  readonly age: string
  readonly icon: IconName
  readonly cardKind?: DashboardCardKind | undefined
  readonly boxLabel?: string | undefined
  readonly command?: string | undefined
  readonly commandCaption?: string | undefined
  readonly promptLabel?: string | undefined
  readonly promptBody?: string | undefined
  readonly actions?: ReadonlyArray<DashboardActionSpec> | undefined
}

export interface DashboardProjectItem {
  readonly id: string
  readonly name: string
  readonly group: "team" | "personal"
  readonly icon: IconName
  readonly running?: number | undefined
  readonly age: string
  readonly needsAttention?: boolean | undefined
  readonly href?: string | undefined
}

export interface DashboardEmptyCardOptions<Msg> {
  readonly title: string
  readonly body: string
  readonly primaryLabel?: string | undefined
  readonly primaryHref?: string | undefined
  readonly onPrimary?: Msg | undefined
  readonly secondaryLabel?: string | undefined
  readonly secondaryHref?: string | undefined
  readonly onSecondary?: Msg | undefined
}

export interface DashboardActionCardOptions<Msg> {
  readonly item: DashboardQueueItem
  readonly selected?: boolean | undefined
  readonly resolvedOutcome?: string | undefined
  readonly onAction?: ((label: string) => Msg) | undefined
  readonly onMute?: Msg | undefined
  readonly onComplete?: Msg | undefined
  readonly onReopen?: Msg | undefined
}

export interface WorkspaceDashboardOptions<Msg, R = never> {
  readonly layout?: WorkspaceDashboardLayout | undefined
  readonly greetingLead: string
  readonly greetingName: string
  readonly summaryLead: string
  readonly summaryCountLine: string
  readonly sidebarOpen: boolean
  readonly activeNav: WorkspaceDashboardNavId
  readonly selectedItemId?: string | undefined
  readonly queueItems: ReadonlyArray<DashboardQueueItem>
  readonly resolved?: Readonly<Record<string, string>> | undefined
  readonly projects: ReadonlyArray<DashboardProjectItem>
  readonly activeProjects?: ReadonlyArray<DashboardProjectItem> | undefined
  readonly creditsLabel?: string | undefined
  readonly quickActions?: ReadonlyArray<DashboardQuickAction> | undefined
  readonly teamSwitcher?: UiSlot<Msg, R> | undefined
  readonly emptyCard?: DashboardEmptyCardOptions<Msg> | undefined
  readonly emptyProjectsLabel?: string | undefined
  readonly emptyProjectsDetail?: string | undefined
  readonly composer?: UiSlot<Msg, R> | undefined
  readonly welcomeFooter?: UiSlot<Msg, R> | undefined
  readonly thread?: UiSlot<Msg, R> | undefined
  readonly content?: UiSlot<Msg, R> | undefined
  /** Optional slot replacing the scrollable sidebar body between the nav and footer. */
  readonly sidebarBody?: UiSlot<Msg, R> | undefined
  readonly viewport?: UiSlot<Msg, R> | undefined
  readonly hideComposer?: boolean | undefined
  readonly composerDraft?: string | undefined
  readonly composerPlaceholder?: string | undefined
  readonly lastPrompt?: string | null | undefined
  readonly standalone?: boolean | undefined
  readonly testId?: string | undefined
  readonly onToggleSidebar?: Msg | undefined
  readonly onOpenCommandPalette?: Msg | undefined
  readonly onNewChat?: Msg | undefined
  readonly onSelectNav?: ((nav: WorkspaceDashboardNavId) => Msg) | undefined
  readonly onSelectItem?: ((id: string) => Msg) | undefined
  readonly onResolveItem?: ((id: string, outcome: string) => Msg) | undefined
  readonly onReopenItem?: ((id: string) => Msg) | undefined
  readonly onTriggerQuickAction?: ((action: DashboardQuickAction) => Msg) | undefined
  readonly onChangeDraft?: ((value: string) => Msg) | undefined
  readonly onSubmitDraft?: Msg | undefined
}

const NAV_ITEMS: ReadonlyArray<{
  readonly id: WorkspaceDashboardNavId
  readonly label: string
  readonly icon: IconName
  readonly href: string
}> = [
  { id: "home", label: "Home", icon: "home", href: "/" },
  { id: "projects", label: "Projects", icon: "briefcase", href: "/projects" },
  { id: "playground", label: "Playground", icon: "terminal", href: "/playground" },
  { id: "api-keys", label: "API keys", icon: "key", href: "/settings/api-keys" },
  { id: "usage", label: "Usage", icon: "gauge", href: "/settings/usage" },
  { id: "billing", label: "Billing", icon: "credit-card", href: "/settings/billing" }
]

export const DashboardActionCard = <Msg>(
  h: Html.H<Msg>,
  options: DashboardActionCardOptions<Msg>
) => {
  const { item, selected, resolvedOutcome } = options
  const actions = item.actions ?? []

  return h.article
    .key(item.id)
    .class(selected ? "oa-dash-card oa-dash-card-selected" : "oa-dash-card")
    .attrs({ "data-testid": `dashboard-card-${item.id}` })
    .children(
      h.div.class("oa-dash-card-head").children(
        h.div.class("oa-dash-card-head-left").children(
          Icon(h, { name: item.icon, size: 14 }),
          h.h2.class("oa-dash-card-title").children(item.title)
        ),
        h.div.class("oa-dash-card-head-right").children(
          h.span.class("oa-dash-card-age").children(item.age),
          Button(h, {
            variant: "ghost",
            color: "secondary",
            size: "xs",
            className: "oa-dash-card-mini-btn",
            attrs: { "aria-label": `Mute ${item.title}` },
            ...(options.onMute !== undefined ? { onClick: options.onMute } : {}),
            children: Icon(h, { name: "bell-off", size: 14 })
          }),
          Button(h, {
            variant: "ghost",
            color: "secondary",
            size: "xs",
            className: "oa-dash-card-mini-btn",
            attrs: { "aria-label": `Complete ${item.title}` },
            ...(resolvedOutcome !== undefined
              ? options.onReopen !== undefined
                ? { onClick: options.onReopen }
                : {}
              : options.onComplete !== undefined
                ? { onClick: options.onComplete }
                : {}),
            children: Icon(h, { name: "check", size: 14 })
          })
        )
      ),

      h.div.class("oa-dash-card-body").children(
        h.div.class("oa-dash-card-context").children(
          h.span.class("oa-dash-card-project").children(item.project),
          h.span.class("oa-dash-card-sep").children("›"),
          h.span.class("oa-dash-card-reason").children(item.reason)
        ),

        item.cardKind === "command" || item.cardKind === "pr"
          ? h.div.class("oa-dash-card-box").children(
              h.div.class("oa-dash-card-box-label").children(
                Icon(h, {
                  name: item.cardKind === "pr" ? "git-pull-request" : "terminal",
                  size: 14
                }),
                h.span(item.boxLabel ?? (item.cardKind === "pr" ? "Diff summary" : "Run command"))
              ),
              h.div.class("oa-dash-card-code").children(h.code(item.command ?? "")),
              item.commandCaption !== undefined
                ? h.p.class("oa-dash-card-caption").children(item.commandCaption)
                : null
            )
          : item.cardKind === "question" || item.cardKind === "setup"
            ? h.div.class("oa-dash-card-box").children(
                item.promptLabel !== undefined
                  ? h.span.class("oa-dash-card-box-sublabel").children(item.promptLabel)
                  : null,
                h.p
                  .class(item.cardKind === "question" ? "oa-dash-card-question" : "oa-dash-card-prose")
                  .children(item.promptBody ?? "")
              )
            : h.p.class("oa-dash-card-prose").children(item.promptBody ?? ""),

        resolvedOutcome !== undefined
          ? h.div.class("oa-dash-card-resolved").children(
              h.span.class("oa-dash-card-resolved-left").children(
                RingGlyph(h, { state: "semantic", tone: "ok", size: 10 }),
                h.span(resolvedOutcome)
              ),
              Button(h, {
                variant: "ghost",
                color: "secondary",
                size: "xs",
                ...(options.onReopen !== undefined ? { onClick: options.onReopen } : {}),
                children: "Undo"
              })
            )
          : h.div.class("oa-dash-card-actions").children(
              ...actions.map((action) => {
                const isPrimary = action.primary === true
                const content =
                  action.icon !== undefined
                    ? [Icon(h, { name: action.icon, size: 14 }), h.span(action.label)]
                    : action.label
                if (action.href !== undefined) {
                  return ButtonLink(h, {
                    href: action.href,
                    variant: isPrimary ? "solid" : "outline",
                    color: isPrimary ? "primary" : "secondary",
                    size: "xs",
                    className: isPrimary ? "oa-dash-btn-primary" : "oa-dash-btn-secondary",
                    ...(isPrimary
                      ? { attrs: { "data-testid": `dashboard-primary-${item.id}` } }
                      : {}),
                    children: content
                  }).key(action.label)
                }
                return Button(h, {
                  key: action.label,
                  variant: isPrimary ? "solid" : "outline",
                  color: isPrimary ? "primary" : "secondary",
                  size: "xs",
                  className: isPrimary ? "oa-dash-btn-primary" : "oa-dash-btn-secondary",
                  ...(isPrimary
                    ? { attrs: { "data-testid": `dashboard-primary-${item.id}` } }
                    : {}),
                  ...(options.onAction !== undefined
                    ? { onClick: options.onAction(action.label) }
                    : {}),
                  children: content
                })
              })
            )
      )
    )
}

export const WorkspaceDashboard = <Msg, R = never>(
  h: Html.H<Msg>,
  options: WorkspaceDashboardOptions<Msg, R>
) => {
  const resolved = options.resolved ?? {}
  const remainingCount = options.queueItems.filter((item) => resolved[item.id] === undefined).length
  const cardItems = options.queueItems.filter((item) => item.cardKind !== undefined)
  const teamProjects = options.projects.filter((p) => p.group === "team")
  const personalProjects = options.projects.filter((p) => p.group === "personal")
  const activeProjects = options.activeProjects ?? options.projects.slice(0, 4)

  const renderProjectRow = (project: DashboardProjectItem) =>
    ButtonLink(h, {
      href: project.href ?? "/chat",
      variant: "ghost",
      color: "secondary",
      size: "sm",
      className: "oa-dash-project-row",
      children: [
        h.span.class("oa-dash-project-left").children(
          Icon(h, { name: project.icon, size: 14 }),
          h.span.class("oa-dash-project-name").children(project.name)
        ),
        project.needsAttention
          ? RingGlyph(h, { state: "semantic", tone: "warn", size: 10 })
          : project.running !== undefined
            ? RingGlyph(h, { state: "working", size: 10 })
            : null
      ]
    }).key(project.id)

  return h.div
    .class("oa-dash-shell")
    .attrs({
      "data-standalone": options.standalone === true ? "true" : undefined,
      "data-sidebar-open": options.sidebarOpen ? "true" : "false",
      "data-testid": options.testId ?? "dashboard-page"
    })
    .children(
      h.aside
        .class("oa-dash-sidebar")
        .attrs({
          "aria-label": "Workspace navigation",
          "aria-hidden": options.sidebarOpen ? undefined : "true"
        })
        .children(
            h.div.class("oa-dash-sidebar-top").children(
              options.teamSwitcher !== undefined
                ? h.div.class("oa-dash-team-slot").children(options.teamSwitcher)
                : h.a
                    .class("oa-dash-brand")
                    .attrs({ href: "/", "data-testid": "dashboard-brand" })
                    .children(
                      OpenAgentsMark(h, {
                        variant: "glyph",
                        size: 18,
                        stroke: strokeForPx(1.75, 18)
                      }),
                      h.span.class("oa-dash-brand-name").children("OpenAgents")
                    ),
              h.div.class("oa-dash-sidebar-top-actions").children(
                Button(h, {
                  variant: "ghost",
                  color: "secondary",
                  size: "xs",
                  className: "oa-dash-icon-btn",
                  attrs: {
                    "aria-label": "Search (⌘K)",
                    title: "Search (⌘K)",
                    "data-testid": "dashboard-search-trigger"
                  },
                  ...(options.onOpenCommandPalette !== undefined
                    ? { onClick: options.onOpenCommandPalette }
                    : {}),
                  children: Icon(h, { name: "search", size: 16 })
                }),
                ButtonLink(h, {
                  href: "/",
                  variant: "ghost",
                  color: "secondary",
                  size: "xs",
                  className: "oa-dash-icon-btn",
                  attrs: {
                    "aria-label": "New chat",
                    title: "New chat",
                    "data-testid": "dashboard-new-chat"
                  },
                  ...(options.onNewChat !== undefined ? { onClick: options.onNewChat } : {}),
                  children: Icon(h, { name: "square-pen", size: 16 })
                }),
                Button(h, {
                  variant: "ghost",
                  color: "secondary",
                  size: "xs",
                  className: "oa-dash-icon-btn",
                  attrs: {
                    "aria-label": "Toggle sidebar",
                    "data-testid": options.sidebarOpen ? "dashboard-sidebar-toggle" : undefined
                  },
                  ...(options.onToggleSidebar !== undefined
                    ? { onClick: options.onToggleSidebar }
                    : {}),
                  children: Icon(h, { name: "panel-left", size: 16 })
                })
              )
            ),

            h.nav.class("oa-dash-nav").attrs({ "aria-label": "Primary" }).children(
              ...NAV_ITEMS.map((item) =>
                ButtonLink(h, {
                  href: item.href,
                  variant: "ghost",
                  color: "secondary",
                  size: "sm",
                  className:
                    options.activeNav === item.id
                      ? "oa-dash-nav-item oa-dash-nav-item-active"
                      : "oa-dash-nav-item",
                  attrs: {
                    "aria-current": options.activeNav === item.id ? "page" : undefined,
                    "data-testid": `dashboard-nav-${item.id}`
                  },
                  ...(options.onSelectNav !== undefined
                    ? { onClick: options.onSelectNav(item.id) }
                    : {}),
                  children: [Icon(h, { name: item.icon, size: 16 }), h.span(item.label)]
                }).key(item.id)
              )
            ),

            h.div.class("oa-dash-scroll").children(
              options.sidebarBody !== undefined
                ? options.sidebarBody
                : options.layout === "welcome" && options.queueItems.length === 0
                  ? null
                  : h.section.class("oa-dash-section").children(
                h.div.class("oa-dash-section-head").children(
                  h.span
                    .class(
                      remainingCount > 0
                        ? "oa-dash-section-title oa-dash-section-title-warn"
                        : "oa-dash-section-title"
                    )
                    .children("Needs you"),
                  h.span.class("oa-dash-section-count").children(String(remainingCount))
                ),
                options.queueItems.length === 0
                  ? h.p.class("oa-dash-sidebar-empty").children("Nothing waiting on you.")
                  : h.div.class("oa-dash-needs-list").children(
                      ...options.queueItems.map((item) => {
                        const resolvedOutcome = resolved[item.id]
                        const selected = options.selectedItemId === item.id
                        return Button(h, {
                          key: item.id,
                          variant: "ghost",
                          color: "secondary",
                          size: "sm",
                          className: selected
                            ? "oa-dash-needs-item oa-dash-needs-item-active"
                            : "oa-dash-needs-item",
                          ...(options.onSelectItem !== undefined
                            ? { onClick: options.onSelectItem(item.id) }
                            : {}),
                          children: [
                            h.span.class("oa-dash-needs-ring").children(
                              RingGlyph(h, {
                                state: "semantic",
                                tone: resolvedOutcome !== undefined ? "ok" : "warn",
                                size: 10
                              })
                            ),
                            h.span.class("oa-dash-needs-copy").children(
                              h.span.class("oa-dash-needs-title").children(item.title),
                              h.span
                                .class("oa-dash-needs-meta")
                                .children(
                                  resolvedOutcome !== undefined
                                    ? `${item.project} · ${resolvedOutcome}`
                                    : `${item.project} · ${item.reason} · ${item.age}`
                                )
                            )
                          ]
                        })
                      })
                    )
              ),

              options.sidebarBody !== undefined || options.projects.length === 0
                ? null
                : h.section.class("oa-dash-section").children(
                    h.div.class("oa-dash-section-head").children(
                      h.span.class("oa-dash-section-title").children("Projects")
                    ),
                    h.div.class("oa-dash-project-groups").children(
                      teamProjects.length > 0
                        ? h.span.class("oa-dash-group-label").children("Team")
                        : null,
                      teamProjects.length > 0
                        ? h.div.class("oa-dash-project-list").children(...teamProjects.map(renderProjectRow))
                        : null,
                      personalProjects.length > 0
                        ? h.span.class("oa-dash-group-label").children("Personal")
                        : null,
                      personalProjects.length > 0
                        ? h.div
                            .class("oa-dash-project-list")
                            .children(...personalProjects.map(renderProjectRow))
                        : null
                    )
                  )
            ),

            h.div.class("oa-dash-sidebar-footer").children(
              options.creditsLabel !== undefined
                ? h.a
                    .class("oa-dash-balance-card")
                    .attrs({
                      href: "/settings/billing",
                      "data-testid": "dashboard-balance-card"
                    })
                    .children(
                      h.span.class("oa-dash-balance-label").children("Balance"),
                      h.span
                        .class("oa-dash-balance-amount")
                        .attrs({ "data-testid": "sidebar-credits-amount" })
                        .children(options.creditsLabel)
                    )
                : null,
              h.div.class("oa-dash-footer-row").children(
                ButtonLink(h, {
                  href: "/settings",
                  variant: "ghost",
                  color: "secondary",
                  size: "xs",
                  className: "oa-dash-footer-link",
                  attrs: { "data-testid": "dashboard-settings-link" },
                  children: [Icon(h, { name: "settings", size: 14 }), h.span("Settings")]
                })
              )
            )
          ),

      h.main
        .class(
          options.thread !== undefined
            ? "oa-dash-main oa-dash-main-welcome oa-dash-main-thread"
            : options.layout === "welcome"
              ? "oa-dash-main oa-dash-main-welcome"
              : "oa-dash-main"
        )
        .attrs({ "data-testid": "dashboard-main" })
        .children(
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
                  "data-testid": options.sidebarOpen ? undefined : "dashboard-sidebar-toggle"
                },
                ...(options.onToggleSidebar !== undefined
                  ? { onClick: options.onToggleSidebar }
                  : {}),
                children: Icon(h, { name: "panel-left", size: 16 })
              })
            ),

        options.viewport !== undefined
          ? h.div
              .class("oa-dash-viewport-stage")
              .attrs({ "data-testid": "dashboard-viewport-stage" })
              .children(options.viewport)
          : options.content !== undefined
          ? h.section
              .class("oa-dash-content-stage")
              .attrs({ "data-testid": "dashboard-content-stage" })
              .children(h.div.class("oa-dash-content-inner").children(options.content))
          : options.thread !== undefined
          ? h.section
              .class("oa-dash-thread-stage")
              .attrs({ "aria-label": "Conversation", "data-testid": "dashboard-thread-stage" })
              .children(h.div.class("oa-dash-thread-inner").children(options.thread))
          : options.layout === "welcome"
          ? h.section
              .class("oa-dash-welcome-stage")
              .attrs({ "aria-label": "Welcome", "data-testid": "dashboard-welcome-stage" })
              .children(
                h.div.class("oa-dash-welcome-inner").children(
                  h.h1.class("oa-dash-welcome-title").children(
                    h.span.class("oa-dash-greeting-lead").children(options.greetingLead),
                    options.greetingName.trim().length > 0
                      ? h.span.class("oa-dash-greeting-name").children(` ${options.greetingName}`)
                      : null
                  ),
                  h.p.class("oa-dash-welcome-sub").children(options.summaryLead),
                  options.summaryCountLine.trim().length > 0
                    ? h.p.class("oa-dash-welcome-prompt").children(options.summaryCountLine)
                    : null
                ),
                options.welcomeFooter !== undefined
                  ? h.div.class("oa-dash-welcome-footer").children(options.welcomeFooter)
                  : null
              )
          : h.div.class("oa-dash-canvas").children(
          h.section.class("oa-dash-briefing").attrs({ "aria-label": "Briefing" }).children(
            h.header.class("oa-dash-greeting").children(
              h.h1.class("oa-dash-greeting-title").children(
                h.span.class("oa-dash-greeting-lead").children(options.greetingLead),
                h.span.class("oa-dash-greeting-name").children(options.greetingName)
              ),
              h.p.class("oa-dash-greeting-sub").children(
                h.span(options.summaryLead),
                h.span(options.summaryCountLine)
              )
            ),

            options.queueItems.length > 0
              ? h.div.class("oa-dash-summary-list").children(
                  ...options.queueItems.map((item) => {
                    const isResolved = resolved[item.id] !== undefined
                    const active = options.selectedItemId === item.id
                    return Button(h, {
                      key: item.id,
                      variant: "ghost",
                      color: "secondary",
                      size: "sm",
                      className: active
                        ? "oa-dash-summary-row oa-dash-summary-row-active"
                        : isResolved
                          ? "oa-dash-summary-row oa-dash-summary-row-done"
                          : "oa-dash-summary-row",
                      ...(options.onSelectItem !== undefined
                        ? { onClick: options.onSelectItem(item.id) }
                        : {}),
                      children: [
                        h.span.class("oa-dash-summary-icon").children(
                          Icon(h, { name: isResolved ? "check-circle" : item.icon, size: 16 })
                        ),
                        h.span.class("oa-dash-summary-title").children(item.title)
                      ]
                    })
                  })
                )
              : null,

            h.div.class("oa-dash-active-projects").children(
              h.div.class("oa-dash-active-head").children(
                h.span.class("oa-dash-active-heading").children("Active projects"),
                h.a
                  .class("oa-dash-active-all")
                  .attrs({ href: activeProjects.length === 0 ? "/api/auth/github/connect" : "/chat" })
                  .children(activeProjects.length === 0 ? "New project" : "All projects")
              ),
              activeProjects.length === 0
                ? h.div.class("oa-dash-empty-projects").children(
                    Icon(h, { name: "folder", size: 16 }),
                    h.div.class("oa-dash-empty-projects-copy").children(
                      h.span
                        .class("oa-dash-empty-projects-title")
                        .children(options.emptyProjectsLabel ?? "No projects connected yet"),
                      h.span
                        .class("oa-dash-empty-projects-detail")
                        .children(
                          options.emptyProjectsDetail ?? "Connect a repo or start chatting."
                        )
                    )
                  )
                : h.div.class("oa-dash-active-list").children(
                    ...activeProjects.map((project) =>
                      h.a
                        .key(project.id)
                        .class("oa-dash-active-row")
                        .attrs({ href: project.href ?? "/chat" })
                        .children(
                          h.span.class("oa-dash-active-left").children(
                            Icon(h, { name: project.icon, size: 16 }),
                            h.span.class("oa-dash-active-name").children(project.name)
                          ),
                          h.span.class("oa-dash-active-right").children(
                            project.running !== undefined
                              ? h.span
                                  .class("oa-dash-active-running")
                                  .children(`${project.running} running`)
                              : null,
                            RingGlyph(h, {
                              state: project.running !== undefined ? "working" : "idle",
                              size: 10
                            }),
                            h.span.class("oa-dash-active-age").children(project.age)
                          )
                        )
                    )
                  )
            )
          ),

          h.section.class("oa-dash-cards").attrs({ "aria-label": "Ready for review" }).children(
            ...(cardItems.length > 0
              ? cardItems.map((item) =>
                  DashboardActionCard(h, {
                    item,
                    selected: options.selectedItemId === item.id,
                    resolvedOutcome: resolved[item.id],
                    onAction:
                      options.onResolveItem !== undefined
                        ? (label) => options.onResolveItem!(item.id, label)
                        : undefined,
                    onMute:
                      options.onResolveItem !== undefined
                        ? options.onResolveItem(item.id, "Muted")
                        : undefined,
                    onComplete:
                      options.onResolveItem !== undefined
                        ? options.onResolveItem(item.id, "Done")
                        : undefined,
                    onReopen:
                      options.onReopenItem !== undefined
                        ? options.onReopenItem(item.id)
                        : undefined
                  })
                )
              : [
                  h.article
                    .key("empty-card")
                    .class("oa-dash-card oa-dash-empty-card")
                    .attrs({ "data-testid": "dashboard-empty-card" })
                    .children(
                      h.div.class("oa-dash-card-body").children(
                        h.div.class("oa-dash-empty-card-head").children(
                          RingGlyph(h, { state: "semantic", tone: "ok", size: 12 }),
                          h.h2
                            .class("oa-dash-card-title")
                            .children(options.emptyCard?.title ?? "All clear")
                        ),
                        h.p
                          .class("oa-dash-card-prose")
                          .children(options.emptyCard?.body ?? "All caught up."),
                        h.div.class("oa-dash-card-actions").children(
                          options.emptyCard?.primaryLabel !== undefined
                            ? options.emptyCard.primaryHref !== undefined
                              ? ButtonLink(h, {
                                  href: options.emptyCard.primaryHref,
                                  variant: "solid",
                                  color: "primary",
                                  size: "xs",
                                  className: "oa-dash-btn-primary",
                                  children: options.emptyCard.primaryLabel
                                })
                              : Button(h, {
                                  variant: "solid",
                                  color: "primary",
                                  size: "xs",
                                  className: "oa-dash-btn-primary",
                                  ...(options.emptyCard.onPrimary !== undefined
                                    ? { onClick: options.emptyCard.onPrimary }
                                    : {}),
                                  children: options.emptyCard.primaryLabel
                                })
                            : null,
                          options.emptyCard?.secondaryLabel !== undefined
                            ? options.emptyCard.secondaryHref !== undefined
                              ? ButtonLink(h, {
                                  href: options.emptyCard.secondaryHref,
                                  variant: "outline",
                                  color: "secondary",
                                  size: "xs",
                                  className: "oa-dash-btn-secondary",
                                  children: options.emptyCard.secondaryLabel
                                })
                              : Button(h, {
                                  variant: "outline",
                                  color: "secondary",
                                  size: "xs",
                                  className: "oa-dash-btn-secondary",
                                  ...(options.emptyCard.onSecondary !== undefined
                                    ? { onClick: options.emptyCard.onSecondary }
                                    : {}),
                                  children: options.emptyCard.secondaryLabel
                                })
                            : null
                        )
                      )
                    )
                ])
          )
        ),

        options.hideComposer === true
          ? null
          : h.div.class("oa-dash-composer-dock").children(
          options.lastPrompt !== undefined && options.lastPrompt !== null
            ? h.div.class("oa-dash-composer-toast").children(
                RingGlyph(h, { state: "working", size: 10 }),
                h.span(`Started: ${options.lastPrompt}`),
                h.a.class("oa-dash-toast-link").attrs({ href: "/chat" }).children("Open")
              )
            : null,
          options.quickActions !== undefined && options.quickActions.length > 0
            ? h.div
                .class("oa-dash-quick-actions")
                .attrs({ "data-testid": "dashboard-quick-actions" })
                .children(
                  ...options.quickActions.map((action) =>
                    action.href !== undefined
                      ? ButtonLink(h, {
                          href: action.href,
                          variant: "outline",
                          color: "secondary",
                          size: "xs",
                          className: "oa-dash-quick-btn",
                          children: [
                            action.icon !== undefined ? Icon(h, { name: action.icon, size: 14 }) : null,
                            h.span(action.label)
                          ]
                        }).key(action.id)
                      : Button(h, {
                          key: action.id,
                          variant: "outline",
                          color: "secondary",
                          size: "xs",
                          className: "oa-dash-quick-btn",
                          ...(options.onTriggerQuickAction !== undefined
                            ? { onClick: options.onTriggerQuickAction(action) }
                            : {}),
                          children: [
                            action.icon !== undefined ? Icon(h, { name: action.icon, size: 14 }) : null,
                            h.span(action.label)
                          ]
                        })
                  )
                )
            : null,
          options.composer !== undefined
            ? h.div
                .class("oa-dash-composer-slot")
                .attrs({ "data-testid": "dashboard-composer" })
                .children(options.composer)
            : h.div
                .class(
                  options.layout === "welcome"
                    ? "oa-dash-composer oa-dash-composer-wide"
                    : "oa-dash-composer"
                )
                .attrs({ "data-testid": "dashboard-composer" })
                .children(
                  Input(h, {
                    value: options.composerDraft ?? "",
                    placeholder: options.composerPlaceholder ?? "Ask anything…",
                    variant: "soft",
                    size: "md",
                    className: "oa-dash-composer-input",
                    ariaLabel: options.composerPlaceholder ?? "Ask OpenAgents anything",
                    testId: "dashboard-composer-input",
                    ...(options.onChangeDraft !== undefined
                      ? { onInput: options.onChangeDraft }
                      : {}),
                    ...(options.onSubmitDraft !== undefined
                      ? {
                          onKeyDown: (evt) =>
                            evt.key === "Enter" && !evt.composing ? options.onSubmitDraft : undefined
                        }
                      : {})
                  }),
                  h.div.class("oa-dash-composer-bar").children(
                    Button(h, {
                      variant: "ghost",
                      color: "secondary",
                      size: "xs",
                      className: "oa-dash-icon-btn",
                      attrs: { "aria-label": "Attach context" },
                      children: Icon(h, { name: "plus", size: 16 })
                    }),
                    h.div.class("oa-dash-composer-right").children(
                      Button(h, {
                        variant: "solid",
                        color: "primary",
                        size: "xs",
                        className: "oa-dash-send-btn",
                        disabled: (options.composerDraft ?? "").trim().length === 0,
                        attrs: {
                          "aria-label": "Send prompt",
                          "data-testid": "dashboard-composer-send"
                        },
                        ...(options.onSubmitDraft !== undefined
                          ? { onClick: options.onSubmitDraft }
                          : {}),
                        children: Icon(h, { name: "arrow-up", size: 14 })
                      })
                    )
                  )
                )
        )
      )
    )
}
