import { Schema } from "effect"
import { Html } from "effect/ui/html"
import { UiSchema } from "effect/ui"
import { RingGlyph } from "@openagentsinc/ui"
import { Icon, OpenAgentsMark, strokeForPx, type IconName } from "@openagentsinc/ui/icons"
import { Button, ButtonLink, Input } from "@openagentsinc/ui/primitives"

type DashboardNavId = "home" | "projects" | "pulse" | "skills"
type DashboardCardKind = "command" | "question" | "decision" | "pr"

interface DashboardQueueItem {
  readonly id: string
  readonly title: string
  readonly project: string
  readonly reason: string
  readonly age: string
  readonly icon: IconName
  readonly cardKind?: DashboardCardKind | undefined
  readonly command?: string | undefined
  readonly commandCaption?: string | undefined
  readonly promptLabel?: string | undefined
  readonly promptBody?: string | undefined
  readonly primaryAction?: string | undefined
  readonly secondaryActions?: ReadonlyArray<string> | undefined
}

interface DashboardProjectItem {
  readonly id: string
  readonly name: string
  readonly group: "team" | "personal"
  readonly icon: IconName
  readonly running?: number | undefined
  readonly age: string
  readonly needsAttention?: boolean | undefined
}

const QUEUE_ITEMS: ReadonlyArray<DashboardQueueItem> = [
  {
    id: "reminder-tests",
    title: "Reminder tests",
    project: "Psionic",
    reason: "needs your ok",
    age: "3m",
    icon: "terminal",
    cardKind: "command",
    command: "pnpm --dir apps/web test --filter PricingRoutes",
    commandCaption: "Runs the pricing and credits verification suite, about 2 minutes.",
    primaryAction: "Approve",
    secondaryActions: ["Always allow", "Decline", "Reply"]
  },
  {
    id: "release-notes",
    title: "Release notes for v1.0",
    project: "OpenAgents",
    reason: "asked a question",
    age: "7m",
    icon: "file-text",
    cardKind: "question",
    promptLabel: "Release notes",
    promptBody: "Group the release notes by feature or by kind of fix?",
    primaryAction: "By feature",
    secondaryActions: ["By kind of fix", "One flat list", "Other…"]
  },
  {
    id: "hero-copy",
    title: "Pick the landing hero copy",
    project: "Marketing",
    reason: "decision",
    age: "12m",
    icon: "sparkles",
    cardKind: "decision",
    promptBody:
      "One opens with the workspace view. The other starts with open frontier intelligence.",
    primaryAction: "Open with workspace",
    secondaryActions: ["Start with thesis", "Reply"]
  },
  {
    id: "nightly-evals",
    title: "When should nightly evals run?",
    project: "Psionic",
    reason: "waiting on schedule",
    age: "18m",
    icon: "clock"
  },
  {
    id: "slack-proxy-pr",
    title: "Review the Slack proxy fix",
    project: "Pro",
    reason: "PR ready",
    age: "24m",
    icon: "git-pull-request",
    cardKind: "pr",
    command: "apps/web/src/server/slack/SlackCredentialProxy.ts  +48  -12",
    commandCaption: "All 14 policy and zero-secret proxy checks passed.",
    primaryAction: "Approve PR",
    secondaryActions: ["Request changes", "Reply"]
  },
  {
    id: "sandbox-snapshot-pr",
    title: "Review the sandbox snapshot view",
    project: "Infra",
    reason: "PR ready",
    age: "31m",
    icon: "git-pull-request"
  },
  {
    id: "standby-gpu-plan",
    title: "Lower idle GPU standby cap?",
    project: "Infra",
    reason: "cost suggestion",
    age: "48m",
    icon: "sliders"
  }
]

const PROJECTS: ReadonlyArray<DashboardProjectItem> = [
  { id: "core", name: "OpenAgents Core", group: "team", icon: "layers", running: 1, age: "2m" },
  { id: "slack", name: "Slack Agent", group: "team", icon: "message-square", age: "47m", needsAttention: true },
  { id: "psionic", name: "Psionic Qwen 4", group: "personal", icon: "zap", running: 1, age: "4m", needsAttention: true },
  { id: "desktop", name: "Desktop App", group: "personal", icon: "monitor", age: "18m", needsAttention: true },
  { id: "infra", name: "Infra", group: "personal", icon: "shield", age: "1h", needsAttention: true }
]

const ACTIVE_PROJECTS: ReadonlyArray<DashboardProjectItem> = [
  PROJECTS[0]!,
  PROJECTS[2]!,
  PROJECTS[1]!,
  PROJECTS[4]!
]

const NAV_ITEMS: ReadonlyArray<{
  readonly id: DashboardNavId
  readonly label: string
  readonly icon: IconName
}> = [
  { id: "home", label: "Home", icon: "home" },
  { id: "projects", label: "Projects", icon: "layers" },
  { id: "pulse", label: "Pulse", icon: "activity" },
  { id: "skills", label: "Skills", icon: "code" }
]

const DashboardModel = Schema.Struct({
  sidebarOpen: Schema.Boolean,
  activeNav: Schema.Literals(["home", "projects", "pulse", "skills"]),
  selectedItemId: Schema.String,
  resolved: Schema.Record(Schema.String, Schema.String),
  composerDraft: Schema.String,
  composerMode: Schema.Literals(["local", "cloud"]),
  lastPrompt: Schema.NullOr(Schema.String)
})

const DashboardMessage = UiSchema.TaggedEnum({
  ToggledSidebar: {},
  SelectedNav: { nav: Schema.Literals(["home", "projects", "pulse", "skills"]) },
  SelectedItem: { id: Schema.String },
  ResolvedItem: { id: Schema.String, outcome: Schema.String },
  ReopenedItem: { id: Schema.String },
  ChangedDraft: { value: Schema.String },
  SelectedMode: { mode: Schema.Literals(["local", "cloud"]) },
  SubmittedDraft: {}
})

const countWords = (n: number): string => {
  const words = ["Zero", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine"]
  return words[n] ?? String(n)
}

export const DashboardPage = Html.component({
  name: "DashboardPage",
  props: Schema.Struct({}),
  model: DashboardModel,
  message: DashboardMessage
}).make({
  init: () => ({
    sidebarOpen: true,
    activeNav: "home" as const,
    selectedItemId: "reminder-tests",
    resolved: {} as Record<string, string>,
    composerDraft: "",
    composerMode: "cloud" as const,
    lastPrompt: null
  }),
  update: {
    ToggledSidebar: ($) => $.evolve({ sidebarOpen: !$.model.sidebarOpen }),
    SelectedNav: ($, { nav }) => $.evolve({ activeNav: nav }),
    SelectedItem: ($, { id }) => $.evolve({ selectedItemId: id }),
    ResolvedItem: ($, { id, outcome }) =>
      $.evolve({
        resolved: { ...$.model.resolved, [id]: outcome }
      }),
    ReopenedItem: ($, { id }) => {
      const next = { ...$.model.resolved }
      delete next[id]
      return $.evolve({ resolved: next })
    },
    ChangedDraft: ($, { value }) => $.evolve({ composerDraft: value }),
    SelectedMode: ($, { mode }) => $.evolve({ composerMode: mode }),
    SubmittedDraft: ($) => {
      const trimmed = $.model.composerDraft.trim()
      if (trimmed.length === 0) return $.model
      return $.evolve({ composerDraft: "", lastPrompt: trimmed })
    }
  },
  view: (h, model) => {
    const remainingCount = QUEUE_ITEMS.filter((item) => model.resolved[item.id] === undefined).length
    const cardItems = QUEUE_ITEMS.filter((item) => item.cardKind !== undefined)
    const teamProjects = PROJECTS.filter((p) => p.group === "team")
    const personalProjects = PROJECTS.filter((p) => p.group === "personal")

    return h.div
      .class("oa-dash-shell")
      .attrs({
        "data-sidebar-open": model.sidebarOpen ? "true" : "false",
        "data-testid": "dashboard-page"
      })
      .children(
        model.sidebarOpen
          ? h.aside.class("oa-dash-sidebar").attrs({ "aria-label": "Workspace navigation" }).children(
              h.div.class("oa-dash-sidebar-top").children(
                h.a.class("oa-dash-brand").attrs({ href: "/", "data-testid": "dashboard-brand" }).children(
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
                    attrs: { "aria-label": "Toggle sidebar", "data-testid": "dashboard-sidebar-toggle" },
                    onClick: DashboardMessage.ToggledSidebar(),
                    children: Icon(h, { name: "panel-left", size: 16 })
                  }),
                  ButtonLink(h, {
                    href: "/chat",
                    variant: "ghost",
                    color: "secondary",
                    size: "xs",
                    className: "oa-dash-icon-btn",
                    attrs: { "aria-label": "Search chats" },
                    children: Icon(h, { name: "search", size: 16 })
                  })
                )
              ),

              h.div.class("oa-dash-agent-row").children(
                Button(h, {
                  variant: "outline",
                  color: "secondary",
                  size: "sm",
                  className: "oa-dash-agent-pill",
                  onClick: DashboardMessage.SelectedNav({ nav: "home" }),
                  children: [
                    RingGlyph(h, { state: "semantic", tone: "ok", size: 10 }),
                    h.span("OpenAgents")
                  ]
                }),
                ButtonLink(h, {
                  href: "/chat",
                  variant: "outline",
                  color: "secondary",
                  size: "sm",
                  className: "oa-dash-new-btn",
                  attrs: { "aria-label": "New chat" },
                  children: Icon(h, { name: "square-pen", size: 14 })
                })
              ),

              h.nav.class("oa-dash-nav").attrs({ "aria-label": "Primary" }).children(
                ...NAV_ITEMS.map((item) =>
                  Button(h, {
                    key: item.id,
                    variant: "ghost",
                    color: "secondary",
                    size: "sm",
                    className:
                      model.activeNav === item.id
                        ? "oa-dash-nav-item oa-dash-nav-item-active"
                        : "oa-dash-nav-item",
                    attrs: { "aria-current": model.activeNav === item.id ? "page" : undefined },
                    onClick: DashboardMessage.SelectedNav({ nav: item.id }),
                    children: [Icon(h, { name: item.icon, size: 16 }), h.span(item.label)]
                  })
                )
              ),

              h.div.class("oa-dash-scroll").children(
                h.section.class("oa-dash-section").children(
                  h.div.class("oa-dash-section-head").children(
                    h.span.class("oa-dash-section-title oa-dash-section-title-warn").children("Needs you"),
                    h.span.class("oa-dash-section-count").children(String(remainingCount))
                  ),
                  h.div.class("oa-dash-needs-list").children(
                    ...QUEUE_ITEMS.map((item) => {
                      const resolvedOutcome = model.resolved[item.id]
                      const selected = model.selectedItemId === item.id
                      return Button(h, {
                        key: item.id,
                        variant: "ghost",
                        color: "secondary",
                        size: "sm",
                        className: selected
                          ? "oa-dash-needs-item oa-dash-needs-item-active"
                          : "oa-dash-needs-item",
                        onClick: DashboardMessage.SelectedItem({ id: item.id }),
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

                h.section.class("oa-dash-section").children(
                  h.div.class("oa-dash-section-head").children(
                    h.span.class("oa-dash-section-title").children("Projects")
                  ),
                  h.span.class("oa-dash-group-label").children("Team"),
                  h.div.class("oa-dash-project-list").children(
                    ...teamProjects.map((project) =>
                      ButtonLink(h, {
                        href: "/chat",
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
                            : project.running
                              ? RingGlyph(h, { state: "working", size: 10 })
                              : null
                        ]
                      }).key(project.id)
                    )
                  ),
                  h.span.class("oa-dash-group-label").children("Personal"),
                  h.div.class("oa-dash-project-list").children(
                    ...personalProjects.map((project) =>
                      ButtonLink(h, {
                        href: "/chat",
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
                            : null
                        ]
                      }).key(project.id)
                    )
                  )
                )
              ),

              h.div.class("oa-dash-sidebar-footer").children(
                ButtonLink(h, {
                  href: "/chat",
                  variant: "ghost",
                  color: "secondary",
                  size: "xs",
                  className: "oa-dash-footer-link",
                  children: [Icon(h, { name: "settings", size: 14 }), h.span("Settings")]
                }),
                h.div.class("oa-dash-footer-icons").children(
                  Icon(h, { name: "monitor", size: 14 }),
                  Icon(h, { name: "terminal", size: 14 })
                )
              )
            )
          : null,

        h.main.class("oa-dash-main").children(
          !model.sidebarOpen
            ? h.div.class("oa-dash-collapsed-trigger").children(
                Button(h, {
                  variant: "ghost",
                  color: "secondary",
                  size: "xs",
                  className: "oa-dash-icon-btn",
                  attrs: { "aria-label": "Show sidebar", "data-testid": "dashboard-sidebar-toggle" },
                  onClick: DashboardMessage.ToggledSidebar(),
                  children: Icon(h, { name: "panel-left", size: 16 })
                })
              )
            : null,

          h.div.class("oa-dash-canvas").children(
            h.section.class("oa-dash-briefing").attrs({ "aria-label": "Briefing" }).children(
              h.header.class("oa-dash-greeting").children(
                h.h1.class("oa-dash-greeting-title").children(
                  h.span.class("oa-dash-greeting-lead").children("Good afternoon,"),
                  h.span.class("oa-dash-greeting-name").children("Chris")
                ),
                h.p.class("oa-dash-greeting-sub").children(
                  h.span("Checked across your projects, PRs, and machines."),
                  h.span(
                    remainingCount === 0
                      ? "All caught up for now."
                      : `${countWords(remainingCount)} ${remainingCount === 1 ? "thing is" : "things are"} ready for you.`
                  )
                )
              ),

              h.div.class("oa-dash-summary-list").children(
                ...QUEUE_ITEMS.map((item) => {
                  const resolved = model.resolved[item.id] !== undefined
                  const active = model.selectedItemId === item.id
                  return Button(h, {
                    key: item.id,
                    variant: "ghost",
                    color: "secondary",
                    size: "sm",
                    className: active
                      ? "oa-dash-summary-row oa-dash-summary-row-active"
                      : resolved
                        ? "oa-dash-summary-row oa-dash-summary-row-done"
                        : "oa-dash-summary-row",
                    onClick: DashboardMessage.SelectedItem({ id: item.id }),
                    children: [
                      h.span.class("oa-dash-summary-icon").children(
                        Icon(h, { name: resolved ? "check-circle" : item.icon, size: 16 })
                      ),
                      h.span.class("oa-dash-summary-title").children(item.title)
                    ]
                  })
                })
              ),

              h.div.class("oa-dash-active-projects").children(
                h.div.class("oa-dash-active-head").children(
                  h.span.class("oa-dash-active-heading").children("Active projects"),
                  h.a.class("oa-dash-active-all").attrs({ href: "/chat" }).children("All projects")
                ),
                h.div.class("oa-dash-active-list").children(
                  ...ACTIVE_PROJECTS.map((project) =>
                    h.a.key(project.id).class("oa-dash-active-row").attrs({ href: "/chat" }).children(
                      h.span.class("oa-dash-active-left").children(
                        Icon(h, { name: project.icon, size: 16 }),
                        h.span.class("oa-dash-active-name").children(project.name)
                      ),
                      h.span.class("oa-dash-active-right").children(
                        project.running !== undefined
                          ? h.span.class("oa-dash-active-running").children(`${project.running} running`)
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
              ...cardItems.map((item) => {
                const resolvedOutcome = model.resolved[item.id]
                const selected = model.selectedItemId === item.id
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
                          onClick: DashboardMessage.ResolvedItem({ id: item.id, outcome: "Muted" }),
                          children: Icon(h, { name: "bell-off", size: 14 })
                        }),
                        Button(h, {
                          variant: "ghost",
                          color: "secondary",
                          size: "xs",
                          className: "oa-dash-card-mini-btn",
                          attrs: { "aria-label": `Complete ${item.title}` },
                          onClick:
                            resolvedOutcome !== undefined
                              ? DashboardMessage.ReopenedItem({ id: item.id })
                              : DashboardMessage.ResolvedItem({ id: item.id, outcome: "Done" }),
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
                              h.span(item.cardKind === "pr" ? "Diff summary" : "Run command")
                            ),
                            h.div.class("oa-dash-card-code").children(
                              h.code(item.command ?? "")
                            ),
                            item.commandCaption !== undefined
                              ? h.p.class("oa-dash-card-caption").children(item.commandCaption)
                              : null
                          )
                        : item.cardKind === "question"
                          ? h.div.class("oa-dash-card-box").children(
                              item.promptLabel !== undefined
                                ? h.span.class("oa-dash-card-box-sublabel").children(item.promptLabel)
                                : null,
                              h.p.class("oa-dash-card-question").children(item.promptBody ?? "")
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
                              onClick: DashboardMessage.ReopenedItem({ id: item.id }),
                              children: "Undo"
                            })
                          )
                        : h.div.class("oa-dash-card-actions").children(
                            item.primaryAction !== undefined
                              ? Button(h, {
                                  variant: "solid",
                                  color: "primary",
                                  size: "xs",
                                  className: "oa-dash-btn-primary",
                                  attrs: { "data-testid": `dashboard-primary-${item.id}` },
                                  onClick: DashboardMessage.ResolvedItem({
                                    id: item.id,
                                    outcome: item.primaryAction
                                  }),
                                  children: item.primaryAction
                                })
                              : null,
                            ...(item.secondaryActions ?? []).map((label) =>
                              Button(h, {
                                key: label,
                                variant: "outline",
                                color: "secondary",
                                size: "xs",
                                className: "oa-dash-btn-secondary",
                                onClick: DashboardMessage.ResolvedItem({
                                  id: item.id,
                                  outcome: label
                                }),
                                children:
                                  label === "Reply"
                                    ? [Icon(h, { name: "corner-down-left", size: 14 }), h.span(label)]
                                    : label
                              })
                            ),
                            ButtonLink(h, {
                              href: "/chat",
                              variant: "outline",
                              color: "secondary",
                              size: "xs",
                              className: "oa-dash-btn-secondary",
                              children: "Open chat"
                            })
                          )
                    )
                  )
              })
            )
          ),

          h.div.class("oa-dash-composer-dock").children(
            model.lastPrompt !== null
              ? h.div.class("oa-dash-composer-toast").children(
                  RingGlyph(h, { state: "working", size: 10 }),
                  h.span(`Started thread: ${model.lastPrompt}`),
                  h.a.class("oa-dash-toast-link").attrs({ href: "/chat" }).children("Open")
                )
              : null,
            h.div.class("oa-dash-composer").attrs({ "data-testid": "dashboard-composer" }).children(
              Input(h, {
                value: model.composerDraft,
                placeholder: "Ask OpenAgents anything…",
                variant: "soft",
                size: "md",
                className: "oa-dash-composer-input",
                ariaLabel: "Ask OpenAgents anything",
                testId: "dashboard-composer-input",
                onInput: (value) => DashboardMessage.ChangedDraft({ value }),
                onKeyDown: (evt) =>
                  evt.key === "Enter" && !evt.composing
                    ? DashboardMessage.SubmittedDraft()
                    : undefined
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
                  h.div.class("oa-dash-mode-switch").children(
                    Button(h, {
                      variant: "ghost",
                      color: "secondary",
                      size: "xs",
                      className:
                        model.composerMode === "local"
                          ? "oa-dash-mode-btn oa-dash-mode-btn-active"
                          : "oa-dash-mode-btn",
                      onClick: DashboardMessage.SelectedMode({ mode: "local" }),
                      children: "Local"
                    }),
                    Button(h, {
                      variant: "ghost",
                      color: "secondary",
                      size: "xs",
                      className:
                        model.composerMode === "cloud"
                          ? "oa-dash-mode-btn oa-dash-mode-btn-active"
                          : "oa-dash-mode-btn",
                      onClick: DashboardMessage.SelectedMode({ mode: "cloud" }),
                      children: "Cloud"
                    })
                  ),
                  Button(h, {
                    variant: "solid",
                    color: "primary",
                    size: "xs",
                    className: "oa-dash-send-btn",
                    disabled: model.composerDraft.trim().length === 0,
                    attrs: { "aria-label": "Send prompt", "data-testid": "dashboard-composer-send" },
                    onClick: DashboardMessage.SubmittedDraft(),
                    children: Icon(h, { name: "arrow-up", size: 14 })
                  })
                )
              )
            )
          )
        )
      )
  }
})
