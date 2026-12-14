import { Schema, Stream } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Command, Component, Router, Subscription, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { formatUsdCredits, resolveEffectiveCredits } from "@openagentsinc/shared/credits.ts"
import { EnvironmentRepo, parseRepoSpec } from "@openagentsinc/shared/environments.ts"
import { AppRoute } from "@openagentsinc/shared/routes.ts"
import { ProjectRecord, ProjectVisibility } from "@openagentsinc/shared/teams-projects.ts"
import {
  Alert,
  Button,
  EmptyMessage,
  Icon,
  type IconName,
  Input,
  RingGlyph,
  Row,
  RowList,
  Select,
  SidebarTeamSwitcher,
  Switch,
  Textarea,
  WorkspaceDashboard,
  type SidebarTeamAction
} from "@openagentsinc/ui"
import {
  ArchiveProjectCommand,
  CommandAck,
  DeleteProjectCommand,
  SaveProjectAck,
  SaveProjectCommand
} from "../commands/SessionCommands.ts"
import {
  AccountBalancesQuery,
  EnvironmentsQuery,
  ProjectsQuery,
  TeamsQuery
} from "../queries/WorkspaceQueries.ts"
import {
  formatRelativeAge,
  PROJECT_SECTION,
  PROJECT_VISIBILITY_OPTIONS,
  projectField,
  projectFormFooter
} from "./projectUiShared.ts"

const ProjectsSort = Schema.Literals(["updated", "created", "name"])
type ProjectsSort = typeof ProjectsSort.Type

const PROJECT_ICONS: ReadonlyArray<IconName> = [
  "briefcase",
  "folder",
  "code",
  "terminal",
  "sparkles",
  "layers",
  "globe",
  "database",
  "bot",
  "activity"
]

const SORT_OPTIONS = [
  { value: "updated", label: "Updated" },
  { value: "created", label: "Created" },
  { value: "name", label: "Name" }
] as const

const safeProjectIcon = (raw: string | undefined): IconName =>
  raw && (PROJECT_ICONS as ReadonlyArray<string>).includes(raw)
    ? (raw as IconName)
    : "briefcase"

const toVisibility = (raw: string): ProjectVisibility =>
  raw === "team" || raw === "public" ? raw : "private"

const toSort = (raw: string): ProjectsSort =>
  raw === "created" || raw === "name" ? raw : "updated"

let nextProjectsRefreshToken = 1

export const ProjectsPageProps = Schema.Struct({
  signedIn: Schema.optional(Schema.Boolean),
  sidebarOpen: Schema.optional(Schema.Boolean),
  activeTeamId: Schema.optional(Schema.NullOr(Schema.String)),
  userName: Schema.optional(Schema.String),
  userEmail: Schema.optional(Schema.String)
})

const ProjectsPageModel = Schema.Struct({
  sidebarOpen: Schema.Boolean,
  localTeamId: Schema.NullOr(Schema.String),
  localTeamTouched: Schema.Boolean,
  refreshNonce: Schema.Number,
  searchQuery: Schema.String,
  sortBy: ProjectsSort,
  showArchived: Schema.Boolean,
  formOpen: Schema.Boolean,
  editingId: Schema.NullOr(Schema.String),
  draftName: Schema.String,
  draftIcon: Schema.String,
  draftGoal: Schema.String,
  draftDescription: Schema.String,
  draftInstructions: Schema.String,
  draftRepos: Schema.Array(EnvironmentRepo),
  repoInput: Schema.String,
  draftEnvId: Schema.String,
  draftVisibility: ProjectVisibility,
  draftPinned: Schema.Boolean,
  saving: Schema.Boolean,
  confirmDeleteId: Schema.NullOr(Schema.String),
  error: Schema.NullOr(Schema.String),
  notice: Schema.NullOr(Schema.String)
})

const ProjectsPageMessage = UiSchema.TaggedEnum({
  Noop: {},
  ToggledSidebar: {},
  OpenedCommandPalette: {},
  SelectedNav: {
    nav: Schema.Literals(["home", "projects", "playground", "api-keys", "usage", "billing"])
  },
  StartedNewChat: {},
  PickedTeam: { teamId: Schema.NullOr(Schema.String) },
  PickedTeamAction: { action: Schema.Literals(["settings", "teams", "sign-out"]) },
  MountedRefresh: {},
  UpdatedSearch: { value: Schema.String },
  PickedSort: { value: Schema.String },
  ToggledShowArchived: { checked: Schema.Boolean },
  OpenedProject: { projectId: Schema.String },
  StartedNew: {},
  StartedEdit: { project: ProjectRecord },
  CancelledForm: {},
  UpdatedName: { value: Schema.String },
  PickedIcon: { icon: Schema.String },
  UpdatedGoal: { value: Schema.String },
  UpdatedDescription: { value: Schema.String },
  UpdatedInstructions: { value: Schema.String },
  UpdatedRepoInput: { value: Schema.String },
  AddedRepo: {},
  QuickAddedRepo: { slug: Schema.String },
  RemovedRepo: { slug: Schema.String },
  UpdatedEnvId: { value: Schema.String },
  UpdatedVisibility: { value: Schema.String },
  ToggledPinned: { checked: Schema.Boolean },
  SubmittedSave: {},
  SettledSave: { result: SaveProjectAck },
  ClickedArchive: { projectId: Schema.String, archived: Schema.Boolean },
  SettledArchive: { result: SaveProjectAck },
  RequestedDelete: { projectId: Schema.String },
  CancelledDelete: {},
  ConfirmedDelete: { projectId: Schema.String },
  SettledDelete: { result: CommandAck, projectId: Schema.String }
})

const ProjectsPageEmit = UiSchema.TaggedEnum({
  ToggledSidebar: {},
  OpenedCommandPalette: {},
  SelectedTeam: { teamId: Schema.NullOr(Schema.String) },
  OpenedTeams: {},
  OpenedSettings: {},
  RequestedSignOut: {}
})

export const ProjectsPage = Html.component({
  name: "ProjectsPage",
  props: ProjectsPageProps,
  model: ProjectsPageModel,
  message: ProjectsPageMessage,
  events: ProjectsPageEmit,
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
    environments: {
      query: EnvironmentsQuery,
      args: ({ model, props }) =>
        props.signedIn === true
          ? {
              refresh: model.refreshNonce,
              teamId: model.localTeamTouched ? model.localTeamId : (props.activeTeamId ?? null)
            }
          : undefined
    },
    projects: {
      query: ProjectsQuery,
      args: ({ model, props }) =>
        props.signedIn === true
          ? {
              refresh: model.refreshNonce,
              teamId: model.localTeamTouched ? model.localTeamId : (props.activeTeamId ?? null),
              includeArchived: model.showArchived
            }
          : undefined
    }
  }
}).make({
  init: ({ props }) => ({
    sidebarOpen: props.sidebarOpen ?? true,
    localTeamId: props.activeTeamId ?? null,
    localTeamTouched: false,
    refreshNonce: 0,
    searchQuery: "",
    sortBy: "updated" as const,
    showArchived: false,
    formOpen: false,
    editingId: null,
    draftName: "",
    draftIcon: "briefcase",
    draftGoal: "",
    draftDescription: "",
    draftInstructions: "",
    draftRepos: [],
    repoInput: "",
    draftEnvId: "",
    draftVisibility: "private" as const,
    draftPinned: false,
    saving: false,
    confirmDeleteId: null,
    error: null,
    notice: null
  }),
  subscriptions: ({ model, props }) => {
    if (typeof window === "undefined" || props.signedIn !== true || model.refreshNonce > 0) {
      return []
    }
    return [
      Subscription.make(
        "projects/mount-refresh",
        Stream.make(ProjectsPageMessage.MountedRefresh())
      )
    ]
  },
  update: {
    Noop: ($) => $.model,
    ToggledSidebar: ($) =>
      $.evolve({ sidebarOpen: !$.model.sidebarOpen }).emit(ProjectsPageEmit.ToggledSidebar()),
    OpenedCommandPalette: ($) => $.emit(ProjectsPageEmit.OpenedCommandPalette()),
    SelectedNav: ($, { nav }) => {
      if (nav === "projects") {
        return $.evolve({ refreshNonce: ++nextProjectsRefreshToken })
      }
      const target =
        nav === "home"
          ? AppRoute.Home()
          : nav === "playground"
            ? AppRoute.Playground()
            : nav === "api-keys"
              ? AppRoute.SettingsApiKeys()
              : nav === "usage"
                ? AppRoute.SettingsUsage()
                : AppRoute.SettingsBilling()
      return $.run(Command.map(Router.push(AppRoute, target), () => Component.noop))
    },
    StartedNewChat: ($) =>
      $.run(Command.map(Router.push(AppRoute, AppRoute.Home()), () => Component.noop)),
    PickedTeam: ($, { teamId }) =>
      $.evolve({
        localTeamId: teamId,
        localTeamTouched: true,
        refreshNonce: ++nextProjectsRefreshToken,
        formOpen: false,
        editingId: null,
        error: null,
        notice: null
      }).emit(ProjectsPageEmit.SelectedTeam({ teamId })),
    PickedTeamAction: ($, { action }) => {
      if (action === "settings") {
        return $.emit(ProjectsPageEmit.OpenedSettings()).run(
          Command.map(Router.push(AppRoute, AppRoute.Settings()), () => Component.noop)
        )
      }
      if (action === "teams") {
        return $.emit(ProjectsPageEmit.OpenedTeams())
      }
      return $.emit(ProjectsPageEmit.RequestedSignOut())
    },
    MountedRefresh: ($) => $.evolve({ refreshNonce: ++nextProjectsRefreshToken }),
    UpdatedSearch: ($, { value }) => $.evolve({ searchQuery: value }),
    PickedSort: ($, { value }) => $.evolve({ sortBy: toSort(value) }),
    ToggledShowArchived: ($, { checked }) =>
      $.evolve({
        showArchived: checked,
        refreshNonce: ++nextProjectsRefreshToken
      }),
    OpenedProject: ($, { projectId }) =>
      $.run(
        Command.map(
          Router.push(AppRoute, AppRoute.ProjectWorkspace({ params: { id: projectId } })),
          () => Component.noop
        )
      ),
    StartedNew: ($) => {
      const activeTeamId = $.model.localTeamTouched
        ? $.model.localTeamId
        : ($.props.activeTeamId ?? null)
      return $.evolve({
        formOpen: true,
        editingId: null,
        draftName: "",
        draftIcon: "briefcase",
        draftGoal: "",
        draftDescription: "",
        draftInstructions: "",
        draftRepos: [],
        repoInput: "",
        draftEnvId: "",
        draftVisibility: activeTeamId !== null ? ("team" as const) : ("private" as const),
        draftPinned: false,
        error: null,
        notice: null
      })
    },
    StartedEdit: ($, { project }) =>
      $.evolve({
        formOpen: true,
        editingId: project.id,
        draftName: project.name,
        draftIcon: safeProjectIcon(project.icon),
        draftGoal: project.goal ?? "",
        draftDescription: project.description ?? "",
        draftInstructions: project.instructions ?? "",
        draftRepos: [...project.repos],
        repoInput: "",
        draftEnvId: project.defaultEnvironmentId ?? "",
        draftVisibility: project.visibility,
        draftPinned: project.pinned,
        error: null,
        notice: null
      }),
    CancelledForm: ($) =>
      $.evolve({
        formOpen: false,
        editingId: null,
        error: null
      }),
    UpdatedName: ($, { value }) => $.evolve({ draftName: value }),
    PickedIcon: ($, { icon }) => $.evolve({ draftIcon: safeProjectIcon(icon) }),
    UpdatedGoal: ($, { value }) => $.evolve({ draftGoal: value }),
    UpdatedDescription: ($, { value }) => $.evolve({ draftDescription: value }),
    UpdatedInstructions: ($, { value }) => $.evolve({ draftInstructions: value }),
    UpdatedRepoInput: ($, { value }) => $.evolve({ repoInput: value }),
    AddedRepo: ($) => {
      const parsed = parseRepoSpec($.model.repoInput)
      if (!parsed) {
        return $.evolve({ error: PROJECT_SECTION.invalidRepo })
      }
      if ($.model.draftRepos.some((r) => r.slug.toLowerCase() === parsed.slug.toLowerCase())) {
        return $.evolve({ repoInput: "", error: null })
      }
      return $.evolve({
        draftRepos: [...$.model.draftRepos, parsed],
        repoInput: "",
        error: null
      })
    },
    QuickAddedRepo: ($, { slug }) => {
      const parsed = parseRepoSpec(slug)
      if (!parsed) return $.model
      if ($.model.draftRepos.some((r) => r.slug.toLowerCase() === parsed.slug.toLowerCase())) {
        return $.model
      }
      return $.evolve({
        draftRepos: [...$.model.draftRepos, parsed],
        error: null
      })
    },
    RemovedRepo: ($, { slug }) =>
      $.evolve({
        draftRepos: $.model.draftRepos.filter((r) => r.slug.toLowerCase() !== slug.toLowerCase())
      }),
    UpdatedEnvId: ($, { value }) => $.evolve({ draftEnvId: value }),
    UpdatedVisibility: ($, { value }) => $.evolve({ draftVisibility: toVisibility(value) }),
    ToggledPinned: ($, { checked }) => $.evolve({ draftPinned: checked }),
    SubmittedSave: ($) => {
      const name = $.model.draftName.trim()
      if (name.length === 0) {
        return $.evolve({ error: PROJECT_SECTION.nameRequired })
      }
      const pendingRepo = parseRepoSpec($.model.repoInput)
      const repos =
        pendingRepo !== null &&
        !$.model.draftRepos.some((r) => r.slug.toLowerCase() === pendingRepo.slug.toLowerCase())
          ? [...$.model.draftRepos, pendingRepo]
          : [...$.model.draftRepos]
      const activeTeamId = $.model.localTeamTouched
        ? $.model.localTeamId
        : ($.props.activeTeamId ?? null)
      return $.evolve({ saving: true, error: null, notice: null }).run(
        Command.map(
          SaveProjectCommand.make({
            ...($.model.editingId !== null ? { id: $.model.editingId } : {}),
            teamId: activeTeamId,
            name,
            icon: $.model.draftIcon,
            goal: $.model.draftGoal.trim(),
            description: $.model.draftDescription.trim(),
            instructions: $.model.draftInstructions.trim(),
            repos,
            githubRepo: repos[0]?.slug ?? "",
            defaultEnvironmentId: $.model.draftEnvId.trim().length > 0 ? $.model.draftEnvId.trim() : null,
            visibility: $.model.draftVisibility,
            pinned: $.model.draftPinned
          }),
          (result) => ProjectsPageMessage.SettledSave({ result })
        )
      )
    },
    SettledSave: ($, { result }) => {
      if (result._tag === "Failed") {
        return $.evolve({ saving: false, error: result.message })
      }
      const wasNew = $.model.editingId === null
      const savedId = result.project.id
      const next = $.evolve({
        saving: false,
        formOpen: false,
        editingId: null,
        repoInput: "",
        error: null,
        notice: null,
        refreshNonce: ++nextProjectsRefreshToken
      })
      return wasNew
        ? next.run(
            Command.map(
              Router.push(AppRoute, AppRoute.ProjectWorkspace({ params: { id: savedId } })),
              () => Component.noop
            )
          )
        : next
    },
    ClickedArchive: ($, { projectId, archived }) =>
      $.evolve({ error: null, notice: null }).run(
        Command.map(ArchiveProjectCommand.make({ id: projectId, archived }), (result) =>
          ProjectsPageMessage.SettledArchive({ result })
        )
      ),
    SettledArchive: ($, { result }) =>
      result._tag === "Failed"
        ? $.evolve({ error: result.message })
        : $.evolve({
            notice: null,
            refreshNonce: ++nextProjectsRefreshToken
          }),
    RequestedDelete: ($, { projectId }) => $.evolve({ confirmDeleteId: projectId }),
    CancelledDelete: ($) => $.evolve({ confirmDeleteId: null }),
    ConfirmedDelete: ($, { projectId }) =>
      $.evolve({ confirmDeleteId: null, error: null, notice: null }).run(
        Command.map(DeleteProjectCommand.make({ id: projectId }), (result) =>
          ProjectsPageMessage.SettledDelete({ result, projectId })
        )
      ),
    SettledDelete: ($, { result }) =>
      result._tag === "Failed"
        ? $.evolve({ error: result.message })
        : $.evolve({
            notice: null,
            refreshNonce: ++nextProjectsRefreshToken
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
    const activeTeamName =
      activeTeamId !== null
        ? (teams.find((t) => t.id === activeTeamId)?.label ?? null)
        : null
    const balance = AsyncResult.isSuccess(h.queries.balance) ? h.queries.balance.value.balance : null
    const { creditsMicros } = resolveEffectiveCredits({
      accountBalance: balance,
      usageSummary: null,
      nowMs: Date.now()
    })
    const creditsLabel = formatUsdCredits(creditsMicros)

    const environments = AsyncResult.isSuccess(h.queries.environments)
      ? h.queries.environments.value.environments
      : []
    const envRepoSuggestions = Array.from(
      new Set(
        environments.flatMap((env) => env.repos.map((r) => r.slug)).filter((slug) => slug.length > 0)
      )
    )
    const projectsLoading =
      AsyncResult.isWaiting(h.queries.projects) && !AsyncResult.isSuccess(h.queries.projects)
    const projectsError = AsyncResult.isFailure(h.queries.projects)
      ? "Unable to load projects"
      : null
    const rawProjects = AsyncResult.isSuccess(h.queries.projects)
      ? h.queries.projects.value.projects
      : []

    const needle = model.searchQuery.trim().toLowerCase()
    const filteredProjects = rawProjects
      .filter((p) => {
        if (!model.showArchived && p.archived) return false
        if (needle.length === 0) return true
        return (
          p.name.toLowerCase().includes(needle) ||
          (p.goal ?? "").toLowerCase().includes(needle) ||
          p.description.toLowerCase().includes(needle) ||
          p.repos.some((r) => r.slug.toLowerCase().includes(needle))
        )
      })
      .sort((a, b) => {
        if (a.pinned !== b.pinned) return a.pinned ? -1 : 1
        if (model.sortBy === "name") return a.name.localeCompare(b.name)
        if (model.sortBy === "created") return b.createdAtMs - a.createdAtMs
        return b.updatedAtMs - a.updatedAtMs
      })

    const teamSwitcher = SidebarTeamSwitcher(h, {
      key: "projects-team-switcher",
      teams,
      activeTeamId,
      onPickTeam: (teamId) => ProjectsPageMessage.PickedTeam({ teamId }),
      onAction: (action: SidebarTeamAction) => ProjectsPageMessage.PickedTeamAction({ action }),
      testId: "dashboard-team-switcher"
    })

    const formView = model.formOpen
      ? h.div
          .class("oa-proj-form")
          .attrs({ "data-testid": "project-form" })
          .children(
            h.div.class("oa-proj-head").children(
              h.span.class("oa-proj-subtitle").children(
                model.editingId !== null ? PROJECT_SECTION.editProject : PROJECT_SECTION.newProject
              ),
              Button(h, {
                variant: "ghost",
                color: "secondary",
                size: "xs",
                onClick: ProjectsPageMessage.CancelledForm(),
                children: PROJECT_SECTION.cancel
              })
            ),
            h.div.class("oa-proj-form-grid").children(
              projectField(
                h,
                "Name",
                Input(h, {
                  value: model.draftName,
                  size: "sm",
                  variant: "outline",
                  testId: "project-name-input",
                  onInput: (value) => ProjectsPageMessage.UpdatedName({ value })
                })
              ),
              projectField(
                h,
                "Visibility",
                Select(h, {
                  key: "project-visibility-select",
                  props: {
                    value: model.draftVisibility,
                    items: [...PROJECT_VISIBILITY_OPTIONS],
                    size: "sm",
                    testId: "project-visibility-select"
                  },
                  onEmit: {
                    Picked: ({ value }) => ProjectsPageMessage.UpdatedVisibility({ value })
                  }
                })
              )
            ),
            projectField(
              h,
              "Goal",
              Input(h, {
                value: model.draftGoal,
                size: "sm",
                variant: "outline",
                testId: "project-goal-input",
                onInput: (value) => ProjectsPageMessage.UpdatedGoal({ value })
              })
            ),
            h.div.class("oa-proj-field").children(
              h.span.class("oa-proj-field-label").children(PROJECT_SECTION.repos),
              model.draftRepos.length > 0
                ? h.div.class("oa-proj-repo-chips").children(
                    ...model.draftRepos.map((repo) =>
                      h.span.key(repo.slug).class("oa-proj-chip").children(
                        Icon(h, { name: "git-branch", size: 14 }),
                        h.span(repo.slug),
                        Button(h, {
                          variant: "ghost",
                          color: "secondary",
                          size: "xs",
                          attrs: { "aria-label": `Remove ${repo.slug}` },
                          onClick: ProjectsPageMessage.RemovedRepo({ slug: repo.slug }),
                          children: Icon(h, { name: "x", size: 14 })
                        })
                      )
                    )
                  )
                : null,
              h.div.class("oa-proj-inline-row").children(
                h.div.class("oa-proj-search").children(
                  Input(h, {
                    value: model.repoInput,
                    placeholder: "owner/repo",
                    size: "sm",
                    variant: "outline",
                    testId: "project-repo-input",
                    onInput: (value) => ProjectsPageMessage.UpdatedRepoInput({ value }),
                    onKeyDown: (evt) =>
                      evt.key === "Enter" ? ProjectsPageMessage.AddedRepo() : undefined
                  })
                ),
                Button(h, {
                  variant: "outline",
                  color: "secondary",
                  size: "sm",
                  attrs: { "data-testid": "project-add-repo-btn" },
                  onClick: ProjectsPageMessage.AddedRepo(),
                  children: PROJECT_SECTION.add
                })
              ),
              envRepoSuggestions.length > 0
                ? h.div.class("oa-proj-repo-chips").children(
                    ...envRepoSuggestions.slice(0, 5).map((slug) =>
                      Button(h, {
                        key: `quick-repo-${slug}`,
                        variant: "ghost",
                        color: "secondary",
                        size: "xs",
                        onClick: ProjectsPageMessage.QuickAddedRepo({ slug }),
                        children: `+ ${slug}`
                      })
                    )
                  )
                : null
            ),
            projectField(
              h,
              "Instructions",
              Textarea(h, {
                value: model.draftInstructions,
                rows: 3,
                attrs: { "data-testid": "project-instructions-input" },
                onInput: (value) => ProjectsPageMessage.UpdatedInstructions({ value })
              })
            ),
            h.div.class("oa-proj-form-grid").children(
              h.div.class("oa-proj-field").children(
                h.span.class("oa-proj-field-label").children("Icon"),
                h.div.class("oa-proj-icon-row").children(
                  ...PROJECT_ICONS.map((iconName) =>
                    Button(h, {
                      key: iconName,
                      variant: "ghost",
                      color: "secondary",
                      size: "xs",
                      className: "oa-proj-icon-btn",
                      attrs: {
                        "aria-label": iconName,
                        "data-selected": model.draftIcon === iconName ? "true" : "false"
                      },
                      onClick: ProjectsPageMessage.PickedIcon({ icon: iconName }),
                      children: Icon(h, { name: iconName, size: 14 })
                    })
                  )
                )
              ),
              projectField(
                h,
                "Environment",
                Select(h, {
                  key: "project-env-select",
                  props: {
                    value: model.draftEnvId,
                    items: [
                      { value: "", label: "Auto" },
                      ...environments.map((env) => ({ value: env.id, label: env.name }))
                    ],
                    size: "sm"
                  },
                  onEmit: {
                    Picked: ({ value }) => ProjectsPageMessage.UpdatedEnvId({ value })
                  }
                })
              )
            ),
            projectFormFooter(h, {
              onCancel: ProjectsPageMessage.CancelledForm(),
              onSubmit: ProjectsPageMessage.SubmittedSave(),
              busy: model.saving,
              submitTestId: "project-save-btn",
              leading: [
                h.div.class("oa-proj-inline-row").children(
                  Switch(h, {
                    checked: model.draftPinned,
                    onCheckedChange: (checked) => ProjectsPageMessage.ToggledPinned({ checked })
                  }),
                  h.span.class("oa-proj-meta-muted").children(PROJECT_SECTION.pinned)
                )
              ]
            })
          )
      : null

    const listBody = projectsLoading && rawProjects.length === 0
      ? h.div
          .class("oa-proj-inline-row")
          .attrs({ role: "status", "data-testid": "projects-loading-state" })
          .children(
            RingGlyph(h, { state: "working", size: 12 }),
            h.span.class("oa-proj-subtitle").children(PROJECT_SECTION.loading)
          )
      : filteredProjects.length === 0
        ? EmptyMessage(h, {
            title: needle.length > 0 ? PROJECT_SECTION.noMatches : PROJECT_SECTION.noProjects,
            actions: Button(h, {
              variant: "solid",
              color: "primary",
              size: "sm",
              attrs: { "data-testid": "projects-empty-new-btn" },
              onClick: ProjectsPageMessage.StartedNew(),
              children: PROJECT_SECTION.newProject
            }),
            attrs: { "data-testid": "projects-empty-state" }
          })
        : RowList(h, {
            label: PROJECT_SECTION.projects,
            testId: "projects-list",
            children: filteredProjects.map((project) => {
              const firstRepo = project.repos[0]?.slug ?? project.githubRepo ?? ""
              const repoSuffix =
                project.repos.length > 1
                  ? `${firstRepo} +${project.repos.length - 1}`
                  : firstRepo
              const primaryMeta =
                repoSuffix.length > 0
                  ? repoSuffix
                  : project.archived
                    ? "Archived"
                    : project.paused
                      ? "Paused"
                      : project.visibility
              const metaLine = `${primaryMeta} · ${formatRelativeAge(project.updatedAtMs)}`
              const confirmingDelete = model.confirmDeleteId === project.id
              return Row(h, {
                key: project.id,
                pair: { primary: project.name, muted: metaLine },
                ring: {
                  state: project.archived || project.paused ? "idle" : "active"
                },
                size: "settings",
                href: `/projects/${encodeURIComponent(project.id)}`,
                onSelect: ProjectsPageMessage.OpenedProject({ projectId: project.id }),
                testId: `project-card-${project.id}`,
                control: h.div.class("oa-proj-row-actions").children(
                  confirmingDelete
                    ? [
                        Button(h, {
                          variant: "solid",
                          color: "danger",
                          size: "xs",
                          attrs: { "data-testid": `project-confirm-delete-${project.id}` },
                          onClick: ProjectsPageMessage.ConfirmedDelete({ projectId: project.id }),
                          children: PROJECT_SECTION.delete
                        }),
                        Button(h, {
                          variant: "ghost",
                          color: "secondary",
                          size: "xs",
                          onClick: ProjectsPageMessage.CancelledDelete(),
                          children: PROJECT_SECTION.cancel
                        })
                      ]
                    : [
                        Button(h, {
                          variant: "ghost",
                          color: "secondary",
                          size: "xs",
                          attrs: { "data-testid": `project-edit-${project.id}` },
                          onClick: ProjectsPageMessage.StartedEdit({ project }),
                          children: PROJECT_SECTION.edit
                        }),
                        Button(h, {
                          variant: "ghost",
                          color: "secondary",
                          size: "xs",
                          attrs: { "data-testid": `project-archive-${project.id}` },
                          onClick: ProjectsPageMessage.ClickedArchive({
                            projectId: project.id,
                            archived: !project.archived
                          }),
                          children: project.archived ? PROJECT_SECTION.restore : PROJECT_SECTION.archive
                        }),
                        Button(h, {
                          variant: "ghost",
                          color: "secondary",
                          size: "xs",
                          attrs: {
                            "aria-label": `Delete ${project.name}`,
                            "data-testid": `project-delete-${project.id}`
                          },
                          onClick: ProjectsPageMessage.RequestedDelete({ projectId: project.id }),
                          children: Icon(h, { name: "trash", size: 14 })
                        })
                      ]
                )
              })
            })
          })

    const content = h.div
      .class("oa-settings-stack")
      .attrs({ "data-testid": "projects-page" })
      .children(
        h.div.class("oa-proj-head").children(
          h.div.class("oa-proj-head-left").children(
            h.h1.class("oa-proj-title").children(PROJECT_SECTION.projects),
            activeTeamName !== null
              ? h.span.class("oa-proj-subtitle").children(activeTeamName)
              : null
          ),
          h.div.class("oa-proj-actions").children(
            Button(h, {
              variant: "solid",
              color: "primary",
              size: "sm",
              attrs: { "data-testid": "project-new-btn" },
              onClick: ProjectsPageMessage.StartedNew(),
              children: [Icon(h, { name: "plus", size: 14 }), h.span(PROJECT_SECTION.newProject)]
            })
          )
        ),
        (model.error ?? projectsError) !== null
          ? Alert(h, {
              color: "danger",
              variant: "soft",
              title: (model.error ?? projectsError)!
            })
          : null,
        model.notice !== null
          ? Alert(h, { color: "info", variant: "soft", title: model.notice })
          : null,
        formView,
        h.div.class("oa-proj-toolbar").children(
          h.div.class("oa-proj-search").children(
            Input(h, {
              value: model.searchQuery,
              placeholder: PROJECT_SECTION.search,
              size: "sm",
              variant: "outline",
              ariaLabel: "Search",
              testId: "projects-search-input",
              onInput: (value) => ProjectsPageMessage.UpdatedSearch({ value })
            })
          ),
          Select(h, {
            key: "projects-sort-select",
            props: {
              value: model.sortBy,
              items: [...SORT_OPTIONS],
              size: "sm",
              ariaLabel: "Sort",
              testId: "projects-sort-select"
            },
            onEmit: {
              Picked: ({ value }) => ProjectsPageMessage.PickedSort({ value })
            }
          }),
          h.div.class("oa-proj-inline-row").children(
            Switch(h, {
              checked: model.showArchived,
              testId: "project-show-archived-switch",
              onCheckedChange: (checked) => ProjectsPageMessage.ToggledShowArchived({ checked })
            }),
            h.span.class("oa-proj-meta-muted").children(PROJECT_SECTION.archived)
          )
        ),
        listBody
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
      testId: "projects-shell",
      onToggleSidebar: ProjectsPageMessage.ToggledSidebar(),
      onOpenCommandPalette: ProjectsPageMessage.OpenedCommandPalette(),
      onNewChat: ProjectsPageMessage.StartedNewChat(),
      onSelectNav: (nav) => ProjectsPageMessage.SelectedNav({ nav })
    })
  }
})
