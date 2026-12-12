import { Schema } from "effect"
import { Html } from "effect/ui/html"
import { UiSchema } from "effect/ui"
import {
  type DashboardQuickAction,
  WorkspaceDashboard
} from "@openagentsinc/ui"

const firstNameFromLabel = (label: string | undefined, email: string | undefined): string => {
  const cleaned = (label ?? "").trim()
  if (cleaned.length > 0 && !cleaned.includes("@")) {
    const first = cleaned.split(/\s+/)[0]
    if (first && first.length > 0) return first
  }
  const mail = (email ?? "").trim()
  if (mail.length > 0 && mail.includes("@")) {
    const local = mail.split("@")[0] ?? ""
    if (local.length > 0) {
      return local.charAt(0).toUpperCase() + local.slice(1)
    }
  }
  return ""
}

const buildQuickActions = (githubConnected: boolean): ReadonlyArray<DashboardQuickAction> => [
  githubConnected
    ? {
        id: "github",
        label: "Pick a GitHub repo",
        icon: "git-branch",
        prompt: "Help me pick a GitHub repository and create my first project."
      }
    : {
        id: "github",
        label: "Connect GitHub repo",
        icon: "git-branch",
        href: "/api/auth/github/connect?return_to=%2F"
      },
  {
    id: "local",
    label: "Run locally",
    icon: "laptop",
    href: "/download"
  },
  {
    id: "credits",
    label: "Add credits",
    icon: "plus",
    href: "/pricing"
  },
  {
    id: "slack",
    label: "Connect Slack",
    icon: "message-square",
    prompt: "Help me connect Slack so my team can use OpenAgents in channels."
  }
]

export const DashboardPageProps = Schema.Struct({
  userName: Schema.optional(Schema.String),
  userEmail: Schema.optional(Schema.String),
  creditsLabel: Schema.optional(Schema.String),
  githubConnected: Schema.optional(Schema.Boolean)
})

const DashboardModel = Schema.Struct({
  sidebarOpen: Schema.Boolean,
  activeNav: Schema.Literals(["home", "projects", "pulse", "skills"]),
  composerDraft: Schema.String,
  composerMode: Schema.Literals(["local", "cloud"])
})

const DashboardMessage = UiSchema.TaggedEnum({
  ToggledSidebar: {},
  SelectedNav: { nav: Schema.Literals(["home", "projects", "pulse", "skills"]) },
  TriggeredQuickAction: { prompt: Schema.String },
  ChangedDraft: { value: Schema.String },
  SelectedMode: { mode: Schema.Literals(["local", "cloud"]) },
  SubmittedDraft: {}
})

const DashboardEmit = UiSchema.TaggedEnum({
  SubmittedPrompt: { prompt: Schema.String }
})

export const DashboardPage = Html.component({
  name: "DashboardPage",
  props: DashboardPageProps,
  model: DashboardModel,
  message: DashboardMessage,
  events: DashboardEmit
}).make({
  init: () => ({
    sidebarOpen: true,
    activeNav: "home" as const,
    composerDraft: "",
    composerMode: "cloud" as const
  }),
  update: {
    ToggledSidebar: ($) => $.evolve({ sidebarOpen: !$.model.sidebarOpen }),
    SelectedNav: ($, { nav }) => $.evolve({ activeNav: nav }),
    TriggeredQuickAction: ($, { prompt }) =>
      $.evolve({ composerDraft: prompt }).emit(DashboardEmit.SubmittedPrompt({ prompt })),
    ChangedDraft: ($, { value }) => $.evolve({ composerDraft: value }),
    SelectedMode: ($, { mode }) => $.evolve({ composerMode: mode }),
    SubmittedDraft: ($) => {
      const trimmed = $.model.composerDraft.trim()
      if (trimmed.length === 0) return $.model
      return $.evolve({ composerDraft: "" }).emit(DashboardEmit.SubmittedPrompt({ prompt: trimmed }))
    }
  },
  view: (h, model) => {
    const props = h.props
    const firstName = firstNameFromLabel(props.userName, props.userEmail)
    const quickActions = buildQuickActions(props.githubConnected === true)

    return WorkspaceDashboard(h, {
      layout: "welcome",
      greetingLead: firstName.length > 0 ? "Welcome," : "Welcome",
      greetingName: firstName,
      summaryLead: "Let's get set up.",
      summaryCountLine: "What are you trying to accomplish?",
      sidebarOpen: model.sidebarOpen,
      activeNav: model.activeNav,
      queueItems: [],
      projects: [],
      creditsLabel: props.creditsLabel ?? "$0.00",
      quickActions,
      composerDraft: model.composerDraft,
      composerPlaceholder: "What are you trying to accomplish?",
      composerMode: model.composerMode,
      standalone: true,
      testId: "dashboard-page",
      onToggleSidebar: DashboardMessage.ToggledSidebar(),
      onSelectNav: (nav) => DashboardMessage.SelectedNav({ nav }),
      onTriggerQuickAction: (action) =>
        DashboardMessage.TriggeredQuickAction({ prompt: action.prompt ?? action.label }),
      onChangeDraft: (value) => DashboardMessage.ChangedDraft({ value }),
      onSelectMode: (mode) => DashboardMessage.SelectedMode({ mode }),
      onSubmitDraft: DashboardMessage.SubmittedDraft()
    })
  }
})
