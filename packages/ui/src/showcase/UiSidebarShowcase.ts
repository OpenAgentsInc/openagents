import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Schema } from "effect"
import { AppRoute } from "@openagentsinc/shared/routes.ts"
import { UiThemeMode } from "../contracts/index.ts"
import { Icon } from "../icons/index.ts"
import {
  Badge,
  Button,
  ButtonLink,
  Card,
  EmptyMessage,
  Input,
  Kbd,
  StatusDot
} from "../primitives/index.ts"
import {
  resolveTheme,
  ThemeToggle
} from "../tokens/index.ts"
import {
  AccountMenuAction,
  ServiceRail,
  ServiceRailButton,
  SidebarAccountMenu,
  SidebarGroup,
  SidebarIconButton,
  SidebarPrimaryAction,
  SidebarSessionRow
} from "../workbench/index.ts"

const DemoSession = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  meta: Schema.String,
  badge: Schema.optional(Schema.String),
  state: Schema.Literals(["idle", "active", "running"]),
  pinned: Schema.Boolean,
  archived: Schema.Boolean
})
type DemoSession = typeof DemoSession.Type

const INITIAL_DEMO_SESSIONS: ReadonlyArray<DemoSession> = [
  {
    id: "ses_sidebar_redesign",
    title: "Two-tier sidebar & workspace frame",
    meta: "now · openagents.com",
    badge: "main",
    state: "running",
    pinned: true,
    archived: false
  },
  {
    id: "ses_github_pipes",
    title: "WorkOS Pipes GitHub OAuth PKCE flow",
    meta: "14m · openagents.com",
    badge: "live",
    state: "idle",
    pinned: true,
    archived: false
  },
  {
    id: "ses_cloud_run_scale",
    title: "Scale Cloud Run sandbox memory to 16 GiB",
    meta: "38m · oa-sandbox",
    badge: "prod",
    state: "idle",
    pinned: false,
    archived: false
  },
  {
    id: "ses_steer_transcript",
    title: "Render live steer messages in transcript",
    meta: "1h · openagents.com",
    state: "idle",
    pinned: false,
    archived: false
  },
  {
    id: "ses_coax_worker",
    title: "Audit compiled oa-worker NDJSON reconnect loop",
    meta: "3h · openagents",
    state: "idle",
    pinned: false,
    archived: false
  },
  {
    id: "ses_ios_tailscale",
    title: "Verify paired Mac daemon over Tailscale",
    meta: "1d · openagents-ios",
    state: "idle",
    pinned: false,
    archived: false
  },
  {
    id: "ses_neon_pgbouncer",
    title: "Composite account primary key on environments_v1",
    meta: "2d · openagents.com",
    state: "idle",
    pinned: false,
    archived: false
  }
]

export const UiSidebarShowcaseProps = Schema.Struct({
  theme: UiThemeMode
})
export type UiSidebarShowcaseProps = typeof UiSidebarShowcaseProps.Type

export const UiSidebarShowcaseEvents = UiSchema.TaggedEnum({
  RequestedToggleTheme: {}
})
export type UiSidebarShowcaseEvents = typeof UiSidebarShowcaseEvents.Type

const UiSidebarShowcaseModel = Schema.Struct({
  sidebarOpen: Schema.Boolean,
  activeRail: Schema.Literals(["sessions", "environments", "activity"]),
  activeSessionId: Schema.String,
  search: Schema.String,
  searchOpen: Schema.Boolean,
  pinnedCollapsed: Schema.Boolean,
  recentCollapsed: Schema.Boolean,
  counter: Schema.Number,
  sessions: Schema.Array(DemoSession)
})

const UiSidebarShowcaseMessage = UiSchema.TaggedEnum({
  ToggledSidebar: {},
  SelectedRail: { rail: Schema.Literals(["sessions", "environments", "activity"]) },
  SelectedSession: { id: Schema.String },
  ToggledSearch: {},
  UpdatedSearch: { value: Schema.String },
  ToggledPinnedGroup: {},
  ToggledRecentGroup: {},
  CreatedDemoSession: {},
  ToggledPinSession: { id: Schema.String },
  ArchivedSession: { id: Schema.String },
  ResetDemo: {},
  ClickedToggleTheme: {},
  PickedAccountMenu: { action: AccountMenuAction }
})

export const UiSidebarShowcase = Html.component({
  name: "UiSidebarShowcase",
  props: UiSidebarShowcaseProps,
  model: UiSidebarShowcaseModel,
  message: UiSidebarShowcaseMessage,
  events: UiSidebarShowcaseEvents
}).make({
  init: () => ({
    sidebarOpen: true,
    activeRail: "sessions" as const,
    activeSessionId: INITIAL_DEMO_SESSIONS[0]!.id,
    search: "",
    searchOpen: false,
    pinnedCollapsed: false,
    recentCollapsed: false,
    counter: 0,
    sessions: [...INITIAL_DEMO_SESSIONS]
  }),
  update: {
    ToggledSidebar: ($) => $.evolve({ sidebarOpen: !$.model.sidebarOpen }),
    SelectedRail: ($, { rail }) => $.evolve({ activeRail: rail, sidebarOpen: true }),
    SelectedSession: ($, { id }) => $.evolve({ activeSessionId: id }),
    ToggledSearch: ($) =>
      $.model.searchOpen
        ? $.evolve({ searchOpen: false, search: "" })
        : $.evolve({ searchOpen: true, recentCollapsed: false }),
    UpdatedSearch: ($, { value }) => $.evolve({ search: value }),
    ToggledPinnedGroup: ($) => $.evolve({ pinnedCollapsed: !$.model.pinnedCollapsed }),
    ToggledRecentGroup: ($) => $.evolve({ recentCollapsed: !$.model.recentCollapsed }),
    CreatedDemoSession: ($) => {
      const next = $.model.counter + 1
      const id = `ses_new_${next}`
      const created: DemoSession = {
        id,
        title: `New cloud session #${next}`,
        meta: "now · openagents.com",
        badge: "new",
        state: "running",
        pinned: false,
        archived: false
      }
      return $.evolve({
        counter: next,
        activeSessionId: id,
        recentCollapsed: false,
        sessions: [created, ...$.model.sessions]
      })
    },
    ToggledPinSession: ($, { id }) =>
      $.evolve({
        sessions: $.model.sessions.map((s) =>
          s.id === id ? { ...s, pinned: !s.pinned } : s
        )
      }),
    ArchivedSession: ($, { id }) =>
      $.evolve({
        sessions: $.model.sessions.map((s) =>
          s.id === id ? { ...s, archived: true } : s
        )
      }),
    ResetDemo: ($) =>
      $.evolve({
        sidebarOpen: true,
        activeSessionId: INITIAL_DEMO_SESSIONS[0]!.id,
        search: "",
        searchOpen: false,
        pinnedCollapsed: false,
        recentCollapsed: false,
        counter: 0,
        sessions: [...INITIAL_DEMO_SESSIONS]
      }),
    ClickedToggleTheme: ($) => $.emit(UiSidebarShowcaseEvents.RequestedToggleTheme()),
    PickedAccountMenu: ($, { action }) =>
      action === "environments"
        ? $.evolve({ activeRail: "environments" as const, sidebarOpen: true })
        : $.model
  },
  view: (h, model) => {
    const visible = model.sessions.filter((s) => !s.archived)
    const needle = model.search.trim().toLowerCase()
    const filtered = needle.length === 0
      ? visible
      : visible.filter(
        (s) =>
          s.title.toLowerCase().includes(needle) ||
          s.meta.toLowerCase().includes(needle)
      )
    const pinned = filtered.filter((s) => s.pinned)
    const recent = filtered.filter((s) => !s.pinned)
    const activeSession =
      visible.find((s) => s.id === model.activeSessionId) ?? visible[0] ?? null
    const archivedCount = model.sessions.length - visible.length
    const showSearch = model.searchOpen || model.search.length > 0

    const renderDemoRow = (session: DemoSession) => {
      const isActive = session.id === activeSession?.id
      return SidebarSessionRow(h, {
        key: session.id,
        title: session.title,
        meta: session.meta,
        badge: session.badge,
        active: isActive,
        state: session.state,
        testId: `showcase-row-${session.id}`,
        onSelect: UiSidebarShowcaseMessage.SelectedSession({ id: session.id }),
        actions: [
          SidebarIconButton(h, {
            icon: "pin",
            size: "xs",
            active: session.pinned,
            label: session.pinned ? "Unpin session" : "Pin session",
            title: session.pinned ? "Unpin" : "Pin",
            onClick: UiSidebarShowcaseMessage.ToggledPinSession({ id: session.id })
          }),
          SidebarIconButton(h, {
            icon: "archive",
            size: "xs",
            label: "Archive session",
            title: "Archive",
            onClick: UiSidebarShowcaseMessage.ArchivedSession({ id: session.id })
          })
        ]
      })
    }

    return h.div
      .attrs({
        "data-slot": "workspace-shell",
        "data-testid": "ui-sidebar-showcase"
      })
      .children(
        ServiceRail(h, {
          testId: "showcase-service-rail",
          top: [
            ServiceRailButton(h, {
              icon: "panel-left",
              label: "Toggle sidebar",
              title: "Toggle sidebar",
              testId: "showcase-toggle-sidebar",
              onClick: UiSidebarShowcaseMessage.ToggledSidebar()
            }),
            h.div.attrs({ "data-slot": "rail-sep" }),
            ServiceRailButton(h, {
              icon: "message-square",
              label: "Sessions",
              active: model.activeRail === "sessions",
              onClick: UiSidebarShowcaseMessage.SelectedRail({ rail: "sessions" })
            }),
            ServiceRailButton(h, {
              icon: "square-pen",
              label: "New Session",
              title: "Create demo session",
              onClick: UiSidebarShowcaseMessage.CreatedDemoSession()
            }),
            ServiceRailButton(h, {
              icon: "git-branch",
              label: "Environments",
              active: model.activeRail === "environments",
              onClick: UiSidebarShowcaseMessage.SelectedRail({ rail: "environments" })
            }),
            ServiceRailButton(h, {
              icon: "activity",
              label: "Cloud Runs",
              active: model.activeRail === "activity",
              onClick: UiSidebarShowcaseMessage.SelectedRail({ rail: "activity" })
            })
          ],
          bottom: [
            ServiceRailButton(h, {
              icon: "terminal",
              label: "Open Live Chat Workspace",
              href: AppRoute.print(AppRoute.ChatIndex())
            }),
            ServiceRailButton(h, {
              icon: "palette",
              label: "Design System",
              href: AppRoute.print(AppRoute.Ui())
            }),
            ServiceRailButton(h, {
              icon: resolveTheme(h.props.theme) === "dark" ? "sun" : "moon",
              label:
                resolveTheme(h.props.theme) === "dark"
                  ? "Switch to light mode"
                  : "Switch to dark mode",
              testId: "showcase-rail-theme-toggle",
              onClick: UiSidebarShowcaseMessage.ClickedToggleTheme()
            })
          ]
        }),

        h.div.attrs({ "data-slot": "workspace-frame" }).children(
          model.sidebarOpen
            ? h.aside
              .attrs({
                "data-slot": "sidebar",
                "aria-label": "Demo sessions sidebar",
                "data-testid": "showcase-sidebar"
              })
              .children(
                h.div.attrs({ "data-slot": "sidebar-header" }).children(
                  h.div.attrs({ "data-slot": "sidebar-title-bar" }).children(
                    h.span
                      .class("oa-text-14")
                      .attrs({ "data-slot": "sidebar-title" })
                      .children("Sessions"),
                    h.div.class("flex items-center gap-0.5").children(
                      SidebarIconButton(h, {
                        icon: "search",
                        label: "Open Command Palette",
                        title: "Command Palette (⌘K)",
                        onClick: UiSidebarShowcaseMessage.SelectedRail({ rail: "sessions" })
                      })
                    )
                  ),

                  h.ul
                    .attrs({ "data-slot": "sidebar-menu", "data-density": "primary" })
                    .children(
                      SidebarPrimaryAction(h, {
                        icon: "square-pen",
                        label: "New Session",
                        shortcut: "⌃N",
                        testId: "showcase-new-session",
                        onClick: UiSidebarShowcaseMessage.CreatedDemoSession()
                      })
                    )
                ),

                h.div.attrs({ "data-slot": "sidebar-content-wrapper" }).children(
                  h.div.attrs({ "data-slot": "sidebar-fade-top", "aria-hidden": "true" }),
                  h.div.attrs({ "data-slot": "sidebar-content" }).children(
                    h.div.class("flex flex-col").children(
                      pinned.length > 0
                        ? SidebarGroup(h, {
                          key: "showcase-pinned",
                          label: "Pinned",
                          count: pinned.length,
                          collapsed: model.pinnedCollapsed,
                          onToggle: UiSidebarShowcaseMessage.ToggledPinnedGroup(),
                          children: pinned.map(renderDemoRow)
                        })
                        : null,
                      SidebarGroup(h, {
                        key: "showcase-recent",
                        label: "Recent",
                        count: recent.length,
                        collapsed: model.recentCollapsed,
                        onToggle: UiSidebarShowcaseMessage.ToggledRecentGroup(),
                        actionsAlwaysVisible: true,
                        actions: [
                          SidebarIconButton(h, {
                            icon: "filter",
                            size: "xs",
                            active: showSearch,
                            label: showSearch ? "Hide session filter" : "Filter sessions",
                            title: showSearch ? "Hide filter" : "Filter sessions",
                            testId: "showcase-search-toggle",
                            onClick: UiSidebarShowcaseMessage.ToggledSearch()
                          })
                        ],
                        belowHeader: showSearch
                          ? h.div.class("px-1 pt-1 pb-1.5").children(
                            Input(h, {
                              value: model.search,
                              placeholder: "Filter sessions…",
                              size: "xs",
                              variant: "outline",
                              clearable: true,
                              startAdornment: Icon(h, { name: "filter", size: 13 }),
                              ariaLabel: "Filter demo sessions",
                              testId: "showcase-search-input",
                              onInput: (value) => UiSidebarShowcaseMessage.UpdatedSearch({ value }),
                              onClear: UiSidebarShowcaseMessage.UpdatedSearch({ value: "" })
                            })
                          )
                          : null,
                        emptyState: filtered.length === 0
                          ? h.div.class("px-1 py-4").children(
                            EmptyMessage(h, {
                              icon: "inbox",
                              title: "No matching sessions",
                              description: "Clear your filter or create a new session."
                            })
                          )
                          : undefined,
                        children: recent.map(renderDemoRow)
                      })
                    )
                  ),
                  h.div.attrs({ "data-slot": "sidebar-fade-bottom", "aria-hidden": "true" })
                ),

                h.div.attrs({ "data-slot": "sidebar-footer" }).children(
                  SidebarAccountMenu(h, {
                    key: "showcase-account-menu",
                    props: {
                      userLabel: "Christopher David",
                      userEmail: "chris@openagents.com",
                      initials: "CD",
                      theme: resolveTheme(h.props.theme),
                      creditsBadge: "$25.00",
                      envCount: 2,
                      testId: "showcase-account-menu-trigger"
                    },
                    onEmit: {
                      Picked: ({ action }) => UiSidebarShowcaseMessage.PickedAccountMenu({ action }),
                      PickedWorkspace: () => undefined
                    }
                  })
                )
              )
            : null,

          h.div.class("flex flex-1 flex-col min-w-0 min-h-0 overflow-hidden").children(
            h.header.attrs({ "data-slot": "workspace-header" }).children(
              h.div.class("flex min-w-0 items-center gap-2").children(
                StatusDot(h, {
                  status: activeSession?.state === "running" ? "running" : "ready"
                }),
                h.h1
                  .class("oa-text-14 truncate font-medium text-primary")
                  .attrs({ "data-testid": "showcase-active-title" })
                  .children(activeSession ? activeSession.title : "OpenAgents Sidebar"),
                Badge(h, {
                  color: "discovery",
                  variant: "soft",
                  size: "sm",
                  pill: true,
                  children: "/ui/sidebar"
                })
              ),
              h.div.class("flex items-center gap-1.5").children(
                ThemeToggle(h, {
                  theme: h.props.theme,
                  size: "xs",
                  showLabel: true,
                  testId: "showcase-sidebar-theme-toggle",
                  onToggle: UiSidebarShowcaseMessage.ClickedToggleTheme()
                }),
                ButtonLink(h, {
                  href: AppRoute.print(AppRoute.Ui()),
                  color: "secondary",
                  variant: "ghost",
                  size: "xs",
                  children: [Icon(h, { name: "palette", size: 13 }), h.span("Design System")]
                }),
                ButtonLink(h, {
                  href: AppRoute.print(AppRoute.ChatIndex()),
                  color: "primary",
                  variant: "soft",
                  size: "xs",
                  pill: true,
                  children: [Icon(h, { name: "terminal", size: 13 }), h.span("Open Workspace")]
                })
              )
            ),

            h.main.class("flex-1 overflow-y-auto p-6").children(
              h.div.class("mx-auto flex w-full max-w-3xl flex-col gap-5").children(
                h.div.class("flex flex-wrap items-start justify-between gap-4").children(
                  h.div.class("space-y-1").children(
                    h.h2.class("heading-md text-primary").children("OpenAgents Workspace Shell & Sidebar"),
                    h.p.class("text-sm text-secondary").children(
                      "Two-tier framed shell with a 52px service rail, 288px borderless sessions sidebar, 44px aligned headers, hover fade masks, and sticky collapsible groups."
                    )
                  ),
                  h.div.class("flex items-center gap-2").children(
                    Button(h, {
                      color: "secondary",
                      variant: "outline",
                      size: "xs",
                      onClick: UiSidebarShowcaseMessage.ToggledSidebar(),
                      children: model.sidebarOpen ? "Collapse Sidebar" : "Expand Sidebar"
                    }),
                    Button(h, {
                      color: "primary",
                      variant: "solid",
                      size: "xs",
                      onClick: UiSidebarShowcaseMessage.CreatedDemoSession(),
                      children: [Icon(h, { name: "plus", size: 13 }), h.span("New Demo Session")]
                    }),
                    archivedCount > 0
                      ? Button(h, {
                        color: "secondary",
                        variant: "ghost",
                        size: "xs",
                        onClick: UiSidebarShowcaseMessage.ResetDemo(),
                        children: `Restore (${archivedCount})`
                      })
                      : null
                  )
                ),

                Card(h, { elevation: "secondary", className: "p-4" }).children(
                  h.div.class("flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-subtle").children(
                    h.div.class("flex items-center gap-2 min-w-0").children(
                      h.span.class("oa-text-13 font-medium text-primary truncate").children(
                        activeSession ? activeSession.title : "No session selected"
                      ),
                      activeSession
                        ? Badge(h, {
                          color:
                            activeSession.state === "running"
                              ? "info"
                              : activeSession.state === "active"
                                ? "success"
                                : "secondary",
                          variant: "soft",
                          size: "sm",
                          pill: true,
                          children: activeSession.state
                        })
                        : null
                    ),
                    h.span.class("oa-text-12 font-mono text-tertiary").children(
                      activeSession ? activeSession.meta : ""
                    )
                  ),
                  h.div.class("mt-3 grid grid-cols-1 gap-3 sm:grid-cols-3").children(
                    h.div.class("rounded-md border border-subtle p-3").children(
                      h.div.class("oa-text-12 text-tertiary").children("Outer Ground + Rail"),
                      h.div.class("oa-text-13 mt-1 font-mono text-primary").children(
                        h.props.theme === "dark" ? "#050505 · 52px" : "#f2f2f3 · 52px"
                      )
                    ),
                    h.div.class("rounded-md border border-subtle p-3").children(
                      h.div.class("oa-text-12 text-tertiary").children("Sidebar Surface"),
                      h.div.class("oa-text-13 mt-1 font-mono text-primary").children(
                        h.props.theme === "dark" ? "#0c0c0c · 288px" : "#fafafa · 288px"
                      )
                    ),
                    h.div.class("rounded-md border border-subtle p-3").children(
                      h.div.class("oa-text-12 text-tertiary").children("Framed Main Canvas"),
                      h.div.class("oa-text-13 mt-1 font-mono text-primary").children(
                        h.props.theme === "dark" ? "#090909 · 12px radius" : "#ffffff · 12px radius"
                      )
                    )
                  )
                ),

                Card(h, { elevation: "secondary", className: "p-4" }).children(
                  h.h3.class("oa-text-13 font-medium text-primary mb-2").children("Interaction Checklist"),
                  h.ul.class("space-y-1.5 oa-text-13 text-secondary").children(
                    h.li.class("flex items-center gap-2").children(
                      Icon(h, { name: "check", size: 13, className: "text-success shrink-0" }),
                      h.span("Hover any session row to reveal Pin & Archive actions with a smooth right-edge title fade mask.")
                    ),
                    h.li.class("flex items-center gap-2").children(
                      Icon(h, { name: "check", size: 13, className: "text-success shrink-0" }),
                      h.span("Hover section headers (Pinned, Recent) to reveal disclosure chevrons and quick-add buttons.")
                    ),
                    h.li.class("flex items-center gap-2").children(
                      Icon(h, { name: "check", size: 13, className: "text-success shrink-0" }),
                      h.span("Use the 52px left service rail to toggle the sidebar, switch themes, or launch a new session.")
                    ),
                    h.li.class("flex items-center gap-2").children(
                      Icon(h, { name: "check", size: 13, className: "text-success shrink-0" }),
                      h.span("Hover primary rows like New Session to reveal keyboard hints "),
                      Kbd(h, "⌃N")
                    )
                  )
                )
              )
            )
          )
        )
      )
  }
})
