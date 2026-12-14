import { Schema } from "effect"
import { UiSchema } from "effect/ui"
import type { Html } from "effect/ui/html"
import { EnvironmentRepo } from "@openagentsinc/shared/environments.ts"
import { CONNECTOR_CATALOG } from "@openagentsinc/shared/project-connectors.ts"
import {
  ProjectRecord,
  ProjectVisibility,
  type ProjectWorkspaceBundle,
  type ThreadTriageState
} from "@openagentsinc/shared/teams-projects.ts"
import {
  Button,
  ButtonLink,
  DataflowGraph,
  DataflowGraphInspector,
  DataflowGraphState,
  dataflowInspectorRing,
  EmptyMessage,
  Icon,
  type IconName,
  Input,
  projectProjectRoutinesToDataflowGraph,
  type RingGlyphOptions,
  Row,
  RowList,
  SegmentedControl,
  Select,
  SettingsRow,
  SettingsSection,
  Switch,
  Textarea
} from "@openagentsinc/ui"
import {
  CommandAck,
  CoordinatorMessageAck,
  SaveProjectAck,
  SpawnProjectThreadAck
} from "../commands/SessionCommands.ts"
import {
  formatRelativeAge,
  PROJECT_SECTION,
  PROJECT_VISIBILITY_OPTIONS as VISIBILITY_OPTIONS,
  projectField,
  projectFormFooter,
  TRIAGE_LABELS
} from "./projectUiShared.ts"

export const WorkspaceTab = Schema.Literals([
  "overview",
  "threads",
  "prs",
  "context",
  "routines",
  "connectors",
  "settings"
])
export type WorkspaceTab = typeof WorkspaceTab.Type

export const toVisibility = (raw: string): ProjectVisibility =>
  raw === "team" || raw === "public" ? raw : "private"

export const ringForTriage = (state: ThreadTriageState): RingGlyphOptions => {
  switch (state) {
    case "working":
      return { state: "working" }
    case "waiting_on_user":
      return { state: "semantic", tone: "warn" }
    case "ready_for_review":
      return { state: "semantic", tone: "info" }
    case "resolved":
      return { state: "semantic", tone: "ok" }
    default:
      return { state: "idle" }
  }
}

export const labelForTriage = (state: ThreadTriageState): string => TRIAGE_LABELS[state] ?? "Idle"

export const connectorIconName = (raw: string): IconName => {
  switch (raw) {
    case "folder":
    case "activity":
    case "git-branch":
    case "layers":
    case "zap":
    case "cloud":
    case "database":
    case "palette":
    case "message-square":
    case "file-text":
    case "globe":
    case "bell":
    case "plug":
      return raw
    case "check-square":
      return "check"
    default:
      return "plug"
  }
}

export const ProjectWorkspacePageProps = Schema.Struct({
  projectId: Schema.String,
  signedIn: Schema.optional(Schema.Boolean),
  sidebarOpen: Schema.optional(Schema.Boolean),
  activeTeamId: Schema.optional(Schema.NullOr(Schema.String)),
  userName: Schema.optional(Schema.String),
  userEmail: Schema.optional(Schema.String)
})

export const ProjectWorkspaceModel = Schema.Struct({
  sidebarOpen: Schema.Boolean,
  localTeamId: Schema.NullOr(Schema.String),
  localTeamTouched: Schema.Boolean,
  refreshNonce: Schema.Number,
  activeTab: WorkspaceTab,
  selectedModel: Schema.String,
  readyModelIds: Schema.NullOr(Schema.Array(Schema.String)),
  busy: Schema.Boolean,
  error: Schema.NullOr(Schema.String),
  notice: Schema.NullOr(Schema.String),
  coordinatorSummary: Schema.NullOr(Schema.String),
  // Threads
  threadFormOpen: Schema.Boolean,
  threadDraftTitle: Schema.String,
  threadDraftPrompt: Schema.String,
  threadDraftBranch: Schema.String,
  threadSearch: Schema.String,
  askDrafts: Schema.Record(Schema.String, Schema.String),
  // Context & Library
  editingMemory: Schema.Boolean,
  memoryDraft: Schema.String,
  libraryFormOpen: Schema.Boolean,
  libraryDraftTitle: Schema.String,
  libraryDraftContent: Schema.String,
  expandedLibraryId: Schema.NullOr(Schema.String),
  // Routines
  routineFormOpen: Schema.Boolean,
  routineGraphState: DataflowGraphState,
  routineDraftName: Schema.String,
  routineDraftSchedule: Schema.String,
  routineDraftCron: Schema.String,
  routineDraftPrompt: Schema.String,
  // Settings draft
  settingsInitializedForId: Schema.NullOr(Schema.String),
  settingsName: Schema.String,
  settingsGoal: Schema.String,
  settingsDescription: Schema.String,
  settingsRepos: Schema.Array(EnvironmentRepo),
  settingsRepoInput: Schema.String,
  settingsVisibility: ProjectVisibility,
  settingsPaused: Schema.Boolean,
  settingsPinned: Schema.Boolean,
  confirmDelete: Schema.Boolean
})
export type ProjectWorkspaceModel = typeof ProjectWorkspaceModel.Type

export const ProjectWorkspaceMessage = UiSchema.TaggedEnum({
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
  SelectedTab: {
    tab: WorkspaceTab,
    project: Schema.optional(ProjectRecord),
    openThreadForm: Schema.optional(Schema.Boolean)
  },
  ChangedModel: { model: Schema.String },
  LoadedReadyModels: { readyIds: Schema.Array(Schema.String) },
  SubmittedCoordinator: { prompt: Schema.String },
  SettledCoordinator: { result: CoordinatorMessageAck },
  // Threads & asks
  ToggledThreadForm: { open: Schema.Boolean },
  UpdatedThreadTitle: { value: Schema.String },
  UpdatedThreadPrompt: { value: Schema.String },
  UpdatedThreadBranch: { value: Schema.String },
  UpdatedThreadSearch: { value: Schema.String },
  SubmittedNewThread: {},
  SettledSpawnThread: { result: SpawnProjectThreadAck },
  UpdatedAskDraft: { threadId: Schema.String, value: Schema.String },
  SubmittedAskReply: { threadId: Schema.String },
  ClickedToggleThreadResolved: { threadId: Schema.String, resolved: Schema.Boolean },
  OpenedConversation: { conversationId: Schema.String },
  // PRs
  ClickedSyncPrs: {},
  ClickedMergePr: { prId: Schema.String },
  // Context & Library
  StartedEditMemory: { initial: Schema.String },
  CancelledEditMemory: {},
  UpdatedMemoryDraft: { value: Schema.String },
  SubmittedMemory: {},
  SettledMemory: { result: SaveProjectAck },
  ToggledLibraryForm: { open: Schema.Boolean },
  UpdatedLibraryTitle: { value: Schema.String },
  UpdatedLibraryContent: { value: Schema.String },
  SubmittedLibraryItem: {},
  ToggledLibraryExpand: { itemId: Schema.String },
  ClickedDeleteLibraryItem: { itemId: Schema.String },
  // Routines
  ToggledRoutineForm: { open: Schema.Boolean },
  SetRoutineGraphState: { state: DataflowGraphState },
  UpdatedRoutineName: { value: Schema.String },
  UpdatedRoutineSchedule: { value: Schema.String },
  UpdatedRoutineCron: { value: Schema.String },
  UpdatedRoutinePrompt: { value: Schema.String },
  SubmittedRoutine: {},
  ClickedToggleRoutine: { routineId: Schema.String, enabled: Schema.Boolean },
  ClickedRunRoutine: { routineId: Schema.String },
  ClickedDeleteRoutine: { routineId: Schema.String },
  // Connectors
  ClickedToggleConnector: {
    slug: Schema.String,
    name: Schema.String,
    category: Schema.String,
    description: Schema.String,
    enabled: Schema.Boolean
  },
  // Settings
  UpdatedSettingsName: { value: Schema.String },
  UpdatedSettingsGoal: { value: Schema.String },
  UpdatedSettingsDescription: { value: Schema.String },
  UpdatedSettingsRepoInput: { value: Schema.String },
  AddedSettingsRepo: {},
  RemovedSettingsRepo: { slug: Schema.String },
  UpdatedSettingsVisibility: { value: Schema.String },
  ToggledSettingsPaused: { checked: Schema.Boolean },
  ToggledSettingsPinned: { checked: Schema.Boolean },
  SubmittedSettings: { project: ProjectRecord },
  SettledSettings: { result: SaveProjectAck },
  ClickedArchiveProject: { archived: Schema.Boolean },
  SettledArchiveProject: { result: SaveProjectAck },
  RequestedDeleteProject: {},
  CancelledDeleteProject: {},
  ConfirmedDeleteProject: {},
  SettledDeleteProject: { result: CommandAck },
  SettledAction: { result: CommandAck, okNotice: Schema.String }
})
export type ProjectWorkspaceMessage = typeof ProjectWorkspaceMessage.Type

export const ProjectWorkspaceEmit = UiSchema.TaggedEnum({
  ToggledSidebar: {},
  OpenedCommandPalette: {},
  SelectedTeam: { teamId: Schema.NullOr(Schema.String) },
  OpenedTeams: {},
  OpenedSettings: {},
  RequestedSignOut: {}
})

export const renderProjectWorkspaceSecondaryTab = (
  h: Html.H<ProjectWorkspaceMessage>,
  model: ProjectWorkspaceModel,
  workspace: ProjectWorkspaceBundle,
  project: ProjectRecord
) => {
  const { usage } = workspace

  if (model.activeTab === "prs") {
    return h.div
      .class("oa-settings-stack")
      .attrs({ "data-testid": "project-tab-panel-prs" })
      .children(
        h.div.class("oa-proj-head").children(
          h.span.class("oa-proj-subtitle").children(`${usage.openPrs} / ${usage.mergedPrs}`),
          Button(h, {
            variant: "outline",
            color: "secondary",
            size: "xs",
            disabled: model.busy,
            attrs: { "data-testid": "project-sync-prs-btn" },
            onClick: ProjectWorkspaceMessage.ClickedSyncPrs(),
            children: PROJECT_SECTION.syncPrs
          })
        ),
        workspace.pullRequests.length === 0
          ? EmptyMessage(h, {
              title: PROJECT_SECTION.noPrs
            })
          : RowList(h, {
              label: PROJECT_SECTION.prs,
              testId: "project-prs-list",
              children: workspace.pullRequests.map((pr) =>
                Row(h, {
                  key: pr.id,
                  pair: {
                    primary: `#${pr.prNumber} ${pr.title}`,
                    muted: `${pr.repoSlug} · +${pr.additions}/-${pr.deletions}`
                  },
                  ring: {
                    state: "semantic",
                    tone:
                      pr.status === "merged"
                        ? "ok"
                        : pr.ciFailed > 0
                          ? "alert"
                          : pr.status === "approved"
                            ? "info"
                            : "warn"
                  },
                  size: "settings",
                  control: h.div.class("oa-proj-row-actions").children(
                    h.span.class("oa-proj-meta-muted").children(pr.status),
                    pr.url.length > 0
                      ? ButtonLink(h, {
                          href: pr.url,
                          attrs: {
                            target: "_blank",
                            rel: "noopener noreferrer"
                          },
                          variant: "ghost",
                          color: "secondary",
                          size: "xs",
                          children: PROJECT_SECTION.github
                        })
                      : null,
                    pr.status === "open" || pr.status === "approved"
                      ? Button(h, {
                          variant: "outline",
                          color: "secondary",
                          size: "xs",
                          disabled: model.busy,
                          onClick: ProjectWorkspaceMessage.ClickedMergePr({ prId: pr.id }),
                          children: PROJECT_SECTION.merge
                        })
                      : null
                  )
                })
              )
            })
      )
  }

  if (model.activeTab === "context") {
    const contextDoc = (project.memoryDoc ?? "").trim() || (project.instructions ?? "").trim()
    return h.div
      .class("oa-settings-stack")
      .attrs({ "data-testid": "project-tab-panel-context" })
      .children(
        h.div.class("oa-proj-head").children(
          h.span.class("oa-proj-subtitle").children(PROJECT_SECTION.memory),
          !model.editingMemory
            ? Button(h, {
                variant: "outline",
                color: "secondary",
                size: "xs",
                attrs: { "data-testid": "context-edit-memory-btn" },
                onClick: ProjectWorkspaceMessage.StartedEditMemory({ initial: contextDoc }),
                children: PROJECT_SECTION.edit
              })
            : null
        ),
        model.editingMemory
          ? h.div.class("oa-proj-form").children(
              Textarea(h, {
                value: model.memoryDraft,
                rows: 6,
                attrs: { "data-testid": "context-memory-textarea" },
                onInput: (value) => ProjectWorkspaceMessage.UpdatedMemoryDraft({ value })
              }),
              projectFormFooter(h, {
                size: "xs",
                onCancel: ProjectWorkspaceMessage.CancelledEditMemory(),
                onSubmit: ProjectWorkspaceMessage.SubmittedMemory(),
                busy: model.busy,
                submitTestId: "context-save-memory-btn"
              })
            )
          : h.div
              .class("oa-proj-memory-box")
              .attrs({ "data-testid": "context-memory-display" })
              .children(contextDoc.length > 0 ? contextDoc : "—"),
        h.div.class("oa-proj-head").children(
          h.span.class("oa-proj-subtitle").children(PROJECT_SECTION.library),
          Button(h, {
            variant: "outline",
            color: "secondary",
            size: "xs",
            attrs: { "data-testid": "library-new-btn" },
            onClick: ProjectWorkspaceMessage.ToggledLibraryForm({ open: !model.libraryFormOpen }),
            children: [Icon(h, { name: "plus", size: 14 }), h.span(PROJECT_SECTION.add)]
          })
        ),
        model.libraryFormOpen
          ? h.div.class("oa-proj-form").children(
              Input(h, {
                value: model.libraryDraftTitle,
                placeholder: PROJECT_SECTION.title,
                size: "sm",
                variant: "outline",
                onInput: (value) => ProjectWorkspaceMessage.UpdatedLibraryTitle({ value })
              }),
              Textarea(h, {
                value: model.libraryDraftContent,
                rows: 4,
                placeholder: PROJECT_SECTION.content,
                onInput: (value) => ProjectWorkspaceMessage.UpdatedLibraryContent({ value })
              }),
              projectFormFooter(h, {
                size: "xs",
                onCancel: ProjectWorkspaceMessage.ToggledLibraryForm({ open: false }),
                onSubmit: ProjectWorkspaceMessage.SubmittedLibraryItem(),
                busy: model.busy
              })
            )
          : null,
        workspace.libraryItems.length === 0
          ? EmptyMessage(h, {
              title: PROJECT_SECTION.noArtifacts
            })
          : RowList(h, {
              label: PROJECT_SECTION.library,
              testId: "project-library-list",
              children: workspace.libraryItems.flatMap((item) => {
                const expanded = model.expandedLibraryId === item.id
                return [
                  Row(h, {
                    key: item.id,
                    pair: {
                      primary: item.title,
                      muted: `${item.folder || item.kind} · ${formatRelativeAge(item.updatedAtMs)}`
                    },
                    size: "settings",
                    onSelect: ProjectWorkspaceMessage.ToggledLibraryExpand({ itemId: item.id }),
                    control: Button(h, {
                      variant: "ghost",
                      color: "secondary",
                      size: "xs",
                      attrs: { "aria-label": `Delete ${item.title}` },
                      onClick: ProjectWorkspaceMessage.ClickedDeleteLibraryItem({
                        itemId: item.id
                      }),
                      children: Icon(h, { name: "trash", size: 14 })
                    })
                  }),
                  expanded
                    ? h.div
                        .key(`lib-body-${item.id}`)
                        .class("oa-proj-memory-box")
                        .children(item.content || item.summary || "—")
                    : null
                ]
              })
            })
      )
  }

  if (model.activeTab === "routines") {
    const selectedRoutine =
      model.routineGraphState.selectedId !== null
        ? (workspace.routines.find((r) => r.id === model.routineGraphState.selectedId) ?? null)
        : null
    const routinesSpec = projectProjectRoutinesToDataflowGraph(workspace.routines)
    const selectedRoutineUnit =
      selectedRoutine !== null
        ? (routinesSpec.units.find((u) => u.id === selectedRoutine.id) ?? null)
        : null

    return h.div
      .class("oa-settings-stack")
      .attrs({ "data-testid": "project-tab-panel-routines" })
      .children(
        h.div.class("oa-proj-head").children(
          h.span.class("oa-proj-subtitle").children(PROJECT_SECTION.routines),
          h.div.class("oa-proj-row-actions").children(
            workspace.routines.length > 0
              ? SegmentedControl(h, {
                  key: "routines-view-mode",
                  value: model.routineGraphState.view,
                  ariaLabel: "Routines view",
                  size: "sm",
                  testId: "routines-view-mode",
                  options: [
                    { value: "list", label: "List" },
                    { value: "graph", label: "Graph" }
                  ],
                  onChange: (value) =>
                    value === "list" || value === "graph"
                      ? ProjectWorkspaceMessage.SetRoutineGraphState({
                          state: { ...model.routineGraphState, view: value }
                        })
                      : undefined
                })
              : null,
            Button(h, {
              variant: "solid",
              color: "primary",
              size: "xs",
              attrs: { "data-testid": "scheduled-new-btn" },
              onClick: ProjectWorkspaceMessage.ToggledRoutineForm({ open: !model.routineFormOpen }),
              children: [Icon(h, { name: "plus", size: 14 }), h.span(PROJECT_SECTION.newRoutine)]
            })
          )
        ),
        model.routineFormOpen
          ? h.div
              .class("oa-proj-form")
              .attrs({ "data-testid": "routine-new-form" })
              .children(
                h.div.class("oa-proj-form-grid").children(
                  projectField(
                    h,
                    "Name",
                    Input(h, {
                      value: model.routineDraftName,
                      size: "sm",
                      variant: "outline",
                      onInput: (value) => ProjectWorkspaceMessage.UpdatedRoutineName({ value })
                    })
                  ),
                  projectField(
                    h,
                    "Schedule",
                    Input(h, {
                      value: model.routineDraftSchedule,
                      size: "sm",
                      variant: "outline",
                      onInput: (value) => ProjectWorkspaceMessage.UpdatedRoutineSchedule({ value })
                    })
                  )
                ),
                projectField(
                  h,
                  "Cron",
                  Input(h, {
                    value: model.routineDraftCron,
                    placeholder: "0 9 * * *",
                    size: "sm",
                    variant: "outline",
                    onInput: (value) => ProjectWorkspaceMessage.UpdatedRoutineCron({ value })
                  })
                ),
                projectField(
                  h,
                  "Prompt",
                  Textarea(h, {
                    value: model.routineDraftPrompt,
                    rows: 3,
                    onInput: (value) => ProjectWorkspaceMessage.UpdatedRoutinePrompt({ value })
                  })
                ),
                projectFormFooter(h, {
                  size: "xs",
                  onCancel: ProjectWorkspaceMessage.ToggledRoutineForm({ open: false }),
                  onSubmit: ProjectWorkspaceMessage.SubmittedRoutine(),
                  busy: model.busy,
                  submitLabel: PROJECT_SECTION.create
                })
              )
          : null,
        workspace.routines.length === 0
          ? EmptyMessage(h, {
              title: PROJECT_SECTION.noRoutines
            })
          : model.routineGraphState.view === "graph"
            ? DataflowGraph(h, {
                label: PROJECT_SECTION.routines,
                spec: routinesSpec,
                state: model.routineGraphState,
                allowListToggle: false,
                onState: (state) => ProjectWorkspaceMessage.SetRoutineGraphState({ state }),
                testId: "project-routines-graph",
                inspector:
                  selectedRoutine !== null && selectedRoutineUnit !== null
                    ? DataflowGraphInspector(h, {
                        key: `routine-inspect-${selectedRoutine.id}`,
                        card: {
                          name: selectedRoutine.name,
                          ring: dataflowInspectorRing(selectedRoutineUnit),
                          bullets: [
                            selectedRoutine.scheduleLabel || selectedRoutine.cronExpression,
                            selectedRoutine.lastStatus || "idle"
                          ],
                          action: {
                            label: PROJECT_SECTION.run,
                            onPress: ProjectWorkspaceMessage.ClickedRunRoutine({
                              routineId: selectedRoutine.id
                            }),
                            testId: `routine-graph-run-${selectedRoutine.id}`
                          }
                        },
                        menu: [
                          {
                            value: "toggle",
                            label: selectedRoutine.enabled ? "Pause" : "Enable",
                            onPick: ProjectWorkspaceMessage.ClickedToggleRoutine({
                              routineId: selectedRoutine.id,
                              enabled: !selectedRoutine.enabled
                            })
                          },
                          {
                            value: "delete",
                            label: "Delete",
                            danger: true,
                            onPick: ProjectWorkspaceMessage.ClickedDeleteRoutine({
                              routineId: selectedRoutine.id
                            })
                          }
                        ],
                        testId: "routine-graph-inspector"
                      })
                    : undefined
              })
            : RowList(h, {
                label: PROJECT_SECTION.routines,
                testId: "project-routines-list",
                children: workspace.routines.map((routine) =>
                  Row(h, {
                    key: routine.id,
                    pair: {
                      primary: routine.name,
                      muted: `${routine.scheduleLabel || routine.cronExpression} · ${routine.lastStatus || "idle"}`
                    },
                    ring: { state: routine.enabled ? "active" : "idle" },
                    size: "settings",
                    control: h.div.class("oa-proj-row-actions").children(
                      Switch(h, {
                        checked: routine.enabled,
                        ariaLabel: `Toggle ${routine.name}`,
                        testId: `routine-toggle-${routine.id}`,
                        onCheckedChange: (enabled) =>
                          ProjectWorkspaceMessage.ClickedToggleRoutine({
                            routineId: routine.id,
                            enabled
                          })
                      }),
                      Button(h, {
                        variant: "ghost",
                        color: "secondary",
                        size: "xs",
                        disabled: model.busy,
                        attrs: { "data-testid": `routine-run-btn-${routine.id}` },
                        onClick: ProjectWorkspaceMessage.ClickedRunRoutine({
                          routineId: routine.id
                        }),
                        children: PROJECT_SECTION.run
                      }),
                      Button(h, {
                        variant: "ghost",
                        color: "secondary",
                        size: "xs",
                        attrs: {
                          "aria-label": `Delete ${routine.name}`,
                          "data-testid": `routine-delete-btn-${routine.id}`
                        },
                        onClick: ProjectWorkspaceMessage.ClickedDeleteRoutine({
                          routineId: routine.id
                        }),
                        children: Icon(h, { name: "trash", size: 14 })
                      })
                    )
                  })
                )
              })
      )
  }

  if (model.activeTab === "connectors") {
    const enabledBySlug = new Map(workspace.connectors.map((c) => [c.connectorSlug, c.enabled]))
    return h.div
      .class("oa-settings-stack")
      .attrs({ "data-testid": "project-tab-panel-connectors" })
      .children(
        SettingsSection(h, {
          key: "project-connectors-section",
          title: PROJECT_SECTION.connectors,
          rows: CONNECTOR_CATALOG.map((entry) => {
            const enabled = enabledBySlug.get(entry.slug) === true
            return SettingsRow(h, {
              key: `proj-conn-${entry.slug}`,
              icon: connectorIconName(entry.icon),
              pair: {
                primary: entry.name,
                muted: enabled ? "Enabled" : entry.category
              },
              control: Switch(h, {
                checked: enabled,
                ariaLabel: `Toggle ${entry.name}`,
                testId: `project-connector-toggle-${entry.slug}`,
                onCheckedChange: (nextEnabled) =>
                  ProjectWorkspaceMessage.ClickedToggleConnector({
                    slug: entry.slug,
                    name: entry.name,
                    category: entry.category,
                    description: entry.description,
                    enabled: nextEnabled
                  })
              })
            })
          })
        })
      )
  }

  return h.div
    .class("oa-settings-stack")
    .attrs({ "data-testid": "project-tab-panel-settings" })
    .children(
      h.div.class("oa-proj-form").children(
        h.div.class("oa-proj-form-grid").children(
          projectField(
            h,
            "Name",
            Input(h, {
              value: model.settingsName,
              size: "sm",
              variant: "outline",
              onInput: (value) => ProjectWorkspaceMessage.UpdatedSettingsName({ value })
            })
          ),
          projectField(
            h,
            "Visibility",
            Select(h, {
              key: "project-settings-visibility",
              props: {
                value: model.settingsVisibility,
                items: [...VISIBILITY_OPTIONS],
                size: "sm"
              },
              onEmit: {
                Picked: ({ value }) => ProjectWorkspaceMessage.UpdatedSettingsVisibility({ value })
              }
            })
          )
        ),
        projectField(
          h,
          "Goal",
          Input(h, {
            value: model.settingsGoal,
            size: "sm",
            variant: "outline",
            onInput: (value) => ProjectWorkspaceMessage.UpdatedSettingsGoal({ value })
          })
        ),
        projectField(
          h,
          "Description",
          Textarea(h, {
            value: model.settingsDescription,
            rows: 3,
            onInput: (value) => ProjectWorkspaceMessage.UpdatedSettingsDescription({ value })
          })
        ),
        h.div.class("oa-proj-field").children(
          h.span.class("oa-proj-field-label").children(PROJECT_SECTION.repos),
          model.settingsRepos.length > 0
            ? h.div.class("oa-proj-repo-chips").children(
                ...model.settingsRepos.map((repo) =>
                  h.span.key(repo.slug).class("oa-proj-chip").children(
                    Icon(h, { name: "git-branch", size: 14 }),
                    h.span(repo.slug),
                    Button(h, {
                      variant: "ghost",
                      color: "secondary",
                      size: "xs",
                      attrs: { "aria-label": `Remove ${repo.slug}` },
                      onClick: ProjectWorkspaceMessage.RemovedSettingsRepo({ slug: repo.slug }),
                      children: Icon(h, { name: "x", size: 14 })
                    })
                  )
                )
              )
            : null,
          h.div.class("oa-proj-inline-row").children(
            h.div.class("oa-proj-search").children(
              Input(h, {
                value: model.settingsRepoInput,
                placeholder: "owner/repo",
                size: "sm",
                variant: "outline",
                ariaLabel: "Repository",
                onInput: (value) => ProjectWorkspaceMessage.UpdatedSettingsRepoInput({ value }),
                onKeyDown: (evt) =>
                  evt.key === "Enter" ? ProjectWorkspaceMessage.AddedSettingsRepo() : undefined
              })
            ),
            Button(h, {
              variant: "outline",
              color: "secondary",
              size: "sm",
              onClick: ProjectWorkspaceMessage.AddedSettingsRepo(),
              children: PROJECT_SECTION.add
            })
          )
        ),
        h.div.class("oa-proj-form-foot").children(
          h.div.class("oa-proj-inline-row").children(
            Switch(h, {
              checked: model.settingsPinned,
              onCheckedChange: (checked) => ProjectWorkspaceMessage.ToggledSettingsPinned({ checked })
            }),
            h.span.class("oa-proj-meta-muted").children(PROJECT_SECTION.pinned)
          ),
          h.div.class("oa-proj-inline-row").children(
            Switch(h, {
              checked: model.settingsPaused,
              onCheckedChange: (checked) => ProjectWorkspaceMessage.ToggledSettingsPaused({ checked })
            }),
            h.span.class("oa-proj-meta-muted").children(PROJECT_SECTION.paused)
          ),
          Button(h, {
            variant: "solid",
            color: "primary",
            size: "sm",
            loading: model.busy,
            attrs: { "data-testid": "project-settings-save-btn" },
            onClick: ProjectWorkspaceMessage.SubmittedSettings({ project }),
            children: model.busy ? PROJECT_SECTION.saving : PROJECT_SECTION.save
          })
        )
      ),
      SettingsSection(h, {
        key: "project-danger-zone",
        title: PROJECT_SECTION.lifecycle,
        rows: [
          SettingsRow(h, {
            key: "project-archive-row",
            pair: {
              primary: project.archived ? PROJECT_SECTION.restore : PROJECT_SECTION.archive,
              muted: project.archived ? PROJECT_SECTION.archived : "Active"
            },
            control: Button(h, {
              variant: "outline",
              color: "secondary",
              size: "xs",
              disabled: model.busy,
              onClick: ProjectWorkspaceMessage.ClickedArchiveProject({
                archived: !project.archived
              }),
              children: project.archived ? PROJECT_SECTION.restore : PROJECT_SECTION.archive
            })
          }),
          SettingsRow(h, {
            key: "project-delete-row",
            pair: {
              primary: PROJECT_SECTION.delete,
              muted: "Permanent"
            },
            control: model.confirmDelete
              ? h.div.class("oa-proj-row-actions").children(
                  Button(h, {
                    variant: "solid",
                    color: "danger",
                    size: "xs",
                    loading: model.busy,
                    onClick: ProjectWorkspaceMessage.ConfirmedDeleteProject(),
                    children: PROJECT_SECTION.confirm
                  }),
                  Button(h, {
                    variant: "ghost",
                    color: "secondary",
                    size: "xs",
                    onClick: ProjectWorkspaceMessage.CancelledDeleteProject(),
                    children: PROJECT_SECTION.cancel
                  })
                )
              : Button(h, {
                  variant: "outline",
                  color: "danger",
                  size: "xs",
                  onClick: ProjectWorkspaceMessage.RequestedDeleteProject(),
                  children: PROJECT_SECTION.delete
                })
          })
        ]
      })
    )
}
