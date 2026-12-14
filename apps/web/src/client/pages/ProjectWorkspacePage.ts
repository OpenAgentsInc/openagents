import { Stream } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Command, Component, Router, Subscription } from "effect/ui"
import { Html } from "effect/ui/html"
import { formatUsdCredits, resolveEffectiveCredits } from "@openagentsinc/shared/credits.ts"
import { parseRepoSpec } from "@openagentsinc/shared/environments.ts"
import { AppRoute } from "@openagentsinc/shared/routes.ts"
import type { ProjectThreadSummary } from "@openagentsinc/shared/teams-projects.ts"
import {
  Alert,
  Button,
  ButtonLink,
  DATAFLOW_GRAPH_INITIAL_STATE,
  EmptyMessage,
  Icon,
  Input,
  RingGlyph,
  Row,
  RowList,
  SettingsRow,
  SettingsSection,
  SidebarTeamSwitcher,
  Textarea,
  WorkspaceDashboard,
  type SidebarTeamAction
} from "@openagentsinc/ui"
import { OAComposer } from "@openagentsinc/ui/composer/prosemirror"
import {
  ArchiveProjectCommand,
  AnswerProjectThreadCommand,
  DeleteLibraryItemCommand,
  DeleteProjectCommand,
  DeleteRoutineCommand,
  MergePullRequestCommand,
  PatchProjectThreadCommand,
  RunRoutineNowCommand,
  SaveProjectCommand,
  SendCoordinatorMessageCommand,
  SpawnProjectThreadCommand,
  SyncProjectPullRequestsCommand,
  ToggleConnectorCommand,
  ToggleRoutineCommand,
  UpdateProjectMemoryCommand,
  UpsertLibraryItemCommand,
  UpsertRoutineCommand
} from "../commands/SessionCommands.ts"
import {
  AccountBalancesQuery,
  ProjectWorkspaceQuery,
  TeamsQuery
} from "../queries/WorkspaceQueries.ts"
import {
  fetchReadyHostedModelIds,
  formatRelativeAge,
  HOSTED_QWEN4_MODELS as WORKSPACE_MODELS,
  PROJECT_SECTION,
  projectField,
  projectFormFooter,
  PSIONIC_QWEN4_TEE_MODEL,
  resolveReadyHostedModels
} from "./projectUiShared.ts"
import {
  labelForTriage,
  ProjectWorkspaceEmit,
  ProjectWorkspaceMessage,
  ProjectWorkspaceModel,
  ProjectWorkspacePageProps,
  renderProjectWorkspaceSecondaryTab,
  ringForTriage,
  toVisibility,
  type WorkspaceTab
} from "./projectWorkspaceTabs.ts"

export { ProjectWorkspacePageProps }

let nextWorkspaceRefreshToken = 1

export const ProjectWorkspacePage = Html.component({
  name: "ProjectWorkspacePage",
  props: ProjectWorkspacePageProps,
  model: ProjectWorkspaceModel,
  message: ProjectWorkspaceMessage,
  events: ProjectWorkspaceEmit,
  queries: {
    teams: {
      query: TeamsQuery,
      args: ({ props }) => (props.signedIn === true ? { refresh: 0 } : undefined)
    },
    balance: {
      query: AccountBalancesQuery,
      args: ({ model, props }) =>
        props.signedIn === true
          ? {
              refresh: model.refreshNonce,
              teamId: model.localTeamTouched ? model.localTeamId : (props.activeTeamId ?? null)
            }
          : undefined
    },
    workspace: {
      query: ProjectWorkspaceQuery,
      args: ({ model, props }) => ({
        projectId: props.projectId,
        refresh: model.refreshNonce
      })
    }
  }
}).make({
  init: ({ props }) => ({
    sidebarOpen: props.sidebarOpen ?? true,
    localTeamId: props.activeTeamId ?? null,
    localTeamTouched: false,
    refreshNonce: 0,
    activeTab: "overview" as const,
    selectedModel: PSIONIC_QWEN4_TEE_MODEL,
    readyModelIds: null,
    busy: false,
    error: null,
    notice: null,
    coordinatorSummary: null,
    threadFormOpen: false,
    threadDraftTitle: "",
    threadDraftPrompt: "",
    threadDraftBranch: "",
    threadSearch: "",
    askDrafts: {},
    editingMemory: false,
    memoryDraft: "",
    libraryFormOpen: false,
    libraryDraftTitle: "",
    libraryDraftContent: "",
    expandedLibraryId: null,
    routineFormOpen: false,
    routineGraphState: { ...DATAFLOW_GRAPH_INITIAL_STATE, view: "list" as const },
    routineDraftName: "",
    routineDraftSchedule: "Daily",
    routineDraftCron: "0 9 * * *",
    routineDraftPrompt: "",
    settingsInitializedForId: null,
    settingsName: "",
    settingsGoal: "",
    settingsDescription: "",
    settingsRepos: [],
    settingsRepoInput: "",
    settingsVisibility: "private" as const,
    settingsPaused: false,
    settingsPinned: false,
    confirmDelete: false
  }),
  subscriptions: ({ model, props }) => {
    if (typeof window === "undefined") {
      return []
    }
    const subs: Array<Subscription.Subscription<typeof ProjectWorkspaceMessage.Type>> = []
    if (model.readyModelIds === null) {
      subs.push(
        Subscription.make(
          `project-workspace/ready-models:${props.projectId}`,
          Stream.fromEffect(fetchReadyHostedModelIds()).pipe(
            Stream.map((readyIds) =>
              ProjectWorkspaceMessage.LoadedReadyModels({ readyIds: [...readyIds] })
            )
          )
        )
      )
    }
    if (props.signedIn === true && model.refreshNonce === 0) {
      subs.push(
        Subscription.make(
          `project-workspace/mount-refresh:${props.projectId}`,
          Stream.make(ProjectWorkspaceMessage.MountedRefresh())
        )
      )
    }
    return subs
  },
  update: {
    Noop: ($) => $.model,
    ToggledSidebar: ($) =>
      $.evolve({ sidebarOpen: !$.model.sidebarOpen }).emit(ProjectWorkspaceEmit.ToggledSidebar()),
    OpenedCommandPalette: ($) => $.emit(ProjectWorkspaceEmit.OpenedCommandPalette()),
    SelectedNav: ($, { nav }) => {
      const target =
        nav === "home"
          ? AppRoute.Home()
          : nav === "playground"
            ? AppRoute.Playground()
            : nav === "api-keys"
              ? AppRoute.SettingsApiKeys()
              : nav === "usage"
                ? AppRoute.SettingsUsage()
                : nav === "billing"
                  ? AppRoute.SettingsBilling()
                  : AppRoute.Projects()
      return $.run(Command.map(Router.push(AppRoute, target), () => Component.noop))
    },
    StartedNewChat: ($) =>
      $.run(Command.map(Router.push(AppRoute, AppRoute.Home()), () => Component.noop)),
    PickedTeam: ($, { teamId }) =>
      $.evolve({
        localTeamId: teamId,
        localTeamTouched: true
      })
        .emit(ProjectWorkspaceEmit.SelectedTeam({ teamId }))
        .run(Command.map(Router.push(AppRoute, AppRoute.Projects()), () => Component.noop)),
    PickedTeamAction: ($, { action }) => {
      if (action === "settings") {
        return $.emit(ProjectWorkspaceEmit.OpenedSettings()).run(
          Command.map(Router.push(AppRoute, AppRoute.Settings()), () => Component.noop)
        )
      }
      if (action === "teams") {
        return $.emit(ProjectWorkspaceEmit.OpenedTeams())
      }
      return $.emit(ProjectWorkspaceEmit.RequestedSignOut())
    },
    MountedRefresh: ($) => $.evolve({ refreshNonce: ++nextWorkspaceRefreshToken }),
    SelectedTab: ($, { tab, project, openThreadForm }) => {
      if (tab === "settings" && project !== undefined && $.model.settingsInitializedForId !== project.id) {
        return $.evolve({
          activeTab: tab,
          error: null,
          settingsInitializedForId: project.id,
          settingsName: project.name,
          settingsGoal: project.goal ?? "",
          settingsDescription: project.description ?? "",
          settingsRepos: [...project.repos],
          settingsRepoInput: "",
          settingsVisibility: project.visibility,
          settingsPaused: project.paused === true,
          settingsPinned: project.pinned,
          confirmDelete: false
        })
      }
      return $.evolve({
        activeTab: tab,
        error: null,
        ...(openThreadForm === true ? { threadFormOpen: true } : {})
      })
    },
    ChangedModel: ($, { model }) => {
      const ready = resolveReadyHostedModels($.model.readyModelIds)
      return ready.some((m) => m.id === model) ? $.evolve({ selectedModel: model }) : $.model
    },
    LoadedReadyModels: ($, { readyIds }) => {
      const nextSelected =
        readyIds.length > 0 && !readyIds.includes($.model.selectedModel)
          ? readyIds[0]!
          : $.model.selectedModel
      return $.evolve({
        readyModelIds: readyIds,
        selectedModel: nextSelected
      })
    },
    SubmittedCoordinator: ($, { prompt }) => {
      const clean = prompt.trim()
      if (clean.length === 0) return $.model
      return $.evolve({ busy: true, error: null, notice: null }).run(
        Command.map(
          SendCoordinatorMessageCommand.make({
            projectId: $.props.projectId,
            text: clean,
            model: $.model.selectedModel
          }),
          (result) => ProjectWorkspaceMessage.SettledCoordinator({ result })
        )
      )
    },
    SettledCoordinator: ($, { result }) => {
      if (result._tag === "Failed") {
        return $.evolve({ busy: false, error: result.message })
      }
      return $.evolve({
        busy: false,
        error: null,
        coordinatorSummary: result.response.summary,
        notice: null,
        refreshNonce: ++nextWorkspaceRefreshToken
      })
    },
    ToggledThreadForm: ($, { open }) =>
      $.evolve({
        threadFormOpen: open,
        error: null,
        ...(open ? {} : { threadDraftTitle: "", threadDraftPrompt: "", threadDraftBranch: "" })
      }),
    UpdatedThreadTitle: ($, { value }) => $.evolve({ threadDraftTitle: value }),
    UpdatedThreadPrompt: ($, { value }) => $.evolve({ threadDraftPrompt: value }),
    UpdatedThreadBranch: ($, { value }) => $.evolve({ threadDraftBranch: value }),
    UpdatedThreadSearch: ($, { value }) => $.evolve({ threadSearch: value }),
    SubmittedNewThread: ($) => {
      const title = $.model.threadDraftTitle.trim()
      const prompt = $.model.threadDraftPrompt.trim()
      if (title.length === 0 || prompt.length === 0) {
        return $.evolve({ error: PROJECT_SECTION.required })
      }
      const branch = $.model.threadDraftBranch.trim()
      return $.evolve({ busy: true, error: null, notice: null }).run(
        Command.map(
          SpawnProjectThreadCommand.make({
            projectId: $.props.projectId,
            title,
            prompt,
            ...(branch.length > 0 ? { branchName: branch } : {}),
            model: $.model.selectedModel
          }),
          (result) => ProjectWorkspaceMessage.SettledSpawnThread({ result })
        )
      )
    },
    SettledSpawnThread: ($, { result }) => {
      if (result._tag === "Failed") {
        return $.evolve({ busy: false, error: result.message })
      }
      return $.evolve({
        busy: false,
        threadFormOpen: false,
        threadDraftTitle: "",
        threadDraftPrompt: "",
        threadDraftBranch: "",
        error: null,
        notice: null,
        refreshNonce: ++nextWorkspaceRefreshToken
      })
    },
    UpdatedAskDraft: ($, { threadId, value }) =>
      $.evolve({ askDrafts: { ...$.model.askDrafts, [threadId]: value } }),
    SubmittedAskReply: ($, { threadId }) => {
      const answer = ($.model.askDrafts[threadId] ?? "").trim()
      if (answer.length === 0) return $.model
      const nextDrafts = { ...$.model.askDrafts }
      delete nextDrafts[threadId]
      return $.evolve({ busy: true, askDrafts: nextDrafts, error: null, notice: null }).run(
        Command.map(
          AnswerProjectThreadCommand.make({
            projectId: $.props.projectId,
            threadId,
            answer
          }),
          (result) =>
            ProjectWorkspaceMessage.SettledAction({ result, okNotice: "Sent" })
        )
      )
    },
    ClickedToggleThreadResolved: ($, { threadId, resolved }) =>
      $.evolve({ busy: true, error: null }).run(
        Command.map(
          PatchProjectThreadCommand.make({
            projectId: $.props.projectId,
            threadId,
            triageState: resolved ? "resolved" : "idle"
          }),
          (result) =>
            ProjectWorkspaceMessage.SettledAction({
              result,
              okNotice: resolved ? "Resolved" : "Reopened"
            })
        )
      ),
    OpenedConversation: ($, { conversationId }) =>
      $.run(
        Command.map(
          Router.push(AppRoute, AppRoute.Conversation({ params: { id: conversationId } })),
          () => Component.noop
        )
      ),
    ClickedSyncPrs: ($) =>
      $.evolve({ busy: true, error: null, notice: null }).run(
        Command.map(SyncProjectPullRequestsCommand.make({ projectId: $.props.projectId }), (result) =>
          ProjectWorkspaceMessage.SettledAction({ result, okNotice: "Synced" })
        )
      ),
    ClickedMergePr: ($, { prId }) =>
      $.evolve({ busy: true, error: null, notice: null }).run(
        Command.map(
          MergePullRequestCommand.make({
            projectId: $.props.projectId,
            prId,
            mergeMethod: "squash"
          }),
          (result) => ProjectWorkspaceMessage.SettledAction({ result, okNotice: "Merged" })
        )
      ),
    StartedEditMemory: ($, { initial }) =>
      $.evolve({ editingMemory: true, memoryDraft: initial, error: null }),
    CancelledEditMemory: ($) => $.evolve({ editingMemory: false, error: null }),
    UpdatedMemoryDraft: ($, { value }) => $.evolve({ memoryDraft: value }),
    SubmittedMemory: ($) =>
      $.evolve({ busy: true, error: null, notice: null }).run(
        Command.map(
          UpdateProjectMemoryCommand.make({
            projectId: $.props.projectId,
            mode: "replace",
            text: $.model.memoryDraft
          }),
          (result) => ProjectWorkspaceMessage.SettledMemory({ result })
        )
      ),
    SettledMemory: ($, { result }) =>
      result._tag === "Failed"
        ? $.evolve({ busy: false, error: result.message })
        : $.evolve({
            busy: false,
            editingMemory: false,
            notice: PROJECT_SECTION.saved,
            refreshNonce: ++nextWorkspaceRefreshToken
          }),
    ToggledLibraryForm: ($, { open }) =>
      $.evolve({
        libraryFormOpen: open,
        error: null,
        ...(open ? {} : { libraryDraftTitle: "", libraryDraftContent: "" })
      }),
    UpdatedLibraryTitle: ($, { value }) => $.evolve({ libraryDraftTitle: value }),
    UpdatedLibraryContent: ($, { value }) => $.evolve({ libraryDraftContent: value }),
    SubmittedLibraryItem: ($) => {
      const title = $.model.libraryDraftTitle.trim()
      const content = $.model.libraryDraftContent.trim()
      if (title.length === 0 || content.length === 0) {
        return $.evolve({ error: PROJECT_SECTION.required })
      }
      return $.evolve({
        busy: true,
        libraryFormOpen: false,
        libraryDraftTitle: "",
        libraryDraftContent: "",
        error: null
      }).run(
        Command.map(
          UpsertLibraryItemCommand.make({
            projectId: $.props.projectId,
            kind: "artifact",
            title,
            content
          }),
          (result) =>
            ProjectWorkspaceMessage.SettledAction({ result, okNotice: "Saved" })
        )
      )
    },
    ToggledLibraryExpand: ($, { itemId }) =>
      $.evolve({
        expandedLibraryId: $.model.expandedLibraryId === itemId ? null : itemId
      }),
    ClickedDeleteLibraryItem: ($, { itemId }) =>
      $.evolve({ busy: true, error: null }).run(
        Command.map(
          DeleteLibraryItemCommand.make({ projectId: $.props.projectId, itemId }),
          (result) => ProjectWorkspaceMessage.SettledAction({ result, okNotice: "Removed" })
        )
      ),
    ToggledRoutineForm: ($, { open }) =>
      $.evolve({
        routineFormOpen: open,
        error: null,
        ...(open ? {} : { routineDraftName: "", routineDraftPrompt: "" })
      }),
    UpdatedRoutineName: ($, { value }) => $.evolve({ routineDraftName: value }),
    UpdatedRoutineSchedule: ($, { value }) => $.evolve({ routineDraftSchedule: value }),
    UpdatedRoutineCron: ($, { value }) => $.evolve({ routineDraftCron: value }),
    UpdatedRoutinePrompt: ($, { value }) => $.evolve({ routineDraftPrompt: value }),
    SubmittedRoutine: ($) => {
      const name = $.model.routineDraftName.trim()
      const prompt = $.model.routineDraftPrompt.trim()
      if (name.length === 0 || prompt.length === 0) {
        return $.evolve({ error: PROJECT_SECTION.required })
      }
      return $.evolve({
        busy: true,
        routineFormOpen: false,
        routineDraftName: "",
        routineDraftPrompt: "",
        error: null
      }).run(
        Command.map(
          UpsertRoutineCommand.make({
            projectId: $.props.projectId,
            name,
            scheduleLabel: $.model.routineDraftSchedule.trim() || "Daily",
            cronExpression: $.model.routineDraftCron.trim() || "0 9 * * *",
            prompt,
            enabled: true
          }),
          (result) =>
            ProjectWorkspaceMessage.SettledAction({ result, okNotice: "Saved" })
        )
      )
    },
    ClickedToggleRoutine: ($, { routineId, enabled }) =>
      $.evolve({ busy: true, error: null }).run(
        Command.map(
          ToggleRoutineCommand.make({ projectId: $.props.projectId, routineId, enabled }),
          (result) =>
            ProjectWorkspaceMessage.SettledAction({
              result,
              okNotice: enabled ? "Enabled" : "Paused"
            })
        )
      ),
    ClickedRunRoutine: ($, { routineId }) =>
      $.evolve({ busy: true, error: null }).run(
        Command.map(
          RunRoutineNowCommand.make({ projectId: $.props.projectId, routineId }),
          (result) => ProjectWorkspaceMessage.SettledSpawnThread({ result })
        )
      ),
    ClickedDeleteRoutine: ($, { routineId }) =>
      $.evolve({ busy: true, error: null }).run(
        Command.map(
          DeleteRoutineCommand.make({ projectId: $.props.projectId, routineId }),
          (result) => ProjectWorkspaceMessage.SettledAction({ result, okNotice: "Deleted" })
        )
      ),
    SetRoutineGraphState: ($, { state }) => $.evolve({ routineGraphState: state }),
    ClickedToggleConnector: ($, { slug, name, category, description, enabled }) =>
      $.evolve({ busy: true, error: null }).run(
        Command.map(
          ToggleConnectorCommand.make({
            projectId: $.props.projectId,
            connectorSlug: slug,
            name,
            category,
            description,
            enabled
          }),
          (result) =>
            ProjectWorkspaceMessage.SettledAction({
              result,
              okNotice: enabled ? "Enabled" : "Disabled"
            })
        )
      ),
    UpdatedSettingsName: ($, { value }) => $.evolve({ settingsName: value }),
    UpdatedSettingsGoal: ($, { value }) => $.evolve({ settingsGoal: value }),
    UpdatedSettingsDescription: ($, { value }) => $.evolve({ settingsDescription: value }),
    UpdatedSettingsRepoInput: ($, { value }) => $.evolve({ settingsRepoInput: value }),
    AddedSettingsRepo: ($) => {
      const parsed = parseRepoSpec($.model.settingsRepoInput)
      if (!parsed) return $.evolve({ error: PROJECT_SECTION.invalidRepo })
      if ($.model.settingsRepos.some((r) => r.slug.toLowerCase() === parsed.slug.toLowerCase())) {
        return $.evolve({ settingsRepoInput: "", error: null })
      }
      return $.evolve({
        settingsRepos: [...$.model.settingsRepos, parsed],
        settingsRepoInput: "",
        error: null
      })
    },
    RemovedSettingsRepo: ($, { slug }) =>
      $.evolve({
        settingsRepos: $.model.settingsRepos.filter((r) => r.slug.toLowerCase() !== slug.toLowerCase())
      }),
    UpdatedSettingsVisibility: ($, { value }) =>
      $.evolve({ settingsVisibility: toVisibility(value) }),
    ToggledSettingsPaused: ($, { checked }) => $.evolve({ settingsPaused: checked }),
    ToggledSettingsPinned: ($, { checked }) => $.evolve({ settingsPinned: checked }),
    SubmittedSettings: ($, { project }) => {
      const name = $.model.settingsName.trim()
      if (name.length === 0) return $.evolve({ error: PROJECT_SECTION.nameRequired })
      const pendingRepo = parseRepoSpec($.model.settingsRepoInput)
      const repos =
        pendingRepo !== null &&
        !$.model.settingsRepos.some((r) => r.slug.toLowerCase() === pendingRepo.slug.toLowerCase())
          ? [...$.model.settingsRepos, pendingRepo]
          : [...$.model.settingsRepos]
      return $.evolve({ busy: true, error: null, notice: null }).run(
        Command.map(
          SaveProjectCommand.make({
            id: project.id,
            teamId: project.teamId,
            name,
            icon: project.icon,
            goal: $.model.settingsGoal.trim(),
            description: $.model.settingsDescription.trim(),
            repos,
            githubRepo: repos[0]?.slug ?? "",
            visibility: $.model.settingsVisibility,
            paused: $.model.settingsPaused,
            pinned: $.model.settingsPinned
          }),
          (result) => ProjectWorkspaceMessage.SettledSettings({ result })
        )
      )
    },
    SettledSettings: ($, { result }) =>
      result._tag === "Failed"
        ? $.evolve({ busy: false, error: result.message })
        : $.evolve({
            busy: false,
            settingsRepoInput: "",
            notice: PROJECT_SECTION.saved,
            refreshNonce: ++nextWorkspaceRefreshToken
          }),
    ClickedArchiveProject: ($, { archived }) =>
      $.evolve({ busy: true, error: null }).run(
        Command.map(
          ArchiveProjectCommand.make({ id: $.props.projectId, archived }),
          (result) => ProjectWorkspaceMessage.SettledArchiveProject({ result })
        )
      ),
    SettledArchiveProject: ($, { result }) =>
      result._tag === "Failed"
        ? $.evolve({ busy: false, error: result.message })
        : $.evolve({
            busy: false,
            notice: result.project.archived ? PROJECT_SECTION.archived : PROJECT_SECTION.restored,
            refreshNonce: ++nextWorkspaceRefreshToken
          }),
    RequestedDeleteProject: ($) => $.evolve({ confirmDelete: true }),
    CancelledDeleteProject: ($) => $.evolve({ confirmDelete: false }),
    ConfirmedDeleteProject: ($) =>
      $.evolve({ busy: true, confirmDelete: false, error: null }).run(
        Command.map(DeleteProjectCommand.make({ id: $.props.projectId }), (result) =>
          ProjectWorkspaceMessage.SettledDeleteProject({ result })
        )
      ),
    SettledDeleteProject: ($, { result }) =>
      result._tag === "Failed"
        ? $.evolve({ busy: false, error: result.message })
        : $.evolve({ busy: false }).run(
            Command.map(Router.push(AppRoute, AppRoute.Projects()), () => Component.noop)
          ),
    SettledAction: ($, { result, okNotice }) =>
      result._tag === "Failed"
        ? $.evolve({ busy: false, error: result.message })
        : $.evolve({
            busy: false,
            error: null,
            notice: okNotice,
            refreshNonce: ++nextWorkspaceRefreshToken
          })
  },
  view: (h, model) => {
    const props = h.props
    const teams = AsyncResult.isSuccess(h.queries.teams)
      ? h.queries.teams.value.teams.map((t) => ({ id: t.id, label: t.name }))
      : []
    const activeTeamId = model.localTeamTouched
      ? model.localTeamId
      : (props.activeTeamId ?? null)
    const balance = AsyncResult.isSuccess(h.queries.balance) ? h.queries.balance.value.balance : null
    const { creditsMicros } = resolveEffectiveCredits({
      accountBalance: balance,
      usageSummary: null,
      nowMs: Date.now()
    })
    const creditsLabel = formatUsdCredits(creditsMicros)

    const teamSwitcher = SidebarTeamSwitcher(h, {
      key: "project-workspace-team-switcher",
      teams,
      activeTeamId,
      onPickTeam: (teamId) => ProjectWorkspaceMessage.PickedTeam({ teamId }),
      onAction: (action: SidebarTeamAction) =>
        ProjectWorkspaceMessage.PickedTeamAction({ action }),
      testId: "dashboard-team-switcher"
    })

    const workspaceResult = h.queries.workspace
    const workspace = AsyncResult.isSuccess(workspaceResult) ? workspaceResult.value.workspace : null
    const workspaceWaiting =
      AsyncResult.isWaiting(workspaceResult) && !AsyncResult.isSuccess(workspaceResult)

    if (workspace === null) {
      const fallbackContent = workspaceWaiting
        ? h.div
            .class("oa-proj-inline-row")
            .attrs({ role: "status", "data-testid": "project-workspace-loading" })
            .children(
              RingGlyph(h, { state: "working", size: 12 }),
              h.span.class("oa-proj-subtitle").children(PROJECT_SECTION.loading)
            )
        : EmptyMessage(h, {
            title: PROJECT_SECTION.notFound,
            actions: ButtonLink(h, {
              href: "/projects",
              variant: "solid",
              color: "primary",
              size: "sm",
              children: PROJECT_SECTION.projects
            }),
            attrs: { "data-testid": "project-workspace-missing" }
          })

      return WorkspaceDashboard(h, {
        layout: "welcome",
        greetingLead: "",
        greetingName: "",
        summaryLead: "",
        summaryCountLine: "",
        sidebarOpen: props.sidebarOpen ?? model.sidebarOpen,
        activeNav: "projects",
        queueItems: [],
        projects: [],
        creditsLabel,
        teamSwitcher,
        content: fallbackContent,
        hideComposer: true,
        standalone: true,
        testId: "project-workspace-shell",
        onToggleSidebar: ProjectWorkspaceMessage.ToggledSidebar(),
        onOpenCommandPalette: ProjectWorkspaceMessage.OpenedCommandPalette(),
        onNewChat: ProjectWorkspaceMessage.StartedNewChat(),
        onSelectNav: (nav) => ProjectWorkspaceMessage.SelectedNav({ nav })
      })
    }

    const project = workspace.project
    const usage = workspace.usage
    const waitingThreads = workspace.threads.filter(
      (t) => t.triageState === "waiting_on_user" && (t.blockedQuestion ?? "").trim().length > 0
    )
    const availableWorkspaceModels = resolveReadyHostedModels(model.readyModelIds)
    const activeModelOption =
      availableWorkspaceModels.find((m) => m.id === model.selectedModel) ??
      availableWorkspaceModels[0] ??
      WORKSPACE_MODELS[0]!

    const tabs: ReadonlyArray<{
      readonly id: WorkspaceTab
      readonly label: string
      readonly count?: number | undefined
    }> = [
      { id: "overview", label: PROJECT_SECTION.overview },
      { id: "threads", label: PROJECT_SECTION.threads, count: workspace.threads.length },
      { id: "prs", label: PROJECT_SECTION.prs, count: workspace.pullRequests.length },
      { id: "context", label: PROJECT_SECTION.context, count: workspace.libraryItems.length },
      { id: "routines", label: PROJECT_SECTION.routines, count: workspace.routines.length },
      {
        id: "connectors",
        label: PROJECT_SECTION.connectors,
        count: workspace.connectors.filter((c) => c.enabled).length
      },
      { id: "settings", label: PROJECT_SECTION.settings }
    ]

    const renderThreadRow = (thread: ProjectThreadSummary) => {
      const progressText =
        thread.progressTotal > 0 ? `${thread.progressDone}/${thread.progressTotal}` : null
      const metaParts = [
        labelForTriage(thread.triageState),
        ...(thread.branchName.length > 0 ? [thread.branchName] : []),
        ...(progressText !== null ? [progressText] : [])
      ]
      const isResolved = thread.triageState === "resolved"
      return Row(h, {
        key: thread.conversationId,
        pair: { primary: thread.title, muted: metaParts.slice(0, 2).join(" · ") },
        ring: ringForTriage(thread.triageState),
        size: "settings",
        href: `/chat/${encodeURIComponent(thread.conversationId)}`,
        onSelect: ProjectWorkspaceMessage.OpenedConversation({
          conversationId: thread.conversationId
        }),
        testId: `project-thread-${thread.conversationId}`,
        control: h.div.class("oa-proj-row-actions").children(
          h.span.class("oa-proj-meta-muted").children(formatRelativeAge(thread.updatedAtMs)),
          Button(h, {
            variant: "ghost",
            color: "secondary",
            size: "xs",
            onClick: ProjectWorkspaceMessage.ClickedToggleThreadResolved({
              threadId: thread.conversationId,
              resolved: !isResolved
            }),
            children: isResolved ? PROJECT_SECTION.reopen : PROJECT_SECTION.resolve
          })
        )
      })
    }

    const overviewTab = h.div
      .class("oa-settings-stack")
      .attrs({ "data-testid": "project-tab-panel-overview" })
      .children(
        h.div.class("oa-proj-stats").children(
          h.div.class("oa-usage-stat-card").children(
            h.span.class("oa-usage-stat-label").children(PROJECT_SECTION.threads),
            h.span.class("oa-usage-stat-value").children(String(usage.totalThreads)),
            h.span
              .class("oa-usage-stat-sub")
              .children(`${usage.workingThreads} / ${usage.waitingThreads}`)
          ),
          h.div.class("oa-usage-stat-card").children(
            h.span.class("oa-usage-stat-label").children(PROJECT_SECTION.prs),
            h.span.class("oa-usage-stat-value").children(String(usage.openPrs)),
            h.span.class("oa-usage-stat-sub").children(String(usage.mergedPrs))
          ),
          h.div.class("oa-usage-stat-card").children(
            h.span.class("oa-usage-stat-label").children(PROJECT_SECTION.routines),
            h.span.class("oa-usage-stat-value").children(String(usage.activeRoutines)),
            h.span.class("oa-usage-stat-sub").children(String(workspace.routines.length))
          ),
          h.div.class("oa-usage-stat-card").children(
            h.span.class("oa-usage-stat-label").children(PROJECT_SECTION.connectors),
            h.span.class("oa-usage-stat-value").children(String(usage.connectedServices)),
            h.span.class("oa-usage-stat-sub").children(String(workspace.libraryItems.length))
          )
        ),
        OAComposer(h, {
          key: `project-coordinator-composer-${project.id}`,
          props: {
            editorEngine: "prosemirror",
            models: availableWorkspaceModels,
            model: activeModelOption.id,
            showModelPicker: availableWorkspaceModels.length > 0,
            running: model.busy,
            showModeSwitcher: false,
            showVoice: false,
            openagentsMode: "cloud",
            controlSize: "sm",
            showContextStrip: false,
            allowMultiModel: false,
            placeholder: PROJECT_SECTION.askCoordinator,
            ariaLabel: PROJECT_SECTION.coordinator,
            textareaTestId: "coordinator-composer-input",
            sendTestId: "coordinator-send-btn",
            testId: "project-coordinator-composer"
          },
          onEmit: {
            Submitted: ({ prompt }) => ProjectWorkspaceMessage.SubmittedCoordinator({ prompt }),
            SubmittedMultiModel: () => ProjectWorkspaceMessage.Noop(),
            RequestedTargetHandoff: () => ProjectWorkspaceMessage.Noop(),
            ChangedDraft: () => ProjectWorkspaceMessage.Noop(),
            Stopped: () => ProjectWorkspaceMessage.Noop(),
            ChangedModel: ({ model: nextModel }) =>
              ProjectWorkspaceMessage.ChangedModel({ model: nextModel }),
            ChangedEffort: () => ProjectWorkspaceMessage.Noop(),
            ChangedRuntimeMode: () => ProjectWorkspaceMessage.Noop(),
            ChangedOpenAgentsMode: () => ProjectWorkspaceMessage.Noop(),
            ChangedDispatchMode: () => ProjectWorkspaceMessage.Noop(),
            RequestedSendQueuedNow: () => ProjectWorkspaceMessage.Noop(),
            RequestedRemoveQueued: () => ProjectWorkspaceMessage.Noop(),
            SavedQueuedEdit: () => ProjectWorkspaceMessage.Noop(),
            ExecutedSlashCommand: () => ProjectWorkspaceMessage.Noop(),
            UpdatedStashEntries: () => ProjectWorkspaceMessage.Noop(),
            RequestedOpenEnvironments: () => ProjectWorkspaceMessage.Noop(),
            RequestedIngestUrl: () => ProjectWorkspaceMessage.Noop(),
            ToggledDictation: () => ProjectWorkspaceMessage.Noop(),
            ToggledLiveVoice: () => ProjectWorkspaceMessage.Noop(),
            StoppedVoice: () => ProjectWorkspaceMessage.Noop()
          }
        }),
        model.coordinatorSummary !== null
          ? Alert(h, {
              color: "info",
              variant: "soft",
              title: PROJECT_SECTION.coordinator,
              description: model.coordinatorSummary
            })
          : null,
        waitingThreads.length > 0
          ? SettingsSection(h, {
              key: "project-open-asks",
              title: PROJECT_SECTION.openAsks,
              rows: waitingThreads.map((t) =>
                h.div
                  .key(`ask-${t.conversationId}`)
                  .class("oa-proj-form")
                  .attrs({ "data-testid": `project-ask-${t.conversationId}` })
                  .children(
                    h.div.class("oa-proj-head").children(
                      h.span.class("oa-proj-subtitle").children(t.title),
                      Button(h, {
                        variant: "ghost",
                        color: "secondary",
                        size: "xs",
                        onClick: ProjectWorkspaceMessage.OpenedConversation({
                          conversationId: t.conversationId
                        }),
                        children: PROJECT_SECTION.open
                      })
                    ),
                    h.div.class("oa-proj-memory-box").children(t.blockedQuestion ?? ""),
                    h.div.class("oa-proj-inline-row").children(
                      h.div.class("oa-proj-ask-input").children(
                        Input(h, {
                          value: model.askDrafts[t.conversationId] ?? "",
                          placeholder: PROJECT_SECTION.reply,
                          size: "sm",
                          variant: "outline",
                          ariaLabel: PROJECT_SECTION.reply,
                          onInput: (value) =>
                            ProjectWorkspaceMessage.UpdatedAskDraft({
                              threadId: t.conversationId,
                              value
                            }),
                          onKeyDown: (evt) =>
                            evt.key === "Enter"
                              ? ProjectWorkspaceMessage.SubmittedAskReply({
                                  threadId: t.conversationId
                                })
                              : undefined
                        })
                      ),
                      Button(h, {
                        variant: "solid",
                        color: "primary",
                        size: "sm",
                        loading: model.busy,
                        onClick: ProjectWorkspaceMessage.SubmittedAskReply({
                          threadId: t.conversationId
                        }),
                        children: PROJECT_SECTION.send
                      })
                    )
                  )
              )
            })
          : null,
        project.repos.length > 0
          ? SettingsSection(h, {
              key: "project-repos",
              title: PROJECT_SECTION.repos,
              rows: project.repos.map((repo) =>
                SettingsRow(h, {
                  key: `repo-${repo.slug}`,
                  icon: "git-branch",
                  pair: {
                    primary: repo.slug,
                    muted: repo.ref || "main"
                  }
                })
              )
            })
          : null,
        workspace.activity.length > 0
          ? SettingsSection(h, {
              key: "project-activity",
              title: PROJECT_SECTION.activity,
              rows: workspace.activity.slice(0, 8).map((entry, idx) =>
                SettingsRow(h, {
                  key: `act-${entry.createdAtMs}-${idx}`,
                  pair: {
                    primary: entry.summary,
                    muted: formatRelativeAge(entry.createdAtMs)
                  }
                })
              )
            })
          : null
      )

    const threadNeedle = model.threadSearch.trim().toLowerCase()
    const visibleThreads = workspace.threads.filter(
      (t) =>
        threadNeedle.length === 0 ||
        t.title.toLowerCase().includes(threadNeedle) ||
        t.branchName.toLowerCase().includes(threadNeedle)
    )

    const threadsTab = h.div
      .class("oa-settings-stack")
      .attrs({ "data-testid": "project-tab-panel-threads" })
      .children(
        h.div.class("oa-proj-toolbar").children(
          h.div.class("oa-proj-search").children(
            Input(h, {
              value: model.threadSearch,
              placeholder: PROJECT_SECTION.filter,
              size: "sm",
              variant: "outline",
              ariaLabel: PROJECT_SECTION.filter,
              onInput: (value) => ProjectWorkspaceMessage.UpdatedThreadSearch({ value })
            })
          ),
          Button(h, {
            variant: "solid",
            color: "primary",
            size: "sm",
            attrs: { "data-testid": "project-new-thread-btn" },
            onClick: ProjectWorkspaceMessage.ToggledThreadForm({ open: !model.threadFormOpen }),
            children: [Icon(h, { name: "plus", size: 14 }), h.span(PROJECT_SECTION.newThread)]
          })
        ),
        model.threadFormOpen
          ? h.div
              .class("oa-proj-form")
              .attrs({ "data-testid": "project-new-thread-form" })
              .children(
                h.div.class("oa-proj-form-grid").children(
                  projectField(
                    h,
                    "Title",
                    Input(h, {
                      value: model.threadDraftTitle,
                      size: "sm",
                      variant: "outline",
                      testId: "thread-title-input",
                      onInput: (value) => ProjectWorkspaceMessage.UpdatedThreadTitle({ value })
                    })
                  ),
                  projectField(
                    h,
                    "Branch",
                    Input(h, {
                      value: model.threadDraftBranch,
                      size: "sm",
                      variant: "outline",
                      onInput: (value) => ProjectWorkspaceMessage.UpdatedThreadBranch({ value })
                    })
                  )
                ),
                projectField(
                  h,
                  "Prompt",
                  Textarea(h, {
                    value: model.threadDraftPrompt,
                    rows: 3,
                    attrs: { "data-testid": "thread-prompt-input" },
                    onInput: (value) => ProjectWorkspaceMessage.UpdatedThreadPrompt({ value })
                  })
                ),
                projectFormFooter(h, {
                  onCancel: ProjectWorkspaceMessage.ToggledThreadForm({ open: false }),
                  onSubmit: ProjectWorkspaceMessage.SubmittedNewThread(),
                  busy: model.busy,
                  submitLabel: PROJECT_SECTION.start,
                  submitTestId: "thread-spawn-submit-btn"
                })
              )
          : null,
        visibleThreads.length === 0
          ? EmptyMessage(h, {
              title: PROJECT_SECTION.noThreads,
              actions: Button(h, {
                variant: "solid",
                color: "primary",
                size: "sm",
                onClick: ProjectWorkspaceMessage.ToggledThreadForm({ open: true }),
                children: PROJECT_SECTION.newThread
              })
            })
          : RowList(h, {
              label: PROJECT_SECTION.threads,
              testId: "project-threads-list",
              children: visibleThreads.map(renderThreadRow)
            })
      )

    const activePanel =
      model.activeTab === "overview"
        ? overviewTab
        : model.activeTab === "threads"
          ? threadsTab
          : renderProjectWorkspaceSecondaryTab(h, model, workspace, project)

    const content = h.div
      .class("oa-settings-stack")
      .attrs({ "data-testid": "project-workspace-page" })
      .children(
        h.div.class("oa-proj-head").children(
          h.div.class("oa-proj-field").children(
            h.a
              .class("oa-proj-back-link")
              .attrs({ href: "/projects", "data-testid": "project-back-link" })
              .children(Icon(h, { name: "chevron-left", size: 14 }), h.span(PROJECT_SECTION.projects)),
            h.div.class("oa-proj-head-left").children(
              RingGlyph(h, {
                state: project.archived || project.paused ? "idle" : "active",
                size: 12
              }),
              h.h1.class("oa-proj-title").children(project.name)
            ),
            (project.goal ?? "").trim().length > 0
              ? h.p.class("oa-proj-subtitle").children(project.goal ?? "")
              : null
          ),
          h.div.class("oa-proj-actions").children(
            Button(h, {
              variant: "solid",
              color: "primary",
              size: "sm",
              onClick: ProjectWorkspaceMessage.SelectedTab({
                tab: "threads",
                openThreadForm: true
              }),
              children: [Icon(h, { name: "plus", size: 14 }), h.span(PROJECT_SECTION.newThread)]
            })
          )
        ),
        model.error !== null
          ? Alert(h, { color: "danger", variant: "soft", title: model.error })
          : null,
        model.notice !== null
          ? Alert(h, { color: "info", variant: "soft", title: model.notice })
          : null,
        h.div
          .class("oa-proj-tabs")
          .attrs({ role: "tablist", "aria-label": "Project sections" })
          .children(
            ...tabs.map((tab) =>
              Button(h, {
                key: tab.id,
                variant: "ghost",
                color: "secondary",
                size: "xs",
                className: "oa-proj-tab",
                attrs: {
                  role: "tab",
                  "aria-selected": model.activeTab === tab.id ? "true" : "false",
                  "data-active": model.activeTab === tab.id ? "true" : "false",
                  "data-testid": `project-tab-${tab.id}`
                },
                onClick: ProjectWorkspaceMessage.SelectedTab({
                  tab: tab.id,
                  ...(tab.id === "settings" ? { project } : {})
                }),
                children: [
                  h.span(tab.label),
                  tab.count !== undefined && tab.count > 0
                    ? h.span.class("oa-proj-tab-count").children(String(tab.count))
                    : null
                ]
              })
            )
          ),
        activePanel
      )

    return WorkspaceDashboard(h, {
      layout: "welcome",
      greetingLead: "",
      greetingName: "",
      summaryLead: "",
      summaryCountLine: "",
      sidebarOpen: props.sidebarOpen ?? model.sidebarOpen,
      activeNav: "projects",
      queueItems: [],
      projects: [],
      creditsLabel,
      teamSwitcher,
      content,
      hideComposer: true,
      standalone: true,
      testId: "project-workspace-shell",
      onToggleSidebar: ProjectWorkspaceMessage.ToggledSidebar(),
      onOpenCommandPalette: ProjectWorkspaceMessage.OpenedCommandPalette(),
      onNewChat: ProjectWorkspaceMessage.StartedNewChat(),
      onSelectNav: (nav) => ProjectWorkspaceMessage.SelectedNav({ nav })
    })
  }
})
