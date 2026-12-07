import { Command, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import {
  EnvironmentRepo,
  parseRepoSpec,
  repoDirName,
  SandboxEnvironment
} from "@openagentsinc/shared/environments.ts"
import {
  ProjectRecord,
  ProjectVisibility
} from "@openagentsinc/shared/teams-projects.ts"
import { isWebExtendedWorkspaceUiEnabled } from "@openagentsinc/shared/workspace-flags.ts"
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle
} from "@openagentsinc/ui/ai"
import { OA_DEFAULT_MODELS } from "@openagentsinc/ui/composer"
import {
  Icon,
  type IconName
} from "@openagentsinc/ui/icons"
import {
  Alert,
  Badge,
  Button,
  ButtonLink,
  EmptyMessage,
  Input,
  LoadingIndicator,
  Select,
  Switch,
  Textarea
} from "@openagentsinc/ui/primitives"
import {
  ArchiveProjectCommand,
  CommandAck,
  DeleteProjectCommand,
  SaveProjectAck,
  SaveProjectCommand
} from "../commands/SessionCommands.ts"
import {
  classifyWorkspaceQueryFailure,
  CloudAccessState,
  ProjectsQuery
} from "../queries/WorkspaceQueries.ts"

export const ProjectsSort = Schema.Literals(["updated", "created", "name"])
export type ProjectsSort = typeof ProjectsSort.Type

export const ProjectsPageProps = Schema.Struct({
  activeTeamId: Schema.NullOr(Schema.String),
  activeTeamName: Schema.NullOr(Schema.String),
  activeProjectId: Schema.NullOr(Schema.String),
  projects: Schema.Array(ProjectRecord),
  environments: Schema.Array(SandboxEnvironment),
  cachedRepos: Schema.Array(Schema.String),
  loading: Schema.optional(Schema.Boolean),
  cloudState: Schema.optional(CloudAccessState),
  cloudError: Schema.optional(Schema.NullOr(Schema.String))
})
export type ProjectsPageProps = typeof ProjectsPageProps.Type

export const ProjectsPageModel = Schema.Struct({
  editingId: Schema.NullOr(Schema.String),
  isNew: Schema.Boolean,
  showArchived: Schema.Boolean,
  searchQuery: Schema.String,
  sortBy: ProjectsSort,
  draftName: Schema.String,
  draftIcon: Schema.String,
  draftGoal: Schema.String,
  draftDescription: Schema.String,
  draftRepos: Schema.Array(EnvironmentRepo),
  repoInput: Schema.String,
  draftInstructions: Schema.String,
  draftEnvId: Schema.String,
  draftModel: Schema.String,
  draftVisibility: ProjectVisibility,
  draftPinned: Schema.Boolean,
  saving: Schema.Boolean,
  localRefresh: Schema.Number,
  error: Schema.NullOr(Schema.String),
  notice: Schema.NullOr(Schema.String)
})
export type ProjectsPageModel = typeof ProjectsPageModel.Type

export const ProjectsPageMessage = UiSchema.TaggedEnum({
  PickedProject: { projectId: Schema.NullOr(Schema.String) },
  ClickedOpenTeams: {},
  ToggledShowArchived: { checked: Schema.Boolean },
  UpdatedSearch: { value: Schema.String },
  PickedSort: { value: Schema.String },
  StartedNew: {},
  StartedEdit: { projectId: Schema.String },
  CancelledEdit: {},
  UpdatedName: { value: Schema.String },
  PickedIcon: { icon: Schema.String },
  UpdatedGoal: { value: Schema.String },
  UpdatedDescription: { value: Schema.String },
  UpdatedRepoInput: { value: Schema.String },
  AddedRepo: {},
  QuickAddedRepo: { slug: Schema.String },
  RemovedRepo: { slug: Schema.String },
  UpdatedInstructions: { value: Schema.String },
  UpdatedEnvId: { value: Schema.String },
  UpdatedModel: { value: Schema.String },
  UpdatedVisibility: { value: Schema.String },
  ToggledPinned: { checked: Schema.Boolean },
  ClickedSave: {},
  SettledSave: { result: SaveProjectAck },
  ClickedArchiveToggle: { projectId: Schema.String, archived: Schema.Boolean },
  SettledArchive: { result: SaveProjectAck },
  ClickedDelete: { projectId: Schema.String },
  SettledDelete: { result: CommandAck, projectId: Schema.String },
  ClickedSignIn: {},
  ClickedRetry: {}
})
export type ProjectsPageMessage = typeof ProjectsPageMessage.Type

export const ProjectsPageEmit = UiSchema.TaggedEnum({
  SelectedProject: { projectId: Schema.NullOr(Schema.String) },
  ChangedProjects: { selectProjectId: Schema.optional(Schema.NullOr(Schema.String)) },
  RequestedOpenTeams: {},
  RequestedSignIn: {},
  RequestedRetry: {}
})
export type ProjectsPageEmit = typeof ProjectsPageEmit.Type

const VISIBILITY_ITEMS = [
  { value: "private", label: "Private (only you)" },
  { value: "team", label: "Team (all team members)" },
  { value: "public", label: "Public (read-only links)" }
] as const

const SORT_ITEMS = [
  { value: "updated", label: "Recently updated" },
  { value: "created", label: "Recently created" },
  { value: "name", label: "Alphabetical (A–Z)" }
] as const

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

const safeProjectIcon = (raw: string | undefined): IconName =>
  raw && (PROJECT_ICONS as ReadonlyArray<string>).includes(raw)
    ? (raw as IconName)
    : "briefcase"

const toVisibility = (raw: string): ProjectVisibility =>
  raw === "team" || raw === "public" ? raw : "private"

const toSort = (raw: string): ProjectsSort =>
  raw === "created" || raw === "name" ? raw : "updated"

export const ProjectsPage = Html.component({
  name: "ProjectsPage",
  props: ProjectsPageProps,
  model: ProjectsPageModel,
  message: ProjectsPageMessage,
  events: ProjectsPageEmit,
  queries: {
    allProjects: {
      query: ProjectsQuery,
      args: ({ props, model }) =>
        model.showArchived
          ? {
            refresh: 1 + model.localRefresh,
            teamId: props.activeTeamId,
            includeArchived: true
          }
          : undefined
    }
  }
}).make({
  init: () => ({
    editingId: null,
    isNew: false,
    showArchived: false,
    searchQuery: "",
    sortBy: "updated" as const,
    draftName: "",
    draftIcon: "briefcase",
    draftGoal: "",
    draftDescription: "",
    draftRepos: [],
    repoInput: "",
    draftInstructions: "",
    draftEnvId: "__default__",
    draftModel: "__default__",
    draftVisibility: "private" as const,
    draftPinned: false,
    saving: false,
    localRefresh: 0,
    error: null,
    notice: null
  }),
  update: {
    PickedProject: ($, { projectId }) =>
      $.evolve({ error: null, notice: null }).emit(
        ProjectsPageEmit.SelectedProject({ projectId })
      ),

    ClickedOpenTeams: ($) => $.emit(ProjectsPageEmit.RequestedOpenTeams()),

    ClickedSignIn: ($) => $.emit(ProjectsPageEmit.RequestedSignIn()),

    ClickedRetry: ($) =>
      $.evolve({ localRefresh: $.model.localRefresh + 1, error: null }).emit(
        ProjectsPageEmit.RequestedRetry()
      ),

    ToggledShowArchived: ($, { checked }) =>
      $.evolve({ showArchived: checked, localRefresh: $.model.localRefresh + 1 }),

    UpdatedSearch: ($, { value }) => $.evolve({ searchQuery: value }),
    PickedSort: ($, { value }) => $.evolve({ sortBy: toSort(value) }),

    StartedNew: ($) =>
      $.evolve({
        editingId: null,
        isNew: true,
        draftName: "",
        draftIcon: "briefcase",
        draftGoal: "",
        draftDescription: "",
        draftRepos: [],
        repoInput: "",
        draftInstructions: "",
        draftEnvId: "__default__",
        draftModel: "__default__",
        draftVisibility: $.props.activeTeamId ? ("team" as const) : ("private" as const),
        draftPinned: false,
        error: null,
        notice: null
      }),

    StartedEdit: ($, { projectId }) => {
      const target = $.props.projects.find((p) => p.id === projectId)
      if (!target) return $.model
      const repos =
        target.repos.length > 0
          ? target.repos.map((r) => ({ ...r }))
          : target.githubRepo.length > 0
            ? [{ slug: target.githubRepo }]
            : []
      return $.evolve({
        editingId: target.id,
        isNew: false,
        draftName: target.name,
        draftIcon: target.icon || "briefcase",
        draftGoal: target.goal ?? "",
        draftDescription: target.description,
        draftRepos: repos,
        repoInput: "",
        draftInstructions: target.instructions,
        draftEnvId: target.defaultEnvironmentId ?? "__default__",
        draftModel: target.defaultModel ?? "__default__",
        draftVisibility: target.visibility,
        draftPinned: target.pinned,
        error: null,
        notice: null
      })
    },

    CancelledEdit: ($) =>
      $.evolve({
        editingId: null,
        isNew: false,
        repoInput: "",
        error: null,
        notice: null
      }),

    UpdatedName: ($, { value }) => $.evolve({ draftName: value, error: null }),
    PickedIcon: ($, { icon }) => $.evolve({ draftIcon: icon, error: null }),
    UpdatedGoal: ($, { value }) => $.evolve({ draftGoal: value.slice(0, 8000), error: null }),
    UpdatedDescription: ($, { value }) => $.evolve({ draftDescription: value, error: null }),
    UpdatedRepoInput: ($, { value }) => $.evolve({ repoInput: value, error: null }),
    UpdatedInstructions: ($, { value }) =>
      $.evolve({ draftInstructions: value.slice(0, 16000), error: null }),
    UpdatedEnvId: ($, { value }) => $.evolve({ draftEnvId: value, error: null }),
    UpdatedModel: ($, { value }) => $.evolve({ draftModel: value, error: null }),
    UpdatedVisibility: ($, { value }) =>
      $.evolve({ draftVisibility: toVisibility(value), error: null }),
    ToggledPinned: ($, { checked }) => $.evolve({ draftPinned: checked }),

    AddedRepo: ($) => {
      const parsed = parseRepoSpec($.model.repoInput)
      if (!parsed) {
        return $.evolve({
          error: "Enter a GitHub repo like owner/repo, owner/repo@branch, or a github.com URL."
        })
      }
      if ($.model.draftRepos.some((r) => r.slug.toLowerCase() === parsed.slug.toLowerCase())) {
        return $.evolve({ repoInput: "", error: `${parsed.slug} is already linked to this project.` })
      }
      if ($.model.draftRepos.length >= 8) {
        return $.evolve({ error: "Maximum 8 repositories per project." })
      }
      return $.evolve({
        draftRepos: [...$.model.draftRepos, parsed],
        repoInput: "",
        error: null
      })
    },

    QuickAddedRepo: ($, { slug }) => {
      if ($.model.draftRepos.some((r) => r.slug.toLowerCase() === slug.toLowerCase())) {
        return $.model
      }
      return $.evolve({
        draftRepos: [...$.model.draftRepos, { slug, ref: "main" }],
        error: null
      })
    },

    RemovedRepo: ($, { slug }) =>
      $.evolve({
        draftRepos: $.model.draftRepos.filter((r) => r.slug !== slug),
        error: null
      }),

    ClickedSave: ($) => {
      const name = $.model.draftName.trim()
      if (name.length === 0) {
        return $.evolve({ error: "Project name is required." })
      }
      let repos = [...$.model.draftRepos]
      if ($.model.repoInput.trim().length > 0) {
        const extra = parseRepoSpec($.model.repoInput)
        if (!extra) {
          return $.evolve({
            error: "Invalid repository spec — use owner/repo or clear the input."
          })
        }
        if (!repos.some((r) => r.slug.toLowerCase() === extra.slug.toLowerCase())) {
          repos = [...repos, extra]
        }
      }
      const defaultEnvironmentId =
        $.model.draftEnvId === "__default__" ? null : $.model.draftEnvId
      const defaultModel =
        $.model.draftModel === "__default__" ? null : $.model.draftModel
      return $.evolve({
        draftRepos: repos,
        repoInput: "",
        saving: true,
        error: null,
        notice: null
      }).run(
        Command.map(
          SaveProjectCommand.make({
            id: $.model.isNew ? undefined : ($.model.editingId ?? undefined),
            teamId: $.props.activeTeamId,
            name,
            icon: $.model.draftIcon,
            goal: $.model.draftGoal.trim(),
            description: $.model.draftDescription.trim(),
            githubRepo: repos[0]?.slug ?? "",
            repos,
            instructions: $.model.draftInstructions,
            defaultEnvironmentId,
            defaultModel,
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
      return $.evolve({
        saving: false,
        editingId: null,
        isNew: false,
        localRefresh: $.model.localRefresh + 1,
        error: null,
        notice: `Project "${result.project.name}" saved.`
      }).emit(ProjectsPageEmit.ChangedProjects({ selectProjectId: result.project.id }))
    },

    ClickedArchiveToggle: ($, { projectId, archived }) =>
      $.evolve({ saving: true, error: null, notice: null }).run(
        Command.map(
          ArchiveProjectCommand.make({ id: projectId, archived }),
          (result) => ProjectsPageMessage.SettledArchive({ result })
        )
      ),

    SettledArchive: ($, { result }) => {
      if (result._tag === "Failed") {
        return $.evolve({ saving: false, error: result.message })
      }
      const clearedActive =
        result.project.archived && $.props.activeProjectId === result.project.id
      return $.evolve({
        saving: false,
        localRefresh: $.model.localRefresh + 1,
        error: null,
        notice: result.project.archived
          ? `Archived project "${result.project.name}".`
          : `Restored project "${result.project.name}".`
      }).emit(
        ProjectsPageEmit.ChangedProjects({
          ...(clearedActive ? { selectProjectId: null } : {})
        })
      )
    },

    ClickedDelete: ($, { projectId }) =>
      $.evolve({ saving: true, error: null, notice: null }).run(
        Command.map(
          DeleteProjectCommand.make({ id: projectId }),
          (result) => ProjectsPageMessage.SettledDelete({ result, projectId })
        )
      ),

    SettledDelete: ($, { result, projectId }) => {
      if (result._tag === "Failed") {
        return $.evolve({ saving: false, error: result.message })
      }
      const clearedActive = $.props.activeProjectId === projectId
      return $.evolve({
        saving: false,
        editingId: null,
        isNew: false,
        localRefresh: $.model.localRefresh + 1,
        error: null,
        notice: "Project removed."
      }).emit(
        ProjectsPageEmit.ChangedProjects({
          ...(clearedActive ? { selectProjectId: null } : {})
        })
      )
    }
  },
  view: (h, model) => {
    const props = h.props
    const isEditing = model.isNew || model.editingId !== null
    const cachedLower = new Set(props.cachedRepos.map((s) => s.toLowerCase()))
    const rawProjects: ReadonlyArray<ProjectRecord> =
      model.showArchived && AsyncResult.isSuccess(h.queries.allProjects)
        ? h.queries.allProjects.value.projects
        : props.projects

    const needle = model.searchQuery.trim().toLowerCase()
    const filteredProjects = rawProjects
      .filter((p) => {
        if (needle.length === 0) return true
        return (
          p.name.toLowerCase().includes(needle) ||
          (p.goal ?? "").toLowerCase().includes(needle) ||
          p.description.toLowerCase().includes(needle) ||
          p.githubRepo.toLowerCase().includes(needle) ||
          p.repos.some((r) => r.slug.toLowerCase().includes(needle))
        )
      })
      .slice()
      .sort((a, b) => {
        if (a.pinned !== b.pinned) return a.pinned ? -1 : 1
        if (model.sortBy === "name") return a.name.localeCompare(b.name)
        if (model.sortBy === "created") return b.createdAtMs - a.createdAtMs
        return b.updatedAtMs - a.updatedAtMs
      })

    const envItems = [
      { value: "__default__", label: "Use workspace default" },
      ...props.environments.map((e) => ({ value: e.id, label: e.name }))
    ]
    const modelItems = [
      { value: "__default__", label: "Use workspace default" },
      ...OA_DEFAULT_MODELS.map((m) => ({ value: m.id, label: m.label }))
    ]
    const scopeLabel = props.activeTeamId
      ? `Team Projects · ${props.activeTeamName || props.activeTeamId}`
      : "Your Projects (Personal)"
    const archivedFailure =
      model.showArchived && AsyncResult.isFailure(h.queries.allProjects)
        ? classifyWorkspaceQueryFailure(h.queries.allProjects.cause)
        : null
    const effectiveCloudState: CloudAccessState =
      props.cloudState === "unauthenticated" || archivedFailure?.kind === "unauthenticated"
        ? "unauthenticated"
        : props.cloudState === "offline" || archivedFailure?.kind === "offline"
          ? "offline"
          : "ready"
    const effectiveCloudError = props.cloudError ?? archivedFailure?.message ?? null

    return h.main
      .attrs({ "data-testid": "projects-page" })
      .class("flex-1 overflow-y-auto px-4 py-6 sm:px-8 sm:py-8")
      .children(
        h.div.class("mx-auto flex w-full max-w-5xl flex-col gap-5").children(
          h.div.class("flex flex-wrap items-start justify-between gap-3").children(
            h.div.class("flex flex-col gap-1").children(
              h.h2.class("text-lg font-semibold text-primary").children("Projects"),
              h.p.class("text-xs text-secondary").children(
                isWebExtendedWorkspaceUiEnabled()
                  ? "Coordinate parallel branches, PRs, shared Library artifacts, scheduled Routines, Connectors, and persistent MEMORY.md."
                  : "Organize repositories, environments, and parallel agent threads by project."
              )
            ),
            isEditing
              ? Button(h, {
                color: "secondary",
                variant: "outline",
                size: "sm",
                onClick: ProjectsPageMessage.CancelledEdit(),
                children: [Icon(h, { name: "arrow-left", size: 13 }), h.span("Back to Projects")]
              })
              : effectiveCloudState === "unauthenticated"
                ? null
                : h.div.class("flex items-center gap-2").children(
                    ButtonLink(h, {
                      href: "/attention",
                      color: "secondary",
                      variant: "outline",
                      size: "sm",
                      attrs: { "data-testid": "projects-attention-inbox-link" },
                      children: [Icon(h, { name: "bell", size: 14 }), h.span("Attention Inbox")]
                    }),
                    Button(h, {
                      color: "primary",
                      variant: "solid",
                      size: "sm",
                      attrs: { "data-testid": "project-new-btn" },
                      onClick: ProjectsPageMessage.StartedNew(),
                      children: [Icon(h, { name: "folder-plus", size: 14 }), h.span("New Project")]
                    })
                  )
          ),

          h.div
            .class(
              "flex flex-wrap items-center justify-between gap-2.5 rounded-xl border border-subtle bg-surface-secondary px-4 py-3 text-xs"
            )
            .children(
              h.div.class("flex flex-wrap items-center gap-2").children(
                Icon(h, { name: props.activeTeamId ? "users" : "user", size: 14 }),
                h.span.class("font-medium text-primary").children(scopeLabel),
                Button(h, {
                  color: "secondary",
                  variant: "ghost",
                  size: "2xs",
                  attrs: { "data-testid": "projects-switch-team-btn" },
                  onClick: ProjectsPageMessage.ClickedOpenTeams(),
                  children: "Manage Teams"
                })
              ),
              !isEditing
                ? h.div.class("flex flex-wrap items-center gap-2").children(
                  h.div.class("w-44 sm:w-56").children(
                    Input(h, {
                      value: model.searchQuery,
                      placeholder: "Search projects…",
                      size: "xs",
                      clearable: true,
                      startAdornment: Icon(h, { name: "search", size: 12 }),
                      ariaLabel: "Search projects",
                      testId: "projects-search-input",
                      onInput: (value) => ProjectsPageMessage.UpdatedSearch({ value }),
                      onClear: ProjectsPageMessage.UpdatedSearch({ value: "" })
                    })
                  ),
                  h.div.class("w-40").children(
                    Select(h, {
                      key: "projects-sort-select",
                      props: {
                        value: model.sortBy,
                        items: [...SORT_ITEMS],
                        size: "xs",
                        block: true,
                        ariaLabel: "Sort projects",
                        testId: "projects-sort-select"
                      },
                      onEmit: {
                        Picked: ({ value }) => ProjectsPageMessage.PickedSort({ value })
                      }
                    })
                  ),
                  Switch(h, {
                    checked: model.showArchived,
                    label: "Archived",
                    testId: "project-show-archived-switch",
                    onCheckedChange: (checked) =>
                      ProjectsPageMessage.ToggledShowArchived({ checked })
                  })
                )
                : null
            ),

          model.error !== null
            ? Alert(h, { color: "danger", variant: "soft", description: model.error })
            : null,

          model.notice !== null
            ? Alert(h, { color: "success", variant: "soft", description: model.notice })
            : null,

          isEditing
            ? h.div
              .class("flex flex-col gap-4 rounded-xl border border-default bg-surface p-5")
              .children(
                h.span.class("text-sm font-medium text-primary").children(
                  model.isNew ? "New Project" : "Edit Project"
                ),

                h.div.class("grid grid-cols-1 gap-3 sm:grid-cols-2").children(
                  h.div.class("flex flex-col gap-1.5").children(
                    h.span.class("text-xs font-medium text-secondary").children("Project Name"),
                    Input(h, {
                      value: model.draftName,
                      placeholder: "e.g. OpenAgents Web Control Plane",
                      size: "sm",
                      ariaLabel: "Project name",
                      testId: "project-name-input",
                      onInput: (value) => ProjectsPageMessage.UpdatedName({ value })
                    })
                  ),
                  h.div.class("flex flex-col gap-1.5").children(
                    h.span.class("text-xs font-medium text-secondary").children("Visibility"),
                    Select(h, {
                      key: "project-visibility-select",
                      props: {
                        value: model.draftVisibility,
                        items: [...VISIBILITY_ITEMS],
                        size: "sm",
                        block: true,
                        ariaLabel: "Project visibility",
                        testId: "project-visibility-select"
                      },
                      onEmit: {
                        Picked: ({ value }) => ProjectsPageMessage.UpdatedVisibility({ value })
                      }
                    })
                  )
                ),

                h.div.class("flex flex-col gap-1.5").children(
                  h.span.class("text-xs font-medium text-secondary").children("Project Icon"),
                  h.div.class("flex flex-wrap items-center gap-1.5").children(
                    ...PROJECT_ICONS.map((iconName) =>
                      Button(h, {
                        key: iconName,
                        color: model.draftIcon === iconName ? "primary" : "secondary",
                        variant: model.draftIcon === iconName ? "soft" : "outline",
                        size: "xs",
                        uniform: true,
                        attrs: { "aria-label": `Select icon ${iconName}` },
                        onClick: ProjectsPageMessage.PickedIcon({ icon: iconName }),
                        children: Icon(h, { name: iconName, size: 14 })
                      })
                    )
                  )
                ),

                h.div.class("flex flex-col gap-1.5").children(
                  h.div.class("flex items-center justify-between gap-2").children(
                    h.span.class("text-xs font-medium text-secondary").children("Goal"),
                    h.span.class("font-mono text-[11px] text-tertiary").children(
                      `${model.draftGoal.length} / 8,000`
                    )
                  ),
                  Textarea(h, {
                    value: model.draftGoal,
                    placeholder:
                      "What are you trying to build or accomplish? Shared across the Coordinator and every spawned thread.",
                    rows: 3,
                    maxRows: 8,
                    autoResize: true,
                    size: "sm",
                    attrs: {
                      "aria-label": "Project goal",
                      "data-testid": "project-goal-input"
                    },
                    onInput: (value) => ProjectsPageMessage.UpdatedGoal({ value })
                  })
                ),

                h.div.class("flex flex-col gap-1.5").children(
                  h.span.class("text-xs font-medium text-secondary").children("Short Summary"),
                  Input(h, {
                    value: model.draftDescription,
                    placeholder: "Optional one-line subtitle shown on project cards",
                    size: "sm",
                    ariaLabel: "Project description",
                    testId: "project-description-input",
                    onInput: (value) => ProjectsPageMessage.UpdatedDescription({ value })
                  })
                ),

                h.div.class("flex flex-col gap-2").children(
                  h.span.class("text-xs font-medium text-secondary").children(
                    "Linked GitHub Repositories"
                  ),
                  model.draftRepos.length > 0
                    ? h.div.class("flex flex-col gap-1.5").children(
                      ...model.draftRepos.map((repo) => {
                        const warm = cachedLower.has(repo.slug.toLowerCase())
                        const dir = repoDirName(repo)
                        return h.div
                          .key(repo.slug)
                          .class(
                            "flex items-center justify-between gap-2 rounded-lg border border-subtle bg-surface-secondary px-3 py-1.5 text-xs"
                          )
                          .children(
                            h.div.class("flex min-w-0 flex-wrap items-center gap-2").children(
                              Icon(h, { name: "git-branch", size: 13 }),
                              h.span.class("truncate font-mono text-primary").children(repo.slug),
                              h.span.class("font-mono text-tertiary").children(`→ ./${dir}`),
                              warm
                                ? Badge(h, {
                                  color: "success",
                                  variant: "soft",
                                  size: "sm",
                                  children: "instant"
                                })
                                : null
                            ),
                            Button(h, {
                              color: "secondary",
                              variant: "ghost",
                              size: "2xs",
                              uniform: true,
                              attrs: { "aria-label": `Remove ${repo.slug}` },
                              onClick: ProjectsPageMessage.RemovedRepo({ slug: repo.slug }),
                              children: Icon(h, { name: "x", size: 12 })
                            })
                          )
                      })
                    )
                    : null,
                  h.div.class("flex items-center gap-2").children(
                    h.div.class("flex-1").children(
                      Input(h, {
                        value: model.repoInput,
                        placeholder: "owner/repo or owner/repo@branch",
                        size: "sm",
                        ariaLabel: "Add repository",
                        testId: "project-repo-input",
                        onInput: (value) => ProjectsPageMessage.UpdatedRepoInput({ value }),
                        onKeyDown: ({ key }) =>
                          key === "Enter" ? ProjectsPageMessage.AddedRepo() : undefined
                      })
                    ),
                    Button(h, {
                      color: "secondary",
                      variant: "outline",
                      size: "sm",
                      attrs: { "data-testid": "project-add-repo-btn" },
                      onClick: ProjectsPageMessage.AddedRepo(),
                      children: [Icon(h, { name: "plus", size: 13 }), h.span("Add")]
                    })
                  ),
                  props.cachedRepos.length > 0
                    ? h.div.class("flex flex-wrap items-center gap-1.5").children(
                      h.span.class("text-[11px] text-tertiary").children("Quick add:"),
                      ...props.cachedRepos.slice(0, 4).map((slug) =>
                        Button(h, {
                          key: slug,
                          color: "secondary",
                          variant: "soft",
                          size: "2xs",
                          onClick: ProjectsPageMessage.QuickAddedRepo({ slug }),
                          children: slug
                        })
                      )
                    )
                    : null
                ),

                h.div.class("flex flex-col gap-1.5").children(
                  h.span.class("text-xs font-medium text-secondary").children(
                    "Project Instructions (applied automatically to the Coordinator and all threads)"
                  ),
                  Textarea(h, {
                    value: model.draftInstructions,
                    placeholder:
                      "Architecture rules, coding standards, test commands, or conventions for agents working in this project…",
                    rows: 4,
                    maxRows: 10,
                    autoResize: true,
                    size: "sm",
                    attrs: {
                      "aria-label": "Project instructions",
                      "data-testid": "project-instructions-input"
                    },
                    onInput: (value) => ProjectsPageMessage.UpdatedInstructions({ value })
                  })
                ),

                h.div.class("grid grid-cols-1 gap-3 sm:grid-cols-2").children(
                  h.div.class("flex flex-col gap-1.5").children(
                    h.span.class("text-xs font-medium text-secondary").children("Default Environment"),
                    Select(h, {
                      key: "project-env-select",
                      props: {
                        value: model.draftEnvId,
                        items: envItems,
                        size: "sm",
                        block: true,
                        ariaLabel: "Default environment",
                        testId: "project-env-select"
                      },
                      onEmit: {
                        Picked: ({ value }) => ProjectsPageMessage.UpdatedEnvId({ value })
                      }
                    })
                  ),
                  h.div.class("flex flex-col gap-1.5").children(
                    h.span.class("text-xs font-medium text-secondary").children("Default Model"),
                    Select(h, {
                      key: "project-model-select",
                      props: {
                        value: model.draftModel,
                        items: modelItems,
                        size: "sm",
                        block: true,
                        ariaLabel: "Default model",
                        testId: "project-model-select"
                      },
                      onEmit: {
                        Picked: ({ value }) => ProjectsPageMessage.UpdatedModel({ value })
                      }
                    })
                  )
                ),

                h.div.class("flex items-center justify-between gap-2 pt-1").children(
                  Switch(h, {
                    checked: model.draftPinned,
                    label: "Pin project to top",
                    testId: "project-pinned-switch",
                    onCheckedChange: (checked) => ProjectsPageMessage.ToggledPinned({ checked })
                  }),
                  h.div.class("flex items-center gap-2").children(
                    Button(h, {
                      color: "secondary",
                      variant: "ghost",
                      size: "sm",
                      onClick: ProjectsPageMessage.CancelledEdit(),
                      children: "Cancel"
                    }),
                    Button(h, {
                      color: "primary",
                      variant: "solid",
                      size: "sm",
                      loading: model.saving,
                      attrs: { "data-testid": "project-save-btn" },
                      onClick: ProjectsPageMessage.ClickedSave(),
                      children: model.isNew ? "Create Project" : "Save Project"
                    })
                  )
                )
              )
            : h.div.class("flex flex-col gap-3").children(
              props.activeProjectId !== null
                ? Item(h, {
                  variant: "default",
                  attrs: { "data-testid": "project-card-all" }
                }).children(
                  ItemMedia(h, { icon: "layers", size: 15 }),
                  ItemContent(h, [
                    ItemTitle(h, "All Sessions"),
                    ItemDescription(
                      h,
                      "Clear the active project filter and view all workspace sessions."
                    )
                  ]),
                  ItemActions(h, [
                    Button(h, {
                      color: "secondary",
                      variant: "outline",
                      size: "xs",
                      attrs: { "data-testid": "project-clear-filter-btn" },
                      onClick: ProjectsPageMessage.PickedProject({ projectId: null }),
                      children: "Show All"
                    })
                  ])
                )
                : null,

              filteredProjects.length === 0
                ? props.loading === true
                  ? h.div
                      .attrs({ "data-testid": "projects-loading-state" })
                      .class("flex items-center justify-center py-12")
                      .children(LoadingIndicator(h, { size: 18, label: "Loading projects" }))
                  : effectiveCloudState === "unauthenticated"
                  ? EmptyMessage(h, {
                    icon: "briefcase",
                    title: "Sign in to use Projects",
                    description:
                      "Sign in to OpenAgents Cloud to sync projects, parallel branches, PRs, Library artifacts, Routines, and Connectors. Local chat stays available offline.",
                    actions: Button(h, {
                      color: "primary",
                      variant: "solid",
                      size: "sm",
                      attrs: { "data-testid": "projects-signin-btn" },
                      onClick: ProjectsPageMessage.ClickedSignIn(),
                      children: "Sign in"
                    }),
                    attrs: { "data-testid": "projects-signin-state" }
                  })
                  : effectiveCloudState === "offline"
                    ? EmptyMessage(h, {
                      icon: "briefcase",
                      title: "Projects unavailable offline",
                      description:
                        effectiveCloudError ||
                        "Unable to reach OpenAgents Cloud. Your local workspace chats remain available offline.",
                      actions: Button(h, {
                        color: "secondary",
                        variant: "outline",
                        size: "sm",
                        attrs: { "data-testid": "projects-retry-btn" },
                        onClick: ProjectsPageMessage.ClickedRetry(),
                        children: "Retry"
                      }),
                      attrs: { "data-testid": "projects-offline-state" }
                    })
                    : EmptyMessage(h, {
                      icon: "briefcase",
                      title:
                        needle.length > 0
                          ? "No projects match your search"
                          : "What do you want to work on?",
                      description:
                        needle.length > 0
                          ? "Try a different search keyword or clear your filter."
                          : "Start a project to coordinate parallel branches, review cross-repo PRs, share Library artifacts, schedule Routines, and maintain persistent MEMORY.md.",
                      actions: Button(h, {
                        color: "primary",
                        variant: "solid",
                        size: "sm",
                        onClick: ProjectsPageMessage.StartedNew(),
                        children: [Icon(h, { name: "folder-plus", size: 14 }), h.span("Create Project")]
                      })
                    })
                : h.div.class("grid grid-cols-1 gap-3 md:grid-cols-2").children(
                  ...filteredProjects.map((project) => {
                    const isActive = project.id === props.activeProjectId
                    const repoList =
                      project.repos.length > 0
                        ? project.repos
                        : project.githubRepo.length > 0
                          ? [{ slug: project.githubRepo }]
                          : []
                    const blurb =
                      (project.goal ?? "").trim() ||
                      project.description.trim() ||
                      project.instructions.trim()
                    return h.div
                      .key(project.id)
                      .attrs({ "data-testid": `project-card-${project.id}` })
                      .class(
                        isActive
                          ? "flex flex-col justify-between gap-3 rounded-xl border border-strong bg-surface-elevated p-4 transition-colors"
                          : "flex flex-col justify-between gap-3 rounded-xl border border-subtle bg-surface p-4 transition-colors hover:border-default"
                      )
                      .children(
                        h.div.class("flex flex-col gap-2").children(
                          h.div.class("flex items-start justify-between gap-2").children(
                            h.div.class("flex min-w-0 items-center gap-2").children(
                              h.div.class("flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-subtle bg-surface-secondary").children(
                                Icon(h, { name: safeProjectIcon(project.icon), size: 15 })
                              ),
                              h.div.class("flex min-w-0 flex-col").children(
                                h.span.class("truncate text-sm font-semibold text-primary").children(
                                  project.name
                                ),
                                h.span.class("text-[11px] text-tertiary").children(
                                  `Coord: ${project.coordinatorEffort ?? "low"} · Threads: ${project.threadEffort ?? "medium"} · max ${project.maxConcurrentThreads ?? 5}`
                                )
                              )
                            ),
                            h.div.class("flex shrink-0 flex-wrap items-center gap-1").children(
                              project.paused
                                ? Badge(h, {
                                  color: "warning",
                                  variant: "soft",
                                  size: "sm",
                                  children: "Paused"
                                })
                                : null,
                              isActive
                                ? Badge(h, {
                                  color: "success",
                                  variant: "soft",
                                  size: "sm",
                                  pill: true,
                                  children: "Active"
                                })
                                : null,
                              project.pinned
                                ? Badge(h, {
                                  color: "info",
                                  variant: "soft",
                                  size: "sm",
                                  children: "Pinned"
                                })
                                : null,
                              project.archived
                                ? Badge(h, {
                                  color: "warning",
                                  variant: "soft",
                                  size: "sm",
                                  children: "Archived"
                                })
                                : null,
                              Badge(h, {
                                color: "secondary",
                                variant: "outline",
                                size: "sm",
                                children: project.visibility
                              })
                            )
                          ),
                          blurb.length > 0
                            ? h.p.class("line-clamp-2 text-xs text-secondary").children(blurb.slice(0, 180))
                            : null,
                          repoList.length > 0
                            ? h.div.class("flex flex-wrap items-center gap-1.5 pt-0.5").children(
                              ...repoList.map((r) =>
                                Badge(h, {
                                  color: cachedLower.has(r.slug.toLowerCase())
                                    ? "info"
                                    : "secondary",
                                  variant: "soft",
                                  size: "sm",
                                  className: "font-mono",
                                  children: r.slug
                                })
                              )
                            )
                            : null
                        ),
                        h.div.class("flex flex-wrap items-center justify-between gap-2 border-t border-subtle pt-2.5").children(
                          Button(h, {
                            color: "primary",
                            variant: "soft",
                            size: "xs",
                            attrs: { "data-testid": `project-use-${project.id}` },
                            onClick: ProjectsPageMessage.PickedProject({ projectId: project.id }),
                            children: [h.span("Open Workspace"), Icon(h, { name: "chevron-right", size: 12 })]
                          }),
                          h.div.class("flex items-center gap-1").children(
                            project.visibility === "public"
                              ? ButtonLink(h, {
                                href:
                                  props.activeTeamName?.trim().toLowerCase() === "openagents"
                                    ? `/openagents/${encodeURIComponent(project.slug)}`
                                    : "/p",
                                color: "secondary",
                                variant: "ghost",
                                size: "xs",
                                attrs: { "data-testid": `project-public-link-${project.id}` },
                                children: [Icon(h, { name: "globe", size: 12 }), "Public"]
                              })
                              : null,
                            Button(h, {
                              color: "secondary",
                              variant: "ghost",
                              size: "xs",
                              attrs: { "data-testid": `project-edit-${project.id}` },
                              onClick: ProjectsPageMessage.StartedEdit({ projectId: project.id }),
                              children: "Edit"
                            }),
                            Button(h, {
                              color: "secondary",
                              variant: "ghost",
                              size: "xs",
                              loading: model.saving,
                              attrs: { "data-testid": `project-archive-${project.id}` },
                              onClick: ProjectsPageMessage.ClickedArchiveToggle({
                                projectId: project.id,
                                archived: !project.archived
                              }),
                              children: project.archived ? "Restore" : "Archive"
                            }),
                            Button(h, {
                              color: "secondary",
                              variant: "ghost",
                              size: "xs",
                              uniform: true,
                              loading: model.saving,
                              attrs: {
                                "aria-label": `Delete ${project.name}`,
                                "data-testid": `project-delete-${project.id}`
                              },
                              onClick: ProjectsPageMessage.ClickedDelete({ projectId: project.id }),
                              children: Icon(h, { name: "trash", size: 13 })
                            })
                          )
                        )
                      )
                  })
                )
            )
        )
      )
  }
})
