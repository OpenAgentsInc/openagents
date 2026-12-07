import { Command, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import {
  EnvironmentRepo,
  parseRepoSpec,
  SandboxEnvironment
} from "@openagentsinc/shared/environments.ts"
import {
  ProjectRecord,
  type ProjectThreadSummary,
  ProjectVisibility
} from "@openagentsinc/shared/teams-projects.ts"
import { OA_DEFAULT_MODELS } from "@openagentsinc/ui/composer"
import {
  Icon,
  type IconName
} from "@openagentsinc/ui/icons"
import {
  Advanced,
  RingGlyph,
  type RingGlyphOptions,
  Row,
  RowList,
  type UiSlot,
  WordSwitcher
} from "@openagentsinc/ui"
import { type ProjectRowItem, ProjectRows, ProjectTriage } from "@openagentsinc/ui/workbench"
import {
  Alert,
  Button,
  ButtonLink,
  EmptyMessage,
  Input,
  Select,
  Switch,
  Textarea
} from "@openagentsinc/ui/primitives"
import {
  ArchiveProjectCommand,
  CommandAck,
  DeleteProjectCommand,
  NavigateLocationCommand,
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
  advancedOpen: Schema.Boolean,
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
  ToggledAdvanced: { open: Schema.Boolean },
  ClickedOpenPublic: { projectId: Schema.String },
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
  { value: "private", label: "Private" },
  { value: "team", label: "Team" },
  { value: "public", label: "Public" }
] as const

const SORT_ITEMS = [
  { value: "updated", label: "Updated" },
  { value: "created", label: "Created" },
  { value: "name", label: "Name" }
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

const projectPublicHref = (slug: string, teamName: string | null): string =>
  teamName?.trim().toLowerCase() === "openagents"
    ? `/openagents/${encodeURIComponent(slug)}`
    : "/p"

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
    advancedOpen: false,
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
        advancedOpen: false,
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
        advancedOpen: false,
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
    ToggledAdvanced: ($, { open }) => $.evolve({ advancedOpen: open }),

    ClickedOpenPublic: ($, { projectId }) => {
      const target = $.props.projects.find((p) => p.id === projectId)
      return target === undefined
        ? $.model
        : $.run(
          NavigateLocationCommand.make({
            href: projectPublicHref(target.slug, $.props.activeTeamName)
          })
        )
    },

    AddedRepo: ($) => {
      const parsed = parseRepoSpec($.model.repoInput)
      if (!parsed) {
        return $.evolve({
          error: "Enter a repo like owner/repo."
        })
      }
      if ($.model.draftRepos.some((r) => r.slug.toLowerCase() === parsed.slug.toLowerCase())) {
        return $.evolve({ repoInput: "", error: `${parsed.slug} is already linked.` })
      }
      if ($.model.draftRepos.length >= 8) {
        return $.evolve({ error: "A project holds at most 8 repos." })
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
        return $.evolve({ error: "Name the project." })
      }
      let repos = [...$.model.draftRepos]
      if ($.model.repoInput.trim().length > 0) {
        const extra = parseRepoSpec($.model.repoInput)
        if (!extra) {
          return $.evolve({
            error: "Enter a repo like owner/repo, or clear the field."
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
      { value: "__default__", label: "Default" },
      ...props.environments.map((e) => ({ value: e.id, label: e.name }))
    ]
    const modelItems = [
      { value: "__default__", label: "Default" },
      ...OA_DEFAULT_MODELS.map((m) => ({ value: m.id, label: m.label }))
    ]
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

    const rowItems: ReadonlyArray<ProjectRowItem> = filteredProjects.map((project) => ({
      id: project.id,
      name: project.name,
      current: project.id === props.activeProjectId,
      paused: project.paused === true,
      archived: project.archived,
      repos:
        project.repos.length > 0
          ? project.repos.map((r) => r.slug)
          : project.githubRepo.length > 0
            ? [project.githubRepo]
            : [],
      publicHref:
        project.visibility === "public"
          ? projectPublicHref(project.slug, props.activeTeamName)
          : null
    }))

    const field = (label: string, control: UiSlot<ProjectsPageMessage>) =>
      h.label.class("flex flex-col gap-1.5").children(
        h.span.class("text-xs text-secondary").children(label),
        control
      )

    const form = () =>
      h.div
        .class("flex flex-col gap-4")
        .attrs({ "data-testid": "project-form" })
        .children(
          field(
            "Name",
            Input(h, {
              value: model.draftName,
              placeholder: "Web control plane",
              size: "sm",
              ariaLabel: "Project name",
              testId: "project-name-input",
              onInput: (value) => ProjectsPageMessage.UpdatedName({ value })
            })
          ),
          field(
            "Goal",
            Textarea(h, {
              value: model.draftGoal,
              placeholder: "What should this build?",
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
            h.span.class("text-xs text-secondary").children("Repos"),
            model.draftRepos.length > 0
              ? RowList(h, {
                label: "Linked repos",
                children: model.draftRepos.map((repo) =>
                  Row(h, {
                    key: repo.slug,
                    ring: cachedLower.has(repo.slug.toLowerCase())
                      ? { state: "semantic", tone: "ok", label: "Cached" }
                      : { state: "idle", label: "Linked" },
                    label: repo.slug,
                    control: Button(h, {
                      color: "secondary",
                      variant: "ghost",
                      size: "2xs",
                      uniform: true,
                      attrs: { "aria-label": `Remove ${repo.slug}` },
                      onClick: ProjectsPageMessage.RemovedRepo({ slug: repo.slug }),
                      children: Icon(h, { name: "x", size: 12 })
                    })
                  })
                )
              })
              : null,
            h.div.class("flex items-center gap-2").children(
              h.div.class("flex-1").children(
                Input(h, {
                  value: model.repoInput,
                  placeholder: "owner/repo",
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
                ...props.cachedRepos.slice(0, 4).map((slug) =>
                  Button(h, {
                    key: slug,
                    color: "secondary",
                    variant: "ghost",
                    size: "2xs",
                    onClick: ProjectsPageMessage.QuickAddedRepo({ slug }),
                    children: [Icon(h, { name: "plus", size: 12 }), h.span(slug)]
                  })
                )
              )
              : null
          ),
          Advanced(h, {
            key: "project-form-advanced",
            open: model.advancedOpen,
            testId: "project-form-advanced",
            onOpenChange: (open) => ProjectsPageMessage.ToggledAdvanced({ open }),
            children: h.div.class("flex flex-col gap-4 pt-3").children(
              field(
                "Summary",
                Input(h, {
                  value: model.draftDescription,
                  placeholder: "One line",
                  size: "sm",
                  ariaLabel: "Project description",
                  testId: "project-description-input",
                  onInput: (value) => ProjectsPageMessage.UpdatedDescription({ value })
                })
              ),
              field(
                "Instructions",
                Textarea(h, {
                  value: model.draftInstructions,
                  placeholder: "Rules for every agent",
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
              h.div.class("flex flex-col gap-1.5").children(
                h.span.class("text-xs text-secondary").children("Icon"),
                h.div.class("flex flex-wrap items-center gap-1.5").children(
                  ...PROJECT_ICONS.map((iconName) =>
                    Button(h, {
                      key: iconName,
                      color: "secondary",
                      variant: model.draftIcon === iconName ? "outline" : "ghost",
                      size: "xs",
                      uniform: true,
                      selected: model.draftIcon === iconName,
                      attrs: { "aria-label": `Select icon ${iconName}` },
                      onClick: ProjectsPageMessage.PickedIcon({ icon: iconName }),
                      children: Icon(h, { name: safeProjectIcon(iconName), size: 14 })
                    })
                  )
                )
              ),
              h.div.class("grid grid-cols-1 gap-3 sm:grid-cols-3").children(
                h.div.class("flex flex-col gap-1.5").children(
                  h.span.class("text-xs text-secondary").children("Visibility"),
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
                ),
                h.div.class("flex flex-col gap-1.5").children(
                  h.span.class("text-xs text-secondary").children("Environment"),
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
                  h.span.class("text-xs text-secondary").children("Model"),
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
              Switch(h, {
                checked: model.draftPinned,
                label: "Pin to top",
                testId: "project-pinned-switch",
                onCheckedChange: (checked) => ProjectsPageMessage.ToggledPinned({ checked })
              })
            )
          }),
          h.div.class("flex items-center justify-end gap-2 pt-1").children(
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
              children: model.isNew ? "Create" : "Save"
            })
          )
        )

    const empty = () =>
      props.loading === true
        ? h.div
          .attrs({ "data-testid": "projects-loading-state" })
          .class("flex items-center justify-center py-12")
          .children(RingGlyph(h, { state: "working", size: 14, label: "Loading projects" }))
        : effectiveCloudState === "unauthenticated"
        ? EmptyMessage(h, {
          title: "Logged out",
          actions: Button(h, {
            color: "primary",
            variant: "solid",
            size: "sm",
            attrs: { "data-testid": "projects-signin-btn" },
            onClick: ProjectsPageMessage.ClickedSignIn(),
            children: "Log in"
          }),
          attrs: { "data-testid": "projects-signin-state" }
        })
        : effectiveCloudState === "offline"
        ? h.div
          .class("flex flex-col items-center gap-3 py-10")
          .attrs({ "data-testid": "projects-offline-state" })
          .children(
            Alert(h, {
              color: "danger",
              variant: "soft",
              description: effectiveCloudError || "We can't reach your projects."
            }),
            Button(h, {
              color: "secondary",
              variant: "outline",
              size: "sm",
              attrs: { "data-testid": "projects-retry-btn" },
              onClick: ProjectsPageMessage.ClickedRetry(),
              children: "Retry"
            })
          )
        : EmptyMessage(h, {
          title: needle.length > 0 ? "No matches" : "No projects",
          attrs: { "data-testid": "projects-empty-state" }
        })

    return h.main
      .attrs({ "data-testid": "projects-page" })
      .class("flex-1 overflow-y-auto px-4 py-6 sm:px-8 sm:py-8")
      .children(
        h.div.class("mx-auto flex w-full max-w-2xl flex-col gap-4").children(
          h.div.class("flex min-h-9 items-center justify-between gap-3").children(
            h.div.class("flex min-w-0 items-center gap-2").children(
              isEditing
                ? Button(h, {
                  color: "secondary",
                  variant: "ghost",
                  size: "xs",
                  uniform: true,
                  attrs: { "aria-label": "Back to projects" },
                  onClick: ProjectsPageMessage.CancelledEdit(),
                  children: Icon(h, { name: "arrow-left", size: 14 })
                })
                : null,
              h.h2.class("text-xl font-medium text-primary").children(
                isEditing ? (model.isNew ? "New project" : "Edit project") : "Projects"
              ),
              isEditing
                ? null
                : Button(h, {
                  color: "secondary",
                  variant: "ghost",
                  size: "xs",
                  attrs: {
                    "data-testid": "projects-switch-team-btn",
                    "aria-label": "Switch team"
                  },
                  onClick: ProjectsPageMessage.ClickedOpenTeams(),
                  children: props.activeTeamId
                    ? props.activeTeamName || "Team"
                    : "Personal"
                })
            ),
            isEditing || effectiveCloudState === "unauthenticated"
              ? null
              : h.div.class("flex items-center gap-1").children(
                ButtonLink(h, {
                  href: "/attention",
                  color: "secondary",
                  variant: "ghost",
                  size: "sm",
                  uniform: true,
                  attrs: {
                    "data-testid": "projects-attention-inbox-link",
                    "aria-label": "Attention"
                  },
                  children: Icon(h, { name: "bell", size: 14 })
                }),
                Button(h, {
                  color: "primary",
                  variant: "solid",
                  size: "sm",
                  attrs: { "data-testid": "project-new-btn" },
                  onClick: ProjectsPageMessage.StartedNew(),
                  children: [Icon(h, { name: "plus", size: 14 }), h.span("New")]
                })
              )
          ),

          isEditing || effectiveCloudState !== "ready"
            ? null
            : h.div.class("flex flex-wrap items-center gap-2").children(
              h.div.class("min-w-40 flex-1").children(
                Input(h, {
                  value: model.searchQuery,
                  placeholder: "Search",
                  size: "xs",
                  clearable: true,
                  startAdornment: Icon(h, { name: "search", size: 12 }),
                  ariaLabel: "Search projects",
                  testId: "projects-search-input",
                  onInput: (value) => ProjectsPageMessage.UpdatedSearch({ value }),
                  onClear: ProjectsPageMessage.UpdatedSearch({ value: "" })
                })
              ),
              h.div.class("w-28").children(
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
            ),

          model.error !== null
            ? Alert(h, { color: "danger", variant: "soft", description: model.error })
            : null,

          model.notice !== null
            ? Alert(h, { color: "success", variant: "soft", description: model.notice })
            : null,

          isEditing
            ? form()
            : h.div.class("flex flex-col").children(
              props.activeProjectId !== null
                ? RowList(h, {
                  label: "Filter",
                  children: [
                    Row(h, {
                      key: "project-card-all",
                      size: "settings",
                      icon: "layers",
                      label: "All threads",
                      onSelect: ProjectsPageMessage.PickedProject({ projectId: null }),
                      testId: "project-card-all"
                    })
                  ]
                })
                : null,
              rowItems.length === 0
                ? empty()
                : ProjectRows(h, {
                  items: rowItems,
                  testIdPrefix: "project-card",
                  busy: model.saving,
                  onOpen: (projectId) => ProjectsPageMessage.PickedProject({ projectId }),
                  onPick: (projectId, action) =>
                    action === "edit"
                      ? ProjectsPageMessage.StartedEdit({ projectId })
                      : action === "public"
                      ? ProjectsPageMessage.ClickedOpenPublic({ projectId })
                      : action === "delete"
                      ? ProjectsPageMessage.ClickedDelete({ projectId })
                      : ProjectsPageMessage.ClickedArchiveToggle({
                        projectId,
                        archived: action === "archive"
                      })
                })
            )
        )
      )
  }
})

// ---------------------------------------------------------------------------
// The app pane
//
// The desktop and mobile app keeps projects in its own model and talks to the
// cloud through the native bridge. It draws the same list, form and threads as
// the page above, from plain state and callbacks.
// ---------------------------------------------------------------------------

export const AppProjectItem = Schema.Struct({
  id: Schema.String,
  teamId: Schema.NullOr(Schema.String),
  name: Schema.String,
  description: Schema.String,
  goal: Schema.String,
  instructions: Schema.String,
  repos: Schema.Array(Schema.String),
  visibility: Schema.String,
  pinned: Schema.Boolean,
  archived: Schema.Boolean,
  coordinatorConversationId: Schema.NullOr(Schema.String),
  updatedAtMs: Schema.Number
})
export type AppProjectItem = typeof AppProjectItem.Type

export const AppProjectThreadItem = Schema.Struct({
  conversationId: Schema.String,
  title: Schema.String,
  status: Schema.String,
  triageState: Schema.String,
  branchName: Schema.String,
  model: Schema.String,
  pendingQuestion: Schema.String,
  updatedAtMs: Schema.Number
})
export type AppProjectThreadItem = typeof AppProjectThreadItem.Type

export const AppProjectWorkspaceData = Schema.Struct({
  project: AppProjectItem,
  coordinatorConversationId: Schema.String,
  threads: Schema.Array(AppProjectThreadItem),
  totalThreads: Schema.Number,
  workingThreads: Schema.Number,
  waitingThreads: Schema.Number,
  reviewThreads: Schema.Number
})
export type AppProjectWorkspaceData = typeof AppProjectWorkspaceData.Type

const asRecord = (raw: unknown): Record<string, unknown> | null =>
  typeof raw === "object" && raw !== null && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : null

const str = (rec: Record<string, unknown>, key: string, fallback = ""): string =>
  typeof rec[key] === "string" ? (rec[key] as string) : fallback

const num = (rec: Record<string, unknown>, key: string, fallback = 0): number =>
  typeof rec[key] === "number" && Number.isFinite(rec[key] as number)
    ? (rec[key] as number)
    : fallback

const bool = (rec: Record<string, unknown>, key: string, fallback = false): boolean =>
  typeof rec[key] === "boolean" ? (rec[key] as boolean) : fallback

export const parseAppProjectItem = (raw: unknown): AppProjectItem | null => {
  const rec = asRecord(raw)
  if (!rec) return null
  const id = (str(rec, "id") || str(rec, "projectId")).trim()
  const name = str(rec, "name").trim()
  if (!id || !name) return null
  const repos: Array<string> = []
  if (Array.isArray(rec["repos"])) {
    for (const item of rec["repos"]) {
      if (typeof item === "string" && item.trim().length > 0) {
        repos.push(item.trim())
      } else {
        const repoRec = asRecord(item)
        const slug = repoRec ? (str(repoRec, "slug") || str(repoRec, "repo")).trim() : ""
        if (slug.length > 0) repos.push(slug)
      }
    }
  }
  const ghRepo = str(rec, "githubRepo").trim()
  if (repos.length === 0 && ghRepo.length > 0) {
    repos.push(ghRepo)
  }
  const rawTeamId = rec["teamId"]
  const teamId =
    typeof rawTeamId === "string" && rawTeamId.trim().length > 0 ? rawTeamId.trim() : null
  const rawCoord = rec["coordinatorConversationId"]
  const coordinatorConversationId =
    typeof rawCoord === "string" && rawCoord.trim().length > 0 ? rawCoord.trim() : null
  return {
    id,
    teamId,
    name,
    description: str(rec, "description"),
    goal: str(rec, "goal"),
    instructions: str(rec, "instructions"),
    repos,
    visibility: str(rec, "visibility", teamId ? "team" : "private"),
    pinned: bool(rec, "pinned", false),
    archived: bool(rec, "archived", false),
    coordinatorConversationId,
    updatedAtMs: num(rec, "updatedAtMs", 0) || num(rec, "updatedMs", 0)
  }
}

export const parseAppProjectThreadItem = (raw: unknown): AppProjectThreadItem | null => {
  const rec = asRecord(raw)
  if (!rec) return null
  const conversationId = (
    str(rec, "conversationId") ||
    str(rec, "externalId") ||
    str(rec, "id")
  ).trim()
  if (!conversationId) return null
  return {
    conversationId,
    title: str(rec, "title") || "Project thread",
    status: str(rec, "status", "idle"),
    triageState: str(rec, "triageState", "idle"),
    branchName: str(rec, "branchName"),
    model: str(rec, "model"),
    pendingQuestion: str(rec, "pendingQuestion"),
    updatedAtMs: num(rec, "updatedAtMs", 0) || num(rec, "updatedMs", 0)
  }
}

export const parseAppProjectWorkspace = (raw: unknown): AppProjectWorkspaceData | null => {
  const rec = asRecord(raw)
  if (!rec) return null
  const ws = asRecord(rec["workspace"]) ?? rec
  const project = parseAppProjectItem(ws["project"])
  if (!project) return null
  const threads = Array.isArray(ws["threads"])
    ? ws["threads"]
        .map(parseAppProjectThreadItem)
        .filter((t): t is AppProjectThreadItem => t !== null)
    : []
  const usage = asRecord(ws["usage"])
  const workingCount = threads.filter(
    (t) => t.triageState === "working" || t.status === "running"
  ).length
  const waitingCount = threads.filter((t) => t.triageState === "waiting_on_user").length
  const reviewCount = threads.filter((t) => t.triageState === "ready_for_review").length
  return {
    project,
    coordinatorConversationId:
      str(ws, "coordinatorConversationId").trim() || project.coordinatorConversationId || "",
    threads,
    totalThreads: usage ? num(usage, "totalThreads", threads.length) : threads.length,
    workingThreads: usage ? num(usage, "workingThreads", workingCount) : workingCount,
    waitingThreads: usage ? num(usage, "waitingThreads", waitingCount) : waitingCount,
    reviewThreads: usage ? num(usage, "reviewThreads", reviewCount) : reviewCount
  }
}

export const normalizeRepoSlug = (raw: string): string | null => {
  const trimmed = raw.trim()
  if (trimmed.length === 0) return null
  const parsed = parseRepoSpec(trimmed)
  return parsed ? parsed.slug : null
}

/** What the app panes read. The app's teams and projects state satisfies it. */
export interface AppProjectsPaneState {
  readonly loading: boolean
  readonly busy: boolean
  readonly error: string | null
  readonly notice: string | null
  readonly activeTeamId: string | null
  readonly activeProjectId: string | null
  readonly teams: ReadonlyArray<{ readonly id: string; readonly name: string }>
  readonly projects: ReadonlyArray<AppProjectItem>
  readonly cachedRepos: ReadonlyArray<string>
  readonly projectSearch: string
  readonly showArchivedProjects: boolean
  readonly projectFormMode: "none" | "create" | "edit"
  readonly projectDraftName: string
  readonly projectDraftGoal: string
  readonly projectDraftDescription: string
  readonly projectDraftInstructions: string
  readonly projectDraftRepos: ReadonlyArray<string>
  readonly projectRepoInput: string
  readonly projectDraftVisibility: string
  readonly projectDraftPinned: boolean
  readonly projectAdvancedOpen: boolean
  readonly workspaceTab: "coordinator" | "threads" | "settings"
  readonly workspaceLoading: boolean
  readonly workspace: AppProjectWorkspaceData | null
  readonly coordinatorDraft: string
  readonly coordinatorReply: string | null
  readonly threadDraftTitle: string
  readonly threadDraftPrompt: string
}

export interface AppProjectFormCallbacks<Msg> {
  readonly onChangeName: (value: string) => Msg
  readonly onChangeGoal: (value: string) => Msg
  readonly onChangeDescription: (value: string) => Msg
  readonly onChangeInstructions: (value: string) => Msg
  readonly onChangeRepoInput: (value: string) => Msg
  readonly onAddRepo: () => Msg
  readonly onQuickAddRepo: (slug: string) => Msg
  readonly onRemoveRepo: (slug: string) => Msg
  readonly onChangeVisibility: (value: string) => Msg
  readonly onTogglePinned: (checked: boolean) => Msg
  readonly onToggleAdvanced: (open: boolean) => Msg
  readonly onSaveProject: () => Msg
  readonly onCancelProjectForm: () => Msg
}

export interface AppProjectsCallbacks<Msg> extends AppProjectFormCallbacks<Msg> {
  readonly onRefresh: () => Msg
  readonly onOpenTeams: () => Msg
  readonly onSearchChange: (value: string) => Msg
  readonly onToggleShowArchived: (checked: boolean) => Msg
  readonly onOpenProject: (projectId: string) => Msg
  readonly onStartNewProject: () => Msg
  readonly onStartEditProject: (projectId: string) => Msg
  readonly onToggleArchiveProject: (projectId: string, archived: boolean) => Msg
  readonly onDeleteProject: (projectId: string) => Msg
}

const appField = <Msg>(h: Html.H<Msg>, label: string, control: UiSlot<Msg>) =>
  h.label.class("flex flex-col gap-1.5").children(
    h.span.class("text-xs text-secondary").children(label),
    control
  )

const appAlerts = <Msg>(h: Html.H<Msg>, state: AppProjectsPaneState) => [
  state.error ? Alert(h, { color: "danger", variant: "soft", description: state.error }) : null,
  state.notice ? Alert(h, { color: "success", variant: "soft", description: state.notice }) : null
]

const renderAppProjectForm = <Msg>(
  h: Html.H<Msg>,
  state: AppProjectsPaneState,
  cb: AppProjectFormCallbacks<Msg>,
  opts: { readonly submitLabel: string; readonly showCancel: boolean }
) => {
  const quickRepos = state.cachedRepos
    .filter((r) => !state.projectDraftRepos.includes(r))
    .slice(0, 6)
  return h.div
    .class("flex flex-col gap-4")
    .attrs({ "data-testid": "app-project-form" })
    .children(
      appField(
        h,
        "Name",
        Input(h, {
          value: state.projectDraftName,
          placeholder: "Core product",
          size: "sm",
          ariaLabel: "Project name",
          testId: "app-project-name-input",
          onInput: (v) => cb.onChangeName(v)
        })
      ),
      appField(
        h,
        "Goal",
        Input(h, {
          value: state.projectDraftGoal,
          placeholder: "What should this build?",
          size: "sm",
          ariaLabel: "Project goal",
          testId: "app-project-goal-input",
          onInput: (v) => cb.onChangeGoal(v)
        })
      ),
      h.div.class("flex flex-col gap-1.5").children(
        h.span.class("text-xs text-secondary").children("Repos"),
        state.projectDraftRepos.length > 0
          ? RowList(h, {
            label: "Linked repos",
            children: state.projectDraftRepos.map((repo) =>
              Row(h, {
                key: `repo-${repo}`,
                ring: { state: "idle", label: "Linked" },
                label: repo,
                control: Button(h, {
                  size: "2xs",
                  variant: "ghost",
                  color: "secondary",
                  uniform: true,
                  attrs: { "aria-label": `Remove ${repo}` },
                  onClick: cb.onRemoveRepo(repo),
                  children: Icon(h, { name: "x", size: 12 })
                })
              })
            )
          })
          : null,
        h.div.class("flex items-center gap-2").children(
          h.div.class("flex-1").children(
            Input(h, {
              value: state.projectRepoInput,
              placeholder: "owner/repo",
              size: "sm",
              ariaLabel: "Add repository",
              testId: "app-project-repo-input",
              onInput: (v) => cb.onChangeRepoInput(v),
              onKeyDown: (ev) => (ev.key === "Enter" ? cb.onAddRepo() : undefined)
            })
          ),
          Button(h, {
            size: "sm",
            variant: "outline",
            color: "secondary",
            disabled: state.projectRepoInput.trim().length === 0,
            attrs: { "data-testid": "app-project-add-repo-btn" },
            onClick: cb.onAddRepo(),
            children: [Icon(h, { name: "plus", size: 13 }), h.span("Add")]
          })
        ),
        quickRepos.length > 0
          ? h.div.class("flex flex-wrap items-center gap-1.5").children(
            ...quickRepos.map((slug) =>
              Button(h, {
                key: `quick-repo-${slug}`,
                size: "2xs",
                variant: "ghost",
                color: "secondary",
                attrs: { "data-testid": `app-project-quick-repo-${slug}` },
                onClick: cb.onQuickAddRepo(slug),
                children: [Icon(h, { name: "plus", size: 12 }), h.span(slug)]
              })
            )
          )
          : null
      ),
      Advanced(h, {
        key: "app-project-form-advanced",
        open: state.projectAdvancedOpen,
        testId: "app-project-form-advanced",
        onOpenChange: (open) => cb.onToggleAdvanced(open),
        children: h.div.class("flex flex-col gap-4 pt-3").children(
          appField(
            h,
            "Summary",
            Input(h, {
              value: state.projectDraftDescription,
              placeholder: "One line",
              size: "sm",
              ariaLabel: "Project description",
              onInput: (v) => cb.onChangeDescription(v)
            })
          ),
          appField(
            h,
            "Instructions",
            Textarea(h, {
              value: state.projectDraftInstructions,
              placeholder: "Rules for every agent",
              rows: 3,
              size: "sm",
              attrs: { "aria-label": "Project instructions" },
              onInput: (v) => cb.onChangeInstructions(v)
            })
          ),
          h.div.class("flex flex-wrap items-center gap-3").children(
            Select(h, {
              key: "app-project-visibility-select",
              props: {
                value: state.projectDraftVisibility,
                items: [
                  { value: "team", label: "Team" },
                  { value: "private", label: "Private" },
                  { value: "public", label: "Public" }
                ],
                size: "xs",
                variant: "outline",
                ariaLabel: "Project visibility"
              },
              onEmit: {
                Picked: ({ value }) => cb.onChangeVisibility(value)
              }
            }),
            Switch(h, {
              checked: state.projectDraftPinned,
              label: "Pin to top",
              onCheckedChange: (checked) => cb.onTogglePinned(checked)
            })
          )
        )
      }),
      h.div.class("flex items-center justify-end gap-2 pt-1").children(
        opts.showCancel
          ? Button(h, {
            size: "sm",
            variant: "ghost",
            color: "secondary",
            onClick: cb.onCancelProjectForm(),
            children: "Cancel"
          })
          : null,
        Button(h, {
          size: "sm",
          variant: "solid",
          color: "primary",
          loading: state.busy,
          disabled: state.busy || state.projectDraftName.trim().length === 0,
          attrs: { "data-testid": "app-project-save-btn" },
          onClick: cb.onSaveProject(),
          children: opts.submitLabel
        })
      )
    )
}

export const renderAppProjectsPane = <Msg>(
  h: Html.H<Msg>,
  state: AppProjectsPaneState,
  cb: AppProjectsCallbacks<Msg>
) => {
  const activeTeam = state.activeTeamId
    ? state.teams.find((t) => t.id === state.activeTeamId) ?? null
    : null
  const editing = state.projectFormMode !== "none"
  const needle = state.projectSearch.trim().toLowerCase()
  const filtered = state.projects
    .filter((p) => (state.showArchivedProjects ? true : !p.archived))
    .filter((p) => {
      if (!needle) return true
      return (
        p.name.toLowerCase().includes(needle) ||
        p.goal.toLowerCase().includes(needle) ||
        p.description.toLowerCase().includes(needle) ||
        p.repos.some((r) => r.toLowerCase().includes(needle))
      )
    })
    .sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1
      return b.updatedAtMs - a.updatedAtMs
    })
  const items: ReadonlyArray<ProjectRowItem> = filtered.map((project) => ({
    id: project.id,
    name: project.name,
    current: project.id === state.activeProjectId,
    paused: false,
    archived: project.archived,
    repos: project.repos,
    publicHref: null
  }))

  return h.div
    .key("app-projects-view")
    .class("oa-app-settings overflow-y-auto")
    .attrs({ "data-testid": "app-projects-view" })
    .children(
      h.div.class("oa-app-settings-inner flex flex-col gap-4").children(
        h.div.class("flex min-h-9 items-center justify-between gap-3").children(
          h.div.class("flex min-w-0 items-center gap-2").children(
            editing
              ? Button(h, {
                size: "xs",
                variant: "ghost",
                color: "secondary",
                uniform: true,
                attrs: { "aria-label": "Back to projects" },
                onClick: cb.onCancelProjectForm(),
                children: Icon(h, { name: "arrow-left", size: 14 })
              })
              : null,
            h.h1.class("text-xl font-medium text-primary").children(
              editing
                ? state.projectFormMode === "create" ? "New project" : "Edit project"
                : "Projects"
            ),
            editing
              ? null
              : Button(h, {
                size: "xs",
                variant: "ghost",
                color: "secondary",
                attrs: { "aria-label": "Switch team" },
                onClick: cb.onOpenTeams(),
                children: activeTeam ? activeTeam.name : "Personal"
              })
          ),
          editing
            ? null
            : h.div.class("flex items-center gap-1").children(
              Button(h, {
                size: "sm",
                variant: "ghost",
                color: "secondary",
                uniform: true,
                disabled: state.loading || state.busy,
                attrs: { "aria-label": "Refresh" },
                onClick: cb.onRefresh(),
                children: Icon(h, { name: "refresh", size: 14 })
              }),
              Button(h, {
                size: "sm",
                variant: "solid",
                color: "primary",
                disabled: state.busy,
                attrs: { "data-testid": "app-projects-new-btn" },
                onClick: cb.onStartNewProject(),
                children: [Icon(h, { name: "plus", size: 14 }), h.span("New")]
              })
            )
        ),

        ...appAlerts(h, state),

        editing
          ? renderAppProjectForm(h, state, cb, {
            submitLabel: state.projectFormMode === "create" ? "Create" : "Save",
            showCancel: true
          })
          : h.div.class("flex flex-col gap-4").children(
            h.div.class("flex flex-wrap items-center gap-2").children(
              h.div.class("min-w-40 flex-1").children(
                Input(h, {
                  value: state.projectSearch,
                  placeholder: "Search",
                  size: "xs",
                  startAdornment: Icon(h, { name: "search", size: 12 }),
                  ariaLabel: "Search projects",
                  testId: "app-projects-search-input",
                  onInput: (v) => cb.onSearchChange(v)
                })
              ),
              Switch(h, {
                checked: state.showArchivedProjects,
                label: "Archived",
                onCheckedChange: (checked) => cb.onToggleShowArchived(checked)
              })
            ),
            state.loading && items.length === 0
              ? h.div
                .class("flex items-center justify-center py-12")
                .children(RingGlyph(h, { state: "working", size: 14, label: "Loading projects" }))
              : items.length === 0
              ? EmptyMessage(h, { title: needle ? "No matches" : "No projects" })
              : ProjectRows(h, {
                items,
                testIdPrefix: "app-project-row",
                busy: state.busy,
                onOpen: (projectId) => cb.onOpenProject(projectId),
                onPick: (projectId, action) =>
                  action === "edit"
                    ? cb.onStartEditProject(projectId)
                    : action === "delete"
                    ? cb.onDeleteProject(projectId)
                    : action === "archive" || action === "restore"
                    ? cb.onToggleArchiveProject(projectId, action === "archive")
                    : undefined
              })
          )
      )
    )
}

export interface AppProjectWorkspaceCallbacks<Msg> extends AppProjectFormCallbacks<Msg> {
  readonly onToggleArchiveProject: (projectId: string, archived: boolean) => Msg
  readonly onDeleteProject: (projectId: string) => Msg
  readonly onBackToProjects: () => Msg
  readonly onRefreshWorkspace: () => Msg
  readonly onSelectTab: (tab: "coordinator" | "threads" | "settings") => Msg
  readonly onOpenConversation: (conversationId: string) => Msg
  readonly onChangeCoordinatorDraft: (value: string) => Msg
  readonly onSendCoordinatorMessage: () => Msg
  readonly onChangeThreadTitle: (value: string) => Msg
  readonly onChangeThreadPrompt: (value: string) => Msg
  readonly onSpawnThread: () => Msg
}

const toTriageState = (thread: AppProjectThreadItem): ProjectThreadSummary["triageState"] =>
  thread.triageState === "waiting_on_user" ||
    thread.triageState === "ready_for_review" ||
    thread.triageState === "working" ||
    thread.triageState === "resolved"
    ? thread.triageState
    : thread.status === "running"
    ? "working"
    : "idle"

/** An app thread in the shape the shared triage list draws. */
const toThreadSummary = (projectId: string, thread: AppProjectThreadItem): ProjectThreadSummary => ({
  conversationId: thread.conversationId,
  projectId,
  teamId: null,
  title: thread.title,
  branchName: thread.branchName,
  executionTarget: "cloud",
  desktopHostId: null,
  triageState: toTriageState(thread),
  triageSummary: "",
  blockedQuestion: thread.pendingQuestion.trim().length > 0 ? thread.pendingQuestion : null,
  progressDone: 0,
  progressTotal: 0,
  model: thread.model,
  effort: "medium",
  artifactCount: 0,
  unread: false,
  prs: [],
  createdAtMs: thread.updatedAtMs,
  updatedAtMs: thread.updatedAtMs
})

const statRow = <Msg>(h: Html.H<Msg>, name: string, count: number, ring: RingGlyphOptions) =>
  Row(h, {
    key: `stat-${name}`,
    ring,
    pair: { primary: name, muted: String(count) }
  })

export const renderAppProjectWorkspacePane = <Msg>(
  h: Html.H<Msg>,
  state: AppProjectsPaneState,
  cb: AppProjectWorkspaceCallbacks<Msg>
) => {
  const ws = state.workspace
  const fallbackProject = state.activeProjectId
    ? state.projects.find((p) => p.id === state.activeProjectId) ?? null
    : null
  const project = ws?.project ?? fallbackProject

  if (!project) {
    return h.div
      .key("app-project-ws-empty")
      .class("oa-app-settings overflow-y-auto")
      .children(
        h.div.class("oa-app-settings-inner flex flex-col items-center gap-4").children(
          state.workspaceLoading
            ? h.div
              .class("flex items-center justify-center py-12")
              .children(RingGlyph(h, { state: "working", size: 14, label: "Loading project" }))
            : EmptyMessage(h, { title: "Project not found" }),
          Button(h, {
            size: "sm",
            variant: "outline",
            color: "secondary",
            onClick: cb.onBackToProjects(),
            children: "Projects"
          })
        )
      )
  }

  const coordConvId = ws?.coordinatorConversationId || project.coordinatorConversationId || ""
  const threads = (ws?.threads ?? []).map((thread) => toThreadSummary(project.id, thread))

  const coordinator = () =>
    h.div.class("flex flex-col gap-4").children(
      ws
        ? RowList(h, {
          label: "Threads by state",
          children: [
            statRow(h, "Threads", ws.totalThreads, { state: "idle", settled: true }),
            statRow(h, "Working", ws.workingThreads, { state: "working" }),
            statRow(h, "Waiting", ws.waitingThreads, { state: "semantic", tone: "warn" }),
            statRow(h, "Review", ws.reviewThreads, { state: "semantic", tone: "ok" })
          ]
        })
        : null,
      h.div.class("flex flex-col gap-2").children(
        Textarea(h, {
          value: state.coordinatorDraft,
          placeholder: "Ask the coordinator",
          rows: 3,
          size: "sm",
          attrs: { "aria-label": "Message the coordinator", "data-testid": "app-coordinator-input" },
          onInput: (v) => cb.onChangeCoordinatorDraft(v)
        }),
        h.div.class("flex items-center justify-end").children(
          Button(h, {
            size: "sm",
            variant: "solid",
            color: "primary",
            loading: state.busy,
            disabled: state.busy || state.coordinatorDraft.trim().length === 0,
            attrs: { "data-testid": "app-coordinator-send-btn" },
            onClick: cb.onSendCoordinatorMessage(),
            children: "Send"
          })
        )
      ),
      state.coordinatorReply
        ? Alert(h, { color: "info", variant: "soft", description: state.coordinatorReply })
        : null
    )

  const threadsView = () =>
    h.div.class("flex flex-col gap-4").children(
      h.div.class("flex flex-col gap-2").children(
        Input(h, {
          value: state.threadDraftTitle,
          placeholder: "Title",
          size: "sm",
          ariaLabel: "Thread title",
          testId: "app-project-thread-title",
          onInput: (v) => cb.onChangeThreadTitle(v)
        }),
        Textarea(h, {
          value: state.threadDraftPrompt,
          placeholder: "Describe the task",
          rows: 2,
          size: "sm",
          attrs: { "aria-label": "Thread task", "data-testid": "app-project-thread-prompt" },
          onInput: (v) => cb.onChangeThreadPrompt(v)
        }),
        h.div.class("flex justify-end").children(
          Button(h, {
            size: "sm",
            variant: "outline",
            color: "secondary",
            loading: state.busy,
            disabled:
              state.busy ||
              (state.threadDraftTitle.trim().length === 0 &&
                state.threadDraftPrompt.trim().length === 0),
            attrs: { "data-testid": "app-project-thread-spawn-btn" },
            onClick: cb.onSpawnThread(),
            children: "Start"
          })
        )
      ),
      state.workspaceLoading && threads.length === 0
        ? h.div
          .class("flex items-center justify-center py-8")
          .children(RingGlyph(h, { state: "working", size: 14, label: "Loading threads" }))
        : threads.length === 0
        ? EmptyMessage(h, { title: "No threads" })
        : ProjectTriage(h, {
          key: `app-project-triage-${project.id}`,
          props: {
            projectName: project.name,
            threads,
            readOnly: true,
            rowTestIdPrefix: "app-project-thread"
          },
          onEmit: {
            SelectedThread: ({ conversationId }) => cb.onOpenConversation(conversationId),
            SubmittedQuickAnswer: () => undefined,
            ClickedMergePr: () => undefined,
            RequestedSettleThread: () => undefined,
            RequestedSnoozeThread: () => undefined,
            RequestedUnsnoozeThread: () => undefined
          }
        })
    )

  const settings = () =>
    h.div.class("flex flex-col gap-6").children(
      renderAppProjectForm(h, state, cb, { submitLabel: "Save", showCancel: false }),
      h.div.class("flex items-center gap-2").children(
        Button(h, {
          size: "sm",
          variant: "outline",
          color: "secondary",
          disabled: state.busy,
          onClick: cb.onToggleArchiveProject(project.id, !project.archived),
          children: project.archived ? "Restore" : "Archive"
        }),
        Button(h, {
          size: "sm",
          variant: "outline",
          color: "danger",
          disabled: state.busy,
          onClick: cb.onDeleteProject(project.id),
          children: "Delete"
        })
      )
    )

  return h.div
    .key(`app-project-ws-${project.id}`)
    .class("oa-app-settings overflow-y-auto")
    .attrs({ "data-testid": "app-project-workspace-view" })
    .children(
      h.div.class("oa-app-settings-inner flex flex-col gap-4").children(
        h.div.class("flex min-h-9 items-center justify-between gap-3").children(
          h.div.class("flex min-w-0 items-center gap-2").children(
            Button(h, {
              size: "xs",
              variant: "ghost",
              color: "secondary",
              uniform: true,
              attrs: { "aria-label": "Back to projects" },
              onClick: cb.onBackToProjects(),
              children: Icon(h, { name: "arrow-left", size: 14 })
            }),
            h.h1.class("truncate text-xl font-medium text-primary").children(project.name)
          ),
          h.div.class("flex items-center gap-1").children(
            coordConvId.length > 0
              ? Button(h, {
                size: "sm",
                variant: "ghost",
                color: "secondary",
                uniform: true,
                attrs: { "aria-label": "Open chat", "data-testid": "app-project-open-coord-chat" },
                onClick: cb.onOpenConversation(coordConvId),
                children: Icon(h, { name: "message-square", size: 14 })
              })
              : null,
            Button(h, {
              size: "sm",
              variant: "ghost",
              color: "secondary",
              uniform: true,
              disabled: state.workspaceLoading || state.busy,
              attrs: { "aria-label": "Refresh" },
              onClick: cb.onRefreshWorkspace(),
              children: Icon(h, { name: "refresh", size: 14 })
            })
          )
        ),

        ...appAlerts(h, state),

        WordSwitcher(h, {
          key: `app-project-tabs-${project.id}`,
          label: "Project view",
          words: [
            { value: "coordinator", word: "Coordinator" },
            { value: "threads", word: "Threads" },
            { value: "settings", word: "Settings" }
          ],
          value: state.workspaceTab,
          onSelect: (tab) => cb.onSelectTab(tab),
          testId: "app-project-tabs"
        }),

        state.workspaceTab === "threads"
          ? threadsView()
          : state.workspaceTab === "settings"
          ? settings()
          : coordinator()
      )
    )
}
