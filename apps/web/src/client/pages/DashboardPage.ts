import { Schema } from "effect"
import { Html } from "effect/ui/html"
import { UiSchema } from "effect/ui"
import {
  type DashboardQueueItem,
  WorkspaceDashboard
} from "@openagentsinc/ui"

const NEW_MEMBER_ITEMS: ReadonlyArray<DashboardQueueItem> = [
  {
    id: "connect-github",
    title: "Connect a GitHub repository",
    project: "Setup",
    reason: "first project",
    age: "now",
    icon: "git-branch",
    cardKind: "setup",
    promptLabel: "GitHub",
    promptBody:
      "Link a repository so agents can read code, run checks in sandboxes, and open draft PRs.",
    actions: [
      { label: "Connect GitHub", href: "/api/auth/github/connect", primary: true },
      { label: "Start blank chat", href: "/chat" },
      { label: "Skip" }
    ]
  },
  {
    id: "setup-compute",
    title: "Run locally or add credits",
    project: "Compute",
    reason: "$0 local",
    age: "now",
    icon: "laptop",
    cardKind: "setup",
    promptLabel: "Execution",
    promptBody:
      "Install OpenAgents Desktop for $0 local models on your machine, or add prepaid credits for cloud sandboxes.",
    actions: [
      { label: "Download Desktop", href: "/download", primary: true },
      { label: "Add credits", href: "/pricing" },
      { label: "Later" }
    ]
  },
  {
    id: "connect-slack",
    title: "Connect Slack for your team",
    project: "Team",
    reason: "optional",
    age: "now",
    icon: "message-square",
    cardKind: "decision",
    promptBody:
      "Add @OpenAgents to Slack channels so teammates can steer threads together with shared credits and approvals.",
    actions: [
      { label: "Connect Slack", primary: true },
      { label: "Not now" }
    ]
  }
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
  const words = ["Zero", "One", "Two", "Three", "Four", "Five"]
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
    selectedItemId: "connect-github",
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
    const remaining = NEW_MEMBER_ITEMS.filter((item) => model.resolved[item.id] === undefined).length

    return WorkspaceDashboard(h, {
      greetingLead: "Welcome,",
      greetingName: "Chris",
      summaryLead: "Your workspace is empty and ready.",
      summaryCountLine:
        remaining === 0
          ? "All set. Start a chat whenever you are ready."
          : `${countWords(remaining)} quick ${remaining === 1 ? "step" : "steps"} to get your first agent running.`,
      sidebarOpen: model.sidebarOpen,
      activeNav: model.activeNav,
      selectedItemId: model.selectedItemId,
      queueItems: NEW_MEMBER_ITEMS,
      resolved: model.resolved,
      projects: [],
      creditsLabel: "$0.00",
      composerDraft: model.composerDraft,
      composerMode: model.composerMode,
      lastPrompt: model.lastPrompt,
      standalone: true,
      testId: "dashboard-page",
      onToggleSidebar: DashboardMessage.ToggledSidebar(),
      onSelectNav: (nav) => DashboardMessage.SelectedNav({ nav }),
      onSelectItem: (id) => DashboardMessage.SelectedItem({ id }),
      onResolveItem: (id, outcome) => DashboardMessage.ResolvedItem({ id, outcome }),
      onReopenItem: (id) => DashboardMessage.ReopenedItem({ id }),
      onChangeDraft: (value) => DashboardMessage.ChangedDraft({ value }),
      onSelectMode: (mode) => DashboardMessage.SelectedMode({ mode }),
      onSubmitDraft: DashboardMessage.SubmittedDraft()
    })
  }
})
