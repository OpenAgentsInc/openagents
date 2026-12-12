import { Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import {
  type DashboardQuickAction,
  type SidebarTeamAction,
  SidebarTeamSwitcher,
  WorkspaceDashboard
} from "@openagentsinc/ui"
import { OAComposer } from "@openagentsinc/ui/composer/prosemirror"
import { TeamsQuery } from "../queries/WorkspaceQueries.ts"

const DASHBOARD_MODELS = [
  {
    id: "psionic/qwen-4",
    label: "Psionic Qwen 4",
    provider: "OpenAgents",
    providerIcon: "sparkles" as const
  }
]

const firstNameFromLabel = (label: string | undefined): string => {
  const cleaned = (label ?? "").trim()
  if (cleaned.length === 0 || cleaned.includes("@")) return ""
  const first = cleaned.split(/\s+/)[0]
  return first && first.length > 0 ? first : ""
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
  signedIn: Schema.optional(Schema.Boolean),
  sidebarOpen: Schema.optional(Schema.Boolean),
  activeTeamId: Schema.optional(Schema.NullOr(Schema.String)),
  userName: Schema.optional(Schema.String),
  userEmail: Schema.optional(Schema.String),
  creditsLabel: Schema.optional(Schema.String),
  githubConnected: Schema.optional(Schema.Boolean)
})

const DashboardModel = Schema.Struct({
  sidebarOpen: Schema.Boolean,
  activeNav: Schema.Literals(["home", "projects"]),
  localTeamId: Schema.NullOr(Schema.String),
  localTeamTouched: Schema.Boolean
})

const DashboardMessage = UiSchema.TaggedEnum({
  Noop: {},
  ToggledSidebar: {},
  OpenedCommandPalette: {},
  SelectedNav: { nav: Schema.Literals(["home", "projects"]) },
  PickedTeam: { teamId: Schema.NullOr(Schema.String) },
  PickedTeamAction: { action: Schema.Literals(["settings", "teams", "sign-out"]) },
  SubmittedPrompt: { prompt: Schema.String }
})

const DashboardEmit = UiSchema.TaggedEnum({
  ToggledSidebar: {},
  OpenedCommandPalette: {},
  SubmittedPrompt: { prompt: Schema.String },
  SelectedTeam: { teamId: Schema.NullOr(Schema.String) },
  OpenedTeams: {},
  OpenedSettings: {},
  RequestedSignOut: {}
})

export const DashboardPage = Html.component({
  name: "DashboardPage",
  props: DashboardPageProps,
  model: DashboardModel,
  message: DashboardMessage,
  events: DashboardEmit,
  queries: {
    teams: {
      query: TeamsQuery,
      args: ({ props }) => (props.signedIn === true ? { refresh: 0 } : undefined)
    }
  }
}).make({
  init: ({ props }) => ({
    sidebarOpen: props.sidebarOpen ?? true,
    activeNav: "home" as const,
    localTeamId: props.activeTeamId ?? null,
    localTeamTouched: false
  }),
  update: {
    Noop: ($) => $.model,
    ToggledSidebar: ($) =>
      $.evolve({ sidebarOpen: !$.model.sidebarOpen }).emit(DashboardEmit.ToggledSidebar()),
    OpenedCommandPalette: ($) => $.emit(DashboardEmit.OpenedCommandPalette()),
    SelectedNav: ($, { nav }) => $.evolve({ activeNav: nav }),
    PickedTeam: ($, { teamId }) =>
      $.evolve({ localTeamId: teamId, localTeamTouched: true }).emit(
        DashboardEmit.SelectedTeam({ teamId })
      ),
    PickedTeamAction: ($, { action }) => {
      if (action === "teams") return $.emit(DashboardEmit.OpenedTeams())
      if (action === "settings") return $.emit(DashboardEmit.OpenedSettings())
      return $.emit(DashboardEmit.RequestedSignOut())
    },
    SubmittedPrompt: ($, { prompt }) => {
      const trimmed = prompt.trim()
      if (trimmed.length === 0) return $.model
      return $.emit(DashboardEmit.SubmittedPrompt({ prompt: trimmed }))
    }
  },
  view: (h, model) => {
    const props = h.props
    const firstName = firstNameFromLabel(props.userName)
    const quickActions = buildQuickActions(props.githubConnected === true)
    const teamsResult = h.queries.teams
    const teams = AsyncResult.isSuccess(teamsResult)
      ? teamsResult.value.teams.map((t) => ({ id: t.id, label: t.name }))
      : []
    const activeTeamId = model.localTeamTouched
      ? model.localTeamId
      : (props.activeTeamId ?? null)

    const teamSwitcher = SidebarTeamSwitcher(h, {
      key: "dashboard-team-switcher",
      teams,
      activeTeamId,
      onPickTeam: (teamId) => DashboardMessage.PickedTeam({ teamId }),
      onAction: (action: SidebarTeamAction) => DashboardMessage.PickedTeamAction({ action }),
      testId: "dashboard-team-switcher"
    })

    const composer = OAComposer(h, {
      key: "dashboard-prosemirror-composer",
      props: {
        editorEngine: "prosemirror",
        models: DASHBOARD_MODELS,
        model: "psionic/qwen-4",
        showModeSwitcher: false,
        showVoice: false,
        openagentsMode: "cloud",
        controlSize: "sm",
        showContextStrip: false,
        allowMultiModel: false,
        autoFocus: true,
        placeholder: "What are you trying to accomplish?",
        ariaLabel: "What are you trying to accomplish?",
        textareaTestId: "dashboard-composer-input",
        sendTestId: "dashboard-composer-send",
        testId: "dashboard-oa-composer"
      },
      onEmit: {
        Submitted: ({ prompt }) => DashboardMessage.SubmittedPrompt({ prompt }),
        SubmittedMultiModel: () => DashboardMessage.Noop(),
        RequestedTargetHandoff: () => DashboardMessage.Noop(),
        ChangedDraft: () => DashboardMessage.Noop(),
        Stopped: () => DashboardMessage.Noop(),
        ChangedModel: () => DashboardMessage.Noop(),
        ChangedEffort: () => DashboardMessage.Noop(),
        ChangedRuntimeMode: () => DashboardMessage.Noop(),
        ChangedOpenAgentsMode: () => DashboardMessage.Noop(),
        ChangedDispatchMode: () => DashboardMessage.Noop(),
        RequestedSendQueuedNow: () => DashboardMessage.Noop(),
        RequestedRemoveQueued: () => DashboardMessage.Noop(),
        SavedQueuedEdit: () => DashboardMessage.Noop(),
        ExecutedSlashCommand: () => DashboardMessage.Noop(),
        UpdatedStashEntries: () => DashboardMessage.Noop(),
        RequestedOpenEnvironments: () => DashboardMessage.Noop(),
        RequestedIngestUrl: () => DashboardMessage.Noop(),
        ToggledDictation: () => DashboardMessage.Noop(),
        ToggledLiveVoice: () => DashboardMessage.Noop(),
        StoppedVoice: () => DashboardMessage.Noop()
      }
    })

    return WorkspaceDashboard(h, {
      layout: "welcome",
      greetingLead: "Welcome",
      greetingName: firstName,
      summaryLead: "Let's get started.",
      summaryCountLine: "",
      sidebarOpen: props.sidebarOpen ?? model.sidebarOpen,
      activeNav: model.activeNav,
      queueItems: [],
      projects: [],
      creditsLabel: props.creditsLabel ?? "$0.00",
      quickActions,
      teamSwitcher,
      composer,
      standalone: true,
      testId: "dashboard-page",
      onToggleSidebar: DashboardMessage.ToggledSidebar(),
      onOpenCommandPalette: DashboardMessage.OpenedCommandPalette(),
      onSelectNav: (nav) => DashboardMessage.SelectedNav({ nav }),
      onTriggerQuickAction: (action) =>
        DashboardMessage.SubmittedPrompt({ prompt: action.prompt ?? action.label })
    })
  }
})
