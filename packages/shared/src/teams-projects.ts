import { Schema } from "effect"
import { AgentRuntimeKind } from "./agent-runtimes.ts"
import { BillingAddressSchema } from "./billing.ts"
import { EnvironmentRepo } from "./environments.ts"
import { GoalSpecInput } from "./goal-verification.ts"
import {
  PROVIDER_HARNESSES,
  ProviderCapabilitiesSchema,
  ProviderHarnessSchema
} from "./provider-adapter.ts"
import { ImageAttachment } from "./wire.ts"

export const TeamRole = Schema.Literals(["owner", "admin", "member", "viewer"])
export type TeamRole = typeof TeamRole.Type

export const TeamPlan = Schema.Literals(["personal", "free", "pro", "enterprise"])
export type TeamPlan = typeof TeamPlan.Type

export const TeamStatus = Schema.Literals(["active", "archived"])
export type TeamStatus = typeof TeamStatus.Type

export const TeamVisibility = Schema.Literals(["private", "public"])
export type TeamVisibility = typeof TeamVisibility.Type

export const PublicLink = Schema.Struct({
  label: Schema.String,
  url: Schema.String
})
export type PublicLink = typeof PublicLink.Type

export const CrossRepoIssueRef = Schema.Struct({
  repo: Schema.String,
  number: Schema.Number,
  milestoneKey: Schema.optional(Schema.String)
})
export type CrossRepoIssueRef = typeof CrossRepoIssueRef.Type

export const ProjectIssueQuery = Schema.Struct({
  repo: Schema.String,
  trackingIssueNumber: Schema.optional(Schema.Number),
  labels: Schema.optional(Schema.Array(Schema.String)),
  issueNumbers: Schema.optional(Schema.Array(Schema.Number)),
  crossRepoIssues: Schema.optional(Schema.Array(CrossRepoIssueRef))
})
export type ProjectIssueQuery = typeof ProjectIssueQuery.Type

export const PublicProjectGitHubMilestone = Schema.Struct({
  repo: Schema.String,
  number: Schema.Number,
  title: Schema.String,
  url: Schema.String
})
export type PublicProjectGitHubMilestone = typeof PublicProjectGitHubMilestone.Type

export const PublicProjectTelemetryTone = Schema.Literals([
  "accent",
  "success",
  "warning",
  "neutral"
])
export type PublicProjectTelemetryTone = typeof PublicProjectTelemetryTone.Type

export const PublicProjectTelemetryStat = Schema.Struct({
  label: Schema.String,
  value: Schema.String,
  detail: Schema.String,
  tone: PublicProjectTelemetryTone
})
export type PublicProjectTelemetryStat = typeof PublicProjectTelemetryStat.Type

export const ProjectDependency = Schema.Struct({
  targetProjectSlug: Schema.String,
  targetLabel: Schema.String,
  milestoneKey: Schema.optional(Schema.String),
  reason: Schema.String
})
export type ProjectDependency = typeof ProjectDependency.Type

export const PublicProjectMilestoneStatus = Schema.Literals([
  "completed",
  "active",
  "planned"
])
export type PublicProjectMilestoneStatus = typeof PublicProjectMilestoneStatus.Type

export const PublicProjectMilestone = Schema.Struct({
  key: Schema.String,
  title: Schema.String,
  status: PublicProjectMilestoneStatus,
  issueNumber: Schema.optional(Schema.Number),
  summary: Schema.String,
  commitSha: Schema.optional(Schema.String),
  deliverables: Schema.optional(Schema.Array(Schema.String)),
  blockedBy: Schema.optional(Schema.Array(Schema.String)),
  needsProject: Schema.optional(Schema.String)
})
export type PublicProjectMilestone = typeof PublicProjectMilestone.Type

export const TeamInvitationStatus = Schema.Literals([
  "pending",
  "accepted",
  "revoked",
  "expired"
])
export type TeamInvitationStatus = typeof TeamInvitationStatus.Type

export const ProjectVisibility = Schema.Literals(["private", "team", "public"])
export type ProjectVisibility = typeof ProjectVisibility.Type

export const ProjectActivityAction = Schema.Literals([
  "created",
  "updated",
  "archived",
  "unarchived",
  "member_added",
  "member_removed",
  "role_changed",
  "thread_spawned",
  "pr_opened",
  "pr_merged",
  "artifact_created",
  "routine_created",
  "routine_triggered",
  "routine_skipped",
  "routine_recovered",
  "routine_dead_letter",
  "memory_updated",
  "connector_updated"
])
export type ProjectActivityAction = typeof ProjectActivityAction.Type

export const RoutineOverlapPolicy = Schema.Literals([
  "skip_if_running",
  "queue",
  "cancel_previous"
])
export type RoutineOverlapPolicy = typeof RoutineOverlapPolicy.Type

export const EffortLevel = Schema.Literals(["low", "medium", "high", "max"])
export type EffortLevel = typeof EffortLevel.Type

export const ThreadRole = Schema.Literals([
  "standalone",
  "project_coordinator",
  "project_thread"
])
export type ThreadRole = typeof ThreadRole.Type

export const ThreadTriageState = Schema.Literals([
  "waiting_on_user",
  "ready_for_review",
  "working",
  "idle",
  "resolved"
])
export type ThreadTriageState = typeof ThreadTriageState.Type

export const ThreadExecutionTarget = Schema.Literals(["cloud", "desktop"])
export type ThreadExecutionTarget = typeof ThreadExecutionTarget.Type

export const ProjectDefaultExecutionTarget = Schema.Literals(["auto", "cloud", "desktop"])
export type ProjectDefaultExecutionTarget = typeof ProjectDefaultExecutionTarget.Type

export const ProjectHarnessSetting = Schema.Literals(["auto", ...PROVIDER_HARNESSES])
export type ProjectHarnessSetting = typeof ProjectHarnessSetting.Type

export const PullRequestStatus = Schema.Literals([
  "draft",
  "open",
  "approved",
  "merged",
  "closed"
])
export type PullRequestStatus = typeof PullRequestStatus.Type

export const LibraryItemKind = Schema.Literals(["upload", "artifact"])
export type LibraryItemKind = typeof LibraryItemKind.Type

export const TeamSettings = Schema.Struct({
  defaultModel: Schema.optional(Schema.String),
  defaultEnvironmentId: Schema.optional(Schema.String),
  allowGuestAccess: Schema.optional(Schema.Boolean),
  billingEmail: Schema.optional(Schema.NullOr(Schema.String)),
  billingAddress: Schema.optional(Schema.NullOr(BillingAddressSchema)),
  monthlyBudgetUsdMicros: Schema.optional(Schema.NullOr(Schema.Number)),
  stripeCustomerId: Schema.optional(Schema.String),
  zdrPreferred: Schema.optional(Schema.Boolean)
})
export type TeamSettings = typeof TeamSettings.Type

export const TeamSummary = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  slug: Schema.String,
  description: Schema.String,
  publicDescription: Schema.optional(Schema.String),
  publicLinks: Schema.optional(Schema.Array(PublicLink)),
  plan: TeamPlan,
  status: TeamStatus,
  visibility: Schema.optional(TeamVisibility),
  ownerAccountId: Schema.String,
  role: TeamRole,
  memberCount: Schema.Number,
  projectCount: Schema.Number,
  defaultModel: Schema.NullOr(Schema.String),
  defaultEnvironmentId: Schema.optional(Schema.NullOr(Schema.String)),
  allowGuestAccess: Schema.Boolean,
  settings: Schema.optional(TeamSettings),
  createdAtMs: Schema.Number,
  updatedAtMs: Schema.Number
})
export type TeamSummary = typeof TeamSummary.Type

export const TeamMemberSummary = Schema.Struct({
  teamId: Schema.String,
  accountId: Schema.String,
  role: TeamRole,
  email: Schema.NullOr(Schema.String),
  displayName: Schema.NullOr(Schema.String),
  joinedAtMs: Schema.Number
})
export type TeamMemberSummary = typeof TeamMemberSummary.Type

export const TeamInvitationSummary = Schema.Struct({
  id: Schema.String,
  teamId: Schema.String,
  teamName: Schema.optional(Schema.String),
  email: Schema.String,
  role: TeamRole,
  invitedByAccountId: Schema.String,
  status: TeamInvitationStatus,
  createdAtMs: Schema.Number,
  expiresAtMs: Schema.Number,
  acceptedAtMs: Schema.NullOr(Schema.Number)
})
export type TeamInvitationSummary = typeof TeamInvitationSummary.Type

export const TeamDetails = Schema.Struct({
  team: TeamSummary,
  members: Schema.Array(TeamMemberSummary),
  invitations: Schema.Array(TeamInvitationSummary),
  currentUserRole: TeamRole
})
export type TeamDetails = typeof TeamDetails.Type

export const ProjectRecord = Schema.Struct({
  id: Schema.String,
  accountId: Schema.String,
  teamId: Schema.NullOr(Schema.String),
  parentProjectId: Schema.optional(Schema.NullOr(Schema.String)),
  name: Schema.String,
  slug: Schema.String,
  icon: Schema.optional(Schema.String),
  statusLabel: Schema.optional(Schema.String),
  description: Schema.String,
  publicSummary: Schema.optional(Schema.String),
  license: Schema.optional(Schema.String),
  companionRepos: Schema.optional(Schema.Array(Schema.String)),
  githubMilestones: Schema.optional(Schema.Array(PublicProjectGitHubMilestone)),
  trackedPaths: Schema.optional(Schema.Array(Schema.String)),
  issueQuery: Schema.optional(ProjectIssueQuery),
  dependencies: Schema.optional(Schema.Array(ProjectDependency)),
  publicMilestones: Schema.optional(Schema.Array(PublicProjectMilestone)),
  milestones: Schema.optional(Schema.Array(PublicProjectMilestone)),
  telemetry: Schema.optional(Schema.Array(PublicProjectTelemetryStat)),
  planDocPath: Schema.optional(Schema.String),
  planMarkdown: Schema.optional(Schema.String),
  goal: Schema.optional(Schema.String),
  githubRepo: Schema.String,
  repos: Schema.Array(EnvironmentRepo),
  instructions: Schema.String,
  coordinatorConversationId: Schema.optional(Schema.NullOr(Schema.String)),
  defaultEnvironmentId: Schema.NullOr(Schema.String),
  defaultModel: Schema.NullOr(Schema.String),
  coordinatorProviderAccountId: Schema.optional(Schema.NullOr(Schema.String)),
  coordinatorModel: Schema.optional(Schema.NullOr(Schema.String)),
  coordinatorEffort: Schema.optional(EffortLevel),
  coordinatorHarness: Schema.optional(ProjectHarnessSetting),
  threadProviderAccountId: Schema.optional(Schema.NullOr(Schema.String)),
  threadModel: Schema.optional(Schema.NullOr(Schema.String)),
  threadEffort: Schema.optional(EffortLevel),
  threadHarness: Schema.optional(ProjectHarnessSetting),
  defaultExecutionTarget: Schema.optional(ProjectDefaultExecutionTarget),
  maxConcurrentThreads: Schema.optional(Schema.Number),
  allowedPathGlobs: Schema.optional(Schema.Array(Schema.String)),
  forbiddenPathGlobs: Schema.optional(Schema.Array(Schema.String)),
  maxFixIterationsPerPr: Schema.optional(Schema.Number),
  maxThreadWallClockMs: Schema.optional(Schema.Number),
  maxThreadCostUsd: Schema.optional(Schema.Number),
  dailyBudgetUsd: Schema.optional(Schema.Number),
  planBeforeStart: Schema.optional(Schema.Boolean),
  autoContinueOnLimitReset: Schema.optional(Schema.Boolean),
  paused: Schema.optional(Schema.Boolean),
  memoryDoc: Schema.optional(Schema.String),
  memoryUpdatedAtMs: Schema.optional(Schema.NullOr(Schema.Number)),
  defaultTools: Schema.Array(Schema.String),
  visibility: ProjectVisibility,
  pinned: Schema.Boolean,
  archived: Schema.Boolean,
  createdByAccountId: Schema.String,
  createdAtMs: Schema.Number,
  updatedAtMs: Schema.Number
})
export type ProjectRecord = typeof ProjectRecord.Type

export const ProjectPullRequest = Schema.Struct({
  id: Schema.String,
  projectId: Schema.String,
  conversationId: Schema.String,
  repoSlug: Schema.String,
  prNumber: Schema.Number,
  title: Schema.String,
  url: Schema.String,
  branchName: Schema.String,
  status: PullRequestStatus,
  additions: Schema.Number,
  deletions: Schema.Number,
  ciPassed: Schema.Number,
  ciInProgress: Schema.Number,
  ciFailed: Schema.Number,
  autoFixCi: Schema.Boolean,
  autoMerge: Schema.Boolean,
  createdAtMs: Schema.Number,
  updatedAtMs: Schema.Number
})
export type ProjectPullRequest = typeof ProjectPullRequest.Type

export const ProjectThreadSummary = Schema.Struct({
  conversationId: Schema.String,
  projectId: Schema.String,
  teamId: Schema.NullOr(Schema.String),
  title: Schema.String,
  branchName: Schema.String,
  executionTarget: ThreadExecutionTarget,
  desktopHostId: Schema.NullOr(Schema.String),
  triageState: ThreadTriageState,
  triageSummary: Schema.String,
  blockedQuestion: Schema.NullOr(Schema.String),
  progressDone: Schema.Number,
  progressTotal: Schema.Number,
  model: Schema.String,
  effort: EffortLevel,
  providerAccountId: Schema.optional(Schema.NullOr(Schema.String)),
  runtimeId: Schema.optional(Schema.NullOr(Schema.String)),
  runtimeKind: Schema.optional(Schema.NullOr(AgentRuntimeKind)),
  runtimeLabel: Schema.optional(Schema.NullOr(Schema.String)),
  harness: Schema.optional(ProviderHarnessSchema),
  providerCapabilities: Schema.optional(ProviderCapabilitiesSchema),
  artifactCount: Schema.Number,
  unread: Schema.Boolean,
  snoozedUntilMs: Schema.optional(Schema.NullOr(Schema.Number)),
  settledAtMs: Schema.optional(Schema.NullOr(Schema.Number)),
  prs: Schema.Array(ProjectPullRequest),
  createdAtMs: Schema.Number,
  updatedAtMs: Schema.Number
})
export type ProjectThreadSummary = typeof ProjectThreadSummary.Type

export const ProjectLibraryComment = Schema.Struct({
  id: Schema.String,
  authorLabel: Schema.String,
  text: Schema.String,
  createdAtMs: Schema.Number
})
export type ProjectLibraryComment = typeof ProjectLibraryComment.Type

export const ProjectLibraryItem = Schema.Struct({
  id: Schema.String,
  projectId: Schema.String,
  kind: LibraryItemKind,
  folder: Schema.String,
  title: Schema.String,
  mimeType: Schema.String,
  content: Schema.String,
  summary: Schema.String,
  sourceConversationId: Schema.NullOr(Schema.String),
  storageId: Schema.optional(Schema.NullOr(Schema.String)),
  byteLength: Schema.optional(Schema.NullOr(Schema.Number)),
  fileName: Schema.optional(Schema.NullOr(Schema.String)),
  pinned: Schema.Boolean,
  comments: Schema.Array(ProjectLibraryComment),
  createdByAccountId: Schema.String,
  createdAtMs: Schema.Number,
  updatedAtMs: Schema.Number
})
export type ProjectLibraryItem = typeof ProjectLibraryItem.Type

export const ProjectRoutine = Schema.Struct({
  id: Schema.String,
  projectId: Schema.String,
  name: Schema.String,
  scheduleLabel: Schema.String,
  cronExpression: Schema.String,
  timezone: Schema.String,
  prompt: Schema.String,
  enabled: Schema.Boolean,
  lastRunAtMs: Schema.NullOr(Schema.Number),
  nextRunAtMs: Schema.NullOr(Schema.Number),
  lastStatus: Schema.String,
  lastSpawnedConversationId: Schema.NullOr(Schema.String),
  misfireWindowMs: Schema.optional(Schema.Number),
  overlapPolicy: Schema.optional(RoutineOverlapPolicy),
  maxRetries: Schema.optional(Schema.Number),
  createdAtMs: Schema.Number,
  updatedAtMs: Schema.Number
})
export type ProjectRoutine = typeof ProjectRoutine.Type

export const ProjectConnector = Schema.Struct({
  id: Schema.String,
  projectId: Schema.String,
  connectorSlug: Schema.String,
  name: Schema.String,
  category: Schema.String,
  description: Schema.String,
  enabled: Schema.Boolean,
  configJson: Schema.String,
  connectedAtMs: Schema.Number,
  updatedAtMs: Schema.Number
})
export type ProjectConnector = typeof ProjectConnector.Type

export const ProjectUsageSummary = Schema.Struct({
  totalThreads: Schema.Number,
  workingThreads: Schema.Number,
  waitingThreads: Schema.Number,
  reviewThreads: Schema.Number,
  resolvedThreads: Schema.Number,
  openPrs: Schema.Number,
  mergedPrs: Schema.Number,
  artifactCount: Schema.Number,
  activeRoutines: Schema.Number,
  connectedServices: Schema.Number,
  totalTurns: Schema.Number
})
export type ProjectUsageSummary = typeof ProjectUsageSummary.Type

export const ProjectActivityEntry = Schema.Struct({
  projectId: Schema.String,
  teamId: Schema.NullOr(Schema.String),
  actorAccountId: Schema.String,
  action: ProjectActivityAction,
  summary: Schema.String,
  createdAtMs: Schema.Number
})
export type ProjectActivityEntry = typeof ProjectActivityEntry.Type

export const ProjectWorkspaceBundle = Schema.Struct({
  project: ProjectRecord,
  coordinatorConversationId: Schema.String,
  threads: Schema.Array(ProjectThreadSummary),
  pullRequests: Schema.Array(ProjectPullRequest),
  libraryItems: Schema.Array(ProjectLibraryItem),
  routines: Schema.Array(ProjectRoutine),
  connectors: Schema.Array(ProjectConnector),
  activity: Schema.Array(ProjectActivityEntry),
  usage: ProjectUsageSummary
})
export type ProjectWorkspaceBundle = typeof ProjectWorkspaceBundle.Type

export const TeamsListResponse = Schema.Struct({
  teams: Schema.Array(TeamSummary),
  pendingInvitations: Schema.Array(TeamInvitationSummary),
  confirmed: Schema.optional(Schema.Boolean)
})
export type TeamsListResponse = typeof TeamsListResponse.Type

export const ProjectsListResponse = Schema.Struct({
  projects: Schema.Array(ProjectRecord),
  confirmed: Schema.optional(Schema.Boolean)
})
export type ProjectsListResponse = typeof ProjectsListResponse.Type

export const CreateTeamRequest = Schema.Struct({
  name: Schema.String,
  description: Schema.optional(Schema.String),
  publicDescription: Schema.optional(Schema.String),
  publicLinks: Schema.optional(Schema.Array(PublicLink)),
  plan: Schema.optional(TeamPlan),
  visibility: Schema.optional(TeamVisibility),
  settings: Schema.optional(TeamSettings)
})
export type CreateTeamRequest = typeof CreateTeamRequest.Type

export const UpdateTeamRequest = Schema.Struct({
  name: Schema.optional(Schema.String),
  description: Schema.optional(Schema.String),
  publicDescription: Schema.optional(Schema.String),
  publicLinks: Schema.optional(Schema.Array(PublicLink)),
  plan: Schema.optional(TeamPlan),
  status: Schema.optional(TeamStatus),
  visibility: Schema.optional(TeamVisibility),
  settings: Schema.optional(TeamSettings)
})
export type UpdateTeamRequest = typeof UpdateTeamRequest.Type

export const InviteTeamMemberRequest = Schema.Struct({
  email: Schema.String,
  role: Schema.optional(TeamRole)
})
export type InviteTeamMemberRequest = typeof InviteTeamMemberRequest.Type

export const InviteTeamMemberResponse = Schema.Struct({
  kind: Schema.Literals(["added", "invited"]),
  member: Schema.NullOr(TeamMemberSummary),
  invitation: Schema.NullOr(TeamInvitationSummary),
  emailDelivered: Schema.optional(Schema.Boolean),
  emailError: Schema.optional(Schema.NullOr(Schema.String))
})
export type InviteTeamMemberResponse = typeof InviteTeamMemberResponse.Type

export const UpdateTeamMemberRoleRequest = Schema.Struct({
  role: TeamRole
})
export type UpdateTeamMemberRoleRequest = typeof UpdateTeamMemberRoleRequest.Type

export const UpsertProjectRequest = Schema.Struct({
  id: Schema.optional(Schema.String),
  projectId: Schema.optional(Schema.String),
  teamId: Schema.optional(Schema.NullOr(Schema.String)),
  parentProjectId: Schema.optional(Schema.NullOr(Schema.String)),
  name: Schema.String,
  slug: Schema.optional(Schema.String),
  icon: Schema.optional(Schema.String),
  statusLabel: Schema.optional(Schema.String),
  description: Schema.optional(Schema.String),
  publicSummary: Schema.optional(Schema.String),
  license: Schema.optional(Schema.String),
  companionRepos: Schema.optional(Schema.Array(Schema.String)),
  githubMilestones: Schema.optional(Schema.Array(PublicProjectGitHubMilestone)),
  trackedPaths: Schema.optional(Schema.Array(Schema.String)),
  issueQuery: Schema.optional(ProjectIssueQuery),
  dependencies: Schema.optional(Schema.Array(ProjectDependency)),
  publicMilestones: Schema.optional(Schema.Array(PublicProjectMilestone)),
  milestones: Schema.optional(Schema.Array(PublicProjectMilestone)),
  telemetry: Schema.optional(Schema.Array(PublicProjectTelemetryStat)),
  planDocPath: Schema.optional(Schema.String),
  planMarkdown: Schema.optional(Schema.String),
  goal: Schema.optional(Schema.String),
  githubRepo: Schema.optional(Schema.String),
  repos: Schema.optional(Schema.Array(EnvironmentRepo)),
  instructions: Schema.optional(Schema.String),
  coordinatorConversationId: Schema.optional(Schema.NullOr(Schema.String)),
  defaultEnvironmentId: Schema.optional(Schema.NullOr(Schema.String)),
  defaultModel: Schema.optional(Schema.NullOr(Schema.String)),
  coordinatorProviderAccountId: Schema.optional(Schema.NullOr(Schema.String)),
  coordinatorModel: Schema.optional(Schema.NullOr(Schema.String)),
  coordinatorEffort: Schema.optional(EffortLevel),
  coordinatorHarness: Schema.optional(ProjectHarnessSetting),
  threadProviderAccountId: Schema.optional(Schema.NullOr(Schema.String)),
  threadModel: Schema.optional(Schema.NullOr(Schema.String)),
  threadEffort: Schema.optional(EffortLevel),
  threadHarness: Schema.optional(ProjectHarnessSetting),
  defaultExecutionTarget: Schema.optional(ProjectDefaultExecutionTarget),
  maxConcurrentThreads: Schema.optional(Schema.Number),
  allowedPathGlobs: Schema.optional(Schema.Array(Schema.String)),
  forbiddenPathGlobs: Schema.optional(Schema.Array(Schema.String)),
  maxFixIterationsPerPr: Schema.optional(Schema.Number),
  maxThreadWallClockMs: Schema.optional(Schema.Number),
  maxThreadCostUsd: Schema.optional(Schema.Number),
  dailyBudgetUsd: Schema.optional(Schema.Number),
  planBeforeStart: Schema.optional(Schema.Boolean),
  autoContinueOnLimitReset: Schema.optional(Schema.Boolean),
  paused: Schema.optional(Schema.Boolean),
  memoryDoc: Schema.optional(Schema.String),
  defaultTools: Schema.optional(Schema.Array(Schema.String)),
  visibility: Schema.optional(ProjectVisibility),
  pinned: Schema.optional(Schema.Boolean),
  archived: Schema.optional(Schema.Boolean)
})
export type UpsertProjectRequest = typeof UpsertProjectRequest.Type

export const PatchProjectRequest = Schema.Struct({
  name: Schema.optional(Schema.String),
  slug: Schema.optional(Schema.String),
  parentProjectId: Schema.optional(Schema.NullOr(Schema.String)),
  icon: Schema.optional(Schema.String),
  statusLabel: Schema.optional(Schema.String),
  description: Schema.optional(Schema.String),
  publicSummary: Schema.optional(Schema.String),
  license: Schema.optional(Schema.String),
  companionRepos: Schema.optional(Schema.Array(Schema.String)),
  githubMilestones: Schema.optional(Schema.Array(PublicProjectGitHubMilestone)),
  trackedPaths: Schema.optional(Schema.Array(Schema.String)),
  issueQuery: Schema.optional(ProjectIssueQuery),
  dependencies: Schema.optional(Schema.Array(ProjectDependency)),
  publicMilestones: Schema.optional(Schema.Array(PublicProjectMilestone)),
  milestones: Schema.optional(Schema.Array(PublicProjectMilestone)),
  telemetry: Schema.optional(Schema.Array(PublicProjectTelemetryStat)),
  planDocPath: Schema.optional(Schema.String),
  planMarkdown: Schema.optional(Schema.String),
  goal: Schema.optional(Schema.String),
  githubRepo: Schema.optional(Schema.String),
  repos: Schema.optional(Schema.Array(EnvironmentRepo)),
  instructions: Schema.optional(Schema.String),
  coordinatorConversationId: Schema.optional(Schema.NullOr(Schema.String)),
  defaultEnvironmentId: Schema.optional(Schema.NullOr(Schema.String)),
  defaultModel: Schema.optional(Schema.NullOr(Schema.String)),
  coordinatorProviderAccountId: Schema.optional(Schema.NullOr(Schema.String)),
  coordinatorModel: Schema.optional(Schema.NullOr(Schema.String)),
  coordinatorEffort: Schema.optional(EffortLevel),
  coordinatorHarness: Schema.optional(ProjectHarnessSetting),
  threadProviderAccountId: Schema.optional(Schema.NullOr(Schema.String)),
  threadModel: Schema.optional(Schema.NullOr(Schema.String)),
  threadEffort: Schema.optional(EffortLevel),
  threadHarness: Schema.optional(ProjectHarnessSetting),
  defaultExecutionTarget: Schema.optional(ProjectDefaultExecutionTarget),
  maxConcurrentThreads: Schema.optional(Schema.Number),
  allowedPathGlobs: Schema.optional(Schema.Array(Schema.String)),
  forbiddenPathGlobs: Schema.optional(Schema.Array(Schema.String)),
  maxFixIterationsPerPr: Schema.optional(Schema.Number),
  maxThreadWallClockMs: Schema.optional(Schema.Number),
  maxThreadCostUsd: Schema.optional(Schema.Number),
  dailyBudgetUsd: Schema.optional(Schema.Number),
  planBeforeStart: Schema.optional(Schema.Boolean),
  autoContinueOnLimitReset: Schema.optional(Schema.Boolean),
  paused: Schema.optional(Schema.Boolean),
  memoryDoc: Schema.optional(Schema.String),
  defaultTools: Schema.optional(Schema.Array(Schema.String)),
  visibility: Schema.optional(ProjectVisibility),
  pinned: Schema.optional(Schema.Boolean),
  archived: Schema.optional(Schema.Boolean)
})
export type PatchProjectRequest = typeof PatchProjectRequest.Type

export const CoordinatorMessageRequest = Schema.Struct({
  text: Schema.String,
  attachments: Schema.optional(Schema.Array(ImageAttachment)),
  model: Schema.optional(Schema.String),
  effort: Schema.optional(EffortLevel),
  providerAccountId: Schema.optional(Schema.String),
  harness: Schema.optional(ProviderHarnessSchema),
  gated: Schema.optional(Schema.Boolean),
  mode: Schema.optional(Schema.Literals(["auto", "ask", "plan"])),
  executionTarget: Schema.optional(ThreadExecutionTarget),
  desktopHostId: Schema.optional(Schema.String),
  skipPlan: Schema.optional(Schema.Boolean)
})
export type CoordinatorMessageRequest = typeof CoordinatorMessageRequest.Type

export const CoordinatorMessageResponse = Schema.Struct({
  action: Schema.Literals([
    "spawned_threads",
    "routed_followup",
    "replied_coordinator",
    "created_routine",
    "updated_memory",
    "updated_preferences",
    "merged_prs",
    "paused"
  ]),
  coordinatorConversationId: Schema.String,
  summary: Schema.String,
  spawnedThreadIds: Schema.Array(Schema.String),
  routedThreadId: Schema.NullOr(Schema.String),
  routineId: Schema.NullOr(Schema.String),
  mergedPrIds: Schema.Array(Schema.String),
  proposedPlan: Schema.optional(Schema.NullOr(Schema.Unknown))
})
export type CoordinatorMessageResponse = typeof CoordinatorMessageResponse.Type

export const SpawnProjectThreadRequest = Schema.Struct({
  title: Schema.String,
  prompt: Schema.String,
  branchName: Schema.optional(Schema.String),
  executionTarget: Schema.optional(ThreadExecutionTarget),
  desktopHostId: Schema.optional(Schema.String),
  model: Schema.optional(Schema.String),
  effort: Schema.optional(EffortLevel),
  providerAccountId: Schema.optional(Schema.String),
  runtimeId: Schema.optional(Schema.String),
  runtimeKind: Schema.optional(AgentRuntimeKind),
  runtimeLabel: Schema.optional(Schema.String),
  harness: Schema.optional(ProviderHarnessSchema),
  autoStart: Schema.optional(Schema.Boolean),
  goalSpec: Schema.optional(GoalSpecInput)
})
export type SpawnProjectThreadRequest = typeof SpawnProjectThreadRequest.Type

export const PatchProjectThreadRequest = Schema.Struct({
  title: Schema.optional(Schema.String),
  branchName: Schema.optional(Schema.String),
  executionTarget: Schema.optional(ThreadExecutionTarget),
  desktopHostId: Schema.optional(Schema.NullOr(Schema.String)),
  triageState: Schema.optional(ThreadTriageState),
  triageSummary: Schema.optional(Schema.String),
  blockedQuestion: Schema.optional(Schema.NullOr(Schema.String)),
  progressDone: Schema.optional(Schema.Number),
  progressTotal: Schema.optional(Schema.Number),
  threadModel: Schema.optional(Schema.String),
  threadEffort: Schema.optional(EffortLevel),
  providerAccountId: Schema.optional(Schema.NullOr(Schema.String)),
  runtimeId: Schema.optional(Schema.NullOr(Schema.String)),
  runtimeKind: Schema.optional(Schema.NullOr(AgentRuntimeKind)),
  runtimeLabel: Schema.optional(Schema.NullOr(Schema.String)),
  harness: Schema.optional(ProviderHarnessSchema),
  providerCapabilities: Schema.optional(ProviderCapabilitiesSchema),
  unread: Schema.optional(Schema.Boolean),
  snoozedUntilMs: Schema.optional(Schema.NullOr(Schema.Number)),
  settledAtMs: Schema.optional(Schema.NullOr(Schema.Number))
})
export type PatchProjectThreadRequest = typeof PatchProjectThreadRequest.Type

export const UpsertPullRequestRequest = Schema.Struct({
  id: Schema.optional(Schema.String),
  conversationId: Schema.String,
  repoSlug: Schema.String,
  prNumber: Schema.optional(Schema.Number),
  title: Schema.String,
  body: Schema.optional(Schema.String),
  baseBranch: Schema.optional(Schema.String),
  draft: Schema.optional(Schema.Boolean),
  createOnGitHub: Schema.optional(Schema.Boolean),
  url: Schema.optional(Schema.String),
  branchName: Schema.optional(Schema.String),
  status: Schema.optional(PullRequestStatus),
  additions: Schema.optional(Schema.Number),
  deletions: Schema.optional(Schema.Number),
  ciPassed: Schema.optional(Schema.Number),
  ciInProgress: Schema.optional(Schema.Number),
  ciFailed: Schema.optional(Schema.Number),
  autoFixCi: Schema.optional(Schema.Boolean),
  autoMerge: Schema.optional(Schema.Boolean)
})
export type UpsertPullRequestRequest = typeof UpsertPullRequestRequest.Type

export const PatchPullRequestRequest = Schema.Struct({
  status: Schema.optional(PullRequestStatus),
  title: Schema.optional(Schema.String),
  additions: Schema.optional(Schema.Number),
  deletions: Schema.optional(Schema.Number),
  ciPassed: Schema.optional(Schema.Number),
  ciInProgress: Schema.optional(Schema.Number),
  ciFailed: Schema.optional(Schema.Number),
  autoFixCi: Schema.optional(Schema.Boolean),
  autoMerge: Schema.optional(Schema.Boolean)
})
export type PatchPullRequestRequest = typeof PatchPullRequestRequest.Type

export const UpsertLibraryItemRequest = Schema.Struct({
  id: Schema.optional(Schema.String),
  kind: LibraryItemKind,
  folder: Schema.optional(Schema.String),
  title: Schema.String,
  mimeType: Schema.optional(Schema.String),
  content: Schema.String,
  summary: Schema.optional(Schema.String),
  sourceConversationId: Schema.optional(Schema.NullOr(Schema.String)),
  storageId: Schema.optional(Schema.NullOr(Schema.String)),
  byteLength: Schema.optional(Schema.NullOr(Schema.Number)),
  fileName: Schema.optional(Schema.NullOr(Schema.String)),
  pinned: Schema.optional(Schema.Boolean)
})
export type UpsertLibraryItemRequest = typeof UpsertLibraryItemRequest.Type

export const AddLibraryCommentRequest = Schema.Struct({
  text: Schema.String
})
export type AddLibraryCommentRequest = typeof AddLibraryCommentRequest.Type

export const UpsertRoutineRequest = Schema.Struct({
  id: Schema.optional(Schema.String),
  name: Schema.String,
  scheduleLabel: Schema.optional(Schema.String),
  cronExpression: Schema.optional(Schema.String),
  timezone: Schema.optional(Schema.String),
  prompt: Schema.String,
  enabled: Schema.optional(Schema.Boolean),
  misfireWindowMs: Schema.optional(Schema.Number),
  overlapPolicy: Schema.optional(RoutineOverlapPolicy),
  maxRetries: Schema.optional(Schema.Number)
})
export type UpsertRoutineRequest = typeof UpsertRoutineRequest.Type

export const ToggleConnectorRequest = Schema.Struct({
  enabled: Schema.Boolean,
  name: Schema.optional(Schema.String),
  category: Schema.optional(Schema.String),
  description: Schema.optional(Schema.String),
  configJson: Schema.optional(Schema.String)
})
export type ToggleConnectorRequest = typeof ToggleConnectorRequest.Type

export const UpdateMemoryRequest = Schema.Struct({
  mode: Schema.Literals(["replace", "instruction"]),
  text: Schema.String
})
export type UpdateMemoryRequest = typeof UpdateMemoryRequest.Type

export const canManageTeamRole = (role: TeamRole): boolean =>
  role === "owner" || role === "admin"

export const canWriteTeamRole = (role: TeamRole): boolean =>
  role === "owner" || role === "admin" || role === "member"
