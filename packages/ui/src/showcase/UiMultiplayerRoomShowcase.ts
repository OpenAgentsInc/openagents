/**
 * Firm reason: 4 (TypeScript @effect/ui showcase component in packages/ui)
 *
 * Localhost-only interactive static mockup of the OpenAgents Multiplayer
 * Project Room & Team Hub vision — built exclusively with @openagentsinc/ui
 * primitives, obsidian CIE LCH surface tokens (#020203 sidebar, #0a0a0c canvas
 * & right sidebar, #151518 composer), and Linear-density hairlines.
 */
import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Schema } from "effect"
import { Avatar } from "../Avatar.ts"
import { Badge } from "../Badge.ts"
import { Button } from "../Button.ts"
import { Icon } from "../Icon.ts"
import { Input } from "../Input.ts"
import {
  SidebarAccountMenu,
  SidebarGroup,
  SidebarIconButton,
  SidebarPrimaryAction
} from "../Sidebar.ts"
import { ThemeProvider } from "../Theme.ts"
import type { UiThemeMode } from "../types.ts"
import { SidebarShell, SidebarTeamContextHeader } from "../workbench/SidebarViews.ts"

export const UiMultiplayerRoomShowcaseProps = Schema.Struct({
  theme: Schema.optional(Schema.Literals(["dark", "light", "system"]))
})
export type UiMultiplayerRoomShowcaseProps = typeof UiMultiplayerRoomShowcaseProps.Type

const UiMultiplayerRoomModel = Schema.Struct({
  viewMode: Schema.Literals(["room", "team-hub"]),
  rightOpen: Schema.Boolean,
  rightExpanded: Schema.Boolean,
  rightTab: Schema.Literals(["threads", "context"]),
  selectedThreadId: Schema.String,
  threadSearch: Schema.String,
  activeCollapsed: Schema.Boolean,
  artifactsCollapsed: Schema.Boolean,
  resolvedExpanded: Schema.Boolean,
  grapheneCollapsed: Schema.Boolean,
  openAgentsCollapsed: Schema.Boolean,
  teamHubFilter: Schema.Literals(["all", "yours", "pinned"]),
  reviewingArtifactId: Schema.NullOr(Schema.String),
  draftText: Schema.String
})

const UiMultiplayerRoomMsg = UiSchema.TaggedEnum({
  SelectedViewMode: { mode: Schema.Literals(["room", "team-hub"]) },
  ToggledRightOpen: {},
  ToggledRightExpanded: {},
  SelectedRightTab: { tab: Schema.Literals(["threads", "context"]) },
  SelectedThread: { id: Schema.String },
  UpdatedThreadSearch: { value: Schema.String },
  ToggledActiveGroup: {},
  ToggledArtifactsGroup: {},
  ToggledResolvedGroup: {},
  ToggledGrapheneGroup: {},
  ToggledOpenAgentsGroup: {},
  SelectedTeamHubFilter: { filter: Schema.Literals(["all", "yours", "pinned"]) },
  OpenedArtifactReview: { id: Schema.String },
  ClosedArtifactReview: {},
  UpdatedDraft: { value: Schema.String }
})

interface MockThread {
  readonly id: string
  readonly title: string
  readonly owner: string
  readonly summary: string
  readonly statusLabel: string
  readonly statusTone: "review" | "working" | "ready"
  readonly resolved?: boolean | undefined
}

const MOCK_THREADS: ReadonlyArray<MockThread> = [
  {
    id: "thr-world-arch",
    title: "World Architecture & Gamebuilder",
    owner: "Kiki",
    summary: "Confirm seeded terrain vs. voxel dig-anywhere fork",
    statusLabel: "Needs review",
    statusTone: "review"
  },
  {
    id: "thr-digger-glb",
    title: "Digger GLB & Mars Solar Farm",
    owner: "Marcus",
    summary: "Rigging excavation tracks and starter world clone",
    statusLabel: "Working · 4/6",
    statusTone: "working"
  },
  {
    id: "thr-parent-approval",
    title: "Parent Approval & Streamer Safe Mode",
    owner: "Christopher",
    summary: "1-tap parent unlock via live SSE + copyright-safe audio",
    statusLabel: "Ready",
    statusTone: "ready"
  },
  {
    id: "thr-coax-runtime",
    title: "Core Coax WebGPU Runtime",
    owner: "Christopher",
    summary: "Pinned deterministic tick loop at 60Hz",
    statusLabel: "Resolved",
    statusTone: "ready",
    resolved: true
  },
  {
    id: "thr-audio-pipeline",
    title: "Synthesized Audio Pipeline",
    owner: "Kiki",
    summary: "Zero-copyright procedural synth bed merged",
    statusLabel: "Resolved",
    statusTone: "ready",
    resolved: true
  }
]

const MOCK_ARTIFACTS = [
  {
    id: "art-world-spec",
    title: "World Arch Spec",
    kind: "Design",
    subtitle: "from World Architecture thread",
    countLabel: null
  },
  {
    id: "art-digger-glb",
    title: "Digger GLB",
    kind: "3D Scene",
    subtitle: "from Digger GLB thread",
    countLabel: "3"
  }
] as const

const MOCK_TEAM_HUB_CARDS = [
  {
    id: "hub-splicebots",
    title: "SPLICEBOTS",
    kind: "Project",
    meta: "Active · 3 threads · Christopher, Kiki, Marcus",
    pinned: true,
    yours: true,
    accent: "bg-white/[0.06]"
  },
  {
    id: "hub-studio",
    title: "Studio Business",
    kind: "Project",
    meta: "Updated 2h ago · Christopher",
    pinned: true,
    yours: true,
    accent: "bg-white/[0.04]"
  },
  {
    id: "hub-world-spec",
    title: "Splicebots World Architecture",
    kind: "Design Spec",
    meta: "14m ago · Kiki",
    pinned: false,
    yours: false,
    accent: "bg-white/[0.05]"
  },
  {
    id: "hub-digger",
    title: "Mars Solar Farm Digger",
    kind: "3D Artifact",
    meta: "38m ago · Marcus",
    pinned: false,
    yours: false,
    accent: "bg-white/[0.035]"
  }
] as const

const renderMentions = <Msg>(h: Html.H<Msg>, text: string) => {
  const parts = text.split(/(@[A-Za-z0-9_-]+)/g)
  return parts.map((part) =>
    part.startsWith("@")
      ? h.span.class("font-medium text-primary underline decoration-white/25 underline-offset-2").children(part)
      : part
  )
}

export const UiMultiplayerRoomShowcase = Html.component({
  name: "UiMultiplayerRoomShowcase",
  props: UiMultiplayerRoomShowcaseProps,
  model: UiMultiplayerRoomModel,
  message: UiMultiplayerRoomMsg,
  restore: false
}).make({
  init: () => ({
    viewMode: "room" as const,
    rightOpen: true,
    rightExpanded: false,
    rightTab: "threads" as const,
    selectedThreadId: "thr-world-arch",
    threadSearch: "",
    activeCollapsed: false,
    artifactsCollapsed: false,
    resolvedExpanded: false,
    grapheneCollapsed: false,
    openAgentsCollapsed: true,
    teamHubFilter: "all" as const,
    reviewingArtifactId: null,
    draftText: ""
  }),
  update: {
    SelectedViewMode: ($, { mode }) => $.evolve({ viewMode: mode }),
    ToggledRightOpen: ($) => $.evolve({ rightOpen: !$.model.rightOpen, rightExpanded: false }),
    ToggledRightExpanded: ($) => $.evolve({ rightExpanded: !$.model.rightExpanded }),
    SelectedRightTab: ($, { tab }) => $.evolve({ rightTab: tab }),
    SelectedThread: ($, { id }) => $.evolve({ selectedThreadId: id, rightOpen: true, rightTab: "threads" }),
    UpdatedThreadSearch: ($, { value }) => $.evolve({ threadSearch: value }),
    ToggledActiveGroup: ($) => $.evolve({ activeCollapsed: !$.model.activeCollapsed }),
    ToggledArtifactsGroup: ($) => $.evolve({ artifactsCollapsed: !$.model.artifactsCollapsed }),
    ToggledResolvedGroup: ($) => $.evolve({ resolvedExpanded: !$.model.resolvedExpanded }),
    ToggledGrapheneGroup: ($) => $.evolve({ grapheneCollapsed: !$.model.grapheneCollapsed }),
    ToggledOpenAgentsGroup: ($) => $.evolve({ openAgentsCollapsed: !$.model.openAgentsCollapsed }),
    SelectedTeamHubFilter: ($, { filter }) => $.evolve({ teamHubFilter: filter }),
    OpenedArtifactReview: ($, { id }) => $.evolve({ reviewingArtifactId: id }),
    ClosedArtifactReview: ($) => $.evolve({ reviewingArtifactId: null }),
    UpdatedDraft: ($, { value }) => $.evolve({ draftText: value })
  },
  view: (h, model) => {
    const theme: UiThemeMode = h.props.theme ?? "dark"
    const needle = model.threadSearch.trim().toLowerCase()
    const activeThreads = MOCK_THREADS.filter(
      (t) =>
        !t.resolved &&
        (needle.length === 0 ||
          t.title.toLowerCase().includes(needle) ||
          t.owner.toLowerCase().includes(needle) ||
          t.summary.toLowerCase().includes(needle))
    )
    const resolvedThreads = MOCK_THREADS.filter((t) => t.resolved === true)
    const filteredHubCards = MOCK_TEAM_HUB_CARDS.filter((c) =>
      model.teamHubFilter === "pinned"
        ? c.pinned
        : model.teamHubFilter === "yours"
          ? c.yours
          : true
    )

    return ThemeProvider(h, {
      theme,
      className: "fixed inset-0 flex h-dvh w-full flex-col overflow-hidden overscroll-none"
    }).children(
      h.div
        .attrs({
          "data-slot": "workspace-shell",
          "data-sidebar-open": "true",
          "data-testid": "multiplayer-room-mockup"
        })
        .children(
          // ---- Left Sidebar (obsidian #020203, Linear density + collapsible team tree) ----
          SidebarShell(h, {
            ariaLabel: "Workspace navigation",
            testId: "mockup-sidebar",
            header: [
              SidebarTeamContextHeader(h, {
                mode: "title",
                titleText: "OpenAgents",
                titleHref: "/",
                trailingActions: [
                  SidebarIconButton(h, {
                    icon: "search",
                    label: "Search",
                    title: "Search (⌘K)",
                    onClick: UiMultiplayerRoomMsg.SelectedRightTab({ tab: "threads" })
                  })
                ]
              }),
              h.ul.attrs({ "data-slot": "sidebar-menu", "data-density": "primary" }).children(
                SidebarPrimaryAction(h, {
                  icon: "square-pen",
                  label: "New Session",
                  shortcut: "⌃N",
                  onClick: UiMultiplayerRoomMsg.SelectedViewMode({ mode: "room" })
                }),
                SidebarPrimaryAction(h, {
                  icon: "lock",
                  label: "Private",
                  trailing: h.span.class("oa-text-12 text-tertiary").children("Only you"),
                  onClick: UiMultiplayerRoomMsg.SelectedViewMode({ mode: "room" })
                })
              )
            ],
            content: [
              SidebarGroup(h, {
                key: "mockup-team-graphene",
                label: "Graphene Grotto",
                count: 2,
                collapsed: model.grapheneCollapsed,
                onToggle: UiMultiplayerRoomMsg.ToggledGrapheneGroup(),
                children: [
                  SidebarPrimaryAction(h, {
                    icon: "layers",
                    label: "Team Hub",
                    active: model.viewMode === "team-hub",
                    testId: "mockup-nav-team-hub",
                    onClick: UiMultiplayerRoomMsg.SelectedViewMode({ mode: "team-hub" })
                  }),
                  SidebarPrimaryAction(h, {
                    icon: "folder",
                    label: "SPLICEBOTS",
                    subtitle: "openagents · 3 active",
                    active: model.viewMode === "room",
                    testId: "mockup-nav-splicebots",
                    onClick: UiMultiplayerRoomMsg.SelectedViewMode({ mode: "room" })
                  }),
                  SidebarPrimaryAction(h, {
                    icon: "folder",
                    label: "Studio Business",
                    onClick: UiMultiplayerRoomMsg.SelectedViewMode({ mode: "team-hub" })
                  })
                ]
              }),
              SidebarGroup(h, {
                key: "mockup-team-openagents",
                label: "OpenAgents",
                count: 3,
                collapsed: model.openAgentsCollapsed,
                onToggle: UiMultiplayerRoomMsg.ToggledOpenAgentsGroup(),
                children: [
                  SidebarPrimaryAction(h, {
                    icon: "folder",
                    label: "Core Product",
                    subtitle: "openagents",
                    onClick: UiMultiplayerRoomMsg.SelectedViewMode({ mode: "room" })
                  }),
                  SidebarPrimaryAction(h, {
                    icon: "folder",
                    label: "Psionic",
                    subtitle: "openagents",
                    onClick: UiMultiplayerRoomMsg.SelectedViewMode({ mode: "room" })
                  })
                ]
              })
            ],
            footer: [
              SidebarAccountMenu(h, {
                key: "mockup-account-menu",
                props: {
                  userLabel: "Christopher David",
                  userEmail: "chris@openagents.com",
                  initials: "CD",
                  theme: theme === "light" ? "light" : "dark",
                  creditsBadge: "$498.04",
                  appVersion: "v1.0.0-rc11 · dev mockup",
                  showTeams: true,
                  envCount: 2
                }
              })
            ]
          }),

          // ---- Main Workspace Frame (#0a0a0c) ----
          h.div.attrs({ "data-slot": "workspace-frame" }).children(
            // 40px Linear-aligned Top Header
            h.header.attrs({ "data-slot": "workspace-header" }).children(
              h.div.class("flex min-w-0 flex-1 items-center gap-1.5").children(
                Button(h, {
                  color: "secondary",
                  variant: "ghost",
                  size: "xs",
                  className: "oa-text-13 !px-1.5 font-medium text-secondary hover:text-primary",
                  onClick: UiMultiplayerRoomMsg.SelectedViewMode({ mode: "team-hub" }),
                  children: [
                    h.span("Graphene Grotto"),
                    Icon(h, { name: "chevron-down", size: 12, className: "text-tertiary" })
                  ]
                }),
                model.viewMode === "room"
                  ? Icon(h, {
                      name: "chevron-right",
                      size: 12,
                      className: "shrink-0 text-tertiary/70"
                    })
                  : null,
                model.viewMode === "room"
                  ? h.h1.class("oa-text-13 truncate font-medium text-primary").children("SPLICEBOTS")
                  : null,
                Badge(h, {
                  color: "secondary",
                  variant: "outline",
                  size: "sm",
                  pill: true,
                  className: "ml-1.5 opacity-70",
                  children: "Mockup"
                })
              ),
              h.div.class("flex shrink-0 items-center gap-2").children(
                // Stacked live presence avatars
                h.div
                  .attrs({ "aria-label": "5 teammates in room", "data-testid": "mockup-presence-stack" })
                  .class("hidden sm:flex items-center -space-x-1.5 pr-1")
                  .children(
                    h.span
                      .class("relative inline-flex rounded-full bg-surface-elevated border border-default ring-2 ring-[var(--oa-frame-bg)]")
                      .children(Avatar(h, { name: "Christopher David", size: 22 })),
                    h.span
                      .class("relative inline-flex rounded-full bg-surface-elevated border border-default ring-2 ring-[var(--oa-frame-bg)]")
                      .children(Avatar(h, { name: "Kiki Lin", size: 22 })),
                    h.span
                      .class("relative inline-flex rounded-full bg-surface-elevated border border-default ring-2 ring-[var(--oa-frame-bg)]")
                      .children(Avatar(h, { name: "Marcus Kell", size: 22 })),
                    h.span
                      .class(
                        "relative inline-flex h-[24px] w-[24px] items-center justify-center rounded-full bg-surface-elevated border border-default text-[10px] font-medium text-secondary ring-2 ring-[var(--oa-frame-bg)]"
                      )
                      .children("+2")
                  ),
                model.viewMode === "room"
                  ? Button(h, {
                      color: "secondary",
                      variant: model.rightOpen ? "soft" : "ghost",
                      size: "xs",
                      uniform: true,
                      attrs: {
                        "aria-label": model.rightOpen ? "Hide right sidebar" : "Show right sidebar",
                        title: model.rightOpen ? "Hide right sidebar" : "Show right sidebar",
                        "data-testid": "mockup-toggle-right-btn"
                      },
                      onClick: UiMultiplayerRoomMsg.ToggledRightOpen(),
                      children: Icon(h, { name: "panel-right", size: 14 })
                    })
                  : Button(h, {
                      color: "primary",
                      variant: "solid",
                      size: "xs",
                      onClick: UiMultiplayerRoomMsg.SelectedViewMode({ mode: "room" }),
                      children: [Icon(h, { name: "plus", size: 13 }), h.span("New Project")]
                    })
              )
            ),

            // ---- Body: Either Multiplayer Project Room OR Team Hub ----
            model.viewMode === "team-hub"
              ? h.main.class("flex flex-1 flex-col min-h-0 overflow-y-auto px-6 py-8").children(
                  h.div.class("mx-auto flex w-full max-w-4xl flex-1 flex-col gap-6").children(
                    h.div.class("flex flex-wrap items-center justify-between gap-3").children(
                      h.div.class("flex flex-col gap-1").children(
                        h.h2.class("text-xl font-medium tracking-tight text-primary").children("Graphene Grotto"),
                        h.p.class("oa-text-13 text-tertiary").children("Shared projects, live orchestrator rooms, and team artifacts")
                      ),
                      h.div.class("flex items-center gap-1").children(
                        ...(["all", "yours", "pinned"] as const).map((tab) =>
                          Button(h, {
                            key: `hub-filter-${tab}`,
                            color: "secondary",
                            variant: model.teamHubFilter === tab ? "soft" : "ghost",
                            size: "xs",
                            onClick: UiMultiplayerRoomMsg.SelectedTeamHubFilter({ filter: tab }),
                            children: tab === "all" ? "All" : tab === "yours" ? "Yours" : "Pinned"
                          })
                        )
                      )
                    ),
                    h.div.class("grid grid-cols-1 gap-3 sm:grid-cols-2").children(
                      ...filteredHubCards.map((card) =>
                        h.div
                          .key(card.id)
                          .class(
                            "group flex flex-col overflow-hidden rounded-xl border border-subtle bg-surface-elevated/60 hover:border-default transition-colors"
                          )
                          .children(
                            h.div
                              .class(`h-28 w-full border-b border-subtle p-4 flex flex-col justify-between ${card.accent}`)
                              .children(
                                h.div.class("flex items-center justify-between").children(
                                  Badge(h, {
                                    color: "secondary",
                                    variant: "outline",
                                    size: "sm",
                                    children: card.kind
                                  }),
                                  Button(h, {
                                    color: "secondary",
                                    variant: "ghost",
                                    size: "2xs",
                                    onClick: UiMultiplayerRoomMsg.SelectedViewMode({ mode: "room" }),
                                    children: "Open"
                                  })
                                ),
                                h.div.class("flex items-end gap-1.5 opacity-60").children(
                                  h.span.class("h-6 w-8 rounded bg-white/15"),
                                  h.span.class("h-10 w-8 rounded bg-white/20"),
                                  h.span.class("h-14 w-8 rounded bg-white/30"),
                                  h.span.class("h-8 w-8 rounded bg-white/15")
                                )
                              ),
                            h.div.class("flex flex-col gap-0.5 px-3.5 py-3").children(
                              h.div.class("oa-text-13 font-medium text-primary").children(card.title),
                              h.div.class("oa-text-12 text-tertiary").children(card.meta)
                            )
                          )
                      )
                    ),
                    // Bottom team-scoped composer
                    h.div.class("mt-auto pt-4").children(
                      h.div
                        .class(
                          "mx-auto flex w-full max-w-2xl flex-col gap-2 rounded-2xl border border-subtle bg-[var(--oa-composer-glass-surface,#151518)] p-3"
                        )
                        .children(
                          h.div.class("oa-text-13 px-1 text-tertiary").children("Start a new project in Graphene Grotto…"),
                          h.div.class("flex items-center justify-between pt-2").children(
                            Badge(h, {
                              color: "secondary",
                              variant: "soft",
                              size: "sm",
                              children: "Graphene Grotto"
                            }),
                            h.div.class("flex items-center gap-2").children(
                              h.span.class("oa-text-12 text-tertiary").children("Gemini 4 Neon"),
                              Button(h, {
                                color: "primary",
                                variant: "solid",
                                size: "xs",
                                uniform: true,
                                pill: true,
                                onClick: UiMultiplayerRoomMsg.SelectedViewMode({ mode: "room" }),
                                children: Icon(h, { name: "arrow-up", size: 13 })
                              })
                            )
                          )
                        )
                    )
                  )
                )
              : h.div.class("flex flex-1 min-w-0 min-h-0 overflow-hidden").children(
                  // ---- Center Multiplayer Coordinator Feed ----
                  !model.rightExpanded
                    ? h.main.class("flex flex-1 flex-col min-w-0 min-h-0 overflow-hidden").children(
                        h.div.class("min-h-0 flex-1 overflow-y-auto px-5 py-6 sm:px-8").children(
                          h.div.class("mx-auto flex w-full max-w-3xl flex-col gap-5").children(
                            // Message 1: Christopher David
                            h.div.class("flex items-start gap-3").children(
                              Avatar(h, { name: "Christopher David", size: 28 }),
                              h.div.class("min-w-0 flex-1 flex flex-col gap-1").children(
                                h.div.class("flex items-center gap-2").children(
                                  h.span.class("oa-text-13 font-medium text-primary").children("Christopher David"),
                                  h.span.class("oa-text-12 text-tertiary").children("9:02 AM")
                                ),
                                h.p.class("oa-text-13 leading-relaxed text-secondary").children(
                                  ...renderMentions(
                                    h,
                                    "@OpenAgents kicking off SPLICEBOTS v1 milestone. Goal is playable Mars Solar Farm starter world + GLB Digger + Parent Approval SSE unlock. Split this into parallel threads and assign owners."
                                  )
                                )
                              )
                            ),

                            // Message 2: OpenAgents Orchestrator
                            h.div.class("flex items-start gap-3").children(
                              h.span
                                .class(
                                  "inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-subtle bg-surface-elevated text-primary"
                                )
                                .children(Icon(h, { name: "sparkles", size: 13 })),
                              h.div.class("min-w-0 flex-1 flex flex-col gap-1.5").children(
                                h.div.class("flex items-center gap-2").children(
                                  h.span.class("oa-text-13 font-medium text-primary").children("OpenAgents"),
                                  Badge(h, {
                                    color: "secondary",
                                    variant: "outline",
                                    size: "sm",
                                    children: "Orchestrator"
                                  }),
                                  h.span.class("oa-text-12 text-tertiary").children("9:03 AM")
                                ),
                                h.p.class("oa-text-13 leading-relaxed text-secondary").children(
                                  ...renderMentions(
                                    h,
                                    "On it. Split into 3 parallel threads: World Architecture (@Kiki), Digger GLB & Mars Solar Farm (@Marcus), and Parent Approval SSE (@Christopher). Each has an active sandbox agent—I'll post here when a decision or review is needed."
                                  )
                                )
                              )
                            ),

                            // Message 3: OpenAgents Orchestrator with Inline Artifact Review Card
                            h.div.class("flex items-start gap-3").children(
                              h.span
                                .class(
                                  "inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-subtle bg-surface-elevated text-primary"
                                )
                                .children(Icon(h, { name: "sparkles", size: 13 })),
                              h.div.class("min-w-0 flex-1 flex flex-col gap-2.5").children(
                                h.div.class("flex items-center gap-2").children(
                                  h.span.class("oa-text-13 font-medium text-primary").children("OpenAgents"),
                                  Badge(h, {
                                    color: "secondary",
                                    variant: "outline",
                                    size: "sm",
                                    children: "Orchestrator"
                                  }),
                                  h.span.class("oa-text-12 text-tertiary").children("10:41 AM")
                                ),
                                h.p.class("oa-text-13 leading-relaxed text-secondary").children(
                                  ...renderMentions(
                                    h,
                                    "@Kiki the World Architecture spec is ready for review. One key fork from the agent: seeded terrain/biomes + placed structures, or full voxel dig-anywhere?"
                                  )
                                ),
                                // Inline Artifact Review Card
                                h.div
                                  .attrs({ "data-testid": "mockup-inline-artifact-card" })
                                  .class(
                                    "flex items-center justify-between gap-3 rounded-xl border border-subtle bg-surface-elevated/80 p-2.5 max-w-md"
                                  )
                                  .children(
                                    h.div.class("flex min-w-0 items-center gap-3").children(
                                      h.div
                                        .class(
                                          "flex h-11 w-16 shrink-0 flex-col justify-center gap-1 rounded-lg border border-subtle bg-surface p-2"
                                        )
                                        .children(
                                          h.span.class("h-1.5 w-8 rounded-full bg-white/60"),
                                          h.span.class("h-1.5 w-11 rounded-full bg-white/20"),
                                          h.span.class("h-1.5 w-6 rounded-full bg-white/30")
                                        ),
                                      h.div.class("min-w-0 flex flex-col gap-0.5").children(
                                        h.span.class("oa-text-13 truncate font-medium text-primary").children("Splicebots World Architecture"),
                                        h.span.class("oa-text-12 truncate text-tertiary").children("Design Spec · from World Architecture thread")
                                      )
                                    ),
                                    Button(h, {
                                      color: "primary",
                                      variant: "solid",
                                      size: "xs",
                                      attrs: { "data-testid": "mockup-artifact-review-btn" },
                                      onClick:
                                        model.reviewingArtifactId === "art-world-spec"
                                          ? UiMultiplayerRoomMsg.ClosedArtifactReview()
                                          : UiMultiplayerRoomMsg.OpenedArtifactReview({ id: "art-world-spec" }),
                                      children: model.reviewingArtifactId === "art-world-spec" ? "Close" : "Review"
                                    })
                                  ),
                                model.reviewingArtifactId === "art-world-spec"
                                  ? h.div
                                      .class(
                                        "rounded-xl border border-subtle bg-surface-elevated/50 px-3.5 py-2.5 oa-text-12 text-secondary max-w-md flex flex-col gap-1"
                                      )
                                      .children(
                                        h.div.class("font-medium text-primary").children("Recommendation: Hybrid (Seeded terrain + targeted excavation)"),
                                        h.div("Keeps 60Hz deterministic chunk sync fast on WebGPU while preserving Digger resource node excavation.")
                                      )
                                  : null
                              )
                            ),

                            // Message 4: Kiki
                            h.div.class("flex items-start gap-3").children(
                              Avatar(h, { name: "Kiki Lin", size: 28 }),
                              h.div.class("min-w-0 flex-1 flex flex-col gap-1").children(
                                h.div.class("flex items-center gap-2").children(
                                  h.span.class("oa-text-13 font-medium text-primary").children("Kiki Lin"),
                                  h.span.class("oa-text-12 text-tertiary").children("10:48 AM")
                                ),
                                h.p.class("oa-text-13 leading-relaxed text-secondary").children(
                                  ...renderMentions(
                                    h,
                                    "Go with Hybrid—seeded terrain + placed structures, with Digger excavation on resource nodes. @Marcus does that match the GLB Digger rig?"
                                  )
                                )
                              )
                            ),

                            // Message 5: Marcus
                            h.div.class("flex items-start gap-3").children(
                              Avatar(h, { name: "Marcus Kell", size: 28 }),
                              h.div.class("min-w-0 flex-1 flex flex-col gap-1").children(
                                h.div.class("flex items-center gap-2").children(
                                  h.span.class("oa-text-13 font-medium text-primary").children("Marcus Kell"),
                                  h.span.class("oa-text-12 text-tertiary").children("10:52 AM")
                                ),
                                h.p.class("oa-text-13 leading-relaxed text-secondary").children(
                                  ...renderMentions(
                                    h,
                                    "Yes. @OpenAgents push Kiki's Hybrid terrain decision to the Digger GLB thread and update the Mars Solar Farm starter seed."
                                  )
                                )
                              )
                            ),

                            // Message 6: OpenAgents Orchestrator with Inline Live Thread Status Pills
                            h.div.class("flex items-start gap-3").children(
                              h.span
                                .class(
                                  "inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-subtle bg-surface-elevated text-primary"
                                )
                                .children(Icon(h, { name: "sparkles", size: 13 })),
                              h.div.class("min-w-0 flex-1 flex flex-col gap-2").children(
                                h.div.class("flex items-center gap-2").children(
                                  h.span.class("oa-text-13 font-medium text-primary").children("OpenAgents"),
                                  Badge(h, {
                                    color: "secondary",
                                    variant: "outline",
                                    size: "sm",
                                    children: "Orchestrator"
                                  }),
                                  h.span.class("oa-text-12 text-tertiary").children("10:52 AM")
                                ),
                                h.p.class("oa-text-13 leading-relaxed text-secondary").children(
                                  "Synced to Digger GLB & Mars Solar Farm. World Architecture spec is locked to Hybrid."
                                ),
                                // Inline Live Thread Status Pills
                                h.div
                                  .attrs({ "data-testid": "mockup-inline-thread-pills" })
                                  .class("flex flex-wrap items-center gap-1.5 pt-0.5")
                                  .children(
                                    Button(h, {
                                      color: "secondary",
                                      variant: "outline",
                                      size: "2xs",
                                      pill: true,
                                      onClick: UiMultiplayerRoomMsg.SelectedThread({ id: "thr-digger-glb" }),
                                      children: [
                                        h.span.class("h-1.5 w-1.5 rounded-full bg-warning"),
                                        h.span("Digger GLB · working 4/6")
                                      ]
                                    }),
                                    Button(h, {
                                      color: "secondary",
                                      variant: "outline",
                                      size: "2xs",
                                      pill: true,
                                      onClick: UiMultiplayerRoomMsg.SelectedThread({ id: "thr-world-arch" }),
                                      children: [
                                        h.span.class("h-1.5 w-1.5 rounded-full bg-success"),
                                        h.span("World Architecture · updated")
                                      ]
                                    })
                                  )
                              )
                            )
                          )
                        ),

                        // Bottom Composer + Live Typing Presence
                        h.div.class("shrink-0 px-4 pb-3 pt-1 sm:px-8").children(
                          h.div.class("mx-auto flex w-full max-w-3xl flex-col gap-1.5").children(
                            h.div
                              .class(
                                "flex flex-col gap-2 rounded-2xl border border-subtle bg-[var(--oa-composer-glass-surface,#151518)] px-3.5 py-2.5"
                              )
                              .children(
                                Input(h, {
                                  value: model.draftText,
                                  placeholder: "Message the room, or @OpenAgents to start a parallel thread…",
                                  size: "sm",
                                  variant: "soft",
                                  ariaLabel: "Message room",
                                  onInput: (value) => UiMultiplayerRoomMsg.UpdatedDraft({ value })
                                }),
                                h.div.class("flex items-center justify-between").children(
                                  h.div.class("flex items-center gap-1").children(
                                    Button(h, {
                                      color: "secondary",
                                      variant: "ghost",
                                      size: "2xs",
                                      uniform: true,
                                      onClick: UiMultiplayerRoomMsg.SelectedRightTab({ tab: "context" }),
                                      children: Icon(h, { name: "plus", size: 13 })
                                    }),
                                    Button(h, {
                                      color: "secondary",
                                      variant: "ghost",
                                      size: "2xs",
                                      onClick: UiMultiplayerRoomMsg.SelectedRightTab({ tab: "threads" }),
                                      children: "@ mention"
                                    })
                                  ),
                                  h.div.class("flex items-center gap-1.5").children(
                                    h.span.class("oa-text-12 text-tertiary").children("Gemini 4 Neon"),
                                    Button(h, {
                                      color: "secondary",
                                      variant: "ghost",
                                      size: "xs",
                                      uniform: true,
                                      onClick: UiMultiplayerRoomMsg.SelectedRightTab({ tab: "context" }),
                                      children: Icon(h, { name: "paperclip", size: 13 })
                                    }),
                                    Button(h, {
                                      color: "primary",
                                      variant: "solid",
                                      size: "xs",
                                      uniform: true,
                                      pill: true,
                                      onClick: UiMultiplayerRoomMsg.UpdatedDraft({ value: "" }),
                                      children: Icon(h, { name: "arrow-up", size: 13 })
                                    })
                                  )
                                )
                              ),
                            h.div
                              .attrs({ "data-testid": "mockup-typing-presence" })
                              .class("px-2 oa-text-12 text-tertiary")
                              .children("Kiki is typing…")
                          )
                        )
                      )
                    : null,

                  // ---- Dedicated Full-Height Right Sidebar (#0a0a0c matching main canvas) ----
                  model.rightOpen
                    ? h.aside
                        .attrs({
                          "aria-label": "Room overview",
                          "data-testid": "mockup-right-sidebar"
                        })
                        .class(
                          model.rightExpanded
                            ? "flex flex-1 flex-col min-w-0 h-full bg-[var(--oa-frame-bg)] overflow-hidden"
                            : "hidden xl:flex w-80 shrink-0 flex-col h-full border-l border-subtle bg-[var(--oa-frame-bg)] overflow-hidden"
                        )
                        .children(
                          // Compact tab bar + Expand / Close icons
                          h.div
                            .class("flex h-10 shrink-0 items-center justify-between gap-2 border-b border-subtle px-3")
                            .children(
                              h.div.class("flex items-center gap-1").children(
                                Button(h, {
                                  color: "secondary",
                                  variant: model.rightTab === "threads" ? "soft" : "ghost",
                                  size: "xs",
                                  attrs: { "data-testid": "mockup-tab-threads" },
                                  onClick: UiMultiplayerRoomMsg.SelectedRightTab({ tab: "threads" }),
                                  children: [Icon(h, { name: "layers", size: 12 }), h.span("Threads")]
                                }),
                                Button(h, {
                                  color: "secondary",
                                  variant: model.rightTab === "context" ? "soft" : "ghost",
                                  size: "xs",
                                  attrs: { "data-testid": "mockup-tab-context" },
                                  onClick: UiMultiplayerRoomMsg.SelectedRightTab({ tab: "context" }),
                                  children: [Icon(h, { name: "file-text", size: 12 }), h.span("Context")]
                                }),
                                Button(h, {
                                  color: "secondary",
                                  variant: "ghost",
                                  size: "xs",
                                  uniform: true,
                                  attrs: { title: "New Thread", "aria-label": "New Thread" },
                                  onClick: UiMultiplayerRoomMsg.SelectedRightTab({ tab: "threads" }),
                                  children: Icon(h, { name: "plus", size: 13 })
                                })
                              ),
                              h.div.class("flex items-center gap-0.5").children(
                                Button(h, {
                                  color: "secondary",
                                  variant: "ghost",
                                  size: "xs",
                                  uniform: true,
                                  attrs: {
                                    title: model.rightExpanded ? "Restore split view" : "Expand",
                                    "aria-label": model.rightExpanded ? "Restore split view" : "Expand"
                                  },
                                  onClick: UiMultiplayerRoomMsg.ToggledRightExpanded(),
                                  children: Icon(h, {
                                    name: model.rightExpanded ? "minimize-2" : "maximize-2",
                                    size: 12
                                  })
                                })
                              )
                            ),

                          model.rightTab === "threads"
                            ? h.div.class("flex flex-1 flex-col gap-4 overflow-y-auto p-3").children(
                                Input(h, {
                                  value: model.threadSearch,
                                  placeholder: "Search threads…",
                                  size: "xs",
                                  variant: "outline",
                                  clearable: true,
                                  startAdornment: Icon(h, { name: "search", size: 12 }),
                                  ariaLabel: "Search threads",
                                  onInput: (value) => UiMultiplayerRoomMsg.UpdatedThreadSearch({ value }),
                                  onClear: UiMultiplayerRoomMsg.UpdatedThreadSearch({ value: "" })
                                }),

                                // Active threads section
                                h.div.class("flex flex-col gap-1.5").children(
                                  h.div.class("flex items-center justify-between px-1").children(
                                    Button(h, {
                                      color: "secondary",
                                      variant: "ghost",
                                      size: "2xs",
                                      className: "!px-1 text-tertiary hover:text-primary",
                                      onClick: UiMultiplayerRoomMsg.ToggledActiveGroup(),
                                      children: [
                                        h.span(`Active · ${activeThreads.length}`),
                                        Icon(h, {
                                          name: model.activeCollapsed ? "chevron-right" : "chevron-down",
                                          size: 11
                                        })
                                      ]
                                    })
                                  ),
                                  !model.activeCollapsed
                                    ? h.div.class("flex flex-col gap-1.5").children(
                                        ...activeThreads.map((t) => {
                                          const selected = t.id === model.selectedThreadId
                                          const dotClass =
                                            t.statusTone === "review"
                                              ? "bg-warning"
                                              : t.statusTone === "working"
                                                ? "bg-info"
                                                : "bg-success"
                                          const statusColor =
                                            t.statusTone === "review"
                                              ? "text-warning"
                                              : t.statusTone === "working"
                                                ? "text-secondary"
                                                : "text-tertiary"
                                          return h.div
                                            .key(t.id)
                                            .attrs({
                                              "data-testid": `mockup-thread-card-${t.id}`,
                                              "data-selected": selected ? "true" : undefined
                                            })
                                            .class(
                                              selected
                                                ? "rounded-xl border border-default bg-surface-elevated px-3 py-2.5 transition-colors"
                                                : "rounded-xl border border-subtle bg-surface-elevated/40 hover:border-default px-3 py-2.5 transition-colors"
                                            )
                                            .children(
                                              h.div.class("flex items-center justify-between gap-2 min-w-0").children(
                                                h.div.class("flex min-w-0 flex-1 items-center gap-2 overflow-hidden").children(
                                                  h.span.class(`h-1.5 w-1.5 shrink-0 rounded-full ${dotClass}`),
                                                  Button(h, {
                                                    color: "secondary",
                                                    variant: "ghost",
                                                    size: "2xs",
                                                    className: "!h-auto !p-0 min-w-0 max-w-full !justify-start text-left oa-text-13 font-medium text-primary",
                                                    onClick: UiMultiplayerRoomMsg.SelectedThread({ id: t.id }),
                                                    children: h.span.class("block truncate").children(t.title)
                                                  })
                                                ),
                                                h.span.class(`oa-text-12 shrink-0 whitespace-nowrap tabular-nums ${statusColor}`).children(t.statusLabel)
                                              ),
                                              h.div.class("mt-1 pl-3.5 oa-text-12 truncate text-tertiary").children(
                                                `${t.owner} · ${t.summary}`
                                              )
                                            )
                                        })
                                      )
                                    : null
                                ),

                                // Artifacts visual thumbnail strip
                                h.div.class("flex flex-col gap-2 pt-1").children(
                                  Button(h, {
                                    color: "secondary",
                                    variant: "ghost",
                                    size: "2xs",
                                    className: "w-fit !px-1 text-tertiary hover:text-primary",
                                    onClick: UiMultiplayerRoomMsg.ToggledArtifactsGroup(),
                                    children: [
                                      h.span("Artifacts"),
                                      Icon(h, {
                                        name: model.artifactsCollapsed ? "chevron-right" : "chevron-down",
                                        size: 11
                                      })
                                    ]
                                  }),
                                  !model.artifactsCollapsed
                                    ? h.div.class("grid grid-cols-3 gap-2").children(
                                        ...MOCK_ARTIFACTS.map((art) =>
                                          h.div
                                            .key(art.id)
                                            .class(
                                              "flex flex-col overflow-hidden rounded-lg border border-subtle bg-surface-elevated/60 hover:border-default transition-colors"
                                            )
                                            .children(
                                              h.div
                                                .class("h-14 w-full border-b border-subtle bg-white/[0.04] p-2 flex flex-col justify-center gap-1")
                                                .children(
                                                  h.span.class("h-1 w-9 rounded-full bg-white/50"),
                                                  h.span.class("h-1 w-12 rounded-full bg-white/20"),
                                                  h.span.class("h-1 w-7 rounded-full bg-white/25")
                                                ),
                                              Button(h, {
                                                color: "secondary",
                                                variant: "ghost",
                                                size: "2xs",
                                                block: true,
                                                className: "!justify-start !px-2 py-1 text-[11px] text-secondary truncate",
                                                onClick: UiMultiplayerRoomMsg.OpenedArtifactReview({ id: art.id }),
                                                children: art.countLabel ? `${art.title} · ${art.countLabel}` : art.title
                                              })
                                            )
                                        ),
                                        Button(h, {
                                          color: "secondary",
                                          variant: "outline",
                                          size: "xs",
                                          className: "h-full min-h-[5.25rem] flex-col justify-center rounded-lg border-subtle text-[11px] text-tertiary",
                                          onClick: UiMultiplayerRoomMsg.SelectedRightTab({ tab: "context" }),
                                          children: "View all"
                                        })
                                      )
                                    : null
                                ),

                                // Resolved collapsed footer row
                                h.div.class("mt-auto border-t border-subtle pt-2.5 flex flex-col gap-1.5").children(
                                  h.div.class("flex items-center justify-between gap-2").children(
                                    Button(h, {
                                      color: "secondary",
                                      variant: "ghost",
                                      size: "2xs",
                                      className: "!px-1 text-tertiary hover:text-primary",
                                      onClick: UiMultiplayerRoomMsg.ToggledResolvedGroup(),
                                      children: [
                                        h.span(`Resolved · ${resolvedThreads.length}`),
                                        Icon(h, {
                                          name: model.resolvedExpanded ? "chevron-down" : "chevron-right",
                                          size: 11
                                        })
                                      ]
                                    }),
                                    !model.resolvedExpanded
                                      ? h.span.class("oa-text-12 truncate text-tertiary").children(
                                          resolvedThreads.map((t) => t.title).join(", ")
                                        )
                                      : null
                                  ),
                                  model.resolvedExpanded
                                    ? h.div.class("flex flex-col gap-1").children(
                                        ...resolvedThreads.map((t) =>
                                          h.div
                                            .key(t.id)
                                            .class("rounded-lg border border-subtle/60 px-2.5 py-1.5 oa-text-12 text-tertiary flex items-center justify-between gap-2")
                                            .children(
                                              h.span.class("truncate text-secondary").children(t.title),
                                              h.span.class("shrink-0").children(t.owner)
                                            )
                                        )
                                      )
                                    : null
                                )
                              )
                            : // Context tab
                              h.div.class("flex flex-1 flex-col gap-4 overflow-y-auto p-3.5").children(
                                h.div.class("flex flex-col gap-1.5").children(
                                  h.div.class("text-[11px] font-medium text-tertiary").children("Environment"),
                                  h.div.class("rounded-xl border border-subtle bg-surface-elevated/50 p-2.5 flex flex-col gap-1.5 oa-text-12").children(
                                    h.div.class("flex items-center justify-between text-primary").children(
                                      h.span("Cloud Sandbox"),
                                      h.span.class("font-mono text-tertiary").children("main")
                                    ),
                                    h.div.class("font-mono text-tertiary truncate").children("OpenAgentsInc/openagents")
                                  )
                                ),
                                h.div.class("flex flex-col gap-1.5").children(
                                  h.div.class("text-[11px] font-medium text-tertiary").children("MEMORY.md"),
                                  h.div.class("rounded-xl border border-subtle bg-surface-elevated/40 p-2.5 oa-text-12 leading-relaxed text-secondary").children(
                                    "SPLICEBOTS uses Hybrid seeded terrain + placed structures with Digger excavation on resource nodes. Parent Approval unlocks via 1-tap SSE."
                                  )
                                )
                              )
                        )
                    : null
                )
          )
        )
    )
  }
})
