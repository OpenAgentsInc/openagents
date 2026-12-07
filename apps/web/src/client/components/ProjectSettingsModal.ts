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
import { isCanonicalAgentQModelId } from "@openagentsinc/shared/agent-q-routing.ts"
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
  Button,
  CopyButton,
  Dialog,
  Input,
  MarkdownView,
  MoreMenu,
  Select,
  Switch,
  Tabs,
  Textarea
} from "@openagentsinc/ui/primitives"
import {
  SettingsAdvanced,
  SettingsNote,
  SettingsRow,
  SettingsSection,
  toggleSettingsAdvanced
} from "@openagentsinc/ui/workbench"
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
  notice: Schema.NullOr(Schema.String),
  /** The open `Advanced` folds, one per tab. */
  advancedOpen: Schema.Array(Schema.String)
})
export type ProjectSettingsModalModel = typeof ProjectSettingsModalModel.Type

export const ProjectSettingsModalMessage = UiSchema.TaggedEnum({
  Closed: {},
  SelectedTab: { tab: ProjectSettingsTab },
  ToggledAdvanced: { id: Schema.String, open: Schema.Boolean },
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
  { value: "low", label: "Low" },
  { value: "medium", label: "Medium" },
  { value: "high", label: "High" },
  { value: "max", label: "Max" }
] as const

const HARNESS_ITEMS = [
  { value: "auto", label: formatHarnessLabel("auto") },
  ...PROVIDER_HARNESSES.map((h) => ({ value: h, label: formatHarnessLabel(h) }))
] as const

const EXECUTION_TARGET_ITEMS = [
  { value: "auto", label: "Auto" },
  { value: "cloud", label: "Cloud" },
  { value: "desktop", label: "Connected workstation" }
] as const

const VISIBILITY_ITEMS = [
  { value: "private", label: "Only you" },
  { value: "team", label: "Team" },
  { value: "public", label: "Anyone with link" }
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
    { value: "__default__", label: "OpenAgents" }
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
): ReadonlyArray<{ readonly value: string; readonly label: string; readonly disabled?: boolean }> => {
  const acct =
    accountId !== "__default__" && accountId !== MANAGED_PROVIDER_ACCOUNT_ID
      ? (accounts ?? []).find((a) => a.providerAccountId === accountId)
      : (accounts ?? []).find((a) => a.providerAccountId === MANAGED_PROVIDER_ACCOUNT_ID)
  const rawModels =
    acct && acct.availableModels.length > 0
      ? acct.availableModels.map((m) => ({
          value: m.id,
          label: m.label,
          ...(!isCanonicalAgentQModelId(m.id) ? { disabled: true } : {})
        }))
      : acct
        ? DEFAULT_PROVIDER_MODELS[acct.provider].map((m) => ({
            value: m.id,
            label: m.label,
            ...(!isCanonicalAgentQModelId(m.id) ? { disabled: true } : {})
          }))
        : OA_DEFAULT_MODELS.map((m) => ({
            value: m.id,
            label: m.label,
            ...(m.disabled === true ? { disabled: true } : {})
          }))
  const withAgentQ = rawModels.some((m) => isCanonicalAgentQModelId(m.value))
    ? rawModels
    : [{ value: "agent-q/agent-q", label: "Agent Q" }, ...rawModels]
  return [{ value: "__default__", label: "Account default" }, ...withAgentQ]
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
    notice: null,
    advancedOpen: []
  }),
  update: {
    Closed: ($) => $.evolve({ error: null, notice: null }).emit(ProjectSettingsModalEmit.RequestedClose()),
    SelectedTab: ($, { tab }) => $.evolve({ activeTab: tab, error: null, notice: null }),
    ToggledAdvanced: ($, { id, open }) =>
      $.evolve({ advancedOpen: toggleSettingsAdvanced($.model.advancedOpen, id, open) }),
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
          error: "Enter a repo like owner/repo."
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
          return $.evolve({ error: "Enter a repo like owner/repo." })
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
          notice: "Saved."
        }).emit(ProjectSettingsModalEmit.ChangedProject()),
    UpdatedMemoryInstruction: ($, { value }) =>
      $.evolve({ memoryInstruction: value, error: null }),
    ClickedApplyMemoryInstruction: ($) => {
      const text = $.model.memoryInstruction.trim()
      if (text.length === 0) {
        return $.evolve({ error: "Say what to remember or forget." })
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
          notice: "Memory updated."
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
    const activeTab: ProjectSettingsTab = model.activeTab === "debug" ? "usage" : model.activeTab

    const scopedEnvs = filterEnvironmentsForContext({
      environments: props.environments,
      activeTeamId: project.teamId,
      teams: props.teams,
      projects: [project],
      includeEnvId: project.defaultEnvironmentId
    })
    const envItems = [
      { value: "__default__", label: "Workspace default" },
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

    const onToggleAdvanced = (id: string, open: boolean) =>
      ProjectSettingsModalMessage.ToggledAdvanced({ id, open })

    const selectControl = (options: {
      readonly key: string
      readonly value: string
      readonly items: ReadonlyArray<{ readonly value: string; readonly label: string }>
      readonly ariaLabel: string
      readonly testId?: string
      readonly onPick: (value: string) => ProjectSettingsModalMessage
    }) =>
      Select(h, {
        key: options.key,
        props: {
          value: options.value,
          items: [...options.items],
          size: "sm",
          variant: "outline",
          ariaLabel: options.ariaLabel,
          ...(options.testId !== undefined ? { testId: options.testId } : {})
        },
        onEmit: { Picked: ({ value }) => options.onPick(value) }
      })

    const switchRow = (options: {
      readonly key: string
      readonly label: string
      readonly checked: boolean
      readonly hint?: string
      readonly testId?: string
      readonly onChange: (checked: boolean) => ProjectSettingsModalMessage
    }) =>
      SettingsRow(h, {
        key: options.key,
        label: options.label,
        ...(options.hint !== undefined
          ? { hint: { id: `project-settings-hint-${options.key}`, sentence: options.hint } }
          : {}),
        control: Switch(h, {
          checked: options.checked,
          ariaLabel: options.label,
          ...(options.testId !== undefined ? { testId: options.testId } : {}),
          onCheckedChange: options.onChange
        })
      })

    const selectRow = (options: {
      readonly key: string
      readonly label: string
      readonly value: string
      readonly items: ReadonlyArray<{ readonly value: string; readonly label: string }>
      readonly ariaLabel: string
      readonly testId?: string
      readonly hint?: string
      readonly onPick: (value: string) => ProjectSettingsModalMessage
    }) =>
      SettingsRow(h, {
        key: `row-${options.key}`,
        label: options.label,
        ...(options.hint !== undefined
          ? { hint: { id: `project-settings-hint-${options.key}`, sentence: options.hint } }
          : {}),
        control: selectControl(options)
      })

    const metricRow = (label: string, value: number) =>
      SettingsRow(h, {
        key: `metric-${label}`,
        pair: { primary: label, muted: String(value) }
      })

    const generalTab = () =>
      SettingsSection(h, {
        title: "General",
        hideTitle: true,
        testId: "project-settings-general",
        rows: [
          SettingsRow(h, {
            key: "row-name",
            label: "Name",
            control: Input(h, {
              value: model.draftName,
              size: "sm",
              ariaLabel: "Project name",
              testId: "project-settings-name-input",
              onInput: (value) => ProjectSettingsModalMessage.UpdatedName({ value })
            })
          }),
          selectRow({
            key: `settings-thread-model-${model.draftThreadProviderAccountId}`,
            label: "Model",
            value: model.draftThreadModel,
            items: threadModelItems,
            ariaLabel: "Default thread model",
            testId: "project-settings-thread-model",
            hint: "The model new threads start with.",
            onPick: (value) => ProjectSettingsModalMessage.UpdatedThreadModel({ value })
          })
        ],
        after: [
          h.div.class("oa-settings-fields").children(
            Textarea(h, {
              value: model.draftGoal,
              placeholder: "Project goal",
              rows: 2,
              maxRows: 8,
              autoResize: true,
              size: "sm",
              attrs: {
                "aria-label": "Project goal",
                "data-testid": "project-settings-goal-input"
              },
              onInput: (value) => ProjectSettingsModalMessage.UpdatedGoal({ value })
            }),
            SettingsNote(h, { text: `${model.draftGoal.length} / 8,000` })
          ),
          SettingsAdvanced(h, {
            id: "general",
            openIds: model.advancedOpen,
            onToggle: onToggleAdvanced,
            rows: [
              selectRow({
                key: "settings-visibility-select",
                label: "Visibility",
                value: model.draftVisibility,
                items: VISIBILITY_ITEMS,
                ariaLabel: "Project visibility",
                onPick: (value) => ProjectSettingsModalMessage.UpdatedVisibility({ value })
              }),
              SettingsRow(h, {
                key: "row-icon",
                label: "Icon",
                control: h.div.class("flex flex-wrap items-center gap-1").children(
                  ...PROJECT_ICON_CHOICES.map((iconName) =>
                    Button(h, {
                      key: iconName,
                      color: "secondary",
                      variant: model.draftIcon === iconName ? "soft" : "ghost",
                      size: "xs",
                      uniform: true,
                      attrs: {
                        "aria-label": `Icon ${iconName}`,
                        "aria-pressed": model.draftIcon === iconName ? "true" : "false"
                      },
                      onClick: ProjectSettingsModalMessage.PickedIcon({ icon: iconName }),
                      children: Icon(h, { name: iconName, size: 14 })
                    })
                  )
                )
              }),
              selectRow({
                key: "settings-thread-account",
                label: "Thread account",
                value: model.draftThreadProviderAccountId,
                items: accountItems,
                ariaLabel: "Default thread provider account",
                testId: "project-settings-thread-account",
                onPick: (value) => ProjectSettingsModalMessage.UpdatedThreadProviderAccount({ value })
              }),
              selectRow({
                key: "settings-thread-effort",
                label: "Thread effort",
                value: model.draftThreadEffort,
                items: EFFORT_ITEMS,
                ariaLabel: "Default thread effort",
                testId: "project-settings-thread-effort",
                onPick: (value) => ProjectSettingsModalMessage.UpdatedThreadEffort({ value })
              }),
              selectRow({
                key: "settings-thread-harness",
                label: "Thread harness",
                value: model.draftThreadHarness,
                items: HARNESS_ITEMS,
                ariaLabel: "Default thread harness",
                testId: "project-settings-thread-harness",
                onPick: (value) => ProjectSettingsModalMessage.UpdatedThreadHarness({ value })
              }),
              selectRow({
                key: "settings-coord-account",
                label: "Coordinator account",
                value: model.draftCoordinatorProviderAccountId,
                items: accountItems,
                ariaLabel: "Coordinator provider account",
                testId: "project-settings-coord-account",
                onPick: (value) =>
                  ProjectSettingsModalMessage.UpdatedCoordinatorProviderAccount({ value })
              }),
              selectRow({
                key: `settings-coord-model-${model.draftCoordinatorProviderAccountId}`,
                label: "Coordinator model",
                value: model.draftCoordinatorModel,
                items: coordModelItems,
                ariaLabel: "Coordinator model",
                testId: "project-settings-coord-model",
                onPick: (value) => ProjectSettingsModalMessage.UpdatedCoordinatorModel({ value })
              }),
              selectRow({
                key: "settings-coord-effort",
                label: "Coordinator effort",
                value: model.draftCoordinatorEffort,
                items: EFFORT_ITEMS,
                ariaLabel: "Coordinator effort",
                testId: "project-settings-coord-effort",
                onPick: (value) => ProjectSettingsModalMessage.UpdatedCoordinatorEffort({ value })
              }),
              selectRow({
                key: "settings-coord-harness",
                label: "Coordinator harness",
                value: model.draftCoordinatorHarness,
                items: HARNESS_ITEMS,
                ariaLabel: "Coordinator harness",
                testId: "project-settings-coord-harness",
                onPick: (value) => ProjectSettingsModalMessage.UpdatedCoordinatorHarness({ value })
              }),
              selectRow({
                key: "settings-default-target",
                label: "Runs on",
                value: model.draftDefaultExecutionTarget,
                items: EXECUTION_TARGET_ITEMS,
                ariaLabel: "Default execution target",
                testId: "project-settings-default-target",
                onPick: (value) =>
                  ProjectSettingsModalMessage.UpdatedDefaultExecutionTarget({ value })
              }),
              SettingsRow(h, {
                key: "row-max-threads",
                label: "Threads at once",
                hint: { id: "project-settings-hint-max-threads", sentence: "From 1 to 16." },
                control: Input(h, {
                  value: model.draftMaxConcurrentThreads,
                  size: "sm",
                  ariaLabel: "Max concurrent threads",
                  testId: "project-settings-max-threads-input",
                  onInput: (value) => ProjectSettingsModalMessage.UpdatedMaxConcurrent({ value })
                })
              }),
              switchRow({
                key: "plan",
                label: "Plan first",
                hint: "Plan before starting threads.",
                checked: model.draftPlanBeforeStart,
                testId: "project-settings-plan-switch",
                onChange: (checked) => ProjectSettingsModalMessage.ToggledPlanBeforeStart({ checked })
              }),
              switchRow({
                key: "autocontinue",
                label: "Resume after limits",
                hint: "Continue when usage limits reset.",
                checked: model.draftAutoContinue,
                testId: "project-settings-autocontinue-switch",
                onChange: (checked) => ProjectSettingsModalMessage.ToggledAutoContinue({ checked })
              }),
              switchRow({
                key: "pause",
                label: "Paused",
                hint: "Stops new threads and routines.",
                checked: model.draftPaused,
                testId: "project-settings-pause-switch",
                onChange: (checked) => ProjectSettingsModalMessage.ToggledPaused({ checked })
              }),
              switchRow({
                key: "pin",
                label: "Pinned",
                checked: model.draftPinned,
                onChange: (checked) => ProjectSettingsModalMessage.ToggledPinned({ checked })
              })
            ],
            children: [
              Textarea(h, {
                value: model.draftInstructions,
                placeholder: "Run tests before every PR",
                rows: 3,
                maxRows: 10,
                autoResize: true,
                size: "sm",
                attrs: {
                  "aria-label": "Project instructions",
                  "data-testid": "project-settings-instructions-input"
                },
                onInput: (value) => ProjectSettingsModalMessage.UpdatedInstructions({ value })
              }),
              SettingsNote(h, { text: `${model.draftInstructions.length} / 16,000` })
            ]
          })
        ]
      })

    const memoryTab = () =>
      SettingsSection(h, {
        title: "Memory",
        hideTitle: true,
        testId: "project-settings-memory",
        rows: [
          SettingsRow(h, {
            key: "row-memory-updated",
            pair: { primary: "Updated", muted: formatTimestamp(project.memoryUpdatedAtMs) },
            hint: {
              id: "project-settings-hint-memory",
              name: "Memory",
              sentence: "Every thread in this project reads this memory."
            },
            control: Button(h, {
              color: "secondary",
              variant: "ghost",
              size: "xs",
              attrs: { "data-testid": "memory-toggle-raw-btn" },
              onClick: ProjectSettingsModalMessage.ToggledRawMemoryEditor(),
              children: model.editingRawMemory ? "Preview" : "Edit"
            })
          })
        ],
        after: [
          h.div.class("oa-settings-fields").children(
            h.div.class("flex items-center gap-2").children(
              h.div.class("min-w-0 flex-1").children(
                Input(h, {
                  value: model.memoryInstruction,
                  placeholder: "Remember to run tests",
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
                color: "secondary",
                variant: "outline",
                size: "sm",
                loading: model.saving,
                attrs: { "data-testid": "memory-apply-btn" },
                onClick: ProjectSettingsModalMessage.ClickedApplyMemoryInstruction(),
                children: "Apply"
              })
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
                  onInput: (value) => ProjectSettingsModalMessage.UpdatedRawMemory({ value })
                }),
                h.div.class("flex justify-end").children(
                  Button(h, {
                    color: "secondary",
                    variant: "outline",
                    size: "sm",
                    loading: model.saving,
                    attrs: { "data-testid": "memory-save-raw-btn" },
                    onClick: ProjectSettingsModalMessage.ClickedSaveRawMemory(),
                    children: "Save memory"
                  })
                )
              )
              : h.div
                .attrs({ "data-testid": "memory-preview" })
                .class("max-h-72 overflow-y-auto text-xs")
                .children(
                  currentMemory.length > 0
                    ? MarkdownView(h, { content: currentMemory })
                    : SettingsNote(h, { text: "No memory yet." })
                )
          )
        ]
      })

    const environmentTab = () =>
      h.div.class("flex flex-col gap-4").children(
        SettingsSection(h, {
          title: "Environment",
          hideTitle: true,
          testId: "project-settings-environment",
          rows: [
            selectRow({
              key: "settings-env-select",
              label: "Environment",
              value: model.draftEnvId,
              items: envItems,
              ariaLabel: "Default environment",
              hint: "Where new threads run.",
              onPick: (value) => ProjectSettingsModalMessage.UpdatedEnvId({ value })
            })
          ]
        }),
        SettingsSection(h, {
          title: "Repos",
          testId: "project-settings-repos",
          rows: model.draftRepos.map((repo) => {
            const warm = cachedLower.has(repo.slug.toLowerCase())
            return SettingsRow(h, {
              key: `repo-${repo.slug}`,
              icon: "git-branch",
              ...(warm
                ? { pair: { primary: repo.slug, muted: "Ready" } }
                : { title: repo.slug }),
              hint: {
                id: `project-settings-hint-repo-${repo.slug}`,
                name: "Repo",
                sentence: `Cloned to ./${repoDirName(repo)}.`
              },
              control: Button(h, {
                color: "secondary",
                variant: "ghost",
                size: "xs",
                uniform: true,
                attrs: { "aria-label": `Remove ${repo.slug}` },
                onClick: ProjectSettingsModalMessage.RemovedRepo({ slug: repo.slug }),
                children: Icon(h, { name: "x", size: 14 })
              })
            })
          }),
          after: [
            model.draftRepos.length === 0
              ? SettingsNote(h, { text: "No repos. Threads use the environment's repos." })
              : null,
            h.div.class("oa-settings-fields").children(
              h.div.class("flex items-center gap-2").children(
                h.div.class("min-w-0 flex-1").children(
                  Input(h, {
                    value: model.repoInput,
                    placeholder: "owner/repo",
                    size: "sm",
                    ariaLabel: "Add repository",
                    onInput: (value) => ProjectSettingsModalMessage.UpdatedRepoInput({ value }),
                    onKeyDown: ({ key }) =>
                      key === "Enter" ? ProjectSettingsModalMessage.AddedRepo() : undefined
                  })
                ),
                Button(h, {
                  color: "secondary",
                  variant: "outline",
                  size: "sm",
                  onClick: ProjectSettingsModalMessage.AddedRepo(),
                  children: "Add"
                })
              )
            ),
            props.cachedRepos.length > 0
              ? SettingsAdvanced(h, {
                id: "environment",
                openIds: model.advancedOpen,
                onToggle: onToggleAdvanced,
                rows: props.cachedRepos.slice(0, 4).map((slug) =>
                  SettingsRow(h, {
                    key: `cached-${slug}`,
                    icon: "git-branch",
                    pair: { primary: slug, muted: "Ready" },
                    control: Button(h, {
                      color: "secondary",
                      variant: "ghost",
                      size: "xs",
                      onClick: ProjectSettingsModalMessage.QuickAddedRepo({ slug }),
                      children: "Add"
                    })
                  })
                )
              })
              : null
          ]
        })
      )

    const usageTab = () =>
      h.div.class("flex flex-col gap-4").children(
        SettingsSection(h, {
          title: "Usage",
          hideTitle: true,
          testId: "project-settings-usage",
          rows: [
            metricRow("Threads", usage.totalThreads),
            metricRow("Working", usage.workingThreads),
            metricRow("Open PRs", usage.openPrs),
            metricRow("Total Turns", usage.totalTurns)
          ]
        }),
        SettingsSection(h, {
          title: "Activity",
          rows: workspace.activity.slice(0, 20).map((entry, idx) =>
            SettingsRow(h, {
              key: `activity-${entry.createdAtMs}-${idx}`,
              title: entry.summary,
              control: h.span.class("oa-settings-value").children(entry.action.replace(/_/g, " "))
            })
          ),
          after: [
            workspace.activity.length === 0 ? SettingsNote(h, { text: "No activity yet." }) : null,
            SettingsAdvanced(h, {
              id: "usage",
              openIds: model.advancedOpen,
              onToggle: onToggleAdvanced,
              rows: [
                metricRow("Waiting on you", usage.waitingThreads),
                metricRow("Ready for review", usage.reviewThreads),
                metricRow("Merged PRs", usage.mergedPrs),
                metricRow("Artifacts", usage.artifactCount),
                metricRow("Routines", usage.activeRoutines),
                metricRow("Connectors", usage.connectedServices),
                SettingsRow(h, {
                  key: "row-debug",
                  label: "Project data",
                  control: CopyButton(h, {
                    key: `copy-debug-${project.id}`,
                    props: {
                      copyValue: debugText,
                      size: "xs",
                      variant: "ghost",
                      color: "secondary",
                      ariaLabel: "Copy project data"
                    }
                  })
                })
              ],
              children: [
                h.pre
                  .attrs({ "data-testid": "project-settings-debug-pre" })
                  .class("max-h-72 overflow-auto font-mono text-xs text-secondary")
                  .children(debugText)
              ]
            })
          ]
        })
      )

    const canSave = activeTab === "general" || activeTab === "environment"

    return Dialog(h, {
      key: `project-settings-dialog-${project.id}`,
      open: props.open,
      onClose: ProjectSettingsModalMessage.Closed(),
      title: "Project settings",
      size: "lg",
      testId: "project-settings-modal",
      children: h.div.class("flex flex-col gap-3").children(
        Tabs(h, {
          key: `project-settings-tabs-${project.id}`,
          value: activeTab,
          testId: "project-settings-tabs",
          onSelect: (tab) => ProjectSettingsModalMessage.SelectedTab({ tab: toSettingsTab(tab) }),
          tabs: [
            { value: "general", label: "General", panel: generalTab },
            { value: "memory", label: "Memory", panel: memoryTab },
            { value: "environment", label: "Environment", panel: environmentTab },
            { value: "usage", label: "Usage", panel: usageTab }
          ]
        }),
        model.error !== null
          ? SettingsNote(h, { text: model.error, tone: "alert", testId: "project-settings-error" })
          : null,
        model.notice !== null
          ? SettingsNote(h, { text: model.notice, testId: "project-settings-notice" })
          : null,
        h.div.class("flex items-center justify-between gap-2").children(
          MoreMenu(h, {
            key: `project-settings-more-${project.id}`,
            label: "More project actions",
            side: "top",
            testId: "project-settings-more",
            items: [
              {
                value: "archive",
                label: project.archived ? "Restore" : "Archive",
                icon: "archive",
                testId: "project-settings-archive"
              },
              {
                value: "delete",
                label: "Delete",
                icon: "trash",
                danger: true,
                testId: "project-settings-delete"
              }
            ],
            onPick: (value) =>
              value === "archive"
                ? ProjectSettingsModalMessage.ClickedArchive()
                : value === "delete"
                  ? ProjectSettingsModalMessage.ClickedDelete()
                  : undefined
          }),
          canSave
            ? Button(h, {
              color: "primary",
              variant: "solid",
              size: "sm",
              loading: model.saving,
              attrs: { "data-testid": "project-settings-save-btn" },
              onClick: ProjectSettingsModalMessage.ClickedSave(),
              children: "Save"
            })
            : null
        )
      )
    })
  }
})
