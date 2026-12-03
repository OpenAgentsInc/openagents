import { Command, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Schema } from "effect"
import {
  EnvironmentRepo,
  filterEnvironmentsForContext,
  parseRepoSpec,
  repoDirName,
  SandboxEnvironment
} from "@openagentsinc/shared/environments.ts"
import {
  DEFAULT_PROVIDER_MODELS,
  formatHarnessLabel,
  MANAGED_PROVIDER_ACCOUNT_ID,
  ProviderAccountPublic,
  providerDisplayName
} from "@openagentsinc/shared/provider-accounts.ts"
import { PROVIDER_HARNESSES } from "@openagentsinc/shared/provider-adapter.ts"
import {
  EffortLevel,
  ProjectDefaultExecutionTarget,
  ProjectHarnessSetting,
  ProjectRecord,
  ProjectVisibility,
  ProjectWorkspaceBundle,
  TeamSummary
} from "@openagentsinc/shared/teams-projects.ts"
import { OA_DEFAULT_MODELS } from "@openagentsinc/ui/composer"
import {
  Icon,
  type IconName
} from "@openagentsinc/ui/icons"
import {
  Alert,
  Badge,
  Button,
  CopyButton,
  Dialog,
  Input,
  MarkdownView,
  Select,
  Switch,
  Tabs,
  Textarea
} from "@openagentsinc/ui/primitives"
import {
  ArchiveProjectCommand,
  CommandAck,
  DeleteProjectCommand,
  SaveProjectAck,
  SaveProjectCommand,
  UpdateProjectMemoryCommand
} from "../commands/SessionCommands.ts"

export const ProjectSettingsTab = Schema.Literals([
  "general",
  "memory",
  "environment",
  "usage",
  "debug"
])
export type ProjectSettingsTab = typeof ProjectSettingsTab.Type

export const ProjectSettingsModalProps = Schema.Struct({
  open: Schema.Boolean,
  workspace: ProjectWorkspaceBundle,
  environments: Schema.Array(SandboxEnvironment),
  teams: Schema.optional(Schema.Array(TeamSummary)),
  providerAccounts: Schema.optional(Schema.Array(ProviderAccountPublic)),
  cachedRepos: Schema.Array(Schema.String)
})
export type ProjectSettingsModalProps = typeof ProjectSettingsModalProps.Type

export const ProjectSettingsModalModel = Schema.Struct({
  activeTab: ProjectSettingsTab,
  seededProjectId: Schema.String,
  seededUpdatedMs: Schema.Number,
  draftName: Schema.String,
  draftIcon: Schema.String,
  draftDescription: Schema.String,
  draftGoal: Schema.String,
  draftInstructions: Schema.String,
  draftCoordinatorProviderAccountId: Schema.String,
  draftCoordinatorModel: Schema.String,
  draftCoordinatorEffort: EffortLevel,
  draftCoordinatorHarness: ProjectHarnessSetting,
  draftThreadProviderAccountId: Schema.String,
  draftThreadModel: Schema.String,
  draftThreadEffort: EffortLevel,
  draftThreadHarness: ProjectHarnessSetting,
  draftDefaultExecutionTarget: ProjectDefaultExecutionTarget,
  draftMaxConcurrentThreads: Schema.String,
  draftPlanBeforeStart: Schema.Boolean,
  draftAutoContinue: Schema.Boolean,
  draftPaused: Schema.Boolean,
  draftVisibility: ProjectVisibility,
  draftPinned: Schema.Boolean,
  draftEnvId: Schema.String,
  draftRepos: Schema.Array(EnvironmentRepo),
  repoInput: Schema.String,
  memoryInstruction: Schema.String,
  editingRawMemory: Schema.Boolean,
  draftMemoryDoc: Schema.String,
  saving: Schema.Boolean,
  error: Schema.NullOr(Schema.String),
  notice: Schema.NullOr(Schema.String)
})
export type ProjectSettingsModalModel = typeof ProjectSettingsModalModel.Type

export const ProjectSettingsModalMessage = UiSchema.TaggedEnum({
  Closed: {},
  SelectedTab: { tab: ProjectSettingsTab },
  UpdatedName: { value: Schema.String },
  PickedIcon: { icon: Schema.String },
  UpdatedDescription: { value: Schema.String },
  UpdatedGoal: { value: Schema.String },
  UpdatedInstructions: { value: Schema.String },
  UpdatedCoordinatorProviderAccount: { value: Schema.String },
  UpdatedCoordinatorModel: { value: Schema.String },
  UpdatedCoordinatorEffort: { value: Schema.String },
  UpdatedCoordinatorHarness: { value: Schema.String },
  UpdatedThreadProviderAccount: { value: Schema.String },
  UpdatedThreadModel: { value: Schema.String },
  UpdatedThreadEffort: { value: Schema.String },
  UpdatedThreadHarness: { value: Schema.String },
  UpdatedDefaultExecutionTarget: { value: Schema.String },
  UpdatedMaxConcurrent: { value: Schema.String },
  ToggledPlanBeforeStart: { checked: Schema.Boolean },
  ToggledAutoContinue: { checked: Schema.Boolean },
  ToggledPaused: { checked: Schema.Boolean },
  UpdatedVisibility: { value: Schema.String },
  ToggledPinned: { checked: Schema.Boolean },
  UpdatedEnvId: { value: Schema.String },
  UpdatedRepoInput: { value: Schema.String },
  AddedRepo: {},
  QuickAddedRepo: { slug: Schema.String },
  RemovedRepo: { slug: Schema.String },
  ClickedSave: {},
  SettledSave: { result: SaveProjectAck },
  UpdatedMemoryInstruction: { value: Schema.String },
  ClickedApplyMemoryInstruction: {},
  ToggledRawMemoryEditor: {},
  UpdatedRawMemory: { value: Schema.String },
  ClickedSaveRawMemory: {},
  SettledMemory: { result: SaveProjectAck },
  ClickedArchive: {},
  SettledArchive: { result: SaveProjectAck },
  ClickedDelete: {},
  SettledDelete: { result: CommandAck }
})
export type ProjectSettingsModalMessage = typeof ProjectSettingsModalMessage.Type

export const ProjectSettingsModalEmit = UiSchema.TaggedEnum({
  RequestedClose: {},
  ChangedProject: {},
  DeletedProject: {}
})
export type ProjectSettingsModalEmit = typeof ProjectSettingsModalEmit.Type

const PROJECT_ICON_CHOICES: ReadonlyArray<IconName> = [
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

const EFFORT_ITEMS = [
  { value: "low", label: "Low (fast & light)" },
  { value: "medium", label: "Medium (balanced)" },
  { value: "high", label: "High (deep reasoning)" },
  { value: "max", label: "Max (maximum depth)" }
] as const

const HARNESS_ITEMS = [
  { value: "auto", label: formatHarnessLabel("auto") },
  ...PROVIDER_HARNESSES.map((h) => ({ value: h, label: formatHarnessLabel(h) }))
] as const

const EXECUTION_TARGET_ITEMS = [
  { value: "auto", label: "Auto (smart cloud / local placement)" },
  { value: "cloud", label: "Cloud sandbox" },
  { value: "desktop", label: "Connected workstation" }
] as const

const VISIBILITY_ITEMS = [
  { value: "private", label: "Private (only you)" },
  { value: "team", label: "Team (all team members)" },
  { value: "public", label: "Public (read-only links)" }
] as const

const toEffort = (raw: string): EffortLevel =>
  raw === "low" || raw === "high" || raw === "max" ? raw : "medium"

const toHarnessSetting = (raw: string): ProjectHarnessSetting =>
  raw === "auto" || (PROVIDER_HARNESSES as ReadonlyArray<string>).includes(raw)
    ? (raw as ProjectHarnessSetting)
    : "auto"

const toExecutionTargetSetting = (raw: string): ProjectDefaultExecutionTarget =>
  raw === "cloud" || raw === "desktop" ? raw : "auto"

const toVisibility = (raw: string): ProjectVisibility =>
  raw === "team" || raw === "public" ? raw : "private"

const toSettingsTab = (raw: string): ProjectSettingsTab =>
  raw === "memory" || raw === "environment" || raw === "usage" || raw === "debug"
    ? raw
    : "general"

const buildAccountSelectItems = (
  accounts: ReadonlyArray<ProviderAccountPublic> | undefined
): ReadonlyArray<{ readonly value: string; readonly label: string }> => {
  const items: Array<{ readonly value: string; readonly label: string }> = [
    { value: "__default__", label: "OpenAgents Managed (default)" }
  ]
  const seen = new Set<string>([MANAGED_PROVIDER_ACCOUNT_ID])
  for (const acct of accounts ?? []) {
    if (acct.status === "disconnected") continue
    if (seen.has(acct.providerAccountId)) continue
    seen.add(acct.providerAccountId)
    const scopeHint = acct.executionScope === "local_only" ? " · Local" : ""
    const statusHint = acct.status === "needs_reauth" ? " · Reconnect" : ""
    const name = acct.label.trim() || providerDisplayName(acct.provider)
    items.push({
      value: acct.providerAccountId,
      label: `${name}${scopeHint}${statusHint}`
    })
  }
  return items
}

const buildModelItemsForAccount = (
  accountId: string,
  accounts: ReadonlyArray<ProviderAccountPublic> | undefined
): ReadonlyArray<{ readonly value: string; readonly label: string }> => {
  const acct =
    accountId !== "__default__" && accountId !== MANAGED_PROVIDER_ACCOUNT_ID
      ? (accounts ?? []).find((a) => a.providerAccountId === accountId)
      : (accounts ?? []).find((a) => a.providerAccountId === MANAGED_PROVIDER_ACCOUNT_ID)
  const rawModels =
    acct && acct.availableModels.length > 0
      ? acct.availableModels.map((m) => ({ value: m.id, label: m.label }))
      : acct
        ? DEFAULT_PROVIDER_MODELS[acct.provider].map((m) => ({ value: m.id, label: m.label }))
        : OA_DEFAULT_MODELS.map((m) => ({ value: m.id, label: m.label }))
  return [{ value: "__default__", label: "Account default" }, ...rawModels]
}

const seedFromProject = (project: ProjectRecord) => ({
  seededProjectId: project.id,
  seededUpdatedMs: project.updatedAtMs,
  draftName: project.name,
  draftIcon: project.icon || "briefcase",
  draftDescription: project.description,
  draftGoal: project.goal ?? "",
  draftInstructions: project.instructions,
  draftCoordinatorProviderAccountId:
    project.coordinatorProviderAccountId && project.coordinatorProviderAccountId.trim().length > 0
      ? project.coordinatorProviderAccountId
      : "__default__",
  draftCoordinatorModel: project.coordinatorModel ?? "__default__",
  draftCoordinatorEffort: project.coordinatorEffort ?? ("low" as const),
  draftCoordinatorHarness: project.coordinatorHarness ?? ("auto" as const),
  draftThreadProviderAccountId:
    project.threadProviderAccountId && project.threadProviderAccountId.trim().length > 0
      ? project.threadProviderAccountId
      : "__default__",
  draftThreadModel: project.threadModel ?? project.defaultModel ?? "__default__",
  draftThreadEffort: project.threadEffort ?? ("medium" as const),
  draftThreadHarness: project.threadHarness ?? ("auto" as const),
  draftDefaultExecutionTarget: project.defaultExecutionTarget ?? ("auto" as const),
  draftMaxConcurrentThreads: String(project.maxConcurrentThreads ?? 5),
  draftPlanBeforeStart: project.planBeforeStart ?? false,
  draftAutoContinue: project.autoContinueOnLimitReset ?? true,
  draftPaused: project.paused ?? false,
  draftVisibility: project.visibility,
  draftPinned: project.pinned,
  draftEnvId: project.defaultEnvironmentId ?? "__default__",
  draftRepos:
    project.repos.length > 0
      ? project.repos.map((r) => ({ ...r }))
      : project.githubRepo.length > 0
        ? [{ slug: project.githubRepo }]
        : [],
  draftMemoryDoc: project.memoryDoc ?? ""
})

const formatTimestamp = (ms: number | null | undefined): string => {
  if (!ms || ms <= 0) return "Never"
  try {
    return new Date(ms).toLocaleString()
  } catch {
    return String(ms)
  }
}

export const ProjectSettingsModal = Html.component({
  name: "ProjectSettingsModal",
  props: ProjectSettingsModalProps,
  model: ProjectSettingsModalModel,
  message: ProjectSettingsModalMessage,
  events: ProjectSettingsModalEmit
}).make({
  init: ($) => ({
    activeTab: "general" as const,
    ...seedFromProject($.props.workspace.project),
    repoInput: "",
    memoryInstruction: "",
    editingRawMemory: false,
    saving: false,
    error: null,
    notice: null
  }),
  update: {
    Closed: ($) => $.evolve({ error: null, notice: null }).emit(ProjectSettingsModalEmit.RequestedClose()),
    SelectedTab: ($, { tab }) => $.evolve({ activeTab: tab, error: null, notice: null }),
    UpdatedName: ($, { value }) => $.evolve({ draftName: value, error: null }),
    PickedIcon: ($, { icon }) => $.evolve({ draftIcon: icon, error: null }),
    UpdatedDescription: ($, { value }) => $.evolve({ draftDescription: value, error: null }),
    UpdatedGoal: ($, { value }) => $.evolve({ draftGoal: value.slice(0, 8000), error: null }),
    UpdatedInstructions: ($, { value }) =>
      $.evolve({ draftInstructions: value.slice(0, 16000), error: null }),
    UpdatedCoordinatorProviderAccount: ($, { value }) => {
      const nextModels = buildModelItemsForAccount(value, $.props.providerAccounts)
      const keepsModel = nextModels.some((m) => m.value === $.model.draftCoordinatorModel)
      return $.evolve({
        draftCoordinatorProviderAccountId: value,
        ...(keepsModel ? {} : { draftCoordinatorModel: "__default__" })
      })
    },
    UpdatedCoordinatorModel: ($, { value }) => $.evolve({ draftCoordinatorModel: value }),
    UpdatedCoordinatorEffort: ($, { value }) =>
      $.evolve({ draftCoordinatorEffort: toEffort(value) }),
    UpdatedCoordinatorHarness: ($, { value }) =>
      $.evolve({ draftCoordinatorHarness: toHarnessSetting(value) }),
    UpdatedThreadProviderAccount: ($, { value }) => {
      const nextModels = buildModelItemsForAccount(value, $.props.providerAccounts)
      const keepsModel = nextModels.some((m) => m.value === $.model.draftThreadModel)
      return $.evolve({
        draftThreadProviderAccountId: value,
        ...(keepsModel ? {} : { draftThreadModel: "__default__" })
      })
    },
    UpdatedThreadModel: ($, { value }) => $.evolve({ draftThreadModel: value }),
    UpdatedThreadEffort: ($, { value }) => $.evolve({ draftThreadEffort: toEffort(value) }),
    UpdatedThreadHarness: ($, { value }) =>
      $.evolve({ draftThreadHarness: toHarnessSetting(value) }),
    UpdatedDefaultExecutionTarget: ($, { value }) =>
      $.evolve({ draftDefaultExecutionTarget: toExecutionTargetSetting(value) }),
    UpdatedMaxConcurrent: ($, { value }) => $.evolve({ draftMaxConcurrentThreads: value }),
    ToggledPlanBeforeStart: ($, { checked }) => $.evolve({ draftPlanBeforeStart: checked }),
    ToggledAutoContinue: ($, { checked }) => $.evolve({ draftAutoContinue: checked }),
    ToggledPaused: ($, { checked }) => $.evolve({ draftPaused: checked }),
    UpdatedVisibility: ($, { value }) => $.evolve({ draftVisibility: toVisibility(value) }),
    ToggledPinned: ($, { checked }) => $.evolve({ draftPinned: checked }),
    UpdatedEnvId: ($, { value }) => $.evolve({ draftEnvId: value }),
    UpdatedRepoInput: ($, { value }) => $.evolve({ repoInput: value, error: null }),
    AddedRepo: ($) => {
      const parsed = parseRepoSpec($.model.repoInput)
      if (!parsed) {
        return $.evolve({
          error: "Enter a GitHub repository like owner/repo or owner/repo@branch."
        })
      }
      if ($.model.draftRepos.some((r) => r.slug.toLowerCase() === parsed.slug.toLowerCase())) {
        return $.evolve({ repoInput: "", error: `${parsed.slug} is already linked.` })
      }
      return $.evolve({
        draftRepos: [...$.model.draftRepos, parsed],
        repoInput: "",
        error: null
      })
    },
    QuickAddedRepo: ($, { slug }) =>
      $.model.draftRepos.some((r) => r.slug.toLowerCase() === slug.toLowerCase())
        ? $.model
        : $.evolve({
          draftRepos: [...$.model.draftRepos, { slug, ref: "main" }],
          error: null
        }),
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
      const parsedMax = Number($.model.draftMaxConcurrentThreads)
      const maxConcurrent = Number.isFinite(parsedMax)
        ? Math.max(1, Math.min(16, Math.floor(parsedMax)))
        : 5
      let repos = [...$.model.draftRepos]
      if ($.model.repoInput.trim().length > 0) {
        const extra = parseRepoSpec($.model.repoInput)
        if (!extra) {
          return $.evolve({ error: "Invalid repo spec — use owner/repo." })
        }
        if (!repos.some((r) => r.slug.toLowerCase() === extra.slug.toLowerCase())) {
          repos = [...repos, extra]
        }
      }
      const project = $.props.workspace.project
      const defaultEnvironmentId = $.model.draftEnvId === "__default__" ? null : $.model.draftEnvId
      const coordinatorProviderAccountId =
        $.model.draftCoordinatorProviderAccountId === "__default__"
          ? null
          : $.model.draftCoordinatorProviderAccountId
      const coordinatorModel =
        $.model.draftCoordinatorModel === "__default__" ? null : $.model.draftCoordinatorModel
      const threadProviderAccountId =
        $.model.draftThreadProviderAccountId === "__default__"
          ? null
          : $.model.draftThreadProviderAccountId
      const threadModel =
        $.model.draftThreadModel === "__default__" ? null : $.model.draftThreadModel
      return $.evolve({
        draftRepos: repos,
        repoInput: "",
        saving: true,
        error: null,
        notice: null
      }).run(
        Command.map(
          SaveProjectCommand.make({
            id: project.id,
            teamId: project.teamId,
            name,
            icon: $.model.draftIcon,
            description: $.model.draftDescription.trim(),
            goal: $.model.draftGoal,
            githubRepo: repos[0]?.slug ?? "",
            repos,
            instructions: $.model.draftInstructions,
            defaultEnvironmentId,
            defaultModel: threadModel,
            coordinatorProviderAccountId,
            coordinatorModel,
            coordinatorEffort: $.model.draftCoordinatorEffort,
            coordinatorHarness: $.model.draftCoordinatorHarness,
            threadProviderAccountId,
            threadModel,
            threadEffort: $.model.draftThreadEffort,
            threadHarness: $.model.draftThreadHarness,
            defaultExecutionTarget: $.model.draftDefaultExecutionTarget,
            maxConcurrentThreads: maxConcurrent,
            planBeforeStart: $.model.draftPlanBeforeStart,
            autoContinueOnLimitReset: $.model.draftAutoContinue,
            paused: $.model.draftPaused,
            visibility: $.model.draftVisibility,
            pinned: $.model.draftPinned
          }),
          (result) => ProjectSettingsModalMessage.SettledSave({ result })
        )
      )
    },
    SettledSave: ($, { result }) =>
      result._tag === "Failed"
        ? $.evolve({ saving: false, error: result.message })
        : $.evolve({
          saving: false,
          ...seedFromProject(result.project),
          error: null,
          notice: "Project settings saved."
        }).emit(ProjectSettingsModalEmit.ChangedProject()),
    UpdatedMemoryInstruction: ($, { value }) =>
      $.evolve({ memoryInstruction: value, error: null }),
    ClickedApplyMemoryInstruction: ($) => {
      const text = $.model.memoryInstruction.trim()
      if (text.length === 0) {
        return $.evolve({ error: "Describe what to remember, update, or remove." })
      }
      return $.evolve({ saving: true, error: null, notice: null }).run(
        Command.map(
          UpdateProjectMemoryCommand.make({
            projectId: $.props.workspace.project.id,
            mode: "instruction",
            text
          }),
          (result) => ProjectSettingsModalMessage.SettledMemory({ result })
        )
      )
    },
    ToggledRawMemoryEditor: ($) =>
      $.evolve({
        editingRawMemory: !$.model.editingRawMemory,
        draftMemoryDoc: $.props.workspace.project.memoryDoc ?? $.model.draftMemoryDoc
      }),
    UpdatedRawMemory: ($, { value }) =>
      $.evolve({ draftMemoryDoc: value.slice(0, 32000), error: null }),
    ClickedSaveRawMemory: ($) =>
      $.evolve({ saving: true, error: null, notice: null }).run(
        Command.map(
          UpdateProjectMemoryCommand.make({
            projectId: $.props.workspace.project.id,
            mode: "replace",
            text: $.model.draftMemoryDoc
          }),
          (result) => ProjectSettingsModalMessage.SettledMemory({ result })
        )
      )
    ,
    SettledMemory: ($, { result }) =>
      result._tag === "Failed"
        ? $.evolve({ saving: false, error: result.message })
        : $.evolve({
          saving: false,
          memoryInstruction: "",
          editingRawMemory: false,
          draftMemoryDoc: result.project.memoryDoc ?? "",
          error: null,
          notice: "Updated MEMORY.md."
        }).emit(ProjectSettingsModalEmit.ChangedProject()),
    ClickedArchive: ($) =>
      $.evolve({ saving: true, error: null, notice: null }).run(
        Command.map(
          ArchiveProjectCommand.make({
            id: $.props.workspace.project.id,
            archived: !$.props.workspace.project.archived
          }),
          (result) => ProjectSettingsModalMessage.SettledArchive({ result })
        )
      ),
    SettledArchive: ($, { result }) =>
      result._tag === "Failed"
        ? $.evolve({ saving: false, error: result.message })
        : $.evolve({
          saving: false,
          notice: result.project.archived ? "Project archived." : "Project restored."
        }).emit(ProjectSettingsModalEmit.ChangedProject()),
    ClickedDelete: ($) =>
      $.evolve({ saving: true, error: null, notice: null }).run(
        Command.map(
          DeleteProjectCommand.make({ id: $.props.workspace.project.id }),
          (result) => ProjectSettingsModalMessage.SettledDelete({ result })
        )
      ),
    SettledDelete: ($, { result }) =>
      result._tag === "Failed"
        ? $.evolve({ saving: false, error: result.message })
        : $.evolve({ saving: false }).emit(ProjectSettingsModalEmit.DeletedProject())
  },
  view: (h, model) => {
    const props = h.props
    const workspace = props.workspace
    const project = workspace.project
    const usage = workspace.usage
    const cachedLower = new Set(props.cachedRepos.map((s) => s.toLowerCase()))

    const scopedEnvs = filterEnvironmentsForContext({
      environments: props.environments,
      activeTeamId: project.teamId,
      teams: props.teams,
      projects: [project],
      includeEnvId: project.defaultEnvironmentId
    })
    const envItems = [
      { value: "__default__", label: "Use workspace default" },
      ...scopedEnvs.map((e) => ({ value: e.id, label: e.name }))
    ]
    const accountItems = buildAccountSelectItems(props.providerAccounts)
    const coordModelItems = buildModelItemsForAccount(
      model.draftCoordinatorProviderAccountId,
      props.providerAccounts
    )
    const threadModelItems = buildModelItemsForAccount(
      model.draftThreadProviderAccountId,
      props.providerAccounts
    )

    const currentMemory = (
      model.draftMemoryDoc ||
      project.memoryDoc ||
      ""
    ).trim()

    const debugText = JSON.stringify(
      {
        projectId: project.id,
        slug: project.slug,
        teamId: project.teamId,
        coordinatorConversationId: workspace.coordinatorConversationId,
        coordinatorProviderAccountId: project.coordinatorProviderAccountId ?? "default",
        coordinatorModel: project.coordinatorModel ?? "default",
        coordinatorEffort: project.coordinatorEffort ?? "low",
        coordinatorHarness: project.coordinatorHarness ?? "auto",
        threadProviderAccountId: project.threadProviderAccountId ?? "default",
        threadModel: project.threadModel ?? project.defaultModel ?? "default",
        threadEffort: project.threadEffort ?? "medium",
        threadHarness: project.threadHarness ?? "auto",
        defaultExecutionTarget: project.defaultExecutionTarget ?? "auto",
        maxConcurrentThreads: project.maxConcurrentThreads ?? 5,
        planBeforeStart: project.planBeforeStart ?? false,
        autoContinueOnLimitReset: project.autoContinueOnLimitReset ?? true,
        paused: project.paused ?? false,
        defaultEnvironmentId: project.defaultEnvironmentId,
        repos: project.repos.map((r) => r.slug),
        usage
      },
      null,
      2
    )

    return Dialog(h, {
      key: `project-settings-dialog-${project.id}`,
      open: props.open,
      onClose: ProjectSettingsModalMessage.Closed(),
      title: `Project Settings · ${project.name}`,
      description:
        "Configure coordinator & thread models, working preferences, MEMORY.md, repositories, and usage.",
      size: "lg",
      testId: "project-settings-modal",
      children: h.div.class("flex flex-col gap-4").children(
        model.error !== null
          ? Alert(h, { color: "danger", variant: "soft", description: model.error })
          : null,
        model.notice !== null
          ? Alert(h, { color: "success", variant: "soft", description: model.notice })
          : null,

        Tabs(h, {
          key: `project-settings-tabs-${project.id}`,
          value: model.activeTab,
          testId: "project-settings-tabs",
          onSelect: (tab) => ProjectSettingsModalMessage.SelectedTab({ tab: toSettingsTab(tab) }),
          tabs: [
            {
              value: "general",
              label: "General",
              icon: "sliders",
              panel: () =>
                h.div.class("flex flex-col gap-4 pt-3").children(
                  h.div.class("grid grid-cols-1 gap-3 sm:grid-cols-2").children(
                    h.div.class("flex flex-col gap-1.5").children(
                      h.span.class("text-xs font-medium text-secondary").children("Project Name"),
                      Input(h, {
                        value: model.draftName,
                        size: "sm",
                        ariaLabel: "Project name",
                        testId: "project-settings-name-input",
                        onInput: (value) => ProjectSettingsModalMessage.UpdatedName({ value })
                      })
                    ),
                    h.div.class("flex flex-col gap-1.5").children(
                      h.span.class("text-xs font-medium text-secondary").children("Visibility"),
                      Select(h, {
                        key: "settings-visibility-select",
                        props: {
                          value: model.draftVisibility,
                          items: [...VISIBILITY_ITEMS],
                          size: "sm",
                          block: true,
                          ariaLabel: "Project visibility"
                        },
                        onEmit: {
                          Picked: ({ value }) =>
                            ProjectSettingsModalMessage.UpdatedVisibility({ value })
                        }
                      })
                    )
                  ),

                  h.div.class("flex flex-col gap-1.5").children(
                    h.span.class("text-xs font-medium text-secondary").children("Project Icon"),
                    h.div.class("flex flex-wrap items-center gap-1.5").children(
                      ...PROJECT_ICON_CHOICES.map((iconName) =>
                        Button(h, {
                          key: iconName,
                          color: model.draftIcon === iconName ? "primary" : "secondary",
                          variant: model.draftIcon === iconName ? "soft" : "outline",
                          size: "xs",
                          uniform: true,
                          attrs: { "aria-label": `Icon ${iconName}` },
                          onClick: ProjectSettingsModalMessage.PickedIcon({ icon: iconName }),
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
                        "What are you building or shipping in this project? The coordinator and all threads use this goal to stay aligned.",
                      rows: 3,
                      maxRows: 8,
                      autoResize: true,
                      size: "sm",
                      attrs: {
                        "aria-label": "Project goal",
                        "data-testid": "project-settings-goal-input"
                      },
                      onInput: (value) => ProjectSettingsModalMessage.UpdatedGoal({ value })
                    })
                  ),

                  h.div
                    .class("flex flex-col gap-3 rounded-xl border border-subtle bg-surface-secondary p-3.5")
                    .children(
                      h.span.class("text-xs font-semibold text-primary").children(
                        "Working Preferences & Model Split"
                      ),
                      h.div.class("grid grid-cols-1 gap-3 sm:grid-cols-2").children(
                        h.div.class("flex flex-col gap-1.5").children(
                          h.span.class("text-xs text-secondary").children("Coordinator Account"),
                          Select(h, {
                            key: "settings-coord-account",
                            props: {
                              value: model.draftCoordinatorProviderAccountId,
                              items: [...accountItems],
                              size: "sm",
                              block: true,
                              ariaLabel: "Coordinator provider account",
                              testId: "project-settings-coord-account"
                            },
                            onEmit: {
                              Picked: ({ value }) =>
                                ProjectSettingsModalMessage.UpdatedCoordinatorProviderAccount({
                                  value
                                })
                            }
                          })
                        ),
                        h.div.class("flex flex-col gap-1.5").children(
                          h.span.class("text-xs text-secondary").children("Coordinator Model"),
                          Select(h, {
                            key: `settings-coord-model-${model.draftCoordinatorProviderAccountId}`,
                            props: {
                              value: model.draftCoordinatorModel,
                              items: [...coordModelItems],
                              size: "sm",
                              block: true,
                              ariaLabel: "Coordinator model",
                              testId: "project-settings-coord-model"
                            },
                            onEmit: {
                              Picked: ({ value }) =>
                                ProjectSettingsModalMessage.UpdatedCoordinatorModel({ value })
                            }
                          })
                        ),
                        h.div.class("flex flex-col gap-1.5").children(
                          h.span.class("text-xs text-secondary").children("Coordinator Effort"),
                          Select(h, {
                            key: "settings-coord-effort",
                            props: {
                              value: model.draftCoordinatorEffort,
                              items: [...EFFORT_ITEMS],
                              size: "sm",
                              block: true,
                              ariaLabel: "Coordinator effort",
                              testId: "project-settings-coord-effort"
                            },
                            onEmit: {
                              Picked: ({ value }) =>
                                ProjectSettingsModalMessage.UpdatedCoordinatorEffort({ value })
                            }
                          })
                        ),
                        h.div.class("flex flex-col gap-1.5").children(
                          h.span.class("text-xs text-secondary").children("Coordinator Harness"),
                          Select(h, {
                            key: "settings-coord-harness",
                            props: {
                              value: model.draftCoordinatorHarness,
                              items: [...HARNESS_ITEMS],
                              size: "sm",
                              block: true,
                              ariaLabel: "Coordinator harness",
                              testId: "project-settings-coord-harness"
                            },
                            onEmit: {
                              Picked: ({ value }) =>
                                ProjectSettingsModalMessage.UpdatedCoordinatorHarness({ value })
                            }
                          })
                        ),
                        h.div.class("flex flex-col gap-1.5").children(
                          h.span.class("text-xs text-secondary").children("Default Thread Account"),
                          Select(h, {
                            key: "settings-thread-account",
                            props: {
                              value: model.draftThreadProviderAccountId,
                              items: [...accountItems],
                              size: "sm",
                              block: true,
                              ariaLabel: "Default thread provider account",
                              testId: "project-settings-thread-account"
                            },
                            onEmit: {
                              Picked: ({ value }) =>
                                ProjectSettingsModalMessage.UpdatedThreadProviderAccount({ value })
                            }
                          })
                        ),
                        h.div.class("flex flex-col gap-1.5").children(
                          h.span.class("text-xs text-secondary").children("Default Thread Model"),
                          Select(h, {
                            key: `settings-thread-model-${model.draftThreadProviderAccountId}`,
                            props: {
                              value: model.draftThreadModel,
                              items: [...threadModelItems],
                              size: "sm",
                              block: true,
                              ariaLabel: "Default thread model",
                              testId: "project-settings-thread-model"
                            },
                            onEmit: {
                              Picked: ({ value }) =>
                                ProjectSettingsModalMessage.UpdatedThreadModel({ value })
                            }
                          })
                        ),
                        h.div.class("flex flex-col gap-1.5").children(
                          h.span.class("text-xs text-secondary").children("Default Thread Effort"),
                          Select(h, {
                            key: "settings-thread-effort",
                            props: {
                              value: model.draftThreadEffort,
                              items: [...EFFORT_ITEMS],
                              size: "sm",
                              block: true,
                              ariaLabel: "Default thread effort",
                              testId: "project-settings-thread-effort"
                            },
                            onEmit: {
                              Picked: ({ value }) =>
                                ProjectSettingsModalMessage.UpdatedThreadEffort({ value })
                            }
                          })
                        ),
                        h.div.class("flex flex-col gap-1.5").children(
                          h.span.class("text-xs text-secondary").children("Default Thread Harness"),
                          Select(h, {
                            key: "settings-thread-harness",
                            props: {
                              value: model.draftThreadHarness,
                              items: [...HARNESS_ITEMS],
                              size: "sm",
                              block: true,
                              ariaLabel: "Default thread harness",
                              testId: "project-settings-thread-harness"
                            },
                            onEmit: {
                              Picked: ({ value }) =>
                                ProjectSettingsModalMessage.UpdatedThreadHarness({ value })
                            }
                          })
                        )
                      ),

                      h.div.class("grid grid-cols-1 gap-3 sm:grid-cols-2").children(
                        h.div.class("flex flex-col gap-1.5").children(
                          h.span.class("text-xs text-secondary").children("Default Execution Target"),
                          Select(h, {
                            key: "settings-default-target",
                            props: {
                              value: model.draftDefaultExecutionTarget,
                              items: [...EXECUTION_TARGET_ITEMS],
                              size: "sm",
                              block: true,
                              ariaLabel: "Default execution target",
                              testId: "project-settings-default-target"
                            },
                            onEmit: {
                              Picked: ({ value }) =>
                                ProjectSettingsModalMessage.UpdatedDefaultExecutionTarget({ value })
                            }
                          })
                        ),
                        h.div.class("flex flex-col gap-1.5").children(
                          h.span.class("text-xs text-secondary").children("Max Concurrent Threads (1–16)"),
                          Input(h, {
                            value: model.draftMaxConcurrentThreads,
                            size: "sm",
                            ariaLabel: "Max concurrent threads",
                            testId: "project-settings-max-threads-input",
                            onInput: (value) =>
                              ProjectSettingsModalMessage.UpdatedMaxConcurrent({ value })
                          })
                        )
                      ),

                      h.div.class("flex flex-col gap-2").children(
                        Switch(h, {
                          checked: model.draftPlanBeforeStart,
                          label: "Plan before starting threads",
                          testId: "project-settings-plan-switch",
                          onCheckedChange: (checked) =>
                            ProjectSettingsModalMessage.ToggledPlanBeforeStart({ checked })
                        }),
                        Switch(h, {
                          checked: model.draftAutoContinue,
                          label: "Auto-continue when usage limits reset",
                          testId: "project-settings-autocontinue-switch",
                          onCheckedChange: (checked) =>
                            ProjectSettingsModalMessage.ToggledAutoContinue({ checked })
                        })
                      ),

                      h.div.class("flex flex-wrap items-center justify-between gap-2 border-t border-subtle pt-2.5").children(
                        Switch(h, {
                          checked: model.draftPaused,
                          label: "Pause project (stops new threads & routines)",
                          testId: "project-settings-pause-switch",
                          onCheckedChange: (checked) =>
                            ProjectSettingsModalMessage.ToggledPaused({ checked })
                        }),
                        Switch(h, {
                          checked: model.draftPinned,
                          label: "Pin project",
                          onCheckedChange: (checked) =>
                            ProjectSettingsModalMessage.ToggledPinned({ checked })
                        })
                      )
                    ),

                  h.div.class("flex flex-col gap-1.5").children(
                    h.div.class("flex items-center justify-between gap-2").children(
                      h.span.class("text-xs font-medium text-secondary").children(
                        "Project instructions"
                      ),
                      h.span.class("font-mono text-[11px] text-tertiary").children(
                        `${model.draftInstructions.length} / 16,000`
                      )
                    ),
                    Textarea(h, {
                      value: model.draftInstructions,
                      placeholder:
                        "Standing rules, conventions, verification gates, and architectural constraints shared by the coordinator and every thread…",
                      rows: 4,
                      maxRows: 10,
                      autoResize: true,
                      size: "sm",
                      attrs: {
                        "aria-label": "Project instructions",
                        "data-testid": "project-settings-instructions-input"
                      },
                      onInput: (value) =>
                        ProjectSettingsModalMessage.UpdatedInstructions({ value })
                    })
                  ),

                  h.div.class("flex flex-wrap items-center justify-between gap-2 border-t border-subtle pt-3").children(
                    h.div.class("flex items-center gap-2").children(
                      Button(h, {
                        color: "secondary",
                        variant: "outline",
                        size: "xs",
                        onClick: ProjectSettingsModalMessage.ClickedArchive(),
                        children: project.archived ? "Restore Project" : "Archive Project"
                      }),
                      Button(h, {
                        color: "danger",
                        variant: "ghost",
                        size: "xs",
                        onClick: ProjectSettingsModalMessage.ClickedDelete(),
                        children: "Delete Project"
                      })
                    ),
                    Button(h, {
                      color: "primary",
                      variant: "solid",
                      size: "sm",
                      loading: model.saving,
                      attrs: { "data-testid": "project-settings-save-btn" },
                      onClick: ProjectSettingsModalMessage.ClickedSave(),
                      children: "Save Changes"
                    })
                  )
                )
            },
            {
              value: "memory",
              label: "Memory",
              icon: "brain",
              panel: () =>
                h.div.class("flex flex-col gap-4 pt-3").children(
                  h.div.class("flex flex-wrap items-center justify-between gap-2").children(
                    h.div.class("flex flex-col gap-0.5").children(
                      h.span.class("text-sm font-medium text-primary").children("Auto memory (MEMORY.md)"),
                      h.span.class("text-xs text-secondary").children(
                        `Last updated: ${formatTimestamp(project.memoryUpdatedAtMs)} · Materialized into every thread sandbox.`
                      )
                    ),
                    Button(h, {
                      color: "secondary",
                      variant: "outline",
                      size: "xs",
                      attrs: { "data-testid": "memory-toggle-raw-btn" },
                      onClick: ProjectSettingsModalMessage.ToggledRawMemoryEditor(),
                      children: model.editingRawMemory ? "Preview Markdown" : "Edit raw MEMORY.md"
                    })
                  ),

                  h.div.class("flex flex-col gap-2 rounded-xl border border-subtle bg-surface-secondary p-3.5").children(
                    h.span.class("text-xs font-medium text-primary").children(
                      "Tell OpenAgents what to change or remove"
                    ),
                    h.div.class("flex items-center gap-2").children(
                      h.div.class("flex-1").children(
                        Input(h, {
                          value: model.memoryInstruction,
                          placeholder:
                            "e.g. Remember to run pnpm verify before opening PRs, or Forget that we use Yarn",
                          size: "sm",
                          ariaLabel: "Memory instruction",
                          testId: "memory-instruction-input",
                          onInput: (value) =>
                            ProjectSettingsModalMessage.UpdatedMemoryInstruction({ value }),
                          onKeyDown: ({ key }) =>
                            key === "Enter"
                              ? ProjectSettingsModalMessage.ClickedApplyMemoryInstruction()
                              : undefined
                        })
                      ),
                      Button(h, {
                        color: "primary",
                        variant: "solid",
                        size: "sm",
                        loading: model.saving,
                        attrs: { "data-testid": "memory-apply-btn" },
                        onClick: ProjectSettingsModalMessage.ClickedApplyMemoryInstruction(),
                        children: "Apply"
                      })
                    )
                  ),

                  model.editingRawMemory
                    ? h.div.class("flex flex-col gap-2").children(
                      Textarea(h, {
                        value: model.draftMemoryDoc,
                        rows: 10,
                        maxRows: 18,
                        autoResize: true,
                        size: "sm",
                        attrs: {
                          "aria-label": "Raw MEMORY.md",
                          "data-testid": "memory-raw-textarea"
                        },
                        onInput: (value) =>
                          ProjectSettingsModalMessage.UpdatedRawMemory({ value })
                      }),
                      h.div.class("flex justify-end").children(
                        Button(h, {
                          color: "primary",
                          variant: "solid",
                          size: "sm",
                          loading: model.saving,
                          attrs: { "data-testid": "memory-save-raw-btn" },
                          onClick: ProjectSettingsModalMessage.ClickedSaveRawMemory(),
                          children: "Save MEMORY.md"
                        })
                      )
                    )
                    : h.div
                      .attrs({ "data-testid": "memory-preview" })
                      .class("max-h-72 overflow-y-auto rounded-xl border border-default bg-surface p-4 text-xs")
                      .children(
                        currentMemory.length > 0
                          ? MarkdownView(h, { content: currentMemory })
                          : h.p.class("text-tertiary").children(
                            "No project memory recorded yet. Use the box above or tell the Coordinator \"Remember that…\" to build shared memory."
                          )
                      )
                )
            },
            {
              value: "environment",
              label: "Environment",
              icon: "git-branch",
              panel: () =>
                h.div.class("flex flex-col gap-4 pt-3").children(
                  h.div.class("flex flex-col gap-1.5").children(
                    h.span.class("text-xs font-medium text-secondary").children(
                      "Default Sandbox Environment"
                    ),
                    Select(h, {
                      key: "settings-env-select",
                      props: {
                        value: model.draftEnvId,
                        items: envItems,
                        size: "sm",
                        block: true,
                        ariaLabel: "Default environment"
                      },
                      onEmit: {
                        Picked: ({ value }) => ProjectSettingsModalMessage.UpdatedEnvId({ value })
                      }
                    })
                  ),

                  h.div.class("flex flex-col gap-2").children(
                    h.span.class("text-xs font-medium text-secondary").children(
                      "Linked GitHub Repositories (Multi-Repo Support)"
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
                                onClick: ProjectSettingsModalMessage.RemovedRepo({ slug: repo.slug }),
                                children: Icon(h, { name: "x", size: 12 })
                              })
                            )
                        })
                      )
                      : h.p.class("text-xs text-tertiary").children(
                        "No repositories explicitly attached — threads inherit the default environment's repositories."
                      ),
                    h.div.class("flex items-center gap-2").children(
                      h.div.class("flex-1").children(
                        Input(h, {
                          value: model.repoInput,
                          placeholder: "owner/repo or owner/repo@branch",
                          size: "sm",
                          ariaLabel: "Add repository",
                          onInput: (value) =>
                            ProjectSettingsModalMessage.UpdatedRepoInput({ value }),
                          onKeyDown: ({ key }) =>
                            key === "Enter" ? ProjectSettingsModalMessage.AddedRepo() : undefined
                        })
                      ),
                      Button(h, {
                        color: "secondary",
                        variant: "outline",
                        size: "sm",
                        onClick: ProjectSettingsModalMessage.AddedRepo(),
                        children: [Icon(h, { name: "plus", size: 13 }), h.span("Add")]
                      })
                    ),
                    props.cachedRepos.length > 0
                      ? h.div.class("flex flex-wrap items-center gap-1.5").children(
                        h.span.class("text-[11px] text-tertiary").children("Instant warm repos:"),
                        ...props.cachedRepos.slice(0, 4).map((slug) =>
                          Button(h, {
                            key: slug,
                            color: "secondary",
                            variant: "soft",
                            size: "2xs",
                            onClick: ProjectSettingsModalMessage.QuickAddedRepo({ slug }),
                            children: slug
                          })
                        )
                      )
                      : null
                  ),

                  h.div.class("flex justify-end border-t border-subtle pt-3").children(
                    Button(h, {
                      color: "primary",
                      variant: "solid",
                      size: "sm",
                      loading: model.saving,
                      onClick: ProjectSettingsModalMessage.ClickedSave(),
                      children: "Save Environment"
                    })
                  )
                )
            },
            {
              value: "usage",
              label: "Usage",
              icon: "activity",
              panel: () =>
                h.div.class("flex flex-col gap-4 pt-3").children(
                  h.div.class("grid grid-cols-2 gap-2.5 sm:grid-cols-4").children(
                    ...[
                      { label: "Total Threads", value: usage.totalThreads },
                      { label: "Working", value: usage.workingThreads },
                      { label: "Waiting on You", value: usage.waitingThreads },
                      { label: "Ready for Review", value: usage.reviewThreads },
                      { label: "Open PRs", value: usage.openPrs },
                      { label: "Merged PRs", value: usage.mergedPrs },
                      { label: "Artifacts", value: usage.artifactCount },
                      { label: "Active Routines", value: usage.activeRoutines },
                      { label: "Connectors", value: usage.connectedServices },
                      { label: "Total Turns", value: usage.totalTurns }
                    ].map((metric) =>
                      h.div
                        .key(metric.label)
                        .class("flex flex-col gap-0.5 rounded-xl border border-subtle bg-surface-secondary p-3")
                        .children(
                          h.span.class("text-[11px] text-tertiary").children(metric.label),
                          h.span.class("font-mono text-lg font-semibold text-primary").children(
                            String(metric.value)
                          )
                        )
                    )
                  ),

                  h.div.class("flex flex-col gap-2").children(
                    h.span.class("text-xs font-medium text-secondary").children("Recent Activity"),
                    workspace.activity.length === 0
                      ? h.p.class("text-xs text-tertiary").children("No project activity yet.")
                      : h.div.class("flex max-h-52 flex-col gap-1.5 overflow-y-auto").children(
                        ...workspace.activity.slice(0, 20).map((entry, idx) =>
                          h.div
                            .key(`${entry.createdAtMs}-${idx}`)
                            .class("flex items-center justify-between gap-2 rounded-lg border border-subtle bg-surface px-3 py-1.5 text-xs")
                            .children(
                              h.span.class("truncate text-primary").children(entry.summary),
                              Badge(h, {
                                color: "secondary",
                                variant: "soft",
                                size: "sm",
                                children: entry.action
                              })
                            )
                        )
                      )
                  )
                )
            },
            {
              value: "debug",
              label: "Debug",
              icon: "terminal",
              panel: () =>
                h.div.class("flex flex-col gap-3 pt-3").children(
                  h.div.class("flex items-center justify-between gap-2").children(
                    h.span.class("text-xs font-medium text-secondary").children(
                      "Workspace State & Identifiers"
                    ),
                    CopyButton(h, {
                      key: `copy-debug-${project.id}`,
                      props: {
                        copyValue: debugText,
                        size: "xs",
                        variant: "outline",
                        color: "secondary",
                        ariaLabel: "Copy debug JSON"
                      }
                    })
                  ),
                  h.pre
                    .attrs({ "data-testid": "project-settings-debug-pre" })
                    .class(
                      "max-h-72 overflow-auto rounded-xl border border-subtle bg-surface-secondary p-3 font-mono text-[11px] text-secondary"
                    )
                    .children(debugText)
                )
            }
          ]
        })
      )
    })
  }
})
