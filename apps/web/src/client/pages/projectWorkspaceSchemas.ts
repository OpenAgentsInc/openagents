// Firm reason: 6 (Focused Effect Schemas, messages, and pure helpers extracted from ProjectWorkspacePage.ts #14345).
import { Subscription, UiSchema } from "effect/ui"
import { Effect, Queue, Schema, Stream } from "effect"
import {
  ProposedPlanTask,
  ProposedProjectPlan
} from "@openagentsinc/shared/coordinator-planning.ts"
import { SandboxEnvironment } from "@openagentsinc/shared/environments.ts"
import {
  IssueListStateFilter,
  IssueTrackerKind
} from "@openagentsinc/shared/issue-trackers.ts"
import { ProjectMcpAuthMode } from "@openagentsinc/shared/project-connectors.ts"
import { ProviderAccountPublic } from "@openagentsinc/shared/provider-accounts.ts"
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
  type ProjectPullRequest,
  type ProjectWorkspaceBundle,
  TeamSummary,
  ThreadExecutionTarget
} from "@openagentsinc/shared/teams-projects.ts"
import { ImageAttachment } from "@openagentsinc/shared/wire.ts"
import { OAEffortLevel, OARuntimeMode, OASelectedModelTarget, OAVoiceState } from "@openagentsinc/ui/composer"
import type { IconName } from "@openagentsinc/ui/icons"
import { IssueTrackerFilterValue, PlanDesktopHostOption } from "@openagentsinc/ui/workbench"
import {
  GenerateReviewGuideAck,
  SourceControlActionAck,
  WorkOnItemAck
} from "../commands/SourceControlCommands.ts"
import {
  CommandAck,
  CoordinatorMessageAck,
  SpawnProjectThreadAck
} from "../commands/SessionCommands.ts"
import { CloudConnectionStatus } from "../queries/WorkspaceQueries.ts"
import {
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

export const PendingCoordinatorPromptSchema = Schema.Struct({
  sessionId: Schema.String,
  text: Schema.String,
  attachments: Schema.optional(Schema.Array(ImageAttachment)),
  minCount: Schema.Number
})

export const PendingCoordinatorSteerSchema = Schema.Struct({
  sessionId: Schema.String,
  text: Schema.String,
  minCount: Schema.Number
})

export const toRuntimeMode = (mode: string | undefined, gated: boolean): OARuntimeMode => {
  if (mode === "plan") return "plan"
  if (mode === "ask" || gated) return "approval-required"
  return "full-access"
}

export const fromRuntimeMode = (mode: OARuntimeMode): "auto" | "ask" | "plan" => {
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
  isMobile: Schema.optional(Schema.Boolean),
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
  interactionsRefreshNonce: Schema.Number,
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
  newThreadOpen: Schema.Boolean,
  newThreadTitle: Schema.String,
  newThreadPrompt: Schema.String,
  newPrOpen: Schema.Boolean,
  newPrRepo: Schema.String,
  newPrNumber: Schema.String,
  newPrTitle: Schema.String,
  selectedPrId: Schema.NullOr(Schema.String),
  /** The pull request whose inspector is open in the list. */
  inspectedPrId: Schema.NullOr(Schema.String),
  /** The routine whose inspector is open in the list. */
  inspectedRoutineId: Schema.NullOr(Schema.String),
  prDetailRefreshNonce: Schema.Number,
  prGuideGenerating: Schema.Boolean,
  prGuideOverride: Schema.NullOr(PullRequestReviewGuideResult),
  prActionBusy: Schema.Boolean,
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
  libraryFilter: Schema.Literals(["all", "upload", "artifact"]),
  newLibOpen: Schema.Boolean,
  newLibKind: LibraryItemKind,
  newLibTitle: Schema.String,
  newLibContent: Schema.String,
  artifactCommentDraft: Schema.String,
  newRoutineOpen: Schema.Boolean,
  newRoutineName: Schema.String,
  newRoutineSchedule: Schema.String,
  newRoutinePrompt: Schema.String,
  connectorsSubTab: Schema.Literals(["yours", "discover"]),
  connectorSearch: Schema.String,
  connectorCategory: Schema.String,
  outboxOnline: Schema.Boolean,
  outboxSyncing: Schema.Boolean,
  outboxItems: Schema.Array(OutboxEntrySummary),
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
  ClickedCloseOverview: {},
  SelectedThread: { conversationId: Schema.String },
  SubmittedQuickThreadAnswer: { conversationId: Schema.String, answer: Schema.String },
  SettledQuickThreadAnswer: { result: CommandAck },
  ClearedSelectedThread: {},
  RequestedOpenSession: { conversationId: Schema.String },
  RequestedOpenSettings: {},
  ClosedSettings: {},
  RefreshedWorkspace: {},
  DeletedProject: {},
  ToggledNewThreadForm: {},
  UpdatedNewThreadTitle: { value: Schema.String },
  UpdatedNewThreadPrompt: { value: Schema.String },
  SubmittedNewThread: {},
  SettledSpawnThread: { result: SpawnProjectThreadAck },
  ToggledNewPrForm: {},
  UpdatedNewPrRepo: { value: Schema.String },
  UpdatedNewPrNumber: { value: Schema.String },
  UpdatedNewPrTitle: { value: Schema.String },
  SubmittedNewPr: {},
  ClickedSyncPrs: {},
  ClickedMergePr: { prId: Schema.String },
  ToggledPrAutoFix: { prId: Schema.String, checked: Schema.Boolean },
  ToggledPrAutoMerge: { prId: Schema.String, checked: Schema.Boolean },
  SelectedPrForReview: { prId: Schema.String },
  ToggledInspectedPr: { prId: Schema.String },
  ToggledInspectedRoutine: { routineId: Schema.String },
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
  ToggledNewRoutineForm: {},
  UpdatedNewRoutineName: { value: Schema.String },
  UpdatedNewRoutineSchedule: { value: Schema.String },
  UpdatedNewRoutinePrompt: { value: Schema.String },
  SubmittedNewRoutine: {},
  ToggledRoutineEnabled: { routineId: Schema.String, enabled: Schema.Boolean },
  ClickedRunRoutine: { routineId: Schema.String },
  ClickedDeleteRoutine: { routineId: Schema.String },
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
  NotifiedInteractionsChanged: { notice: Schema.String },
  NotifiedInteractionsError: { message: Schema.String },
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
  RequestedOpenOverview: {},
  RequestedCloseOverview: {},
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

export const toOverviewTab = (raw: string): OverviewTab =>
  raw === "prs" ||
  raw === "issues" ||
  raw === "library" ||
  raw === "routines" ||
  raw === "connectors"
    ? raw
    : "threads"

export const synthPullRequestDetail = (pr: ProjectPullRequest): PullRequestDetail => {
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

export const safeProjectIcon = (raw: string | undefined): IconName => {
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

export const buildFirstRunSuggestions = (bundle: ProjectWorkspaceBundle): ReadonlyArray<string> => {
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

export const projectOutboxSubscription = Subscription.make(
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
