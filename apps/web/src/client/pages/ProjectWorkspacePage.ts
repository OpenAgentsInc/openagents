import { Command, Component, Subscription, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Effect, Queue, Schema, Stream } from "effect"
import { AsyncResult } from "effect/reactivity"
import {
  ProposedPlanTask,
  ProposedProjectPlan
} from "@openagentsinc/shared/coordinator-planning.ts"
import { SandboxEnvironment } from "@openagentsinc/shared/environments.ts"
import { ENABLE_WEB_EXTENDED_WORKSPACE_UI } from "@openagentsinc/shared/workspace-flags.ts"
import {
  IssueListStateFilter,
  IssueTrackerKind
} from "@openagentsinc/shared/issue-trackers.ts"
import { ProjectMcpAuthMode } from "@openagentsinc/shared/project-connectors.ts"
import {
  MANAGED_PROVIDER_ACCOUNT_ID,
  ProviderAccountPublic,
  providerDisplayName
} from "@openagentsinc/shared/provider-accounts.ts"
import { ProviderHarnessSchema } from "@openagentsinc/shared/provider-adapter.ts"
import {
  detectSourceControlProvider,
  InlineReviewCommentInput,
  PullRequestReviewGuideResult,
  PullRequestReviewVerdict,
  type PullRequestDetail
} from "@openagentsinc/shared/source-control.ts"
import {
  LibraryItemKind,
  type ProjectLibraryItem,
  type ProjectPullRequest,
  type ProjectThreadSummary,
  type ProjectWorkspaceBundle,
  TeamSummary,
  ThreadExecutionTarget
} from "@openagentsinc/shared/teams-projects.ts"
import { type ChatMessage, ImageAttachment } from "@openagentsinc/shared/wire.ts"
import { EMPTY_PROJECT_WORKFLOWS_SNAPSHOT } from "@openagentsinc/shared/workflows.ts"
import { OfflineOutboxIndicator } from "@openagentsinc/ui/ai"
import { OAEffortLevel, OARuntimeMode, OASelectedModelTarget, OAVoiceState } from "@openagentsinc/ui/composer"
import { OAComposer } from "@openagentsinc/ui/composer/prosemirror"
import { Icon, type IconName } from "@openagentsinc/ui/icons"
import { Alert, Badge, Button, EmptyMessage, Input, LoadingIndicator, SegmentedControl, Switch, Tabs, Textarea } from "@openagentsinc/ui/primitives"
import { IssuesInboxPane, IssueTrackerFilterValue, PullRequestReviewPane, WorkflowRunsPanel } from "@openagentsinc/ui/workbench"
import { CoordinatorPlanCard, PlanDesktopHostOption } from "@openagentsinc/ui/workbench"
import { LibraryFilePicker } from "@openagentsinc/ui/primitives"
import {
  AddPrCommentCommand,
  CommentIssueCommand,
  CreateIssueCommand,
  GeneratePrReviewGuideCommand,
  GenerateReviewGuideAck,
  LinkIssueThreadCommand,
  ReplyPrReviewThreadCommand,
  ResolvePrReviewThreadCommand,
  SourceControlActionAck,
  SubmitPrReviewCommand,
  TransitionIssueCommand,
  UpdatePrLabelsCommand,
  UpdatePrReviewersCommand,
  WorkOnIssueCommand,
  WorkOnItemAck,
  WorkOnPrCommand
} from "../commands/SourceControlCommands.ts"
import {
  AddLibraryCommentCommand,
  AnswerProjectThreadCommand,
  AnswerWorkflowQuestionCommand,
  CancelWorkflowRunCommand,
  CommandAck,
  CoordinatorMessageAck,
  DeleteLibraryItemCommand,
  DeleteProjectMcpConnectorCommand,
  DeleteRoutineCommand,
  FocusComposerCommand,
  LaunchCoordinatorPlanCommand,
  MergePullRequestCommand,
  PatchProjectThreadCommand,
  PatchPullRequestCommand,
  PrefillComposerCommand,
  ResumeWorkflowRunCommand,
  RunRoutineNowCommand,
  SendCoordinatorMessageCommand,
  SpawnProjectThreadAck,
  SpawnProjectThreadCommand,
  StartProjectMcpOAuthCommand,
  StartWorkflowRunCommand,
  SteerCommand,
  StopCommand,
  SyncProjectPullRequestsCommand,
  ToggleConnectorCommand,
  ToggleRoutineCommand,
  UploadLibraryFileCommand,
  UpsertLibraryItemCommand,
  UpsertProjectMcpConnectorCommand,
  UpsertPullRequestCommand,
  UpsertRoutineCommand
} from "../commands/SessionCommands.ts"
import { ProviderAccountsQuery } from "../queries/ProviderAccountQueries.ts"
import { SessionStream } from "../queries/SessionStream.ts"
import {
  ProjectIssueDetailQuery,
  ProjectIssuesQuery,
  ProjectPrDetailQuery,
  ProjectPrReviewGuideQuery
} from "../queries/SourceControlQueries.ts"
import {
  classifyWorkspaceQueryFailure,
  CloudConnectionStatus,
  DesktopHostsQuery,
  ProjectMcpStateQuery,
  ProjectWorkflowsQuery,
  ProjectWorkspaceQuery
} from "../queries/WorkspaceQueries.ts"
import { ApprovalCard } from "../components/ApprovalCard.ts"
import { ErrorBanner } from "@openagentsinc/ui/ai"
import { ProjectArtifactViewer } from "@openagentsinc/ui/workbench"
import { ProjectConnectorsPanel } from "@openagentsinc/ui/workbench"
import { ScopedConnectorsHost } from "../components/ScopedConnectorsHost.ts"
import { ProjectSettingsModal } from "../components/ProjectSettingsModal.ts"
import { ProjectThreadDetail } from "../components/ProjectThreadDetail.ts"
import { ProjectTriageCard } from "@openagentsinc/ui/workbench"
import { renderTodosPanel } from "@openagentsinc/ui/ai"
import { renderTranscript } from "@openagentsinc/ui/ai"
import {
  applyOutboxTriageOverlay,
  getDefaultOfflineOutbox,
  OutboxEntrySummary
} from "../services/OfflineOutbox.ts"

export const OverviewTab = Schema.Literals([
  "threads",
  "prs",
  "issues",
  "library",
  "routines",
  "connectors"
])
export type OverviewTab = typeof OverviewTab.Type

const PendingCoordinatorPromptSchema = Schema.Struct({
  sessionId: Schema.String,
  text: Schema.String,
  attachments: Schema.optional(Schema.Array(ImageAttachment)),
  minCount: Schema.Number
})

const PendingCoordinatorSteerSchema = Schema.Struct({
  sessionId: Schema.String,
  text: Schema.String,
  minCount: Schema.Number
})

const toRuntimeMode = (mode: string | undefined, gated: boolean): OARuntimeMode => {
  if (mode === "plan") return "plan"
  if (mode === "ask" || gated) return "approval-required"
  return "full-access"
}

const fromRuntimeMode = (mode: OARuntimeMode): "auto" | "ask" | "plan" => {
  if (mode === "plan") return "plan"
  if (mode === "approval-required") return "ask"
  return "auto"
}

export const ProjectWorkspacePageProps = Schema.Struct({
  projectId: Schema.String,
  environments: Schema.Array(SandboxEnvironment),
  teams: Schema.optional(Schema.Array(TeamSummary)),
  providerAccounts: Schema.optional(Schema.Array(ProviderAccountPublic)),
  desktopHosts: Schema.optional(Schema.Array(PlanDesktopHostOption)),
  cachedRepos: Schema.Array(Schema.String),
  defaultModel: Schema.String,
  defaultEffort: Schema.String,
  gated: Schema.optional(Schema.Boolean),
  executionMode: Schema.optional(Schema.String),
  voiceState: Schema.optional(OAVoiceState),
  voiceDuplexActive: Schema.optional(Schema.Boolean),
  voiceLevel: Schema.optional(Schema.Number),
  voicePartial: Schema.optional(Schema.String),
  voiceError: Schema.optional(Schema.NullOr(Schema.String)),
  speakingMessageId: Schema.optional(Schema.NullOr(Schema.String)),
  overviewOpen: Schema.Boolean,
  settingsOpen: Schema.Boolean,
  advancedProjectView: Schema.optional(Schema.Boolean),
  initialSelectedThreadId: Schema.optional(Schema.NullOr(Schema.String)),
  signedIn: Schema.optional(Schema.Boolean),
  authChecked: Schema.optional(Schema.Boolean),
  isDesktop: Schema.optional(Schema.Boolean),
  cloudStatus: Schema.optional(CloudConnectionStatus)
})
export type ProjectWorkspacePageProps = typeof ProjectWorkspacePageProps.Type

export const ProjectWorkspacePageModel = Schema.Struct({
  refreshNonce: Schema.Number,
  mcpRefreshNonce: Schema.Number,
  workflowRefreshNonce: Schema.Number,
  busyWorkflowRunId: Schema.NullOr(Schema.String),
  busyWorkflowQuestionKey: Schema.NullOr(Schema.String),
  mcpForceRefreshTools: Schema.Boolean,
  mcpBusyConnectorId: Schema.NullOr(Schema.String),
  mcpNotice: Schema.NullOr(Schema.String),
  overviewTab: OverviewTab,
  overviewExpanded: Schema.Boolean,
  selectedThreadId: Schema.NullOr(Schema.String),
  selectedArtifactId: Schema.NullOr(Schema.String),
  answeringThreadId: Schema.NullOr(Schema.String),
  executionTarget: ThreadExecutionTarget,
  coordinatorModel: Schema.NullOr(Schema.String),
  coordinatorProviderAccountId: Schema.NullOr(Schema.String),
  coordinatorHarness: Schema.NullOr(ProviderHarnessSchema),
  coordinatorEffort: Schema.NullOr(OAEffortLevel),
  coordinatorRuntimeMode: Schema.NullOr(OARuntimeMode),
  pendingCoordinatorPrompt: Schema.NullOr(PendingCoordinatorPromptSchema),
  pendingCoordinatorSteers: Schema.Array(PendingCoordinatorSteerSchema),
  sendingCoordinator: Schema.Boolean,
  proposedPlan: Schema.NullOr(ProposedProjectPlan),
  coordinatorNotice: Schema.NullOr(Schema.String),
  error: Schema.NullOr(Schema.String),
  dismissedWorkerError: Schema.NullOr(Schema.String),
  dismissedStreamError: Schema.NullOr(Schema.String),
  // Quick New Thread form
  newThreadOpen: Schema.Boolean,
  newThreadTitle: Schema.String,
  newThreadPrompt: Schema.String,
  // Quick Track PR form
  newPrOpen: Schema.Boolean,
  newPrRepo: Schema.String,
  newPrNumber: Schema.String,
  newPrTitle: Schema.String,
  // PR Review detail & AI guide
  selectedPrId: Schema.NullOr(Schema.String),
  prDetailRefreshNonce: Schema.Number,
  prGuideGenerating: Schema.Boolean,
  prGuideOverride: Schema.NullOr(PullRequestReviewGuideResult),
  prActionBusy: Schema.Boolean,
  // Unified Issues inbox & detail
  issueTrackerFilter: IssueTrackerFilterValue,
  issueStateFilter: IssueListStateFilter,
  issueSearchQuery: Schema.String,
  issuesRefreshNonce: Schema.Number,
  selectedIssueRef: Schema.NullOr(
    Schema.Struct({
      tracker: IssueTrackerKind,
      scope: Schema.String,
      key: Schema.String
    })
  ),
  issueActionBusy: Schema.Boolean,
  // Library filters & Add form
  libraryFilter: Schema.Literals(["all", "upload", "artifact"]),
  newLibOpen: Schema.Boolean,
  newLibKind: LibraryItemKind,
  newLibTitle: Schema.String,
  newLibContent: Schema.String,
  artifactCommentDraft: Schema.String,
  // Routine Add form
  newRoutineOpen: Schema.Boolean,
  newRoutineName: Schema.String,
  newRoutineSchedule: Schema.String,
  newRoutinePrompt: Schema.String,
  // Connectors filters
  connectorsSubTab: Schema.Literals(["yours", "discover"]),
  connectorSearch: Schema.String,
  connectorCategory: Schema.String,
  // Durable offline outbox state
  outboxOnline: Schema.Boolean,
  outboxSyncing: Schema.Boolean,
  outboxItems: Schema.Array(OutboxEntrySummary),
  // Advanced project view right sidebar state
  advancedRightTab: Schema.Literals(["threads", "context"]),
  advancedThreadSearch: Schema.String,
  advancedActiveCollapsed: Schema.Boolean,
  advancedArtifactsCollapsed: Schema.Boolean,
  advancedResolvedExpanded: Schema.Boolean
})
export type ProjectWorkspacePageModel = typeof ProjectWorkspacePageModel.Type

export const ProjectWorkspacePageMessage = UiSchema.TaggedEnum({
  PickedExecutionTarget: { value: Schema.String },
  SubmittedCoordinatorPrompt: {
    prompt: Schema.String,
    attachments: Schema.Array(ImageAttachment),
    model: Schema.String,
    providerAccountId: Schema.optional(Schema.String),
    harness: Schema.optional(ProviderHarnessSchema),
    effort: OAEffortLevel,
    runtimeMode: OARuntimeMode,
    messageCount: Schema.Number,
    coordinatorConversationId: Schema.String,
    activeTurn: Schema.Number,
    running: Schema.Boolean
  },
  SubmittedCoordinatorMultiModel: {
    prompt: Schema.String,
    effort: OAEffortLevel,
    targets: Schema.Array(OASelectedModelTarget),
    desktopHosts: Schema.Array(PlanDesktopHostOption),
    providerAccounts: Schema.Array(ProviderAccountPublic)
  },
  ClickedStopCoordinator: { coordinatorConversationId: Schema.String },
  SettledStopOrSteer: { result: CommandAck },
  PickedCoordinatorModel: {
    model: Schema.String,
    providerAccountId: Schema.optional(Schema.String),
    harness: Schema.optional(ProviderHarnessSchema)
  },
  PickedCoordinatorEffort: { effort: OAEffortLevel },
  PickedCoordinatorRuntimeMode: { mode: OARuntimeMode },
  EditedCoordinatorPrompt: { text: Schema.String },
  DismissedError: {},
  DismissedWorkerError: { error: Schema.String },
  DismissedStreamError: { error: Schema.String },
  ClickedDictation: {},
  ClickedLiveVoice: {},
  ClickedStopVoice: {},
  SelectedAdvancedRightTab: { tab: Schema.Literals(["threads", "context"]) },
  UpdatedAdvancedThreadSearch: { value: Schema.String },
  ToggledAdvancedActiveGroup: {},
  ToggledAdvancedArtifactsGroup: {},
  ToggledAdvancedResolvedGroup: {},
  ClickedSpeakMessage: { messageId: Schema.String, text: Schema.String },
  PickedSuggestion: {
    prompt: Schema.String,
    messageCount: Schema.optional(Schema.Number),
    coordinatorConversationId: Schema.optional(Schema.String)
  },
  ApprovedProposedPlan: { tasks: Schema.Array(ProposedPlanTask) },
  DismissedProposedPlan: {},
  SettledCoordinatorMessage: { result: CoordinatorMessageAck },
  SelectedOverviewTab: { tab: OverviewTab },
  ToggledOverviewExpanded: {},
  SelectedThread: { conversationId: Schema.String },
  SubmittedQuickThreadAnswer: { conversationId: Schema.String, answer: Schema.String },
  SettledQuickThreadAnswer: { result: CommandAck },
  ClearedSelectedThread: {},
  RequestedOpenSession: { conversationId: Schema.String },
  RequestedOpenSettings: {},
  ClosedSettings: {},
  RefreshedWorkspace: {},
  DeletedProject: {},
  // Threads quick spawn
  ToggledNewThreadForm: {},
  UpdatedNewThreadTitle: { value: Schema.String },
  UpdatedNewThreadPrompt: { value: Schema.String },
  SubmittedNewThread: {},
  SettledSpawnThread: { result: SpawnProjectThreadAck },
  // PRs
  ToggledNewPrForm: {},
  UpdatedNewPrRepo: { value: Schema.String },
  UpdatedNewPrNumber: { value: Schema.String },
  UpdatedNewPrTitle: { value: Schema.String },
  SubmittedNewPr: {},
  ClickedSyncPrs: {},
  ClickedMergePr: { prId: Schema.String },
  ToggledPrAutoFix: { prId: Schema.String, checked: Schema.Boolean },
  ToggledPrAutoMerge: { prId: Schema.String, checked: Schema.Boolean },
  // PR Review detail & AI review guide
  SelectedPrForReview: { prId: Schema.String },
  ClearedSelectedPr: {},
  RequestedWorkOnPr: { prId: Schema.String },
  SubmittedPrComment: { prId: Schema.String, body: Schema.String },
  SubmittedPrReview: {
    prId: Schema.String,
    verdict: PullRequestReviewVerdict,
    body: Schema.String,
    comments: Schema.Array(InlineReviewCommentInput)
  },
  RepliedPrThread: { prId: Schema.String, threadId: Schema.String, body: Schema.String },
  ToggledResolvePrThread: { prId: Schema.String, threadId: Schema.String, resolved: Schema.Boolean },
  UpdatedPrReviewers: { prId: Schema.String, add: Schema.Array(Schema.String), remove: Schema.Array(Schema.String) },
  UpdatedPrLabels: { prId: Schema.String, labels: Schema.Array(Schema.String) },
  RequestedGeneratePrGuide: {
    prId: Schema.String,
    providerAccountId: Schema.optional(Schema.String),
    provider: Schema.optional(Schema.String),
    model: Schema.optional(Schema.String),
    instructions: Schema.optional(Schema.String)
  },
  SettledGeneratePrGuide: { result: GenerateReviewGuideAck },
  SettledPrAction: { result: SourceControlActionAck },
  // Unified Issues inbox & detail
  ChangedIssueFilters: {
    tracker: IssueTrackerFilterValue,
    state: IssueListStateFilter,
    query: Schema.String
  },
  RefreshedIssues: {},
  SelectedIssueItem: { tracker: IssueTrackerKind, scope: Schema.String, key: Schema.String },
  ClearedSelectedIssue: {},
  SubmittedCreateIssue: {
    tracker: IssueTrackerKind,
    scope: Schema.String,
    title: Schema.String,
    body: Schema.String,
    labels: Schema.Array(Schema.String)
  },
  SubmittedIssueComment: {
    tracker: IssueTrackerKind,
    scope: Schema.String,
    key: Schema.String,
    body: Schema.String,
    audience: Schema.Literals(["public", "internal"])
  },
  RequestedTransitionIssue: {
    tracker: IssueTrackerKind,
    scope: Schema.String,
    key: Schema.String,
    state: Schema.String
  },
  RequestedWorkOnIssue: {
    tracker: IssueTrackerKind,
    scope: Schema.String,
    key: Schema.String,
    displayKey: Schema.String,
    title: Schema.String,
    url: Schema.String,
    body: Schema.String
  },
  RequestedLinkIssueThread: {
    tracker: IssueTrackerKind,
    scope: Schema.String,
    key: Schema.String,
    displayKey: Schema.String,
    issueTitle: Schema.String,
    issueUrl: Schema.String,
    conversationId: Schema.String,
    unlink: Schema.Boolean
  },
  SettledIssueAction: { result: SourceControlActionAck },
  SettledWorkOnItem: { result: WorkOnItemAck },
  // Library & Artifact viewer
  PickedLibraryFilter: { value: Schema.String },
  ToggledNewLibForm: {},
  PickedNewLibKind: { value: Schema.String },
  UpdatedNewLibTitle: { value: Schema.String },
  UpdatedNewLibContent: { value: Schema.String },
  SubmittedNewLibItem: {},
  SelectedLibraryFileUpload: {
    fileName: Schema.String,
    mimeType: Schema.String,
    file: Schema.Unknown
  },
  OpenedArtifact: { itemId: Schema.String },
  ClosedArtifact: {},
  UpdatedArtifactComment: { value: Schema.String },
  SubmittedArtifactComment: { itemId: Schema.String },
  SubmittedViewerComment: { itemId: Schema.String, text: Schema.String },
  ClickedTogglePinLib: { itemId: Schema.String, kind: LibraryItemKind, title: Schema.String, content: Schema.String, pinned: Schema.Boolean },
  ClickedDeleteLib: { itemId: Schema.String },
  // Routines
  ToggledNewRoutineForm: {},
  UpdatedNewRoutineName: { value: Schema.String },
  UpdatedNewRoutineSchedule: { value: Schema.String },
  UpdatedNewRoutinePrompt: { value: Schema.String },
  SubmittedNewRoutine: {},
  ToggledRoutineEnabled: { routineId: Schema.String, enabled: Schema.Boolean },
  ClickedRunRoutine: { routineId: Schema.String },
  ClickedDeleteRoutine: { routineId: Schema.String },
  // Connectors
  PickedConnectorsSubTab: { value: Schema.String },
  UpdatedConnectorSearch: { value: Schema.String },
  PickedConnectorCategory: { category: Schema.String },
  ClickedToggleConnector: {
    slug: Schema.String,
    enabled: Schema.Boolean,
    name: Schema.String,
    category: Schema.String,
    description: Schema.String
  },
  RequestedUpsertMcpConnector: {
    id: Schema.optional(Schema.String),
    name: Schema.String,
    url: Schema.String,
    enabled: Schema.Boolean,
    authMode: ProjectMcpAuthMode,
    bearerToken: Schema.optional(Schema.String),
    scopes: Schema.optional(Schema.Array(Schema.String))
  },
  RequestedDeleteMcpConnector: { connectorId: Schema.String },
  RequestedStartMcpOAuth: {
    connectorId: Schema.String,
    scopes: Schema.optional(Schema.Array(Schema.String))
  },
  RequestedRefreshMcpTools: { connectorId: Schema.optional(Schema.String) },
  SettledMcpMutation: { result: CommandAck, notice: Schema.optional(Schema.String) },
  // Durable workflows
  AnsweredWorkflowQuestion: {
    runId: Schema.String,
    stepName: Schema.String,
    choice: Schema.String,
    reason: Schema.optional(Schema.String)
  },
  RequestedResumeWorkflowRun: { runId: Schema.String },
  RequestedCancelWorkflowRun: { runId: Schema.String },
  RequestedStartWorkflowRun: { workflowId: Schema.String },
  SettledWorkflowAction: { result: CommandAck },
  ClickedViewWorkflowsTab: {},
  SettledMutation: { result: CommandAck },
  ClickedSignIn: {},
  ClickedRetryWorkspace: {},
  ClickedSettleThread: { conversationId: Schema.String },
  ClickedSnoozeThread: { conversationId: Schema.String, durationMs: Schema.Number },
  ClickedUnsnoozeThread: { conversationId: Schema.String },
  ReceivedOutboxSnapshot: {
    online: Schema.Boolean,
    syncing: Schema.Boolean,
    items: Schema.Array(OutboxEntrySummary)
  },
  ClickedSyncOutbox: {},
  ClickedRetryOutboxItem: { id: Schema.String },
  ClickedDiscardOutboxItem: { id: Schema.String }
})
export type ProjectWorkspacePageMessage = typeof ProjectWorkspacePageMessage.Type

export const ProjectWorkspacePageEmit = UiSchema.TaggedEnum({
  RequestedOpenSession: { conversationId: Schema.String },
  RequestedOpenSettings: {},
  RequestedCloseSettings: {},
  ChangedProjects: {},
  DeletedProject: {},
  RequestedToggleDictation: {},
  RequestedToggleLiveVoice: {},
  RequestedStopVoice: {},
  RequestedToggleSpeakMessage: { messageId: Schema.String, text: Schema.String },
  RequestedSignIn: {},
  RequestedRetry: {}
})
export type ProjectWorkspacePageEmit = typeof ProjectWorkspacePageEmit.Type

const toOverviewTab = (raw: string): OverviewTab =>
  raw === "prs" ||
  raw === "issues" ||
  raw === "library" ||
  raw === "routines" ||
  raw === "connectors"
    ? raw
    : "threads"

const synthPullRequestDetail = (pr: ProjectPullRequest): PullRequestDetail => {
  const provider = detectSourceControlProvider({ url: pr.url, repoSlug: pr.repoSlug })
  const nowIso = new Date(pr.updatedAtMs || Date.now()).toISOString()
  return {
    provider,
    host: provider === "gitlab" ? "gitlab.com" : "github.com",
    repoSlug: pr.repoSlug,
    prNumber: pr.prNumber,
    title: pr.title,
    body: "",
    url: pr.url,
    status: pr.status,
    draft: pr.status === "draft",
    author: null,
    headBranch: pr.branchName,
    baseBranch: "main",
    headSha: `pr-${pr.prNumber}-${pr.updatedAtMs}`,
    additions: pr.additions,
    deletions: pr.deletions,
    mergeable: pr.status === "open" || pr.status === "approved" ? true : null,
    mergeableState: null,
    labels: [],
    reviewers: [],
    checks: [],
    commits: [],
    comments: [],
    reviewThreads: [],
    files: [],
    ciPassed: pr.ciPassed,
    ciInProgress: pr.ciInProgress,
    ciFailed: pr.ciFailed,
    approvedByLogins: [],
    changesRequestedByLogins: [],
    createdAt: new Date(pr.createdAtMs || Date.now()).toISOString(),
    updatedAt: nowIso
  }
}

const safeProjectIcon = (raw: string | undefined): IconName => {
  const valid: ReadonlySet<string> = new Set([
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
  ])
  return raw && valid.has(raw) ? (raw as IconName) : "briefcase"
}

const buildFirstRunSuggestions = (bundle: ProjectWorkspaceBundle): ReadonlyArray<string> => {
  const repo = bundle.project.repos[0]?.slug ?? bundle.project.githubRepo
  if (repo) {
    return [
      `1. Audit ${repo} for open bugs\n2. Check test suite coverage and flag flaky tests`,
      `Review ${repo} architecture and summarize key modules`,
      "Every morning at 9am check open PRs and CI status",
      "Remember to always run verification checks before merging PRs"
    ]
  }
  return [
    "1. Outline milestones for this project\n2. Draft an architecture plan",
    "Every weekday at 9am summarize open project threads",
    "Remember our key product constraints in MEMORY.md",
    "What is the current status of this project?"
  ]
}

const projectOutboxSubscription = Subscription.make(
  "openagents/ProjectWorkspaceOutbox",
  Stream.callback<ProjectWorkspacePageMessage>((queue) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        if (typeof window === "undefined") return undefined
        const outbox = getDefaultOfflineOutbox()
        const push = () => {
          const snap = outbox.getSnapshot()
          Queue.offerUnsafe(
            queue,
            ProjectWorkspacePageMessage.ReceivedOutboxSnapshot({
              online: snap.online,
              syncing: snap.syncing,
              items: [...snap.summaries]
            })
          )
        }
        push()
        return outbox.subscribe((snap) => {
          Queue.offerUnsafe(
            queue,
            ProjectWorkspacePageMessage.ReceivedOutboxSnapshot({
              online: snap.online,
              syncing: snap.syncing,
              items: [...snap.summaries]
            })
          )
        })
      }),
      (cleanup) =>
        Effect.sync(() => {
          cleanup?.()
        })
    )
  )
)

const ProjectFlushOutboxCommand = Command.make(
  "openagents/ProjectFlushOutbox",
  { mode: "switch" },
  () =>
    Effect.promise(async () => {
      await getDefaultOfflineOutbox().flush({ forceRetry: true })
      return Component.noop
    })
)

const ProjectRetryOutboxItemCommand = Command.make(
  "openagents/ProjectRetryOutboxItem",
  { args: { id: Schema.String }, mode: "queue" },
  ({ id }) =>
    Effect.promise(async () => {
      await getDefaultOfflineOutbox().retryEntry(id)
      return Component.noop
    })
)

const ProjectDiscardOutboxItemCommand = Command.make(
  "openagents/ProjectDiscardOutboxItem",
  { args: { id: Schema.String }, mode: "queue" },
  ({ id }) =>
    Effect.promise(async () => {
      await getDefaultOfflineOutbox().discardEntry(id)
      return Component.noop
    })
)

export const ProjectWorkspacePage = Html.component({
  name: "ProjectWorkspacePage",
  props: ProjectWorkspacePageProps,
  model: ProjectWorkspacePageModel,
  message: ProjectWorkspacePageMessage,
  events: ProjectWorkspacePageEmit,
  queries: {
    workspace: {
      query: ProjectWorkspaceQuery,
      args: ({ props, model }) => ({
        projectId: props.projectId,
        refresh: model.refreshNonce
      })
    },
    mcpState: {
      query: ProjectMcpStateQuery,
      args: ({ props, model }) => ({
        projectId: props.projectId,
        refresh: model.mcpRefreshNonce,
        refreshTools: model.mcpForceRefreshTools
      })
    },
    workflows: {
      query: ProjectWorkflowsQuery,
      args: ({ props, model }) => ({
        projectId: props.projectId,
        refresh: model.workflowRefreshNonce
      })
    },
    coordinatorSession: {
      query: SessionStream,
      dropPrevious: true,
      args: ({ queries }) =>
        AsyncResult.isSuccess(queries.workspace) && queries.workspace.value.workspace !== null
          ? { sessionId: queries.workspace.value.workspace.coordinatorConversationId }
          : undefined
    },
    prDetail: {
      query: ProjectPrDetailQuery,
      args: ({ props, model }) =>
        model.selectedPrId !== null
          ? {
              projectId: props.projectId,
              prId: model.selectedPrId,
              refresh: model.prDetailRefreshNonce
            }
          : undefined
    },
    prReviewGuide: {
      query: ProjectPrReviewGuideQuery,
      args: ({ props, model, queries }) =>
        model.selectedPrId !== null
          ? {
              projectId: props.projectId,
              prId: model.selectedPrId,
              headSha:
                AsyncResult.isSuccess(queries.prDetail) && queries.prDetail.value.detail !== null
                  ? queries.prDetail.value.detail.headSha
                  : null,
              refresh: model.prDetailRefreshNonce
            }
          : undefined
    },
    issuesList: {
      query: ProjectIssuesQuery,
      args: ({ props, model }) =>
        model.overviewTab === "issues"
          ? {
              projectId: props.projectId,
              tracker: model.issueTrackerFilter,
              state: model.issueStateFilter,
              query: model.issueSearchQuery,
              refresh: model.issuesRefreshNonce
            }
          : undefined
    },
    issueDetail: {
      query: ProjectIssueDetailQuery,
      args: ({ props, model }) =>
        model.selectedIssueRef !== null
          ? {
              projectId: props.projectId,
              tracker: model.selectedIssueRef.tracker,
              scope: model.selectedIssueRef.scope,
              key: model.selectedIssueRef.key,
              refresh: model.issuesRefreshNonce
            }
          : undefined
    },
    providerAccounts: {
      query: ProviderAccountsQuery,
      args: ({ props }) =>
        props.providerAccounts === undefined ? { refresh: 0 } : undefined
    },
    desktopHosts: {
      query: DesktopHostsQuery,
      args: ({ props }) =>
        props.desktopHosts === undefined ? { refresh: 0 } : undefined
    }
  }
}).make({
  init: ($) => ({
    refreshNonce: 0,
    mcpRefreshNonce: 0,
    workflowRefreshNonce: 0,
    busyWorkflowRunId: null,
    busyWorkflowQuestionKey: null,
    mcpForceRefreshTools: false,
    mcpBusyConnectorId: null,
    mcpNotice: null,
    overviewTab: "threads" as const,
    overviewExpanded: false,
    selectedThreadId: $.props.initialSelectedThreadId ?? null,
    selectedArtifactId: null,
    answeringThreadId: null,
    executionTarget: "cloud" as const,
    coordinatorModel: null,
    coordinatorProviderAccountId: null,
    coordinatorHarness: null,
    coordinatorEffort: null,
    coordinatorRuntimeMode: null,
    pendingCoordinatorPrompt: null,
    pendingCoordinatorSteers: [],
    sendingCoordinator: false,
    proposedPlan: null,
    coordinatorNotice: null,
    error: null,
    dismissedWorkerError: null,
    dismissedStreamError: null,
    newThreadOpen: false,
    newThreadTitle: "",
    newThreadPrompt: "",
    newPrOpen: false,
    newPrRepo: "",
    newPrNumber: "",
    newPrTitle: "",
    selectedPrId: null,
    prDetailRefreshNonce: 0,
    prGuideGenerating: false,
    prGuideOverride: null,
    prActionBusy: false,
    issueTrackerFilter: "all" as const,
    issueStateFilter: "open" as const,
    issueSearchQuery: "",
    issuesRefreshNonce: 0,
    selectedIssueRef: null,
    issueActionBusy: false,
    libraryFilter: "all" as const,
    newLibOpen: false,
    newLibKind: "artifact" as const,
    newLibTitle: "",
    newLibContent: "",
    artifactCommentDraft: "",
    newRoutineOpen: false,
    newRoutineName: "",
    newRoutineSchedule: "Daily at 9:00 AM",
    newRoutinePrompt: "",
    connectorsSubTab: "discover" as const,
    connectorSearch: "",
    connectorCategory: "All",
    outboxOnline: true,
    outboxSyncing: false,
    outboxItems: [],
    advancedRightTab: "threads" as const,
    advancedThreadSearch: "",
    advancedActiveCollapsed: false,
    advancedArtifactsCollapsed: false,
    advancedResolvedExpanded: false
  }),
  subscriptions: () => [projectOutboxSubscription],
  update: {
    PickedExecutionTarget: ($, { value }) =>
      $.evolve({ executionTarget: value === "desktop" ? ("desktop" as const) : ("cloud" as const) }),
    SubmittedCoordinatorPrompt: (
      $,
      {
        prompt,
        attachments,
        model,
        providerAccountId,
        harness,
        effort,
        runtimeMode,
        messageCount,
        coordinatorConversationId,
        activeTurn,
        running
      }
    ) => {
      const text = prompt.trim()
      if ($.model.sendingCoordinator) return $.model
      if (running) {
        if (text.length === 0) return $.model
        return $.evolve({
          sendingCoordinator: true,
          pendingCoordinatorSteers: [
            ...$.model.pendingCoordinatorSteers,
            {
              sessionId: coordinatorConversationId,
              text,
              minCount: messageCount
            }
          ],
          error: null,
          dismissedWorkerError: null,
          dismissedStreamError: null
        }).run(
          Command.map(
            SteerCommand.make({
              sessionId: coordinatorConversationId,
              steer: text,
              turn: activeTurn
            }),
            (result) => ProjectWorkspacePageMessage.SettledStopOrSteer({ result })
          ),
          FocusComposerCommand.make()
        )
      }
      if (text.length === 0 && attachments.length === 0) return $.model
      const nextMode = fromRuntimeMode(runtimeMode)
      const nextGated = runtimeMode !== "full-access"
      const resolvedModel = model === "local" || model.trim().length === 0 ? undefined : model
      const resolvedProviderAccountId =
        providerAccountId ?? $.model.coordinatorProviderAccountId ?? undefined
      const resolvedHarness = harness ?? $.model.coordinatorHarness ?? undefined
      return $.evolve({
        sendingCoordinator: true,
        pendingCoordinatorPrompt: {
          sessionId: coordinatorConversationId,
          text,
          ...(attachments.length > 0 ? { attachments: [...attachments] } : {}),
          minCount: messageCount
        },
        pendingCoordinatorSteers: [],
        proposedPlan: null,
        error: null,
        coordinatorNotice: null,
        dismissedWorkerError: null,
        dismissedStreamError: null
      }).run(
        Command.map(
          SendCoordinatorMessageCommand.make({
            projectId: $.props.projectId,
            text,
            ...(attachments.length > 0 ? { attachments: [...attachments] } : {}),
            ...(resolvedModel !== undefined ? { model: resolvedModel } : {}),
            ...(resolvedProviderAccountId !== undefined
              ? { providerAccountId: resolvedProviderAccountId }
              : {}),
            ...(resolvedHarness !== undefined ? { harness: resolvedHarness } : {}),
            effort,
            gated: nextGated,
            mode: nextMode
          }),
          (result) => ProjectWorkspacePageMessage.SettledCoordinatorMessage({ result })
        ),
        FocusComposerCommand.make()
      )
    },
    SubmittedCoordinatorMultiModel: (
      $,
      { prompt, effort, targets, desktopHosts, providerAccounts }
    ) => {
      const text = prompt.trim()
      if (text.length === 0 || targets.length === 0 || $.model.sendingCoordinator) return $.model
      const baseSlug =
        text
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, "-")
          .replace(/^-+|-+$/g, "")
          .slice(0, 28) || "compare"
      const onlineHost = desktopHosts.find((h) => h.online)
      const usedBranches = new Set<string>()
      const tasks: Array<ProposedPlanTask> = targets.map((t, idx) => {
        const acct = t.providerAccountId
          ? providerAccounts.find((a) => a.providerAccountId === t.providerAccountId)
          : undefined
        const isLocal = t.executionScope === "local_only" || acct?.executionScope === "local_only"
        const executionTarget: "cloud" | "desktop" = isLocal ? "desktop" : $.model.executionTarget
        const desktopHostId =
          executionTarget === "desktop" ? (acct?.desktopHostId ?? onlineHost?.id) : undefined
        const modelSlug =
          t.label
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, "-")
            .replace(/^-+|-+$/g, "")
            .slice(0, 20) || `m${idx + 1}`
        let branchName = `oa/${baseSlug}-${modelSlug}`
        if (usedBranches.has(branchName)) {
          branchName = `oa/${baseSlug}-${modelSlug}-${idx + 1}`
        }
        usedBranches.add(branchName)
        const baseTitle = text.length <= 44 ? text : `${text.slice(0, 41).trimEnd()}…`
        return {
          id: `multi-${idx + 1}`,
          title: `${baseTitle} (${t.label})`,
          prompt: text,
          branchName,
          executionTarget,
          ...(desktopHostId ? { desktopHostId } : {}),
          ...(t.providerAccountId ? { providerAccountId: t.providerAccountId } : {}),
          model: t.model,
          ...(t.harness !== undefined ? { harness: t.harness } : {}),
          effort,
          selected: true
        }
      })
      return $.evolve({
        sendingCoordinator: true,
        proposedPlan: null,
        error: null,
        coordinatorNotice: null
      }).run(
        Command.map(
          LaunchCoordinatorPlanCommand.make({
            projectId: $.props.projectId,
            tasks
          }),
          (result) => ProjectWorkspacePageMessage.SettledCoordinatorMessage({ result })
        ),
        FocusComposerCommand.make()
      )
    },
    ClickedStopCoordinator: ($, { coordinatorConversationId }) =>
      $.evolve({ error: null }).run(
        Command.map(
          StopCommand.make({ sessionId: coordinatorConversationId }),
          (result) => ProjectWorkspacePageMessage.SettledStopOrSteer({ result })
        )
      ),
    SettledStopOrSteer: ($, { result }) =>
      result._tag === "Failed"
        ? $.evolve({ sendingCoordinator: false, error: result.message })
        : $.evolve({ sendingCoordinator: false, error: null }),
    PickedCoordinatorModel: ($, { model, providerAccountId, harness }) =>
      $.evolve({
        coordinatorModel: model,
        ...(providerAccountId !== undefined
          ? { coordinatorProviderAccountId: providerAccountId }
          : {}),
        ...(harness !== undefined ? { coordinatorHarness: harness } : {})
      }),
    PickedCoordinatorEffort: ($, { effort }) => $.evolve({ coordinatorEffort: effort }),
    PickedCoordinatorRuntimeMode: ($, { mode }) => $.evolve({ coordinatorRuntimeMode: mode }),
    EditedCoordinatorPrompt: ($, { text }) => $.run(PrefillComposerCommand.make({ text })),
    DismissedError: ($) => $.evolve({ error: null }),
    DismissedWorkerError: ($, { error }) => $.evolve({ dismissedWorkerError: error }),
    DismissedStreamError: ($, { error }) => $.evolve({ dismissedStreamError: error }),
    ClickedDictation: ($) => $.emit(ProjectWorkspacePageEmit.RequestedToggleDictation()),
    ClickedLiveVoice: ($) => $.emit(ProjectWorkspacePageEmit.RequestedToggleLiveVoice()),
    ClickedStopVoice: ($) => $.emit(ProjectWorkspacePageEmit.RequestedStopVoice()),
    ClickedSpeakMessage: ($, { messageId, text }) =>
      $.emit(ProjectWorkspacePageEmit.RequestedToggleSpeakMessage({ messageId, text })),
    PickedSuggestion: ($, { prompt, messageCount, coordinatorConversationId }) => {
      const text = prompt.trim()
      if (text.length === 0 || $.model.sendingCoordinator) return $.model
      const resolvedMode =
        $.model.coordinatorRuntimeMode ??
        toRuntimeMode($.props.executionMode, Boolean($.props.gated))
      const nextMode = fromRuntimeMode(resolvedMode)
      const nextGated = resolvedMode !== "full-access"
      const resolvedModel =
        $.model.coordinatorModel && $.model.coordinatorModel !== "local"
          ? $.model.coordinatorModel
          : undefined
      const resolvedProviderAccountId =
        $.model.coordinatorProviderAccountId &&
        $.model.coordinatorProviderAccountId.trim().length > 0
          ? $.model.coordinatorProviderAccountId
          : undefined
      const resolvedHarness =
        $.model.coordinatorHarness !== null ? $.model.coordinatorHarness : undefined
      return $.evolve({
        sendingCoordinator: true,
        ...(coordinatorConversationId !== undefined
          ? {
            pendingCoordinatorPrompt: {
              sessionId: coordinatorConversationId,
              text,
              minCount: messageCount ?? 0
            },
            pendingCoordinatorSteers: []
          }
          : {}),
        proposedPlan: null,
        error: null,
        coordinatorNotice: null,
        dismissedWorkerError: null,
        dismissedStreamError: null
      }).run(
        Command.map(
          SendCoordinatorMessageCommand.make({
            projectId: $.props.projectId,
            text,
            ...(resolvedModel !== undefined ? { model: resolvedModel } : {}),
            ...(resolvedProviderAccountId !== undefined
              ? { providerAccountId: resolvedProviderAccountId }
              : {}),
            ...(resolvedHarness !== undefined ? { harness: resolvedHarness } : {}),
            ...($.model.coordinatorEffort !== null
              ? { effort: $.model.coordinatorEffort }
              : {}),
            gated: nextGated,
            mode: nextMode,
            executionTarget: $.model.executionTarget
          }),
          (result) => ProjectWorkspacePageMessage.SettledCoordinatorMessage({ result })
        )
      )
    },
    ApprovedProposedPlan: ($, { tasks }) =>
      $.evolve({
        sendingCoordinator: true,
        error: null,
        coordinatorNotice: null
      }).run(
        Command.map(
          LaunchCoordinatorPlanCommand.make({
            projectId: $.props.projectId,
            tasks: [...tasks]
          }),
          (result) => ProjectWorkspacePageMessage.SettledCoordinatorMessage({ result })
        )
      ),
    DismissedProposedPlan: ($) => $.evolve({ proposedPlan: null }),
    SettledCoordinatorMessage: ($, { result }) => {
      if (result._tag === "Failed") {
        return $.evolve({
          sendingCoordinator: false,
          pendingCoordinatorPrompt: null,
          error: result.message
        })
      }
      const resp = result.response
      const nextTab: OverviewTab =
        resp.action === "created_routine"
          ? "routines"
          : resp.action === "merged_prs"
            ? "prs"
            : $.model.overviewTab
      const trimmedSummary = resp.summary.trim()
      const nextNotice =
        trimmedSummary.length > 0 && trimmedSummary !== "Coordinator turn started."
          ? trimmedSummary
          : null
      return $.evolve({
        sendingCoordinator: false,
        refreshNonce: $.model.refreshNonce + 1,
        overviewTab: nextTab,
        proposedPlan: resp.proposedPlan ?? null,
        coordinatorNotice: nextNotice,
        error: null
      })
    },
    SelectedOverviewTab: ($, { tab }) =>
      $.evolve({
        overviewTab: tab,
        selectedThreadId: tab === "threads" ? $.model.selectedThreadId : null
      }),
    ToggledOverviewExpanded: ($) =>
      $.evolve({ overviewExpanded: !$.model.overviewExpanded }),
    SelectedAdvancedRightTab: ($, { tab }) =>
      $.evolve({
        advancedRightTab: tab,
        selectedThreadId: tab === "threads" ? $.model.selectedThreadId : null
      }),
    UpdatedAdvancedThreadSearch: ($, { value }) =>
      $.evolve({ advancedThreadSearch: value }),
    ToggledAdvancedActiveGroup: ($) =>
      $.evolve({ advancedActiveCollapsed: !$.model.advancedActiveCollapsed }),
    ToggledAdvancedArtifactsGroup: ($) =>
      $.evolve({ advancedArtifactsCollapsed: !$.model.advancedArtifactsCollapsed }),
    ToggledAdvancedResolvedGroup: ($) =>
      $.evolve({ advancedResolvedExpanded: !$.model.advancedResolvedExpanded }),
    SelectedThread: ($, { conversationId }) =>
      $.evolve({
        overviewTab: "threads" as const,
        selectedThreadId: conversationId
      }).run(
        Command.map(
          PatchProjectThreadCommand.make({
            projectId: $.props.projectId,
            threadId: conversationId,
            unread: false
          }),
          (result) => ProjectWorkspacePageMessage.SettledMutation({ result })
        )
      ),
    SubmittedQuickThreadAnswer: ($, { conversationId, answer }) =>
      $.evolve({ answeringThreadId: conversationId, error: null }).run(
        Command.map(
          AnswerProjectThreadCommand.make({
            projectId: $.props.projectId,
            threadId: conversationId,
            answer
          }),
          (result) => ProjectWorkspacePageMessage.SettledQuickThreadAnswer({ result })
        )
      ),
    SettledQuickThreadAnswer: ($, { result }) =>
      result._tag === "Failed"
        ? $.evolve({ answeringThreadId: null, error: result.message })
        : $.evolve({
          answeringThreadId: null,
          refreshNonce: $.model.refreshNonce + 1,
          error: null
        }),
    ClearedSelectedThread: ($) => $.evolve({ selectedThreadId: null }),
    RequestedOpenSession: ($, { conversationId }) =>
      $.emit(ProjectWorkspacePageEmit.RequestedOpenSession({ conversationId })),
    RequestedOpenSettings: ($) => $.emit(ProjectWorkspacePageEmit.RequestedOpenSettings()),
    ClosedSettings: ($) => $.emit(ProjectWorkspacePageEmit.RequestedCloseSettings()),
    RefreshedWorkspace: ($) =>
      $.evolve({
        refreshNonce: $.model.refreshNonce + 1,
        workflowRefreshNonce: $.model.workflowRefreshNonce + 1
      }).emit(
        ProjectWorkspacePageEmit.ChangedProjects()
      ),
    DeletedProject: ($) => $.emit(ProjectWorkspacePageEmit.DeletedProject()),

    ToggledNewThreadForm: ($) =>
      $.evolve({
        newThreadOpen: !$.model.newThreadOpen,
        error: null
      }),
    UpdatedNewThreadTitle: ($, { value }) => $.evolve({ newThreadTitle: value }),
    UpdatedNewThreadPrompt: ($, { value }) => $.evolve({ newThreadPrompt: value }),
    SubmittedNewThread: ($) => {
      const title = $.model.newThreadTitle.trim()
      const prompt = $.model.newThreadPrompt.trim() || title
      if (title.length === 0) {
        return $.evolve({ error: "Enter a title for the new thread." })
      }
      return $.evolve({
        newThreadOpen: false,
        newThreadTitle: "",
        newThreadPrompt: "",
        error: null
      }).run(
        Command.map(
          SpawnProjectThreadCommand.make({
            projectId: $.props.projectId,
            title,
            prompt,
            executionTarget: $.model.executionTarget
          }),
          (result) => ProjectWorkspacePageMessage.SettledSpawnThread({ result })
        )
      )
    },
    SettledSpawnThread: ($, { result }) =>
      result._tag === "Failed"
        ? $.evolve({ error: result.message })
        : $.evolve({
          refreshNonce: $.model.refreshNonce + 1,
          overviewTab: "threads" as const,
          selectedThreadId: result.thread.conversationId,
          error: null
        }),

    ToggledNewPrForm: ($) => $.evolve({ newPrOpen: !$.model.newPrOpen, error: null }),
    UpdatedNewPrRepo: ($, { value }) => $.evolve({ newPrRepo: value }),
    UpdatedNewPrNumber: ($, { value }) => $.evolve({ newPrNumber: value }),
    UpdatedNewPrTitle: ($, { value }) => $.evolve({ newPrTitle: value }),
    SubmittedNewPr: ($) => {
      const repoSlug = $.model.newPrRepo.trim()
      const prNumber = Number($.model.newPrNumber.trim())
      const title = $.model.newPrTitle.trim()
      if (repoSlug.length === 0 || !Number.isFinite(prNumber) || prNumber <= 0 || title.length === 0) {
        return $.evolve({ error: "Enter repository (owner/repo), PR #, and title." })
      }
      const wsBundle = AsyncResult.isSuccess($.queries.workspace)
        ? $.queries.workspace.value.workspace
        : null
      const fallbackCoordId =
        wsBundle?.coordinatorConversationId ??
        wsBundle?.project.coordinatorConversationId ??
        `coord_${$.props.projectId}`
      return $.evolve({
        newPrOpen: false,
        newPrRepo: "",
        newPrNumber: "",
        newPrTitle: "",
        error: null
      }).run(
        Command.map(
          UpsertPullRequestCommand.make({
            projectId: $.props.projectId,
            conversationId: $.model.selectedThreadId ?? fallbackCoordId,
            repoSlug,
            prNumber: Math.floor(prNumber),
            title,
            status: "open"
          }),
          (result) => ProjectWorkspacePageMessage.SettledMutation({ result })
        )
      )
    },
    ClickedSyncPrs: ($) =>
      $.evolve({ error: null }).run(
        Command.map(
          SyncProjectPullRequestsCommand.make({
            projectId: $.props.projectId
          }),
          (result) => ProjectWorkspacePageMessage.SettledMutation({ result })
        )
      ),
    SelectedPrForReview: ($, { prId }) =>
      $.evolve({
        overviewTab: "prs" as const,
        selectedPrId: prId,
        prGuideOverride: null,
        prGuideGenerating: false,
        error: null
      }),
    ClearedSelectedPr: ($) =>
      $.evolve({
        selectedPrId: null,
        prGuideOverride: null,
        prGuideGenerating: false
      }),
    RequestedWorkOnPr: ($, { prId }) =>
      $.evolve({ prActionBusy: true, error: null }).run(
        Command.map(
          WorkOnPrCommand.make({ projectId: $.props.projectId, prId }),
          (result) => ProjectWorkspacePageMessage.SettledWorkOnItem({ result })
        )
      ),
    SubmittedPrComment: ($, { prId, body }) =>
      $.evolve({ prActionBusy: true, error: null }).run(
        Command.map(
          AddPrCommentCommand.make({ projectId: $.props.projectId, prId, body }),
          (result) => ProjectWorkspacePageMessage.SettledPrAction({ result })
        )
      ),
    SubmittedPrReview: ($, { prId, verdict, body, comments }) =>
      $.evolve({ prActionBusy: true, error: null }).run(
        Command.map(
          SubmitPrReviewCommand.make({
            projectId: $.props.projectId,
            prId,
            verdict,
            body,
            comments
          }),
          (result) => ProjectWorkspacePageMessage.SettledPrAction({ result })
        )
      ),
    RepliedPrThread: ($, { prId, threadId, body }) =>
      $.evolve({ prActionBusy: true, error: null }).run(
        Command.map(
          ReplyPrReviewThreadCommand.make({
            projectId: $.props.projectId,
            prId,
            threadId,
            body
          }),
          (result) => ProjectWorkspacePageMessage.SettledPrAction({ result })
        )
      ),
    ToggledResolvePrThread: ($, { prId, threadId, resolved }) =>
      $.evolve({ prActionBusy: true, error: null }).run(
        Command.map(
          ResolvePrReviewThreadCommand.make({
            projectId: $.props.projectId,
            prId,
            threadId,
            resolved
          }),
          (result) => ProjectWorkspacePageMessage.SettledPrAction({ result })
        )
      ),
    UpdatedPrReviewers: ($, { prId, add, remove }) =>
      $.evolve({ prActionBusy: true, error: null }).run(
        Command.map(
          UpdatePrReviewersCommand.make({
            projectId: $.props.projectId,
            prId,
            add,
            remove
          }),
          (result) => ProjectWorkspacePageMessage.SettledPrAction({ result })
        )
      ),
    UpdatedPrLabels: ($, { prId, labels }) =>
      $.evolve({ prActionBusy: true, error: null }).run(
        Command.map(
          UpdatePrLabelsCommand.make({
            projectId: $.props.projectId,
            prId,
            labels
          }),
          (result) => ProjectWorkspacePageMessage.SettledPrAction({ result })
        )
      ),
    RequestedGeneratePrGuide: ($, { prId, providerAccountId, provider, model, instructions }) =>
      $.evolve({ prGuideGenerating: true, error: null }).run(
        Command.map(
          GeneratePrReviewGuideCommand.make({
            projectId: $.props.projectId,
            prId,
            ...(providerAccountId !== undefined ? { providerAccountId } : {}),
            ...(provider !== undefined ? { provider } : {}),
            ...(model !== undefined ? { model } : {}),
            ...(instructions !== undefined ? { instructions } : {})
          }),
          (result) => ProjectWorkspacePageMessage.SettledGeneratePrGuide({ result })
        )
      ),
    SettledGeneratePrGuide: ($, { result }) =>
      result._tag === "Failed"
        ? $.evolve({ prGuideGenerating: false, error: result.message })
        : $.evolve({
            prGuideGenerating: false,
            prGuideOverride: result.result,
            prDetailRefreshNonce: $.model.prDetailRefreshNonce + 1,
            error: null
          }),
    SettledPrAction: ($, { result }) =>
      result._tag === "Failed"
        ? $.evolve({ prActionBusy: false, error: result.message })
        : $.evolve({
            prActionBusy: false,
            prDetailRefreshNonce: $.model.prDetailRefreshNonce + 1,
            refreshNonce: $.model.refreshNonce + 1,
            error: null
          }),
    ChangedIssueFilters: ($, { tracker, state, query }) =>
      $.evolve({
        issueTrackerFilter: tracker,
        issueStateFilter: state,
        issueSearchQuery: query
      }),
    RefreshedIssues: ($) =>
      $.evolve({ issuesRefreshNonce: $.model.issuesRefreshNonce + 1, error: null }),
    SelectedIssueItem: ($, { tracker, scope, key }) =>
      $.evolve({ selectedIssueRef: { tracker, scope, key }, error: null }),
    ClearedSelectedIssue: ($) => $.evolve({ selectedIssueRef: null }),
    SubmittedCreateIssue: ($, { tracker, scope, title, body, labels }) =>
      $.evolve({ issueActionBusy: true, error: null }).run(
        Command.map(
          CreateIssueCommand.make({
            projectId: $.props.projectId,
            tracker,
            scope,
            title,
            body,
            labels
          }),
          (result) => ProjectWorkspacePageMessage.SettledIssueAction({ result })
        )
      ),
    SubmittedIssueComment: ($, { tracker, scope, key, body, audience }) =>
      $.evolve({ issueActionBusy: true, error: null }).run(
        Command.map(
          CommentIssueCommand.make({
            projectId: $.props.projectId,
            tracker,
            scope,
            key,
            body,
            audience
          }),
          (result) => ProjectWorkspacePageMessage.SettledIssueAction({ result })
        )
      ),
    RequestedTransitionIssue: ($, { tracker, scope, key, state }) =>
      $.evolve({ issueActionBusy: true, error: null }).run(
        Command.map(
          TransitionIssueCommand.make({
            projectId: $.props.projectId,
            tracker,
            scope,
            key,
            state
          }),
          (result) => ProjectWorkspacePageMessage.SettledIssueAction({ result })
        )
      ),
    RequestedWorkOnIssue: ($, { tracker, scope, key, displayKey, title, url, body }) =>
      $.evolve({ issueActionBusy: true, error: null }).run(
        Command.map(
          WorkOnIssueCommand.make({
            projectId: $.props.projectId,
            tracker,
            scope,
            key,
            displayKey,
            title,
            url,
            body
          }),
          (result) => ProjectWorkspacePageMessage.SettledWorkOnItem({ result })
        )
      ),
    RequestedLinkIssueThread: (
      $,
      { tracker, scope, key, displayKey, issueTitle, issueUrl, conversationId, unlink }
    ) =>
      $.evolve({ issueActionBusy: true, error: null }).run(
        Command.map(
          LinkIssueThreadCommand.make({
            projectId: $.props.projectId,
            tracker,
            scope,
            key,
            displayKey,
            issueTitle,
            issueUrl,
            conversationId,
            unlink
          }),
          (result) => ProjectWorkspacePageMessage.SettledIssueAction({ result })
        )
      ),
    SettledIssueAction: ($, { result }) =>
      result._tag === "Failed"
        ? $.evolve({ issueActionBusy: false, error: result.message })
        : $.evolve({
            issueActionBusy: false,
            issuesRefreshNonce: $.model.issuesRefreshNonce + 1,
            error: null
          }),
    SettledWorkOnItem: ($, { result }) =>
      result._tag === "Failed"
        ? $.evolve({ prActionBusy: false, issueActionBusy: false, error: result.message })
        : $.evolve({
            prActionBusy: false,
            issueActionBusy: false,
            refreshNonce: $.model.refreshNonce + 1,
            issuesRefreshNonce: $.model.issuesRefreshNonce + 1,
            overviewTab: "threads" as const,
            selectedThreadId: result.thread.conversationId,
            selectedPrId: null,
            error: null
          }),
    ClickedMergePr: ($, { prId }) =>
      $.evolve({ error: null }).run(
        Command.map(
          MergePullRequestCommand.make({
            projectId: $.props.projectId,
            prId
          }),
          (result) => ProjectWorkspacePageMessage.SettledMutation({ result })
        )
      ),
    ToggledPrAutoFix: ($, { prId, checked }) =>
      $.run(
        Command.map(
          PatchPullRequestCommand.make({
            projectId: $.props.projectId,
            prId,
            autoFixCi: checked
          }),
          (result) => ProjectWorkspacePageMessage.SettledMutation({ result })
        )
      ),
    ToggledPrAutoMerge: ($, { prId, checked }) =>
      $.run(
        Command.map(
          PatchPullRequestCommand.make({
            projectId: $.props.projectId,
            prId,
            autoMerge: checked
          }),
          (result) => ProjectWorkspacePageMessage.SettledMutation({ result })
        )
      ),

    PickedLibraryFilter: ($, { value }) =>
      $.evolve({
        libraryFilter:
          value === "upload" || value === "artifact" ? value : ("all" as const)
      }),
    ToggledNewLibForm: ($) => $.evolve({ newLibOpen: !$.model.newLibOpen, error: null }),
    PickedNewLibKind: ($, { value }) =>
      $.evolve({ newLibKind: value === "upload" ? ("upload" as const) : ("artifact" as const) }),
    UpdatedNewLibTitle: ($, { value }) => $.evolve({ newLibTitle: value }),
    UpdatedNewLibContent: ($, { value }) => $.evolve({ newLibContent: value }),
    SubmittedNewLibItem: ($) => {
      const title = $.model.newLibTitle.trim()
      const content = $.model.newLibContent.trim()
      if (title.length === 0 || content.length === 0) {
        return $.evolve({ error: "Provide a title and content for the library item." })
      }
      return $.evolve({
        newLibOpen: false,
        newLibTitle: "",
        newLibContent: "",
        error: null
      }).run(
        Command.map(
          UpsertLibraryItemCommand.make({
            projectId: $.props.projectId,
            kind: $.model.newLibKind,
            title,
            content
          }),
          (result) => ProjectWorkspacePageMessage.SettledMutation({ result })
        )
      )
    },
    SelectedLibraryFileUpload: ($, { fileName, mimeType, file }) =>
      $.evolve({ error: null }).run(
        Command.map(
          UploadLibraryFileCommand.make({
            projectId: $.props.projectId,
            fileName,
            mimeType,
            file
          }),
          (result) => ProjectWorkspacePageMessage.SettledMutation({ result })
        )
      ),
    OpenedArtifact: ($, { itemId }) =>
      $.evolve({ selectedArtifactId: itemId, artifactCommentDraft: "" }),
    ClosedArtifact: ($) => $.evolve({ selectedArtifactId: null, artifactCommentDraft: "" }),
    UpdatedArtifactComment: ($, { value }) => $.evolve({ artifactCommentDraft: value }),
    SubmittedArtifactComment: ($, { itemId }) => {
      const text = $.model.artifactCommentDraft.trim()
      if (text.length === 0) return $.model
      return $.evolve({ artifactCommentDraft: "" }).run(
        Command.map(
          AddLibraryCommentCommand.make({
            projectId: $.props.projectId,
            itemId,
            text
          }),
          (result) => ProjectWorkspacePageMessage.SettledMutation({ result })
        )
      )
    },
    SubmittedViewerComment: ($, { itemId, text }) => {
      const clean = text.trim()
      if (clean.length === 0) return $.model
      return $.run(
        Command.map(
          AddLibraryCommentCommand.make({
            projectId: $.props.projectId,
            itemId,
            text: clean
          }),
          (result) => ProjectWorkspacePageMessage.SettledMutation({ result })
        )
      )
    },
    ClickedTogglePinLib: ($, { itemId, kind, title, content, pinned }) =>
      $.run(
        Command.map(
          UpsertLibraryItemCommand.make({
            projectId: $.props.projectId,
            id: itemId,
            kind,
            title,
            content,
            pinned: !pinned
          }),
          (result) => ProjectWorkspacePageMessage.SettledMutation({ result })
        )
      ),
    ClickedDeleteLib: ($, { itemId }) =>
      $.evolve({
        selectedArtifactId: $.model.selectedArtifactId === itemId ? null : $.model.selectedArtifactId
      }).run(
        Command.map(
          DeleteLibraryItemCommand.make({ projectId: $.props.projectId, itemId }),
          (result) => ProjectWorkspacePageMessage.SettledMutation({ result })
        )
      ),

    ToggledNewRoutineForm: ($) =>
      $.evolve({ newRoutineOpen: !$.model.newRoutineOpen, error: null }),
    UpdatedNewRoutineName: ($, { value }) => $.evolve({ newRoutineName: value }),
    UpdatedNewRoutineSchedule: ($, { value }) => $.evolve({ newRoutineSchedule: value }),
    UpdatedNewRoutinePrompt: ($, { value }) => $.evolve({ newRoutinePrompt: value }),
    SubmittedNewRoutine: ($) => {
      const name = $.model.newRoutineName.trim()
      const prompt = $.model.newRoutinePrompt.trim()
      if (name.length === 0 || prompt.length === 0) {
        return $.evolve({ error: "Enter a routine name and prompt." })
      }
      return $.evolve({
        newRoutineOpen: false,
        newRoutineName: "",
        newRoutinePrompt: "",
        error: null
      }).run(
        Command.map(
          UpsertRoutineCommand.make({
            projectId: $.props.projectId,
            name,
            scheduleLabel: $.model.newRoutineSchedule.trim() || "Daily at 9:00 AM",
            prompt,
            enabled: true
          }),
          (result) => ProjectWorkspacePageMessage.SettledMutation({ result })
        )
      )
    },
    ToggledRoutineEnabled: ($, { routineId, enabled }) =>
      $.run(
        Command.map(
          ToggleRoutineCommand.make({ projectId: $.props.projectId, routineId, enabled }),
          (result) => ProjectWorkspacePageMessage.SettledMutation({ result })
        )
      ),
    ClickedRunRoutine: ($, { routineId }) =>
      $.run(
        Command.map(
          RunRoutineNowCommand.make({ projectId: $.props.projectId, routineId }),
          (result) => ProjectWorkspacePageMessage.SettledSpawnThread({ result })
        )
      ),
    ClickedDeleteRoutine: ($, { routineId }) =>
      $.run(
        Command.map(
          DeleteRoutineCommand.make({ projectId: $.props.projectId, routineId }),
          (result) => ProjectWorkspacePageMessage.SettledMutation({ result })
        )
      ),

    PickedConnectorsSubTab: ($, { value }) =>
      $.evolve({
        connectorsSubTab: value === "yours" ? ("yours" as const) : ("discover" as const)
      }),
    UpdatedConnectorSearch: ($, { value }) => $.evolve({ connectorSearch: value }),
    PickedConnectorCategory: ($, { category }) => $.evolve({ connectorCategory: category }),
    ClickedToggleConnector: ($, { slug, enabled, name, category, description }) =>
      $.run(
        Command.map(
          ToggleConnectorCommand.make({
            projectId: $.props.projectId,
            connectorSlug: slug,
            enabled,
            name,
            category,
            description
          }),
          (result) => ProjectWorkspacePageMessage.SettledMutation({ result })
        )
      ),
    RequestedUpsertMcpConnector: ($, args) =>
      $.evolve({
        mcpBusyConnectorId: args.id ?? args.name,
        mcpNotice: null,
        error: null
      }).run(
        Command.map(
          UpsertProjectMcpConnectorCommand.make({
            projectId: $.props.projectId,
            ...(args.id !== undefined ? { id: args.id } : {}),
            name: args.name,
            url: args.url,
            enabled: args.enabled,
            authMode: args.authMode,
            ...(args.bearerToken !== undefined ? { bearerToken: args.bearerToken } : {}),
            ...(args.scopes !== undefined ? { scopes: [...args.scopes] } : {})
          }),
          (result) =>
            ProjectWorkspacePageMessage.SettledMcpMutation({
              result,
              notice: `Saved MCP connector "${args.name}".`
            })
        )
      ),
    RequestedDeleteMcpConnector: ($, { connectorId }) =>
      $.evolve({ mcpBusyConnectorId: connectorId, mcpNotice: null, error: null }).run(
        Command.map(
          DeleteProjectMcpConnectorCommand.make({
            projectId: $.props.projectId,
            connectorId
          }),
          (result) =>
            ProjectWorkspacePageMessage.SettledMcpMutation({
              result,
              notice: "Disconnected MCP connector."
            })
        )
      ),
    RequestedStartMcpOAuth: ($, { connectorId, scopes }) =>
      $.evolve({ mcpBusyConnectorId: connectorId, mcpNotice: null, error: null }).run(
        Command.map(
          StartProjectMcpOAuthCommand.make({
            projectId: $.props.projectId,
            connectorId,
            ...(scopes !== undefined ? { scopes: [...scopes] } : {})
          }),
          (result) =>
            ProjectWorkspacePageMessage.SettledMcpMutation({
              result,
              notice: "Redirecting to OAuth authorization…"
            })
        )
      ),
    RequestedRefreshMcpTools: ($) =>
      $.evolve({
        mcpRefreshNonce: $.model.mcpRefreshNonce + 1,
        mcpForceRefreshTools: true,
        mcpNotice: null
      }),
    SettledMcpMutation: ($, { result, notice }) =>
      result._tag === "Failed"
        ? $.evolve({ mcpBusyConnectorId: null, error: result.message })
        : $.evolve({
          mcpBusyConnectorId: null,
          mcpRefreshNonce: $.model.mcpRefreshNonce + 1,
          mcpForceRefreshTools: true,
          mcpNotice: notice ?? null,
          error: null
        }),

    AnsweredWorkflowQuestion: ($, { runId, stepName, choice, reason }) =>
      $.evolve({
        busyWorkflowQuestionKey: `${runId}:${stepName}`,
        error: null
      }).run(
        Command.map(
          AnswerWorkflowQuestionCommand.make({
            projectId: $.props.projectId,
            runId,
            stepName,
            choice,
            ...(reason !== undefined ? { reason } : {})
          }),
          (result) => ProjectWorkspacePageMessage.SettledWorkflowAction({ result })
        )
      ),
    RequestedResumeWorkflowRun: ($, { runId }) =>
      $.evolve({ busyWorkflowRunId: runId, error: null }).run(
        Command.map(
          ResumeWorkflowRunCommand.make({
            projectId: $.props.projectId,
            runId
          }),
          (result) => ProjectWorkspacePageMessage.SettledWorkflowAction({ result })
        )
      ),
    RequestedCancelWorkflowRun: ($, { runId }) =>
      $.evolve({ busyWorkflowRunId: runId, error: null }).run(
        Command.map(
          CancelWorkflowRunCommand.make({
            projectId: $.props.projectId,
            runId
          }),
          (result) => ProjectWorkspacePageMessage.SettledWorkflowAction({ result })
        )
      ),
    RequestedStartWorkflowRun: ($, { workflowId }) =>
      $.evolve({ busyWorkflowRunId: workflowId, error: null }).run(
        Command.map(
          StartWorkflowRunCommand.make({
            projectId: $.props.projectId,
            workflowId
          }),
          (result) => ProjectWorkspacePageMessage.SettledWorkflowAction({ result })
        )
      ),
    SettledWorkflowAction: ($, { result }) =>
      result._tag === "Failed"
        ? $.evolve({
            busyWorkflowRunId: null,
            busyWorkflowQuestionKey: null,
            error: result.message
          })
        : $.evolve({
            busyWorkflowRunId: null,
            busyWorkflowQuestionKey: null,
            workflowRefreshNonce: $.model.workflowRefreshNonce + 1,
            error: null
          }),
    ClickedViewWorkflowsTab: ($) =>
      $.evolve({
        overviewTab: "routines" as const,
        selectedThreadId: null
      }),

    SettledMutation: ($, { result }) =>
      result._tag === "Failed"
        ? $.evolve({ error: result.message })
        : $.evolve({ refreshNonce: $.model.refreshNonce + 1, error: null }),

    ClickedSignIn: ($) => $.emit(ProjectWorkspacePageEmit.RequestedSignIn()),

    ClickedRetryWorkspace: ($) =>
      $.evolve({
        refreshNonce: $.model.refreshNonce + 1,
        mcpRefreshNonce: $.model.mcpRefreshNonce + 1,
        workflowRefreshNonce: $.model.workflowRefreshNonce + 1,
        error: null
      }).emit(ProjectWorkspacePageEmit.RequestedRetry()),

    ClickedSettleThread: ($, { conversationId }) =>
      $.evolve({ error: null }).run(
        Command.map(
          PatchProjectThreadCommand.make({
            projectId: $.props.projectId,
            threadId: conversationId,
            triageState: "resolved",
            unread: false,
            settledAtMs: Date.now()
          }),
          (result) => ProjectWorkspacePageMessage.SettledMutation({ result })
        )
      ),

    ClickedSnoozeThread: ($, { conversationId, durationMs }) =>
      $.evolve({ error: null }).run(
        Command.map(
          PatchProjectThreadCommand.make({
            projectId: $.props.projectId,
            threadId: conversationId,
            snoozedUntilMs: Date.now() + durationMs
          }),
          (result) => ProjectWorkspacePageMessage.SettledMutation({ result })
        )
      ),

    ClickedUnsnoozeThread: ($, { conversationId }) =>
      $.evolve({ error: null }).run(
        Command.map(
          PatchProjectThreadCommand.make({
            projectId: $.props.projectId,
            threadId: conversationId,
            snoozedUntilMs: null
          }),
          (result) => ProjectWorkspacePageMessage.SettledMutation({ result })
        )
      ),

    ReceivedOutboxSnapshot: ($, { online, syncing, items }) =>
      $.evolve({
        outboxOnline: online,
        outboxSyncing: syncing,
        outboxItems: [...items]
      }),

    ClickedSyncOutbox: ($) => $.run(ProjectFlushOutboxCommand.make()),
    ClickedRetryOutboxItem: ($, { id }) =>
      $.run(ProjectRetryOutboxItemCommand.make({ id })),
    ClickedDiscardOutboxItem: ($, { id }) =>
      $.run(ProjectDiscardOutboxItemCommand.make({ id }))
  },
  view: (h, model) => {
    const props = h.props
    const wsRes = h.queries.workspace
    const mcpRes = h.queries.mcpState
    const workflowsRes = h.queries.workflows
    const coordRes = h.queries.coordinatorSession
    const prDetailRes = h.queries.prDetail
    const prGuideRes = h.queries.prReviewGuide
    const issuesListRes = h.queries.issuesList
    const issueDetailRes = h.queries.issueDetail

    const renderSignInState = () =>
      h.main
        .attrs({ "data-testid": "project-workspace-signin-state" })
        .class("flex flex-1 items-center justify-center p-8")
        .children(
          EmptyMessage(h, {
            icon: "briefcase",
            title: "Sign in to open this project",
            description:
              "Sign in to OpenAgents Cloud to access project workspaces, Coordinator streams, PRs, Library artifacts, Routines, and Connectors. Local chat stays available offline.",
            actions: Button(h, {
              color: "primary",
              variant: "solid",
              size: "sm",
              attrs: { "data-testid": "project-workspace-signin-btn" },
              onClick: ProjectWorkspacePageMessage.ClickedSignIn(),
              children: "Sign in"
            })
          })
        )

    const renderOfflineState = (description: string) =>
      h.main
        .attrs({ "data-testid": "project-workspace-offline-state" })
        .class("flex flex-1 items-center justify-center p-8")
        .children(
          EmptyMessage(h, {
            icon: "briefcase",
            title: "Unable to reach OpenAgents Cloud",
            description,
            actions: Button(h, {
              color: "secondary",
              variant: "outline",
              size: "sm",
              attrs: { "data-testid": "project-workspace-retry-btn" },
              onClick: ProjectWorkspacePageMessage.ClickedRetryWorkspace(),
              children: "Retry"
            })
          })
        )

    const desktopUnauthenticated =
      (props.isDesktop === true && props.authChecked === true && props.signedIn === false) ||
      props.cloudStatus === "sign_in_required"

    if (AsyncResult.isFailure(wsRes)) {
      const classified = classifyWorkspaceQueryFailure(wsRes.cause)
      if (desktopUnauthenticated || classified.kind === "unauthenticated") {
        return renderSignInState()
      }
      return renderOfflineState(classified.message)
    }

    if (desktopUnauthenticated && !(AsyncResult.isSuccess(wsRes) && wsRes.value.workspace !== null)) {
      return renderSignInState()
    }

    const workspace = AsyncResult.isSuccess(wsRes) ? wsRes.value.workspace : null
    const workspaceUnconfirmed =
      AsyncResult.isInitial(wsRes) ||
      (workspace === null &&
        (props.authChecked === false ||
          AsyncResult.isWaiting(wsRes) ||
          (AsyncResult.isSuccess(wsRes) && wsRes.value.confirmed === false)))

    if (workspaceUnconfirmed) {
      return h.main
        .attrs({ "data-testid": "project-workspace-loading" })
        .class("flex flex-1 items-center justify-center p-8")
        .children(LoadingIndicator(h, { size: 18, label: "Loading project workspace" }))
    }

    if (workspace === null) {
      if (props.cloudStatus === "offline") {
        return renderOfflineState(
          "Unable to reach OpenAgents Cloud. Your local workspace chats remain available offline."
        )
      }
      return h.main
        .attrs({ "data-testid": "project-workspace-not-found" })
        .class("flex flex-1 items-center justify-center p-8")
        .children(
          EmptyMessage(h, {
            icon: "briefcase",
            title: "Project not found",
            description:
              "This project may have been removed or belongs to another team workspace."
          })
        )
    }

    const project = workspace.project
    const coordSessionId = workspace.coordinatorConversationId
    const coordSnapshot = AsyncResult.isSuccess(coordRes) ? coordRes.value : null
    const coordStreamError = AsyncResult.isFailure(coordRes)
      ? coordRes.cause.reasons
          .map((r) => (r._tag === "Fail" ? r.error.message : String(r)))
          .join("; ") || "Stream disconnected"
      : null
    const coordBaseMessages = coordSnapshot?.messages ?? []
    const showOptimistic =
      model.pendingCoordinatorPrompt !== null &&
      model.pendingCoordinatorPrompt.sessionId === coordSessionId &&
      coordBaseMessages.length <= model.pendingCoordinatorPrompt.minCount

    const optimisticCoordBase: Array<ChatMessage> = showOptimistic
      ? [
        ...coordBaseMessages,
        {
          id: `optimistic-coord-user-${model.pendingCoordinatorPrompt!.minCount}`,
          role: "user",
          turn: (coordSnapshot?.activeTurn ?? 0) + 1,
          thinking: "",
          text: model.pendingCoordinatorPrompt!.text,
          ...(model.pendingCoordinatorPrompt!.attachments !== undefined &&
            model.pendingCoordinatorPrompt!.attachments.length > 0
            ? { attachments: [...model.pendingCoordinatorPrompt!.attachments] }
            : {}),
          tools: [],
          ending: null,
          streaming: false
        },
        {
          id: `optimistic-coord-asst-${model.pendingCoordinatorPrompt!.minCount}`,
          role: "assistant",
          turn: (coordSnapshot?.activeTurn ?? 0) + 1,
          thinking: "",
          text: "",
          tools: [],
          ending: null,
          streaming: true
        }
      ]
      : [...coordBaseMessages]

    const coordActivelyRunning =
      showOptimistic ||
      coordSnapshot?.status === "running" ||
      coordSnapshot?.status === "waiting_approval"

    if (
      !showOptimistic &&
      coordActivelyRunning &&
      optimisticCoordBase.length > 0 &&
      optimisticCoordBase[optimisticCoordBase.length - 1]!.role === "user"
    ) {
      const lastUser = optimisticCoordBase[optimisticCoordBase.length - 1]!
      optimisticCoordBase.push({
        id: `pending-coord-asst-${lastUser.id}`,
        role: "assistant",
        turn: coordSnapshot?.activeTurn || lastUser.turn,
        thinking: "",
        text: "",
        tools: [],
        ending: null,
        streaming: true
      })
    }

    const activeCoordPhase = showOptimistic
      ? "Starting…"
      : (coordSnapshot?.phase ?? undefined)
    const activeCoordPhaseDetail = showOptimistic
      ? undefined
      : (coordSnapshot?.phaseDetail ?? undefined)

    const visiblePendingSteers = coordActivelyRunning
      ? model.pendingCoordinatorSteers.filter((st) => {
        if (st.sessionId !== coordSessionId) return false
        const alreadyRendered = coordBaseMessages
          .slice(Math.max(0, st.minCount - 1))
          .some((m) => m.role === "user" && m.text === st.text)
        return !alreadyRendered
      })
      : []

    const coordDisplayMessages: ReadonlyArray<ChatMessage> =
      visiblePendingSteers.length > 0
        ? [
          ...optimisticCoordBase,
          ...visiblePendingSteers.map(
            (st, idx): ChatMessage => ({
              id: `optimistic-coord-steer-${st.minCount}-${idx}`,
              role: "user",
              turn: coordSnapshot?.activeTurn ?? 1,
              thinking: "",
              text: st.text,
              tools: [],
              ending: null,
              streaming: false
            })
          )
        ]
        : optimisticCoordBase

    const coordRunning = coordActivelyRunning
    const resolvedProviderAccounts =
      props.providerAccounts ??
      (AsyncResult.isSuccess(h.queries.providerAccounts) &&
      Array.isArray(h.queries.providerAccounts.value?.accounts)
        ? h.queries.providerAccounts.value.accounts
        : [])
    const resolvedDesktopHosts =
      props.desktopHosts ??
      (AsyncResult.isSuccess(h.queries.desktopHosts) &&
      Array.isArray(h.queries.desktopHosts.value?.hosts)
        ? h.queries.desktopHosts.value.hosts.map((dh) => ({
          id: dh.id,
          label: dh.label || dh.hostname || dh.id.slice(0, 12),
          ...(dh.platform !== undefined ? { platform: dh.platform } : {}),
          online: dh.online
        }))
        : [])
    const effectiveCoordProviderAccountId =
      model.coordinatorProviderAccountId ?? project.coordinatorProviderAccountId ?? null
    const effectiveCoordModel =
      model.coordinatorModel ?? project.coordinatorModel ?? project.defaultModel ?? props.defaultModel
    const effectiveCoordEffort =
      model.coordinatorEffort ?? project.coordinatorEffort ?? "low"
    const effectiveCoordProviderLabel = (() => {
      if (coordSnapshot?.providerLabel && coordSnapshot.providerLabel.trim().length > 0) {
        return coordSnapshot.providerLabel
      }
      if (
        effectiveCoordProviderAccountId &&
        effectiveCoordProviderAccountId !== MANAGED_PROVIDER_ACCOUNT_ID
      ) {
        const matched = resolvedProviderAccounts.find(
          (a) => a.providerAccountId === effectiveCoordProviderAccountId
        )
        if (matched) return matched.label || providerDisplayName(matched.provider)
      }
      return undefined
    })()
    const effectiveCoordRuntimeMode =
      model.coordinatorRuntimeMode ??
      toRuntimeMode(props.executionMode, Boolean(props.gated))
    const projectEnv = project.defaultEnvironmentId
      ? (props.environments.find((e) => e.id === project.defaultEnvironmentId) ?? null)
      : null
    const coordEnvLabel = projectEnv?.name ?? (project.repos.length > 0 ? project.name : "Cloud Sandbox")
    const coordBranchLabel =
      project.repos.length === 1
        ? (project.repos[0]!.ref || "main")
        : project.repos.length > 1
          ? `${project.repos.length} repos`
          : undefined

    const projectOutboxItems = model.outboxItems.filter(
      (item) => item.projectId === project.id || item.sessionId === coordSessionId
    )
    const coordOutboxItems = model.outboxItems.filter(
      (item) => item.sessionId === coordSessionId
    )
    const pendingSyncThreadIds = new Set(
      projectOutboxItems
        .map((item) => item.threadId)
        .filter((id): id is string => id !== null && id.length > 0)
    )
    const effectiveThreads =
      model.outboxItems.length > 0
        ? applyOutboxTriageOverlay(
            workspace.threads,
            getDefaultOfflineOutbox().getSnapshot().entries
          )
        : workspace.threads

    const workflowsSnapshot = AsyncResult.isSuccess(workflowsRes)
      ? workflowsRes.value
      : EMPTY_PROJECT_WORKFLOWS_SNAPSHOT(project.id)
    const openWorkflowQuestions = workflowsSnapshot.openQuestions
    const activeWorkflowRunsCount = workflowsSnapshot.runs.filter(
      (r) =>
        r.openQuestions.length > 0 ||
        r.status === "running" ||
        r.status === "waiting" ||
        r.status === "queued" ||
        r.status === "paused"
    ).length

    const waitingThreads = effectiveThreads.filter((t) => t.triageState === "waiting_on_user")
    const reviewThreads = effectiveThreads.filter((t) => t.triageState === "ready_for_review")
    const workingThreads = effectiveThreads.filter((t) => t.triageState === "working")
    const idleThreads = effectiveThreads.filter((t) => t.triageState === "idle")
    const resolvedThreads = effectiveThreads.filter((t) => t.triageState === "resolved")
    const attentionCount =
      waitingThreads.length + reviewThreads.length + openWorkflowQuestions.length

    const selectedThread = model.selectedThreadId
      ? (effectiveThreads.find((t) => t.conversationId === model.selectedThreadId) ?? null)
      : null
    const selectedArtifact: ProjectLibraryItem | null = model.selectedArtifactId
      ? (workspace.libraryItems.find((i) => i.id === model.selectedArtifactId) ?? null)
      : null

    const defaultRepoSlug = project.repos[0]?.slug ?? project.githubRepo ?? ""
    const openPrs = workspace.pullRequests.filter(
      (p) => p.status !== "merged" && p.status !== "closed"
    )
    const mergedPrs = workspace.pullRequests.filter((p) => p.status === "merged")

    const filteredLibrary = workspace.libraryItems.filter((i) =>
      model.libraryFilter === "all" ? true : i.kind === model.libraryFilter
    )

    const mcpState = AsyncResult.isSuccess(mcpRes)
      ? mcpRes.value
      : { connectors: [], tools: [], authChallenges: [], error: null }
    const mcpLoadingTools = AsyncResult.isInitial(mcpRes)
    const connectedConnectorBadgeCount = new Set([
      ...workspace.connectors.filter((c) => c.enabled).map((c) => c.connectorSlug.toLowerCase()),
      ...mcpState.connectors.filter((c) => c.enabled).map((c) => c.id.toLowerCase())
    ]).size

    const suggestions = buildFirstRunSuggestions(workspace)

    const renderTriageSection = (
      title: string,
      color: "info" | "success" | "warning" | "secondary" | "discovery",
      items: ReadonlyArray<ProjectThreadSummary>
    ) =>
      items.length === 0
        ? null
        : h.div.class("flex flex-col gap-2").children(
          h.div.class("flex items-center justify-between gap-2 px-0.5").children(
            h.span.class("text-[11px] font-semibold uppercase tracking-wide text-tertiary").children(
              title
            ),
            Badge(h, {
              color,
              variant: "soft",
              size: "sm",
              pill: true,
              children: String(items.length)
            })
          ),
          ...items.map((t) =>
            ProjectTriageCard(h, {
              key: `triage-card-${t.conversationId}`,
              props: {
                thread: t,
                selected: model.selectedThreadId === t.conversationId,
                answering: model.answeringThreadId === t.conversationId,
                pendingSync: pendingSyncThreadIds.has(t.conversationId)
              },
              onEmit: {
                SelectedThread: ({ conversationId }) =>
                  ProjectWorkspacePageMessage.SelectedThread({ conversationId }),
                SubmittedQuickAnswer: ({ conversationId, answer }) =>
                  ProjectWorkspacePageMessage.SubmittedQuickThreadAnswer({
                    conversationId,
                    answer
                  }),
                ClickedMergePr: ({ prId }) =>
                  ProjectWorkspacePageMessage.ClickedMergePr({ prId }),
                RequestedSettleThread: ({ conversationId }) =>
                  ProjectWorkspacePageMessage.ClickedSettleThread({ conversationId }),
                RequestedSnoozeThread: ({ conversationId, durationMs }) =>
                  ProjectWorkspacePageMessage.ClickedSnoozeThread({ conversationId, durationMs }),
                RequestedUnsnoozeThread: ({ conversationId }) =>
                  ProjectWorkspacePageMessage.ClickedUnsnoozeThread({ conversationId })
              }
            })
          )
        )

    const renderPrCard = (pr: ProjectPullRequest) =>
      h.div
        .key(pr.id)
        .attrs({ "data-testid": `overview-pr-card-${pr.id}` })
        .class("flex flex-col gap-2.5 rounded-xl border border-subtle bg-surface p-3")
        .children(
          h.div.class("flex items-start justify-between gap-2").children(
            h.div.class("flex min-w-0 flex-col gap-1").children(
              h.div.class("flex flex-wrap items-center gap-1.5").children(
                Badge(h, {
                  color: pr.status === "merged" ? "discovery" : pr.status === "approved" ? "success" : "info",
                  variant: "soft",
                  size: "sm",
                  pill: true,
                  children: pr.status
                }),
                h.span.class("font-mono text-[11px] text-secondary").children(
                  `${pr.repoSlug}#${pr.prNumber}`
                ),
                pr.additions > 0 || pr.deletions > 0
                  ? h.span.class("font-mono text-[11px] text-tertiary").children(
                    `+${pr.additions} -${pr.deletions}`
                  )
                  : null
              ),
              h.span.class("text-xs font-medium text-primary").children(pr.title)
            ),
            h.div.class("flex shrink-0 items-center gap-1.5").children(
              Button(h, {
                color: "secondary",
                variant: "outline",
                size: "2xs",
                attrs: { "data-testid": `review-pr-btn-${pr.id}` },
                onClick: ProjectWorkspacePageMessage.SelectedPrForReview({ prId: pr.id }),
                children: "Review"
              }),
              pr.status !== "merged" && pr.status !== "closed"
                ? Button(h, {
                  color: "primary",
                  variant: "solid",
                  size: "2xs",
                  attrs: { "data-testid": `merge-pr-btn-${pr.id}` },
                  onClick: ProjectWorkspacePageMessage.ClickedMergePr({ prId: pr.id }),
                  children: "Merge"
                })
                : null,
              Button(h, {
                color: "secondary",
                variant: "ghost",
                size: "2xs",
                onClick: ProjectWorkspacePageMessage.SelectedThread({
                  conversationId: pr.conversationId
                }),
                children: "Thread"
              })
            )
          ),
          h.div.class("flex flex-wrap items-center justify-between gap-2 border-t border-subtle pt-2 text-[11px]").children(
            h.span.class("text-tertiary").children(
              `CI: ${pr.ciPassed} passed · ${pr.ciInProgress} running · ${pr.ciFailed} failed`
            ),
            h.div.class("flex flex-wrap items-center gap-3").children(
              Switch(h, {
                checked: pr.autoFixCi,
                label: "Auto-fix CI",
                onCheckedChange: (checked) =>
                  ProjectWorkspacePageMessage.ToggledPrAutoFix({ prId: pr.id, checked })
              }),
              Switch(h, {
                checked: pr.autoMerge,
                label: "Auto-merge",
                onCheckedChange: (checked) =>
                  ProjectWorkspacePageMessage.ToggledPrAutoMerge({ prId: pr.id, checked })
              })
            )
          )
        )

    const showCoordinatorPane = !props.overviewOpen || !model.overviewExpanded

    return h.div
      .attrs({ "data-testid": "project-workspace-page" })
      .class("flex min-h-0 flex-1 overflow-hidden")
      .children(
        // LEFT PANE: Persistent Project Coordinator Conversation (standard Chat components)
        showCoordinatorPane
          ? h.section
            .attrs({
              "data-testid": "project-coordinator-pane",
              "data-slot": "chat-main",
              "data-empty": String(coordDisplayMessages.length === 0)
            })
            .class(
              props.overviewOpen
                ? "relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden border-r border-subtle"
                : "relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
            )
            .children(
              project.paused === true
                ? h.div.class("relative z-20 mx-auto w-full max-w-3xl shrink-0 px-3.5 pt-3 sm:px-6").children(
                  Alert(h, {
                    color: "warning",
                    variant: "soft",
                    title: "Project paused",
                    description:
                      "New thread spawning and scheduled routines are paused. Resume in Project Settings."
                  })
                )
                : null,

              model.error !== null ||
                (coordStreamError !== null && coordStreamError !== model.dismissedStreamError) ||
                (coordSnapshot?.lastError && coordSnapshot.lastError !== model.dismissedWorkerError)
                ? h.div
                  .class("relative z-20 mx-auto flex w-full max-w-3xl shrink-0 flex-col gap-2 px-3.5 pt-3 sm:px-6")
                  .children(
                    model.error !== null
                      ? ErrorBanner(h, {
                        key: `coord-err-${coordSessionId}-${model.error.slice(0, 32)}`,
                        props: {
                          rawError: model.error,
                          source: "composer",
                          sessionId: coordSessionId,
                          testId: "coordinator-error"
                        },
                        onEmit: {
                          Dismissed: () => ProjectWorkspacePageMessage.DismissedError()
                        }
                      })
                      : null,
                    coordStreamError !== null && coordStreamError !== model.dismissedStreamError
                      ? ErrorBanner(h, {
                        key: `coord-stream-err-${coordSessionId}-${coordStreamError.slice(0, 32)}`,
                        props: {
                          rawError: coordStreamError,
                          source: "stream",
                          sessionId: coordSessionId,
                          testId: "stream-error"
                        },
                        onEmit: {
                          Dismissed: () =>
                            ProjectWorkspacePageMessage.DismissedStreamError({
                              error: coordStreamError
                            })
                        }
                      })
                      : null,
                    coordSnapshot?.lastError && coordSnapshot.lastError !== model.dismissedWorkerError
                      ? ErrorBanner(h, {
                        key: `coord-worker-err-${coordSessionId}-${coordSnapshot.lastError.slice(0, 32)}`,
                        props: {
                          rawError: coordSnapshot.lastError,
                          source: "worker",
                          sessionId: coordSessionId,
                          testId: "worker-error"
                        },
                        onEmit: {
                          Dismissed: () =>
                            ProjectWorkspacePageMessage.DismissedWorkerError({
                              error: coordSnapshot.lastError!
                            })
                        }
                      })
                      : null
                  )
                : null,

              coordDisplayMessages.length === 0
                ? h.div.class("flex flex-1 flex-col items-center justify-center overflow-y-auto px-6 pt-8 pb-36").children(
                  h.div.class("flex w-full max-w-xl flex-col items-center gap-4 text-center").children(
                    h.div.class("flex h-11 w-11 items-center justify-center rounded-2xl border border-default bg-surface-secondary").children(
                      Icon(h, { name: safeProjectIcon(project.icon), size: 20 })
                    ),
                    h.div.class("flex flex-col gap-1").children(
                      h.h2.class("text-lg font-semibold text-primary").children(project.name),
                      project.goal && project.goal.trim().length > 0
                        ? h.p.class("max-w-lg text-xs text-secondary").children(project.goal.trim())
                        : project.description.trim().length > 0
                          ? h.p.class("max-w-lg text-xs text-secondary").children(project.description.trim())
                          : h.p.class("max-w-lg text-xs text-secondary").children(
                            "Send tasks, ask questions, schedule routines, or update project memory."
                          )
                    ),
                    project.repos.length > 0
                      ? h.div.class("flex flex-wrap items-center justify-center gap-1.5").children(
                        ...project.repos.map((r) =>
                          Badge(h, {
                            color: "secondary",
                            variant: "soft",
                            size: "sm",
                            className: "font-mono",
                            children: r.slug
                          })
                        )
                      )
                      : null,
                    h.div.class("grid w-full grid-cols-1 gap-2 pt-2 sm:grid-cols-2").children(
                      ...suggestions.map((prompt, idx) =>
                        Button(h, {
                          key: `coord-sug-${idx}`,
                          color: "secondary",
                          variant: "outline",
                          size: "sm",
                          className: "h-auto justify-start whitespace-normal py-2.5 text-left text-xs",
                          attrs: { "data-testid": `coordinator-suggestion-${idx}` },
                          onClick: ProjectWorkspacePageMessage.PickedSuggestion({
                            prompt,
                            messageCount: coordBaseMessages.length,
                            coordinatorConversationId: coordSessionId
                          }),
                          children: prompt.replace(/\n/g, " · ")
                        })
                      )
                    )
                  )
                )
                : renderTranscript(h, coordDisplayMessages, {
                  sessionId: coordSessionId,
                  multiplayer: Boolean(workspace?.project.teamId),
                  roomMode: props.advancedProjectView === true,
                  running: coordRunning,
                  modelLabel: effectiveCoordModel,
                  ...(effectiveCoordProviderLabel !== undefined
                    ? { providerLabel: effectiveCoordProviderLabel }
                    : {}),
                  lastStats: coordSnapshot?.stats ?? null,
                  phase: activeCoordPhase,
                  phaseDetail: activeCoordPhaseDetail,
                  extraBottomClearance:
                    Boolean(coordSnapshot?.pendingPermit) ||
                    (coordSnapshot?.todos.length ?? 0) > 0 ||
                    model.proposedPlan !== null ||
                    workspace.threads.length > 0 ||
                    openPrs.length > 0 ||
                    (props.voiceState !== undefined && props.voiceState !== "off"),
                  speakingMessageId: props.speakingMessageId,
                  onEditPrompt: (text) =>
                    ProjectWorkspacePageMessage.EditedCoordinatorPrompt({ text }),
                  onRetryPrompt: (prompt) =>
                    ProjectWorkspacePageMessage.PickedSuggestion({
                      prompt,
                      messageCount: coordBaseMessages.length,
                      coordinatorConversationId: coordSessionId
                    }),
                  onToggleSpeak: ({ messageId, text }) =>
                    ProjectWorkspacePageMessage.ClickedSpeakMessage({ messageId, text })
                }),

              // Standard floating Chat Composer Dock (OAComposer + Todos + ApprovalCard + PlanCard)
              h.div
                .attrs({
                  "data-slot": "composer-dock",
                  "data-testid": "project-coordinator-composer"
                })
                .children(
                  renderTodosPanel(h, coordSnapshot?.todos ?? []),

                  coordSnapshot?.pendingPermit
                    ? ApprovalCard(h, {
                      key: `coord-permit-${coordSnapshot.pendingPermit.ticket}`,
                      props: {
                        sessionId: coordSessionId,
                        permit: coordSnapshot.pendingPermit
                      }
                    })
                    : null,

                  model.proposedPlan !== null
                    ? h.div.class("mx-auto mb-2 w-full max-w-3xl px-3 sm:px-6").children(
                      CoordinatorPlanCard(h, {
                        key: `coordinator-plan-${model.proposedPlan.id}`,
                        props: {
                          plan: model.proposedPlan,
                          launching: model.sendingCoordinator,
                          providerAccounts: [...resolvedProviderAccounts],
                          desktopHosts: [...resolvedDesktopHosts],
                          defaultProviderAccountId: project.threadProviderAccountId ?? null,
                          defaultModel: project.threadModel ?? project.defaultModel ?? props.defaultModel
                        },
                        onEmit: {
                          ApprovedPlan: ({ tasks }) =>
                            ProjectWorkspacePageMessage.ApprovedProposedPlan({
                              tasks: [...tasks]
                            }),
                          PickedClarifyingOption: ({ promptReply }) =>
                            ProjectWorkspacePageMessage.PickedSuggestion({
                              prompt: promptReply,
                              messageCount: coordBaseMessages.length,
                              coordinatorConversationId: coordSessionId
                            }),
                          DismissedPlan: () =>
                            ProjectWorkspacePageMessage.DismissedProposedPlan()
                        }
                      })
                    )
                    : null,

                  workspace.threads.length > 0 ||
                  (ENABLE_WEB_EXTENDED_WORKSPACE_UI && (openPrs.length > 0 || mergedPrs.length > 0))
                    ? h.div
                      .attrs({ "data-testid": "coordinator-inline-strip" })
                      .class("mx-auto mb-1.5 flex w-full max-w-3xl flex-wrap items-center gap-1.5 px-3 text-xs sm:px-6")
                      .children(
                        ...workspace.threads.slice(0, 4).map((t) => {
                          if (props.advancedProjectView === true) {
                            const dotCls =
                              t.triageState === "waiting_on_user" || t.triageState === "ready_for_review"
                                ? "bg-warning"
                                : t.triageState === "working"
                                  ? "bg-info"
                                  : "bg-success"
                            const shortStatus =
                              t.triageState === "waiting_on_user" || t.triageState === "ready_for_review"
                                ? "needs review"
                                : t.triageState === "working"
                                  ? t.progressTotal > 0
                                    ? `working ${t.progressDone}/${t.progressTotal}`
                                    : "working"
                                  : t.triageState === "resolved"
                                    ? "resolved"
                                    : "ready"
                            return Button(h, {
                              key: `inline-thr-${t.conversationId}`,
                              color: "secondary",
                              variant: "outline",
                              size: "2xs",
                              pill: true,
                              className: "!border-subtle !bg-surface-elevated/60 hover:!border-default",
                              onClick: ProjectWorkspacePageMessage.SelectedThread({
                                conversationId: t.conversationId
                              }),
                              children: [
                                h.span.class(`h-1.5 w-1.5 shrink-0 rounded-full ${dotCls}`),
                                h.span
                                  .class("oa-text-12 text-secondary")
                                  .children(`${t.title.slice(0, 26)} · ${shortStatus}`)
                              ]
                            })
                          }
                          return Button(h, {
                            key: `inline-thr-${t.conversationId}`,
                            color:
                              t.triageState === "waiting_on_user"
                                ? "info"
                                : t.triageState === "ready_for_review"
                                  ? "success"
                                  : "secondary",
                            variant: "soft",
                            size: "2xs",
                            pill: true,
                            onClick: ProjectWorkspacePageMessage.SelectedThread({
                              conversationId: t.conversationId
                            }),
                            children: [
                              Icon(h, { name: "git-branch", size: 11 }),
                              h.span(t.title.slice(0, 28))
                            ]
                          })
                        }),
                        ...(ENABLE_WEB_EXTENDED_WORKSPACE_UI
                          ? openPrs.slice(0, 2).map((pr) =>
                              Button(h, {
                                key: `inline-pr-merge-${pr.id}`,
                                color: "primary",
                                variant: "outline",
                                size: "2xs",
                                pill: true,
                                onClick: ProjectWorkspacePageMessage.ClickedMergePr({ prId: pr.id }),
                                children: `Merge #${pr.prNumber}`
                              })
                            )
                          : []),
                        ...(ENABLE_WEB_EXTENDED_WORKSPACE_UI
                          ? mergedPrs.slice(0, 2).map((pr) =>
                              Badge(h, {
                                color: "discovery",
                                variant: "soft",
                                size: "sm",
                                pill: true,
                                children: `Merged #${pr.prNumber}`
                              })
                            )
                          : [])
                      )
                    : null,

                  h.div
                    .attrs({ "data-slot": "composer-form" })
                    .class("w-full px-3 pt-0 pb-1.5 sm:px-6 sm:pb-2")
                    .children(
                      !model.outboxOnline || coordOutboxItems.length > 0
                        ? h.div.class("mb-2 w-full").children(
                          OfflineOutboxIndicator(h, {
                            online: model.outboxOnline,
                            syncing: model.outboxSyncing,
                            items: coordOutboxItems,
                            testId: "coordinator-offline-outbox-indicator",
                            onSyncNow: ProjectWorkspacePageMessage.ClickedSyncOutbox(),
                            onRetryItem: (id) =>
                              ProjectWorkspacePageMessage.ClickedRetryOutboxItem({ id }),
                            onDiscardItem: (id) =>
                              ProjectWorkspacePageMessage.ClickedDiscardOutboxItem({ id })
                          })
                        )
                        : null,
                      OAComposer(h, {
                        key: `project-oa-composer-${project.id}`,
                        props: {
                          providerAccounts: [...resolvedProviderAccounts],
                          providerAccountId: effectiveCoordProviderAccountId,
                          model: effectiveCoordModel === "" ? "local" : effectiveCoordModel,
                          effort: effectiveCoordEffort,
                          runtimeMode: effectiveCoordRuntimeMode,
                          placeholder: coordRunning
                            ? "Steer the active turn…"
                            : `Message ${project.name}`,
                          controlSize: "sm",
                          showContextStrip: false,
                          running: coordRunning,
                          submitting: model.sendingCoordinator,
                          autoFocus: true,
                          ariaLabel: "Message project coordinator",
                          textareaTestId: "coordinator-composer-input",
                          sendAriaLabel: "Send",
                          stopAriaLabel: "Stop",
                          sendTestId: "coordinator-send-btn",
                          stopTestId: "coordinator-stop-btn",
                          envTestId: "coordinator-env-btn",
                          environmentLabel: coordEnvLabel,
                          ...(coordBranchLabel !== undefined ? { branchLabel: coordBranchLabel } : {}),
                          voiceState: props.voiceState,
                          voiceDuplexActive: props.voiceDuplexActive,
                          voiceLevel: props.voiceLevel,
                          voicePartial: props.voicePartial,
                          voiceError: props.voiceError,
                          allowMultiModel: !coordRunning,
                          testId: "prompt-input-group"
                        },
                        onEmit: {
                          Submitted: ({
                            prompt,
                            attachments,
                            model: m,
                            providerAccountId,
                            harness,
                            effort,
                            runtimeMode
                          }) =>
                            ProjectWorkspacePageMessage.SubmittedCoordinatorPrompt({
                              prompt,
                              attachments: [...attachments],
                              model: m,
                              ...(providerAccountId !== undefined ? { providerAccountId } : {}),
                              ...(harness !== undefined ? { harness } : {}),
                              effort,
                              runtimeMode,
                              messageCount: coordBaseMessages.length,
                              coordinatorConversationId: coordSessionId,
                              activeTurn: coordSnapshot?.activeTurn ?? 0,
                              running: coordRunning
                            }),
                          SubmittedMultiModel: ({ prompt, effort, targets }) =>
                            ProjectWorkspacePageMessage.SubmittedCoordinatorMultiModel({
                              prompt,
                              effort,
                              targets: [...targets],
                              desktopHosts: [...resolvedDesktopHosts],
                              providerAccounts: [...resolvedProviderAccounts]
                            }),
                          RequestedTargetHandoff: () => undefined,
                          Stopped: () =>
                            ProjectWorkspacePageMessage.ClickedStopCoordinator({
                              coordinatorConversationId: coordSessionId
                            }),
                          ChangedDraft: () => undefined,
                          ChangedModel: ({ model: m, providerAccountId, harness }) =>
                            ProjectWorkspacePageMessage.PickedCoordinatorModel({
                              model: m,
                              ...(providerAccountId !== undefined ? { providerAccountId } : {}),
                              ...(harness !== undefined ? { harness } : {})
                            }),
                          ChangedEffort: ({ effort }) =>
                            ProjectWorkspacePageMessage.PickedCoordinatorEffort({ effort }),
                          ChangedRuntimeMode: ({ mode }) =>
                            ProjectWorkspacePageMessage.PickedCoordinatorRuntimeMode({ mode }),
                          ChangedDispatchMode: () => undefined,
                          RequestedSendQueuedNow: () => undefined,
                          RequestedRemoveQueued: () => undefined,
                          SavedQueuedEdit: () => undefined,
                          ExecutedSlashCommand: () => undefined,
                          UpdatedStashEntries: () => undefined,
                          RequestedOpenEnvironments: () =>
                            ProjectWorkspacePageMessage.RequestedOpenSettings(),
                          RequestedIngestUrl: () => undefined,
                          ToggledDictation: () => ProjectWorkspacePageMessage.ClickedDictation(),
                          ToggledLiveVoice: () => ProjectWorkspacePageMessage.ClickedLiveVoice(),
                          StoppedVoice: () => ProjectWorkspacePageMessage.ClickedStopVoice()
                        }
                      })
                    )
                )
            )
          : null,

        // RIGHT PANE: Overview Triage Hub (or Evolved Multiplayer Room Right Sidebar when advancedProjectView is enabled)
        props.overviewOpen && props.advancedProjectView === true
          ? (() => {
              const query = model.advancedThreadSearch.trim().toLowerCase()
              const activeAll = [
                ...waitingThreads,
                ...reviewThreads,
                ...workingThreads,
                ...idleThreads
              ]
              const filteredActive = activeAll.filter(
                (t) =>
                  query.length === 0 ||
                  t.title.toLowerCase().includes(query) ||
                  t.triageSummary.toLowerCase().includes(query) ||
                  t.branchName.toLowerCase().includes(query)
              )
              const filteredResolved = resolvedThreads.filter(
                (t) =>
                  query.length === 0 ||
                  t.title.toLowerCase().includes(query) ||
                  t.triageSummary.toLowerCase().includes(query)
              )
              const activeEnvObj = props.environments.find(
                (e) => e.id === project.defaultEnvironmentId
              )
              return h.aside
                .attrs({
                  "data-testid": "project-overview-pane",
                  "data-advanced-project-view": "true"
                })
                .class(
                  model.overviewExpanded
                    ? "flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden overflow-x-hidden bg-[var(--oa-frame-bg)]"
                    : "flex min-h-0 min-w-0 w-full max-w-[22rem] shrink-0 flex-col overflow-hidden overflow-x-hidden border-l border-subtle bg-[var(--oa-frame-bg)] lg:w-80"
                )
                .children(
                  // Compact 40px top bar: [Threads] [Context] [+] on left, single Expand button on right (no duplicate collapse button!)
                  h.div
                    .class("flex h-10 shrink-0 items-center justify-between gap-2 border-b border-subtle px-3")
                    .children(
                      h.div.class("flex items-center gap-1").children(
                        Button(h, {
                          color: "secondary",
                          variant: model.advancedRightTab === "threads" ? "soft" : "ghost",
                          size: "xs",
                          attrs: { "data-testid": "advanced-tab-threads" },
                          onClick: ProjectWorkspacePageMessage.SelectedAdvancedRightTab({
                            tab: "threads"
                          }),
                          children: [
                            Icon(h, { name: "message-square", size: 12 }),
                            h.span("Threads")
                          ]
                        }),
                        Button(h, {
                          color: "secondary",
                          variant: model.advancedRightTab === "context" ? "soft" : "ghost",
                          size: "xs",
                          attrs: { "data-testid": "advanced-tab-context" },
                          onClick: ProjectWorkspacePageMessage.SelectedAdvancedRightTab({
                            tab: "context"
                          }),
                          children: [Icon(h, { name: "file-text", size: 12 }), h.span("Context")]
                        }),
                        Button(h, {
                          color: "secondary",
                          variant: model.newThreadOpen ? "soft" : "ghost",
                          size: "xs",
                          uniform: true,
                          attrs: {
                            title: "New thread",
                            "aria-label": "New thread",
                            "data-testid": "overview-new-thread-btn"
                          },
                          onClick: ProjectWorkspacePageMessage.ToggledNewThreadForm(),
                          children: Icon(h, { name: "plus", size: 13 })
                        })
                      ),
                      h.div.class("flex shrink-0 items-center gap-0.5").children(
                        Button(h, {
                          color: "secondary",
                          variant: "ghost",
                          size: "xs",
                          uniform: true,
                          attrs: {
                            "data-testid": "overview-expand-btn",
                            title: model.overviewExpanded ? "Restore split view" : "Expand",
                            "aria-label": model.overviewExpanded ? "Restore split view" : "Expand"
                          },
                          onClick: ProjectWorkspacePageMessage.ToggledOverviewExpanded(),
                          children: Icon(h, {
                            name: model.overviewExpanded ? "minimize-2" : "maximize-2",
                            size: 12
                          })
                        })
                      )
                    ),

                  selectedThread !== null && model.advancedRightTab === "threads"
                    ? ProjectThreadDetail(h, {
                        key: `thread-detail-${selectedThread.conversationId}`,
                        props: {
                          projectId: project.id,
                          defaultRepoSlug,
                          thread: selectedThread,
                          model: project.threadModel ?? project.defaultModel ?? props.defaultModel,
                          effort: project.threadEffort ?? props.defaultEffort,
                          providerAccounts: [...resolvedProviderAccounts],
                          desktopHosts: [...resolvedDesktopHosts]
                        },
                        onEmit: {
                          RequestedBack: () => ProjectWorkspacePageMessage.ClearedSelectedThread(),
                          RequestedOpenSession: ({ conversationId }) =>
                            ProjectWorkspacePageMessage.RequestedOpenSession({ conversationId }),
                          ChangedWorkspace: () => ProjectWorkspacePageMessage.RefreshedWorkspace()
                        }
                      })
                    : model.advancedRightTab === "threads"
                      ? h.div.class("flex min-h-0 flex-1 flex-col gap-3.5 overflow-y-auto p-3").children(
                          !model.outboxOnline || projectOutboxItems.length > 0
                            ? OfflineOutboxIndicator(h, {
                                online: model.outboxOnline,
                                syncing: model.outboxSyncing,
                                items: projectOutboxItems,
                                testId: "triage-offline-outbox-indicator",
                                onSyncNow: ProjectWorkspacePageMessage.ClickedSyncOutbox(),
                                onRetryItem: (id) =>
                                  ProjectWorkspacePageMessage.ClickedRetryOutboxItem({ id }),
                                onDiscardItem: (id) =>
                                  ProjectWorkspacePageMessage.ClickedDiscardOutboxItem({ id })
                              })
                            : null,

                          Input(h, {
                            value: model.advancedThreadSearch,
                            placeholder: "Search threads…",
                            size: "xs",
                            variant: "outline",
                            clearable: true,
                            startAdornment: Icon(h, { name: "search", size: 12 }),
                            ariaLabel: "Search threads",
                            testId: "advanced-thread-search-input",
                            onInput: (value) =>
                              ProjectWorkspacePageMessage.UpdatedAdvancedThreadSearch({ value }),
                            onClear: ProjectWorkspacePageMessage.UpdatedAdvancedThreadSearch({
                              value: ""
                            })
                          }),

                          model.newThreadOpen
                            ? h.div
                                .class("flex flex-col gap-2 rounded-xl border border-default bg-surface-elevated p-3")
                                .children(
                                  Input(h, {
                                    value: model.newThreadTitle,
                                    placeholder: "Thread title (e.g. Fix auth redirect)",
                                    size: "sm",
                                    ariaLabel: "Thread title",
                                    testId: "new-thread-title-input",
                                    onInput: (value) =>
                                      ProjectWorkspacePageMessage.UpdatedNewThreadTitle({ value })
                                  }),
                                  Textarea(h, {
                                    value: model.newThreadPrompt,
                                    placeholder: "Task instructions for this isolated thread…",
                                    rows: 2,
                                    size: "sm",
                                    attrs: {
                                      "aria-label": "Thread prompt",
                                      "data-testid": "new-thread-prompt-input"
                                    },
                                    onInput: (value) =>
                                      ProjectWorkspacePageMessage.UpdatedNewThreadPrompt({ value })
                                  }),
                                  h.div.class("flex justify-end gap-1.5").children(
                                    Button(h, {
                                      color: "secondary",
                                      variant: "ghost",
                                      size: "xs",
                                      onClick: ProjectWorkspacePageMessage.ToggledNewThreadForm(),
                                      children: "Cancel"
                                    }),
                                    Button(h, {
                                      color: "primary",
                                      variant: "solid",
                                      size: "xs",
                                      attrs: { "data-testid": "new-thread-submit-btn" },
                                      onClick: ProjectWorkspacePageMessage.SubmittedNewThread(),
                                      children: "Spawn Thread"
                                    })
                                  )
                                )
                            : null,

                          // Active threads section
                          h.div.class("flex flex-col gap-1.5").children(
                            h.div.class("flex items-center justify-between").children(
                              Button(h, {
                                color: "secondary",
                                variant: "ghost",
                                size: "2xs",
                                className: "!px-1 text-tertiary hover:text-primary",
                                onClick: ProjectWorkspacePageMessage.ToggledAdvancedActiveGroup(),
                                children: [
                                  h.span(`Active · ${filteredActive.length}`),
                                  Icon(h, {
                                    name: model.advancedActiveCollapsed
                                      ? "chevron-right"
                                      : "chevron-down",
                                    size: 11
                                  })
                                ]
                              })
                            ),
                            !model.advancedActiveCollapsed
                              ? filteredActive.length === 0
                                ? h.div
                                    .class("rounded-xl border border-subtle bg-surface-elevated/30 px-3 py-3 oa-text-12 text-tertiary")
                                    .children(
                                      query.length > 0
                                        ? "No threads match your search."
                                        : "No active threads yet. Click + to spin up parallel work."
                                    )
                                : h.div.class("flex flex-col gap-1.5").children(
                                    ...filteredActive.map((t) => {
                                      const dotClass =
                                        t.triageState === "waiting_on_user" ||
                                        t.triageState === "ready_for_review"
                                          ? "bg-warning"
                                          : t.triageState === "working"
                                            ? "bg-info"
                                            : "bg-success"
                                      const statusColor =
                                        t.triageState === "waiting_on_user" ||
                                        t.triageState === "ready_for_review"
                                          ? "text-warning"
                                          : t.triageState === "working"
                                            ? "text-secondary"
                                            : "text-tertiary"
                                      const statusLabel =
                                        t.triageState === "waiting_on_user"
                                          ? "Needs input"
                                          : t.triageState === "ready_for_review"
                                            ? "Needs review"
                                            : t.triageState === "working"
                                              ? t.progressTotal > 0
                                                ? `Working · ${t.progressDone}/${t.progressTotal}`
                                                : "Working"
                                              : "Ready"
                                      const subtitle =
                                        t.blockedQuestion?.trim() ||
                                        t.triageSummary?.trim() ||
                                        t.branchName
                                      return h.div
                                        .key(t.conversationId)
                                        .attrs({
                                          "data-testid": `advanced-thread-card-${t.conversationId}`
                                        })
                                        .class(
                                          "rounded-xl border border-subtle bg-surface-elevated/40 hover:border-default px-3 py-2.5 transition-colors"
                                        )
                                        .children(
                                          h.div.class("flex items-center justify-between gap-2 min-w-0").children(
                                            h.div.class("flex min-w-0 flex-1 items-center gap-2 overflow-hidden").children(
                                              h.span.class(`h-1.5 w-1.5 shrink-0 rounded-full ${dotClass}`),
                                              Button(h, {
                                                color: "secondary",
                                                variant: "ghost",
                                                size: "2xs",
                                                className:
                                                  "!h-auto !p-0 min-w-0 max-w-full !justify-start text-left oa-text-13 font-medium text-primary",
                                                onClick: ProjectWorkspacePageMessage.SelectedThread({
                                                  conversationId: t.conversationId
                                                }),
                                                children: h.span
                                                  .class("block truncate")
                                                  .children(t.title)
                                              })
                                            ),
                                            h.span
                                              .class(`oa-text-12 shrink-0 whitespace-nowrap tabular-nums ${statusColor}`)
                                              .children(statusLabel)
                                          ),
                                          h.div
                                            .class("mt-1 pl-3.5 oa-text-12 truncate text-tertiary")
                                            .children(subtitle)
                                        )
                                    })
                                  )
                              : null
                          ),

                          // Artifacts thumbnail strip
                          workspace.libraryItems.length > 0
                            ? h.div.class("flex flex-col gap-2 pt-1").children(
                                Button(h, {
                                  color: "secondary",
                                  variant: "ghost",
                                  size: "2xs",
                                  className: "!w-fit !px-1 text-tertiary hover:text-primary",
                                  onClick:
                                    ProjectWorkspacePageMessage.ToggledAdvancedArtifactsGroup(),
                                  children: [
                                    h.span(`Artifacts · ${workspace.libraryItems.length}`),
                                    Icon(h, {
                                      name: model.advancedArtifactsCollapsed
                                        ? "chevron-right"
                                        : "chevron-down",
                                      size: 11
                                    })
                                  ]
                                }),
                                !model.advancedArtifactsCollapsed
                                  ? h.div.class("grid grid-cols-3 gap-1.5").children(
                                      ...workspace.libraryItems.slice(0, 3).map((item) =>
                                        Button(h, {
                                          key: `adv-art-${item.id}`,
                                          color: "secondary",
                                          variant: "outline",
                                          size: "sm",
                                          className:
                                            "!h-auto !flex-col !items-start !gap-1.5 !p-2 rounded-lg !border-subtle !bg-surface-elevated/50 hover:!border-default",
                                          onClick: ProjectWorkspacePageMessage.OpenedArtifact({
                                            itemId: item.id
                                          }),
                                          children: [
                                            h.div
                                              .class(
                                                "flex h-10 w-full flex-col justify-center gap-1 rounded bg-[var(--oa-frame-bg)] p-1.5 border border-subtle"
                                              )
                                              .children(
                                                h.div.class("h-1 w-8 rounded-full bg-secondary/40"),
                                                h.div.class("h-1 w-11 rounded-full bg-secondary/20"),
                                                h.div.class("h-1 w-6 rounded-full bg-secondary/25")
                                              ),
                                            h.span
                                              .class("w-full truncate text-left text-[11px] text-secondary")
                                              .children(item.title)
                                          ]
                                        })
                                      )
                                    )
                                  : null
                              )
                            : null,

                          // Collapsible Resolved footer
                          h.div.class("mt-auto border-t border-subtle pt-2.5").children(
                            h.div.class("flex items-center justify-between gap-2").children(
                              Button(h, {
                                color: "secondary",
                                variant: "ghost",
                                size: "2xs",
                                className: "!px-1 text-tertiary hover:text-primary",
                                onClick: ProjectWorkspacePageMessage.ToggledAdvancedResolvedGroup(),
                                children: [
                                  h.span(`Resolved · ${filteredResolved.length}`),
                                  Icon(h, {
                                    name: model.advancedResolvedExpanded
                                      ? "chevron-down"
                                      : "chevron-right",
                                    size: 11
                                  })
                                ]
                              }),
                              filteredResolved.length > 0
                                ? h.span
                                    .class("oa-text-12 truncate text-tertiary")
                                    .children(filteredResolved[0]!.title)
                                : null
                            ),
                            model.advancedResolvedExpanded && filteredResolved.length > 0
                              ? h.div.class("mt-2 flex flex-col gap-1").children(
                                  ...filteredResolved.map((r) =>
                                    Button(h, {
                                      key: `adv-res-${r.conversationId}`,
                                      color: "secondary",
                                      variant: "ghost",
                                      size: "2xs",
                                      className:
                                        "!w-full !justify-between rounded-lg border border-subtle bg-surface-elevated/30 px-2.5 py-1.5",
                                      onClick: ProjectWorkspacePageMessage.SelectedThread({
                                        conversationId: r.conversationId
                                      }),
                                      children: [
                                        h.span
                                          .class("truncate oa-text-12 text-secondary")
                                          .children(r.title),
                                        h.span
                                          .class("oa-text-11 shrink-0 text-tertiary")
                                          .children("Resolved")
                                      ]
                                    })
                                  )
                                )
                              : null
                          )
                        )
                      : // Context tab
                        h.div.class("flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-3").children(
                          h.div
                            .class("rounded-xl border border-subtle bg-surface-elevated/40 p-3 flex flex-col gap-2")
                            .children(
                              h.div.class("flex items-center justify-between").children(
                                h.span.class("oa-text-12 font-medium text-primary").children("Environment"),
                                Badge(h, {
                                  color: "secondary",
                                  variant: "outline",
                                  size: "sm",
                                  children: activeEnvObj?.isDefault ? "Default" : "Sandbox"
                                })
                              ),
                              h.div.class("oa-text-12 text-secondary").children(
                                activeEnvObj?.name ?? "Default Sandbox"
                              ),
                              h.div.class("oa-text-12 text-tertiary font-mono truncate").children(
                                project.repos.length > 0
                                  ? project.repos.map((r) => r.slug).join(", ")
                                  : project.githubRepo || "No linked repositories"
                              ),
                              h.div.class("flex items-center justify-between pt-1 border-t border-subtle").children(
                                h.span.class("oa-text-12 text-tertiary").children(
                                  `${openPrs.length} open PR${openPrs.length === 1 ? "" : "s"}`
                                ),
                                Button(h, {
                                  color: "secondary",
                                  variant: "ghost",
                                  size: "2xs",
                                  onClick: ProjectWorkspacePageMessage.RequestedOpenSettings(),
                                  children: [
                                    Icon(h, { name: "settings", size: 11 }),
                                    h.span("Settings")
                                  ]
                                })
                              )
                            ),
                          h.div
                            .class("rounded-xl border border-subtle bg-surface-elevated/40 p-3 flex flex-col gap-1.5")
                            .children(
                              h.div.class("flex items-center justify-between").children(
                                h.span.class("oa-text-12 font-medium text-primary").children("Instructions"),
                                h.span.class("oa-text-11 text-tertiary").children("Project context")
                              ),
                              h.p
                                .class("oa-text-12 leading-relaxed text-secondary whitespace-pre-wrap")
                                .children(
                                  project.instructions?.trim() ||
                                    "No project instructions yet. Add shared goals, constraints, or conventions in Project Settings."
                                )
                            )
                        )
                )
            })()
          : props.overviewOpen
          ? h.aside
            .attrs({ "data-testid": "project-overview-pane" })
            .class(
              model.overviewExpanded
                ? "flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden overflow-x-hidden bg-surface-secondary"
                : "flex min-h-0 min-w-0 w-full max-w-[30rem] shrink-0 flex-col overflow-hidden overflow-x-hidden bg-surface-secondary lg:w-[28rem]"
            )
            .children(
              h.div.class("flex min-w-0 items-center justify-between gap-2 border-b border-subtle px-3.5 py-2.5").children(
                h.div.class("flex min-w-0 items-center gap-2").children(
                  h.span.class("text-xs font-semibold text-primary").children("Overview"),
                  attentionCount > 0
                    ? Badge(h, {
                      color: "info",
                      variant: "solid",
                      size: "sm",
                      pill: true,
                      children: String(attentionCount)
                    })
                    : null
                ),
                h.div.class("flex shrink-0 items-center gap-1").children(
                  Button(h, {
                    color: "secondary",
                    variant: "ghost",
                    size: "2xs",
                    attrs: {
                      "data-testid": "overview-expand-btn",
                      title: model.overviewExpanded ? "Restore split view" : "Expand Overview"
                    },
                    onClick: ProjectWorkspacePageMessage.ToggledOverviewExpanded(),
                    children: model.overviewExpanded ? "Split View" : "Expand"
                  })
                )
              ),

              selectedThread !== null && model.overviewTab === "threads"
                ? ProjectThreadDetail(h, {
                  key: `thread-detail-${selectedThread.conversationId}`,
                  props: {
                    projectId: project.id,
                    defaultRepoSlug,
                    thread: selectedThread,
                    model: project.threadModel ?? project.defaultModel ?? props.defaultModel,
                    effort: project.threadEffort ?? props.defaultEffort,
                    providerAccounts: [...resolvedProviderAccounts],
                    desktopHosts: [...resolvedDesktopHosts]
                  },
                  onEmit: {
                    RequestedBack: () => ProjectWorkspacePageMessage.ClearedSelectedThread(),
                    RequestedOpenSession: ({ conversationId }) =>
                      ProjectWorkspacePageMessage.RequestedOpenSession({ conversationId }),
                    ChangedWorkspace: () => ProjectWorkspacePageMessage.RefreshedWorkspace()
                  }
                })
                : h.div.class("flex min-h-0 min-w-0 w-full flex-1 flex-col overflow-hidden overflow-x-hidden px-3 pt-2").children(
                  Tabs(h, {
                    key: `overview-tabs-${project.id}`,
                    value: ENABLE_WEB_EXTENDED_WORKSPACE_UI ? model.overviewTab : "threads",
                    size: "xs",
                    testId: "project-overview-tabs",
                    className: "flex min-h-0 min-w-0 w-full flex-1 flex-col overflow-hidden",
                    listClassName: "min-w-0 max-w-full overflow-x-auto",
                    panelClassName: "flex min-h-0 min-w-0 w-full flex-1 flex-col overflow-y-auto overflow-x-hidden pb-4 pt-3",
                    onSelect: (tab) =>
                      ProjectWorkspacePageMessage.SelectedOverviewTab({ tab: toOverviewTab(tab) }),
                    tabs: [
                      {
                        value: "threads",
                        label: "Threads",
                        badge: attentionCount > 0 ? attentionCount : workspace.threads.length,
                        panel: () =>
                          h.div.class("flex min-w-0 w-full flex-col gap-3").children(
                            !model.outboxOnline || projectOutboxItems.length > 0
                              ? OfflineOutboxIndicator(h, {
                                online: model.outboxOnline,
                                syncing: model.outboxSyncing,
                                items: projectOutboxItems,
                                testId: "triage-offline-outbox-indicator",
                                onSyncNow: ProjectWorkspacePageMessage.ClickedSyncOutbox(),
                                onRetryItem: (id) =>
                                  ProjectWorkspacePageMessage.ClickedRetryOutboxItem({ id }),
                                onDiscardItem: (id) =>
                                  ProjectWorkspacePageMessage.ClickedDiscardOutboxItem({ id })
                              })
                              : null,
                            h.div.class("flex items-center justify-between gap-2").children(
                              h.span.class("text-xs text-secondary").children(
                                `${workspace.threads.length} thread${workspace.threads.length === 1 ? "" : "s"}`
                              ),
                              Button(h, {
                                color: "secondary",
                                variant: "outline",
                                size: "2xs",
                                attrs: { "data-testid": "overview-new-thread-btn" },
                                onClick: ProjectWorkspacePageMessage.ToggledNewThreadForm(),
                                children: [Icon(h, { name: "plus", size: 12 }), h.span("New Thread")]
                              })
                            ),
                            model.newThreadOpen
                              ? h.div.class("flex flex-col gap-2 rounded-xl border border-default bg-surface p-3").children(
                                Input(h, {
                                  value: model.newThreadTitle,
                                  placeholder: "Thread title (e.g. Fix auth redirect)",
                                  size: "sm",
                                  ariaLabel: "Thread title",
                                  testId: "new-thread-title-input",
                                  onInput: (value) =>
                                    ProjectWorkspacePageMessage.UpdatedNewThreadTitle({ value })
                                }),
                                Textarea(h, {
                                  value: model.newThreadPrompt,
                                  placeholder: "Task instructions for this isolated thread…",
                                  rows: 2,
                                  size: "sm",
                                  attrs: { "aria-label": "Thread prompt", "data-testid": "new-thread-prompt-input" },
                                  onInput: (value) =>
                                    ProjectWorkspacePageMessage.UpdatedNewThreadPrompt({ value })
                                }),
                                h.div.class("flex justify-end gap-1.5").children(
                                  Button(h, {
                                    color: "secondary",
                                    variant: "ghost",
                                    size: "xs",
                                    onClick: ProjectWorkspacePageMessage.ToggledNewThreadForm(),
                                    children: "Cancel"
                                  }),
                                  Button(h, {
                                    color: "primary",
                                    variant: "solid",
                                    size: "xs",
                                    attrs: { "data-testid": "new-thread-submit-btn" },
                                    onClick: ProjectWorkspacePageMessage.SubmittedNewThread(),
                                    children: "Spawn Thread"
                                  })
                                )
                              )
                              : null,
                            workspace.threads.length === 0 && openWorkflowQuestions.length === 0
                              ? EmptyMessage(h, {
                                icon: "git-branch",
                                title: "No threads yet",
                                description:
                                  "Send tasks to the coordinator on the left or click New Thread to spin up isolated branch work."
                              })
                              : h.div.class("flex flex-col gap-4").children(
                                openWorkflowQuestions.length > 0
                                  ? h.div
                                    .attrs({ "data-testid": "waiting-workflow-approvals" })
                                    .class("flex flex-col gap-2")
                                    .children(
                                      h.div.class("flex items-center justify-between gap-2 px-0.5").children(
                                        h.span.class("text-[11px] font-semibold uppercase tracking-wide text-tertiary").children(
                                          "Waiting on you · Workflows"
                                        ),
                                        Badge(h, {
                                          color: "info",
                                          variant: "soft",
                                          size: "sm",
                                          pill: true,
                                          children: String(openWorkflowQuestions.length)
                                        })
                                      ),
                                      ...openWorkflowQuestions.map((q) => {
                                        const qKey = `${q.runId}:${q.stepName}`
                                        const busy = model.busyWorkflowQuestionKey === qKey
                                        return h.div
                                          .key(`waiting-wf-q-${qKey}`)
                                          .attrs({
                                            "data-testid": `waiting-workflow-question-${q.runId}-${q.stepName}`
                                          })
                                          .class("flex flex-col gap-2 rounded-xl border border-strong bg-surface p-3")
                                          .children(
                                            h.div.class("flex items-center justify-between gap-2").children(
                                              h.span.class("truncate text-[11px] font-medium text-secondary").children(
                                                q.workflowName
                                              ),
                                              Button(h, {
                                                color: "secondary",
                                                variant: "ghost",
                                                size: "3xs",
                                                attrs: { "data-testid": `waiting-wf-inspect-${q.stepName}` },
                                                onClick: ProjectWorkspacePageMessage.ClickedViewWorkflowsTab(),
                                                children: "Inspect run"
                                              })
                                            ),
                                            h.span.class("text-xs font-semibold text-primary").children(q.title),
                                            q.body
                                              ? h.p.class("line-clamp-2 text-xs text-secondary").children(q.body)
                                              : null,
                                            h.div.class("flex flex-wrap gap-1.5").children(
                                              ...q.choices.map((choice, idx) =>
                                                Button(h, {
                                                  key: `${qKey}-${choice.value}`,
                                                  color: idx === 0 ? "primary" : "secondary",
                                                  variant: idx === 0 ? "solid" : "outline",
                                                  size: "2xs",
                                                  disabled: busy,
                                                  loading: busy,
                                                  attrs: {
                                                    "data-testid": `waiting-wf-choice-${q.stepName}-${choice.value}`
                                                  },
                                                  onClick: choice.requireReason
                                                    ? ProjectWorkspacePageMessage.ClickedViewWorkflowsTab()
                                                    : ProjectWorkspacePageMessage.AnsweredWorkflowQuestion({
                                                        runId: q.runId,
                                                        stepName: q.stepName,
                                                        choice: choice.value
                                                      }),
                                                  children: choice.value
                                                })
                                              )
                                            )
                                          )
                                      })
                                    )
                                  : null,
                                renderTriageSection("Waiting on you", "info", waitingThreads),
                                renderTriageSection("Ready for review", "success", reviewThreads),
                                renderTriageSection("Working", "warning", workingThreads),
                                renderTriageSection("Idle", "secondary", idleThreads),
                                renderTriageSection("Resolved", "discovery", resolvedThreads)
                              )
                          )
                      },
                      ...(ENABLE_WEB_EXTENDED_WORKSPACE_UI
                        ? [
                      {
                        value: "prs",
                        label: "PRs",
                        badge: workspace.pullRequests.length,
                        panel: () => {
                          const selectedPr = model.selectedPrId
                            ? (workspace.pullRequests.find((p) => p.id === model.selectedPrId) ?? null)
                            : null
                          if (selectedPr) {
                            const detail =
                              AsyncResult.isSuccess(prDetailRes) && prDetailRes.value.detail !== null
                                ? prDetailRes.value.detail
                                : synthPullRequestDetail(selectedPr)
                            const activeGuide =
                              model.prGuideOverride ??
                              (AsyncResult.isSuccess(prGuideRes) ? prGuideRes.value : null)
                            const detailWarning =
                              AsyncResult.isSuccess(prDetailRes) ? (prDetailRes.value.warning ?? null) : null
                            return PullRequestReviewPane(h, {
                              key: `pr-review-pane-${selectedPr.id}`,
                              props: {
                                detail,
                                reviewGuide: activeGuide,
                                loadingGuide: model.prGuideGenerating,
                                submitting: model.prActionBusy,
                                error: detailWarning
                              },
                              onEmit: {
                                RequestedBack: () => ProjectWorkspacePageMessage.ClearedSelectedPr(),
                                RequestedWorkOnPr: () =>
                                  ProjectWorkspacePageMessage.RequestedWorkOnPr({ prId: selectedPr.id }),
                                RequestedMergePr: () =>
                                  ProjectWorkspacePageMessage.ClickedMergePr({ prId: selectedPr.id }),
                                SubmittedComment: ({ body }) =>
                                  ProjectWorkspacePageMessage.SubmittedPrComment({ prId: selectedPr.id, body }),
                                SubmittedReview: ({ verdict, body, comments }) =>
                                  ProjectWorkspacePageMessage.SubmittedPrReview({
                                    prId: selectedPr.id,
                                    verdict,
                                    body,
                                    comments: [...comments]
                                  }),
                                RepliedReviewThread: ({ threadId, body }) =>
                                  ProjectWorkspacePageMessage.RepliedPrThread({
                                    prId: selectedPr.id,
                                    threadId,
                                    body
                                  }),
                                ToggledResolveThread: ({ threadId, resolved }) =>
                                  ProjectWorkspacePageMessage.ToggledResolvePrThread({
                                    prId: selectedPr.id,
                                    threadId,
                                    resolved
                                  }),
                                UpdatedReviewers: ({ add, remove }) =>
                                  ProjectWorkspacePageMessage.UpdatedPrReviewers({
                                    prId: selectedPr.id,
                                    add: [...add],
                                    remove: [...remove]
                                  }),
                                UpdatedLabels: ({ labels }) =>
                                  ProjectWorkspacePageMessage.UpdatedPrLabels({
                                    prId: selectedPr.id,
                                    labels: [...labels]
                                  }),
                                RequestedGenerateGuide: ({ providerAccountId, provider, model: gModel, instructions }) =>
                                  ProjectWorkspacePageMessage.RequestedGeneratePrGuide({
                                    prId: selectedPr.id,
                                    ...(providerAccountId !== undefined ? { providerAccountId } : {}),
                                    ...(provider !== undefined ? { provider } : {}),
                                    ...(gModel !== undefined ? { model: gModel } : {}),
                                    ...(instructions !== undefined ? { instructions } : {})
                                  }),
                                AskedAboutGuideStop: ({ stopTitle, question }) =>
                                  ProjectWorkspacePageMessage.PickedSuggestion({
                                    prompt: `Review question for PR #${selectedPr.prNumber} (${stopTitle}): ${question}`
                                  })
                              }
                            })
                          }
                          return h.div.class("flex min-w-0 w-full flex-col gap-3").children(
                            h.div.class("flex items-center justify-between gap-2").children(
                              h.span.class("text-xs text-secondary").children(
                                `${openPrs.length} open · ${mergedPrs.length} merged`
                              ),
                              h.div.class("flex items-center gap-1.5").children(
                                openPrs.length > 0
                                  ? Button(h, {
                                    color: "secondary",
                                    variant: "outline",
                                    size: "2xs",
                                    attrs: { "data-testid": "overview-sync-prs-btn" },
                                    onClick: ProjectWorkspacePageMessage.ClickedSyncPrs(),
                                    children: [Icon(h, { name: "refresh", size: 12 }), h.span("Sync")]
                                  })
                                  : null,
                                Button(h, {
                                  color: "secondary",
                                  variant: "outline",
                                  size: "2xs",
                                  attrs: { "data-testid": "overview-track-pr-btn" },
                                  onClick: ProjectWorkspacePageMessage.ToggledNewPrForm(),
                                  children: [Icon(h, { name: "plus", size: 12 }), h.span("Track PR")]
                                })
                              )
                            ),
                            model.newPrOpen
                              ? h.div.class("flex flex-col gap-2 rounded-xl border border-default bg-surface p-3").children(
                                Input(h, {
                                  value: model.newPrRepo,
                                  placeholder: defaultRepoSlug || "owner/repo",
                                  size: "sm",
                                  ariaLabel: "PR repository",
                                  onInput: (value) =>
                                    ProjectWorkspacePageMessage.UpdatedNewPrRepo({ value })
                                }),
                                h.div.class("grid grid-cols-3 gap-2").children(
                                  Input(h, {
                                    value: model.newPrNumber,
                                    placeholder: "PR #",
                                    size: "sm",
                                    ariaLabel: "PR number",
                                    onInput: (value) =>
                                      ProjectWorkspacePageMessage.UpdatedNewPrNumber({ value })
                                  }),
                                  h.div.class("col-span-2").children(
                                    Input(h, {
                                      value: model.newPrTitle,
                                      placeholder: "PR title",
                                      size: "sm",
                                      ariaLabel: "PR title",
                                      onInput: (value) =>
                                        ProjectWorkspacePageMessage.UpdatedNewPrTitle({ value })
                                    })
                                  )
                                ),
                                h.div.class("flex justify-end gap-1.5").children(
                                  Button(h, {
                                    color: "secondary",
                                    variant: "ghost",
                                    size: "xs",
                                    onClick: ProjectWorkspacePageMessage.ToggledNewPrForm(),
                                    children: "Cancel"
                                  }),
                                  Button(h, {
                                    color: "primary",
                                    variant: "solid",
                                    size: "xs",
                                    onClick: ProjectWorkspacePageMessage.SubmittedNewPr(),
                                    children: "Save PR"
                                  })
                                )
                              )
                              : null,
                            workspace.pullRequests.length === 0
                              ? EmptyMessage(h, {
                                icon: "git-diff",
                                title: "No pull requests yet",
                                description:
                                  "Pull requests opened by threads across linked repositories appear here with CI monitoring and auto-merge controls."
                              })
                              : h.div.class("flex flex-col gap-2.5").children(
                                ...workspace.pullRequests.map(renderPrCard)
                              )
                          )
                        }
                      },
                      {
                        value: "issues",
                        label: "Issues",
                        ...(AsyncResult.isSuccess(issuesListRes) && issuesListRes.value.items.length > 0
                          ? { badge: issuesListRes.value.items.length }
                          : {}),
                        panel: () => {
                          const issuesData = AsyncResult.isSuccess(issuesListRes)
                            ? issuesListRes.value
                            : { items: [], nextCursor: null, trackers: [] }
                          const selectedIssue =
                            model.selectedIssueRef !== null && AsyncResult.isSuccess(issueDetailRes)
                              ? issueDetailRes.value.issue
                              : null
                          return IssuesInboxPane(h, {
                            key: `issues-inbox-${project.id}`,
                            props: {
                              issues: [...issuesData.items],
                              trackers: [...issuesData.trackers],
                              selectedIssue,
                              loading: AsyncResult.isInitial(issuesListRes),
                              busy: model.issueActionBusy,
                              defaultScope: defaultRepoSlug,
                              availableThreads: workspace.threads.map((t) => ({
                                conversationId: t.conversationId,
                                title: t.title
                              }))
                            },
                            onEmit: {
                              ChangedFilters: ({ tracker, state, query }) =>
                                ProjectWorkspacePageMessage.ChangedIssueFilters({ tracker, state, query }),
                              RequestedRefresh: () => ProjectWorkspacePageMessage.RefreshedIssues(),
                              SelectedIssue: ({ tracker, scope, key }) =>
                                ProjectWorkspacePageMessage.SelectedIssueItem({ tracker, scope, key }),
                              ClearedSelectedIssue: () => ProjectWorkspacePageMessage.ClearedSelectedIssue(),
                              SubmittedCreateIssue: ({ tracker, scope, title, body, labels }) =>
                                ProjectWorkspacePageMessage.SubmittedCreateIssue({
                                  tracker,
                                  scope,
                                  title,
                                  body,
                                  labels: [...labels]
                                }),
                              SubmittedIssueComment: ({ tracker, scope, key, body, audience }) =>
                                ProjectWorkspacePageMessage.SubmittedIssueComment({
                                  tracker,
                                  scope,
                                  key,
                                  body,
                                  audience
                                }),
                              RequestedTransitionIssue: ({ tracker, scope, key, state }) =>
                                ProjectWorkspacePageMessage.RequestedTransitionIssue({
                                  tracker,
                                  scope,
                                  key,
                                  state
                                }),
                              RequestedWorkOnIssue: ({ tracker, scope, key, displayKey, title, url, body }) =>
                                ProjectWorkspacePageMessage.RequestedWorkOnIssue({
                                  tracker,
                                  scope,
                                  key,
                                  displayKey,
                                  title,
                                  url,
                                  body
                                }),
                              RequestedLinkThread: ({
                                tracker,
                                scope,
                                key,
                                displayKey,
                                issueTitle,
                                issueUrl,
                                conversationId,
                                unlink
                              }) =>
                                ProjectWorkspacePageMessage.RequestedLinkIssueThread({
                                  tracker,
                                  scope,
                                  key,
                                  displayKey,
                                  issueTitle,
                                  issueUrl,
                                  conversationId,
                                  unlink
                                }),
                              RequestedOpenThread: ({ conversationId }) =>
                                ProjectWorkspacePageMessage.SelectedThread({ conversationId }),
                              RequestedOpenPullRequest: ({ number }) => {
                                const found = workspace.pullRequests.find((p) => p.prNumber === number)
                                return found
                                  ? ProjectWorkspacePageMessage.SelectedPrForReview({ prId: found.id })
                                  : undefined
                              }
                            }
                          })
                        }
                      },
                      {
                        value: "library",
                        label: "Library",
                        badge: workspace.libraryItems.length,
                        panel: () =>
                          h.div.class("flex min-w-0 w-full flex-col gap-3").children(
                            h.div.class("flex flex-wrap items-center justify-between gap-2").children(
                              SegmentedControl(h, {
                                key: "library-filter-seg",
                                value: model.libraryFilter,
                                size: "sm",
                                ariaLabel: "Filter library items",
                                options: [
                                  { value: "all", label: "All" },
                                  { value: "upload", label: "Uploads" },
                                  { value: "artifact", label: "Artifacts" }
                                ],
                                onChange: (value) =>
                                  ProjectWorkspacePageMessage.PickedLibraryFilter({ value })
                              }),
                              h.div.class("flex items-center gap-1.5").children(
                                LibraryFilePicker(h, {
                                  label: "Upload",
                                  size: "2xs",
                                  testId: "library-upload-btn",
                                  onFileSelected: (selected) =>
                                    ProjectWorkspacePageMessage.SelectedLibraryFileUpload({
                                      fileName: selected.name,
                                      mimeType: selected.mimeType,
                                      file: selected.file
                                    })
                                }),
                                Button(h, {
                                  color: "secondary",
                                  variant: "outline",
                                  size: "2xs",
                                  attrs: { "data-testid": "library-add-btn" },
                                  onClick: ProjectWorkspacePageMessage.ToggledNewLibForm(),
                                  children: [Icon(h, { name: "plus", size: 12 }), h.span("Add")]
                                })
                              )
                            ),
                            model.newLibOpen
                              ? h.div.class("flex flex-col gap-2 rounded-xl border border-default bg-surface p-3").children(
                                SegmentedControl(h, {
                                  key: "new-lib-kind-seg",
                                  value: model.newLibKind,
                                  size: "sm",
                                  ariaLabel: "Library item kind",
                                  options: [
                                    { value: "artifact", label: "Artifact" },
                                    { value: "upload", label: "Upload / Doc" }
                                  ],
                                  onChange: (value) =>
                                    ProjectWorkspacePageMessage.PickedNewLibKind({ value })
                                }),
                                Input(h, {
                                  value: model.newLibTitle,
                                  placeholder: "Document or artifact title (e.g. Architecture Plan.md)",
                                  size: "sm",
                                  ariaLabel: "Library item title",
                                  testId: "library-title-input",
                                  onInput: (value) =>
                                    ProjectWorkspacePageMessage.UpdatedNewLibTitle({ value })
                                }),
                                Textarea(h, {
                                  value: model.newLibContent,
                                  placeholder: "Markdown content, specification, or notes…",
                                  rows: 4,
                                  size: "sm",
                                  attrs: { "aria-label": "Library content", "data-testid": "library-content-input" },
                                  onInput: (value) =>
                                    ProjectWorkspacePageMessage.UpdatedNewLibContent({ value })
                                }),
                                h.div.class("flex justify-end gap-1.5").children(
                                  Button(h, {
                                    color: "secondary",
                                    variant: "ghost",
                                    size: "xs",
                                    onClick: ProjectWorkspacePageMessage.ToggledNewLibForm(),
                                    children: "Cancel"
                                  }),
                                  Button(h, {
                                    color: "primary",
                                    variant: "solid",
                                    size: "xs",
                                    attrs: { "data-testid": "library-save-btn" },
                                    onClick: ProjectWorkspacePageMessage.SubmittedNewLibItem(),
                                    children: "Save to Library"
                                  })
                                )
                              )
                              : null,
                            filteredLibrary.length === 0
                              ? EmptyMessage(h, {
                                icon: "file-text",
                                title: "Library is empty",
                                description:
                                  "Upload specs or collect markdown artifacts generated by project threads. All threads share read access to the Library."
                              })
                              : h.div.class("flex flex-col gap-2").children(
                                ...filteredLibrary.map((item) =>
                                  h.div
                                    .key(item.id)
                                    .attrs({ "data-testid": `library-item-${item.id}` })
                                    .class("flex flex-col gap-1.5 rounded-xl border border-subtle bg-surface p-3")
                                    .children(
                                      h.div.class("flex items-start justify-between gap-2").children(
                                        h.div.class("flex min-w-0 items-center gap-1.5").children(
                                          Icon(h, { name: "file-text", size: 13 }),
                                          h.span.class("truncate text-xs font-medium text-primary").children(
                                            item.title
                                          ),
                                          Badge(h, {
                                            color: item.kind === "artifact" ? "discovery" : "secondary",
                                            variant: "soft",
                                            size: "sm",
                                            children: item.folder
                                          })
                                        ),
                                        h.div.class("flex shrink-0 items-center gap-1").children(
                                          Button(h, {
                                            color: "secondary",
                                            variant: "outline",
                                            size: "2xs",
                                            attrs: { "data-testid": `open-artifact-btn-${item.id}` },
                                            onClick: ProjectWorkspacePageMessage.OpenedArtifact({
                                              itemId: item.id
                                            }),
                                            children: "Open"
                                          }),
                                          Button(h, {
                                            color: item.pinned ? "info" : "secondary",
                                            variant: "ghost",
                                            size: "2xs",
                                            uniform: true,
                                            attrs: { "aria-label": item.pinned ? "Unpin" : "Pin" },
                                            onClick: ProjectWorkspacePageMessage.ClickedTogglePinLib({
                                              itemId: item.id,
                                              kind: item.kind,
                                              title: item.title,
                                              content: item.content,
                                              pinned: item.pinned
                                            }),
                                            children: Icon(h, { name: "pin", size: 12 })
                                          }),
                                          Button(h, {
                                            color: "secondary",
                                            variant: "ghost",
                                            size: "2xs",
                                            uniform: true,
                                            attrs: { "aria-label": "Delete item" },
                                            onClick: ProjectWorkspacePageMessage.ClickedDeleteLib({
                                              itemId: item.id
                                            }),
                                            children: Icon(h, { name: "trash", size: 12 })
                                          })
                                        )
                                      ),
                                      h.p.class("line-clamp-2 text-xs text-secondary").children(
                                        item.summary
                                      ),
                                      item.comments.length > 0
                                        ? h.span.class("text-[11px] text-tertiary").children(
                                          `${item.comments.length} comment${item.comments.length === 1 ? "" : "s"}`
                                        )
                                        : null
                                    )
                                )
                              )
                          )
                      },
                      {
                        value: "routines",
                        label: "Workflows",
                        badge:
                          workspace.routines.filter((r) => r.enabled).length +
                          activeWorkflowRunsCount,
                        panel: () =>
                          h.div.class("flex min-w-0 w-full flex-col gap-4").children(
                            h.div.class("flex flex-col gap-2").children(
                              h.div.class("flex items-center justify-between gap-2").children(
                                h.span.class("text-[11px] font-semibold uppercase tracking-wide text-tertiary").children(
                                  "Durable Workflows"
                                ),
                                workflowsSnapshot.openQuestions.length > 0
                                  ? Badge(h, {
                                      color: "info",
                                      variant: "solid",
                                      size: "sm",
                                      pill: true,
                                      children: `${workflowsSnapshot.openQuestions.length} needs you`
                                    })
                                  : null
                              ),
                              WorkflowRunsPanel(h, {
                                key: `project-workflows-panel-${project.id}`,
                                props: {
                                  snapshot: workflowsSnapshot,
                                  busyRunId: model.busyWorkflowRunId,
                                  busyQuestionKey: model.busyWorkflowQuestionKey
                                },
                                onEmit: {
                                  AnsweredQuestion: ({ runId, stepName, choice, reason }) =>
                                    ProjectWorkspacePageMessage.AnsweredWorkflowQuestion({
                                      runId,
                                      stepName,
                                      choice,
                                      ...(reason !== undefined ? { reason } : {})
                                    }),
                                  RequestedResumeRun: ({ runId }) =>
                                    ProjectWorkspacePageMessage.RequestedResumeWorkflowRun({ runId }),
                                  RequestedCancelRun: ({ runId }) =>
                                    ProjectWorkspacePageMessage.RequestedCancelWorkflowRun({ runId }),
                                  RequestedStartRun: ({ workflowId }) =>
                                    ProjectWorkspacePageMessage.RequestedStartWorkflowRun({ workflowId }),
                                  RequestedOpenThread: ({ threadId }) =>
                                    ProjectWorkspacePageMessage.SelectedThread({
                                      conversationId: threadId
                                    })
                                }
                              })
                            ),
                            h.div.class("flex flex-col gap-3 border-t border-subtle pt-3").children(
                              h.div.class("flex items-center justify-between gap-2").children(
                                h.span.class("text-xs text-secondary").children(
                                  "Scheduled autonomous runs"
                                ),
                                Button(h, {
                                  color: "secondary",
                                  variant: "outline",
                                  size: "2xs",
                                  attrs: { "data-testid": "routine-new-btn" },
                                  onClick: ProjectWorkspacePageMessage.ToggledNewRoutineForm(),
                                  children: [Icon(h, { name: "plus", size: 12 }), h.span("New Routine")]
                                })
                              ),
                            model.newRoutineOpen
                              ? h.div.class("flex flex-col gap-2 rounded-xl border border-default bg-surface p-3").children(
                                Input(h, {
                                  value: model.newRoutineName,
                                  placeholder: "Routine name (e.g. Morning CI & PR Digest)",
                                  size: "sm",
                                  ariaLabel: "Routine name",
                                  testId: "routine-name-input",
                                  onInput: (value) =>
                                    ProjectWorkspacePageMessage.UpdatedNewRoutineName({ value })
                                }),
                                Input(h, {
                                  value: model.newRoutineSchedule,
                                  placeholder: "Schedule (e.g. Weekdays at 9:00 AM)",
                                  size: "sm",
                                  ariaLabel: "Routine schedule",
                                  testId: "routine-schedule-input",
                                  onInput: (value) =>
                                    ProjectWorkspacePageMessage.UpdatedNewRoutineSchedule({ value })
                                }),
                                Textarea(h, {
                                  value: model.newRoutinePrompt,
                                  placeholder: "What should this routine run each time?",
                                  rows: 3,
                                  size: "sm",
                                  attrs: { "aria-label": "Routine prompt", "data-testid": "routine-prompt-input" },
                                  onInput: (value) =>
                                    ProjectWorkspacePageMessage.UpdatedNewRoutinePrompt({ value })
                                }),
                                h.div.class("flex justify-end gap-1.5").children(
                                  Button(h, {
                                    color: "secondary",
                                    variant: "ghost",
                                    size: "xs",
                                    onClick: ProjectWorkspacePageMessage.ToggledNewRoutineForm(),
                                    children: "Cancel"
                                  }),
                                  Button(h, {
                                    color: "primary",
                                    variant: "solid",
                                    size: "xs",
                                    attrs: { "data-testid": "routine-save-btn" },
                                    onClick: ProjectWorkspacePageMessage.SubmittedNewRoutine(),
                                    children: "Create Routine"
                                  })
                                )
                              )
                              : null,
                            workspace.routines.length === 0
                              ? EmptyMessage(h, {
                                icon: "clock",
                                title: "No routines configured",
                                description:
                                  "Create a routine here or ask the coordinator (e.g. \"Every morning at 9am triage Sentry errors\")."
                              })
                              : h.div.class("flex flex-col gap-2").children(
                                ...workspace.routines.map((r) =>
                                  h.div
                                    .key(r.id)
                                    .attrs({ "data-testid": `routine-card-${r.id}` })
                                    .class("flex flex-col gap-2 rounded-xl border border-subtle bg-surface p-3")
                                    .children(
                                      h.div.class("flex items-start justify-between gap-2").children(
                                        h.div.class("flex min-w-0 flex-col gap-0.5").children(
                                          h.span.class("text-xs font-medium text-primary").children(r.name),
                                          h.span.class("text-[11px] text-secondary").children(r.scheduleLabel)
                                        ),
                                        Switch(h, {
                                          checked: r.enabled,
                                          label: "",
                                          testId: `routine-toggle-${r.id}`,
                                          onCheckedChange: (enabled) =>
                                            ProjectWorkspacePageMessage.ToggledRoutineEnabled({
                                              routineId: r.id,
                                              enabled
                                            })
                                        })
                                      ),
                                      h.p.class("line-clamp-2 text-xs text-secondary").children(r.prompt),
                                      h.div.class("flex items-center justify-between gap-2 border-t border-subtle pt-2").children(
                                        Badge(h, {
                                          color: r.enabled ? "success" : "secondary",
                                          variant: "soft",
                                          size: "sm",
                                          children: r.lastStatus
                                        }),
                                        h.div.class("flex items-center gap-1.5").children(
                                          Button(h, {
                                            color: "primary",
                                            variant: "soft",
                                            size: "2xs",
                                            attrs: { "data-testid": `routine-run-btn-${r.id}` },
                                            onClick: ProjectWorkspacePageMessage.ClickedRunRoutine({
                                              routineId: r.id
                                            }),
                                            children: "Run now"
                                          }),
                                          Button(h, {
                                            color: "secondary",
                                            variant: "ghost",
                                            size: "2xs",
                                            uniform: true,
                                            attrs: { "aria-label": "Delete routine" },
                                            onClick: ProjectWorkspacePageMessage.ClickedDeleteRoutine({
                                              routineId: r.id
                                            }),
                                            children: Icon(h, { name: "trash", size: 12 })
                                          })
                                        )
                                      )
                                    )
                                )
                              )
                            )
                          )
                      },
                      {
                        value: "connectors",
                        label: "Connectors",
                        badge: connectedConnectorBadgeCount,
                        panel: () =>
                          h.div.class("flex flex-col gap-4").children(
                            ScopedConnectorsHost(h, {
                              key: `project-scoped-connectors-${project.id}`,
                              props: {
                                scope: "project",
                                scopeId: project.id,
                                scopeLabel: project.name,
                                returnTo: `/projects/${encodeURIComponent(project.id)}?tab=connectors`
                              }
                            }),
                            ProjectConnectorsPanel(h, {
                              key: `project-connectors-panel-${project.id}`,
                              props: {
                                projectId: project.id,
                                legacyConnectors: [...workspace.connectors],
                                mcpConnectors: [...mcpState.connectors],
                                mcpTools: [...mcpState.tools],
                                authChallenges: [...mcpState.authChallenges],
                                loadingTools: mcpLoadingTools,
                                busyConnectorId: model.mcpBusyConnectorId,
                                error: mcpState.error,
                                notice: model.mcpNotice
                              },
                              onEmit: {
                                RequestedUpsertMcpConnector: (args) =>
                                  ProjectWorkspacePageMessage.RequestedUpsertMcpConnector({
                                    ...(args.id !== undefined ? { id: args.id } : {}),
                                    name: args.name,
                                    url: args.url,
                                    enabled: args.enabled,
                                    authMode: args.authMode,
                                    ...(args.bearerToken !== undefined
                                      ? { bearerToken: args.bearerToken }
                                      : {}),
                                    ...(args.scopes !== undefined
                                      ? { scopes: [...args.scopes] }
                                      : {})
                                  }),
                                RequestedDeleteMcpConnector: ({ connectorId }) =>
                                  ProjectWorkspacePageMessage.RequestedDeleteMcpConnector({
                                    connectorId
                                  }),
                                RequestedStartOAuth: ({ connectorId, scopes }) =>
                                  ProjectWorkspacePageMessage.RequestedStartMcpOAuth({
                                    connectorId,
                                    ...(scopes !== undefined ? { scopes: [...scopes] } : {})
                                  }),
                                RequestedRefreshTools: ({ connectorId }) =>
                                  ProjectWorkspacePageMessage.RequestedRefreshMcpTools({
                                    ...(connectorId !== undefined ? { connectorId } : {})
                                  }),
                                RequestedToggleLegacyConnector: (args) =>
                                  ProjectWorkspacePageMessage.ClickedToggleConnector(args)
                              }
                            })
                          )
                      }
                        ]
                        : [])
                    ]
                  })
                )
            )
          : null,

        // Rich Interactive Split-Pane Artifact Viewer (Markdown + McpAppFrame HTML/SVG + Image + Download)
        selectedArtifact !== null
          ? ProjectArtifactViewer(h, {
            key: `artifact-viewer-${selectedArtifact.id}`,
            props: {
              projectId: project.id,
              item: selectedArtifact
            },
            onEmit: {
              RequestedClose: () => ProjectWorkspacePageMessage.ClosedArtifact(),
              RequestedOpenSourceThread: ({ conversationId }) =>
                ProjectWorkspacePageMessage.SelectedThread({ conversationId }),
              SubmittedComment: ({ itemId, text }) =>
                ProjectWorkspacePageMessage.SubmittedViewerComment({ itemId, text }),
              RequestedMcpAppMessage: ({ text }) =>
                ProjectWorkspacePageMessage.PickedSuggestion({
                  prompt: text,
                  messageCount: coordBaseMessages.length,
                  coordinatorConversationId: coordSessionId
                })
            }
          })
          : null,

        // 5-Tab Project Settings Modal
        ProjectSettingsModal(h, {
          key: `project-settings-${project.id}`,
          props: {
            open: props.settingsOpen,
            workspace,
            environments: [...props.environments],
            ...(props.teams !== undefined ? { teams: [...props.teams] } : {}),
            providerAccounts: [...resolvedProviderAccounts],
            cachedRepos: [...props.cachedRepos]
          },
          onEmit: {
            RequestedClose: () => ProjectWorkspacePageMessage.ClosedSettings(),
            ChangedProject: () => ProjectWorkspacePageMessage.RefreshedWorkspace(),
            DeletedProject: () => ProjectWorkspacePageMessage.DeletedProject()
          }
        })
      )
  }
})
