import { Data, type Effect } from "effect"
import type { EnvironmentRepo } from "@openagentsinc/shared/environments.ts"
import type {
  CreateTeamRequest,
  EffortLevel,
  InviteTeamMemberRequest,
  InviteTeamMemberResponse,
  PatchProjectRequest,
  ProjectDefaultExecutionTarget,
  ProjectDependency,
  ProjectHarnessSetting,
  ProjectIssueQuery,
  ProjectRecord,
  ProjectVisibility,
  PublicLink,
  PublicProjectGitHubMilestone,
  PublicProjectMilestone,
  PublicProjectTelemetryStat,
  TeamDetails,
  TeamMemberSummary,
  TeamRole,
  TeamsListResponse,
  TeamSummary,
  UpdateTeamRequest,
  UpsertProjectRequest
} from "@openagentsinc/shared/teams-projects.ts"

export const normalizeGlobs = (globs: ReadonlyArray<string>): Array<string> =>
  globs.map((g) => g.trim()).filter((g) => g.length > 0)
export const clampFixIterations = (v: number): number =>
  Math.max(0, Math.min(20, Math.floor(v)))
export const clampWallClockMs = (v: number): number =>
  Math.max(1, Math.min(7 * 24 * 60 * 60 * 1000, Math.floor(v)))
export const clampUsd = (v: number): number => Math.max(0, Math.min(100_000, v))

export const INVITATION_TTL_MS = 7 * 24 * 60 * 60 * 1000

export class TeamProjectStoreError extends Data.TaggedError("TeamProjectStoreError")<{
  readonly status: number
  readonly message: string
}> {
  constructor(message: string, status = 500) {
    super({ message, status })
  }
}

export interface ActorIdentity {
  readonly email?: string | undefined
  readonly displayName?: string | undefined
}

export interface PublicTeamProjection {
  readonly id: string
  readonly slug: string
  readonly name: string
  readonly description: string
  readonly publicDescription: string
  readonly publicLinks: ReadonlyArray<PublicLink>
  readonly publicProjectCount: number
  readonly createdAtMs: number
  readonly updatedAtMs: number
}

export interface PublicProjectProjection {
  readonly id: string
  readonly teamId: string
  readonly teamSlug: string
  readonly teamName: string
  readonly parentProjectId: string | null
  readonly name: string
  readonly slug: string
  readonly icon?: string | undefined
  readonly statusLabel?: string | undefined
  readonly description: string
  readonly publicSummary: string
  readonly goal: string
  readonly githubRepo: string
  readonly companionRepos?: ReadonlyArray<string> | undefined
  readonly githubMilestones?: ReadonlyArray<PublicProjectGitHubMilestone> | undefined
  readonly repos: ReadonlyArray<EnvironmentRepo>
  readonly trackedPaths: ReadonlyArray<string>
  readonly license: string
  readonly issueQuery?: ProjectIssueQuery | undefined
  readonly dependencies: ReadonlyArray<ProjectDependency>
  readonly publicMilestones: ReadonlyArray<PublicProjectMilestone>
  readonly telemetry?: ReadonlyArray<PublicProjectTelemetryStat> | undefined
  readonly planDocPath?: string | undefined
  readonly memoryDoc: string
  readonly pinned?: boolean | undefined
  readonly updatedAtMs: number
  readonly createdAtMs: number
}

export interface TeamProjectStoreApi {
  readonly mode: "effuse_db" | "convex" | "memory"
  readonly listTeams: (
    accountId: string,
    email?: string | undefined
  ) => Effect.Effect<TeamsListResponse, TeamProjectStoreError>
  readonly getTeam: (
    accountId: string,
    teamId: string
  ) => Effect.Effect<TeamDetails | null, TeamProjectStoreError>
  readonly createTeam: (
    accountId: string,
    req: CreateTeamRequest,
    actor?: ActorIdentity
  ) => Effect.Effect<TeamSummary, TeamProjectStoreError>
  readonly updateTeam: (
    accountId: string,
    teamId: string,
    req: UpdateTeamRequest
  ) => Effect.Effect<TeamSummary, TeamProjectStoreError>
  readonly inviteMember: (
    accountId: string,
    teamId: string,
    req: InviteTeamMemberRequest,
    resolvedTarget?: {
      readonly accountId: string
      readonly displayName?: string | undefined
    }
  ) => Effect.Effect<InviteTeamMemberResponse, TeamProjectStoreError>
  readonly acceptInvitation: (
    accountId: string,
    inviteId: string,
    actor?: ActorIdentity
  ) => Effect.Effect<TeamSummary, TeamProjectStoreError>
  readonly revokeInvitation: (
    accountId: string,
    inviteId: string
  ) => Effect.Effect<boolean, TeamProjectStoreError>
  readonly updateMemberRole: (
    accountId: string,
    teamId: string,
    memberAccountId: string,
    role: TeamRole
  ) => Effect.Effect<TeamMemberSummary, TeamProjectStoreError>
  readonly removeMember: (
    accountId: string,
    teamId: string,
    memberAccountId: string
  ) => Effect.Effect<boolean, TeamProjectStoreError>
  readonly listProjects: (
    accountId: string,
    opts?: {
      readonly teamId?: string | undefined
      readonly includeArchived?: boolean | undefined
    }
  ) => Effect.Effect<ReadonlyArray<ProjectRecord>, TeamProjectStoreError>
  readonly getProject: (
    accountId: string,
    projectId: string
  ) => Effect.Effect<ProjectRecord | null, TeamProjectStoreError>
  readonly upsertProject: (
    accountId: string,
    req: UpsertProjectRequest
  ) => Effect.Effect<ProjectRecord, TeamProjectStoreError>
  readonly patchProject: (
    accountId: string,
    projectId: string,
    req: PatchProjectRequest
  ) => Effect.Effect<ProjectRecord, TeamProjectStoreError>
  readonly setProjectArchived: (
    accountId: string,
    projectId: string,
    archived: boolean
  ) => Effect.Effect<ProjectRecord, TeamProjectStoreError>
  readonly removeProject: (
    accountId: string,
    projectId: string
  ) => Effect.Effect<boolean, TeamProjectStoreError>
  readonly listPublicTeams: () => Effect.Effect<
    ReadonlyArray<PublicTeamProjection>,
    TeamProjectStoreError
  >
  readonly getPublicTeamBySlug: (
    slug: string
  ) => Effect.Effect<PublicTeamProjection | null, TeamProjectStoreError>
  readonly listPublicProjects: (
    teamSlug?: string | undefined
  ) => Effect.Effect<ReadonlyArray<PublicProjectProjection>, TeamProjectStoreError>
  readonly getPublicProjectBySlug: (
    teamSlug: string,
    projectSlug: string
  ) => Effect.Effect<PublicProjectProjection | null, TeamProjectStoreError>
}

export const normalizeEmail = (raw: string): string => raw.trim().toLowerCase()

export const isValidEmail = (raw: string): boolean => {
  const email = normalizeEmail(raw)
  if (email.length < 5 || email.length > 250) return false
  const at = email.indexOf("@")
  if (at <= 0 || email.indexOf("@", at + 1) !== -1) return false
  const dot = email.lastIndexOf(".")
  if (dot <= at + 1 || dot >= email.length - 1) return false
  return !/[\s"\\]/.test(email)
}

export const slugify = (raw: string, fallback: string): string => {
  const base = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48)
  return base.length > 0 ? base : fallback
}

export interface ConvexProjectDoc {
  readonly projectId: string
  readonly accountId: string
  readonly teamId?: string | undefined
  readonly name: string
  readonly slug?: string | undefined
  readonly icon?: string | undefined
  readonly statusLabel?: string | undefined
  readonly description?: string | undefined
  readonly goal?: string | undefined
  readonly githubRepo: string
  readonly companionRepos?: ReadonlyArray<string> | undefined
  readonly githubMilestones?: ReadonlyArray<PublicProjectGitHubMilestone> | undefined
  readonly repos?: ReadonlyArray<EnvironmentRepo> | undefined
  readonly instructions?: string | undefined
  readonly coordinatorConversationId?: string | undefined
  readonly defaultEnvironmentId?: string | undefined
  readonly defaultModel?: string | undefined
  readonly coordinatorProviderAccountId?: string | undefined
  readonly coordinatorModel?: string | undefined
  readonly coordinatorEffort?: EffortLevel | undefined
  readonly coordinatorHarness?: ProjectHarnessSetting | undefined
  readonly threadProviderAccountId?: string | undefined
  readonly threadModel?: string | undefined
  readonly threadEffort?: EffortLevel | undefined
  readonly threadHarness?: ProjectHarnessSetting | undefined
  readonly defaultExecutionTarget?: ProjectDefaultExecutionTarget | undefined
  readonly maxConcurrentThreads?: number | undefined
  readonly allowedPathGlobs?: ReadonlyArray<string> | undefined
  readonly forbiddenPathGlobs?: ReadonlyArray<string> | undefined
  readonly maxFixIterationsPerPr?: number | undefined
  readonly maxThreadWallClockMs?: number | undefined
  readonly maxThreadCostUsd?: number | undefined
  readonly dailyBudgetUsd?: number | undefined
  readonly planBeforeStart?: boolean | undefined
  readonly autoContinueOnLimitReset?: boolean | undefined
  readonly paused?: boolean | undefined
  readonly memoryDoc?: string | undefined
  readonly memoryUpdatedMs?: number | undefined
  readonly planDocPath?: string | undefined
  readonly planMarkdown?: string | undefined
  readonly defaultTools?: ReadonlyArray<string> | undefined
  readonly visibility?: ProjectVisibility | undefined
  readonly parentProjectId?: string | undefined
  readonly trackedPaths?: ReadonlyArray<string> | undefined
  readonly publicSummary?: string | undefined
  readonly license?: string | undefined
  readonly issueQuery?: ProjectIssueQuery | undefined
  readonly dependencies?: ReadonlyArray<ProjectDependency> | undefined
  readonly publicMilestones?: ReadonlyArray<PublicProjectMilestone> | undefined
  readonly milestones?: ReadonlyArray<PublicProjectMilestone> | undefined
  readonly telemetry?: ReadonlyArray<PublicProjectTelemetryStat> | undefined
  readonly pinned?: boolean | undefined
  readonly archived?: boolean | undefined
  readonly createdByAccountId?: string | undefined
  readonly createdMs: number
  readonly updatedMs: number
}

export const mapConvexProjectDoc = (doc: ConvexProjectDoc): ProjectRecord => {
  const resolvedMilestones = doc.milestones ?? doc.publicMilestones
  const resolvedPlan = doc.planMarkdown ?? doc.memoryDoc ?? ""
  return {
    id: doc.projectId,
    accountId: doc.accountId,
    teamId: doc.teamId ?? null,
    name: doc.name,
    slug: doc.slug ?? slugify(doc.name, "project"),
    ...(doc.icon !== undefined ? { icon: doc.icon } : {}),
    ...(doc.statusLabel !== undefined ? { statusLabel: doc.statusLabel } : {}),
    description: doc.description ?? "",
    ...(doc.goal !== undefined ? { goal: doc.goal } : {}),
    githubRepo: doc.githubRepo,
    ...(doc.companionRepos !== undefined ? { companionRepos: [...doc.companionRepos] } : {}),
    ...(doc.githubMilestones !== undefined
      ? { githubMilestones: [...doc.githubMilestones] }
      : {}),
    repos: doc.repos
      ? doc.repos.map((r) => ({
          slug: r.slug,
          ...(r.ref !== undefined ? { ref: r.ref } : {}),
          ...(r.dir !== undefined ? { dir: r.dir } : {})
        }))
      : doc.githubRepo.length > 0
        ? [{ slug: doc.githubRepo }]
        : [],
    instructions: doc.instructions ?? "",
    coordinatorConversationId: doc.coordinatorConversationId ?? null,
    defaultEnvironmentId: doc.defaultEnvironmentId ?? null,
    defaultModel: doc.defaultModel ?? null,
    coordinatorProviderAccountId: doc.coordinatorProviderAccountId ?? null,
    coordinatorModel: doc.coordinatorModel ?? null,
    coordinatorEffort: doc.coordinatorEffort ?? "low",
    coordinatorHarness: doc.coordinatorHarness ?? "auto",
    threadProviderAccountId: doc.threadProviderAccountId ?? null,
    threadModel: doc.threadModel ?? null,
    threadEffort: doc.threadEffort ?? "medium",
    threadHarness: doc.threadHarness ?? "auto",
    defaultExecutionTarget: doc.defaultExecutionTarget ?? "auto",
    maxConcurrentThreads: doc.maxConcurrentThreads ?? 5,
    ...(doc.allowedPathGlobs !== undefined ? { allowedPathGlobs: [...doc.allowedPathGlobs] } : {}),
    ...(doc.forbiddenPathGlobs !== undefined
      ? { forbiddenPathGlobs: [...doc.forbiddenPathGlobs] }
      : {}),
    ...(doc.maxFixIterationsPerPr !== undefined
      ? { maxFixIterationsPerPr: doc.maxFixIterationsPerPr }
      : {}),
    ...(doc.maxThreadWallClockMs !== undefined
      ? { maxThreadWallClockMs: doc.maxThreadWallClockMs }
      : {}),
    ...(doc.maxThreadCostUsd !== undefined ? { maxThreadCostUsd: doc.maxThreadCostUsd } : {}),
    ...(doc.dailyBudgetUsd !== undefined ? { dailyBudgetUsd: doc.dailyBudgetUsd } : {}),
    planBeforeStart: doc.planBeforeStart ?? false,
    autoContinueOnLimitReset: doc.autoContinueOnLimitReset ?? true,
    paused: doc.paused ?? false,
    memoryDoc: resolvedPlan,
    memoryUpdatedAtMs: doc.memoryUpdatedMs ?? null,
    ...(doc.planDocPath !== undefined ? { planDocPath: doc.planDocPath } : {}),
    ...(resolvedPlan.length > 0 ? { planMarkdown: resolvedPlan } : {}),
    defaultTools: doc.defaultTools ? [...doc.defaultTools] : [],
    visibility: doc.visibility ?? (doc.teamId ? "team" : "private"),
    ...(doc.parentProjectId !== undefined ? { parentProjectId: doc.parentProjectId } : {}),
    ...(doc.trackedPaths !== undefined ? { trackedPaths: [...doc.trackedPaths] } : {}),
    ...(doc.publicSummary !== undefined ? { publicSummary: doc.publicSummary } : {}),
    ...(doc.license !== undefined ? { license: doc.license } : {}),
    ...(doc.issueQuery !== undefined ? { issueQuery: doc.issueQuery } : {}),
    ...(doc.dependencies !== undefined ? { dependencies: [...doc.dependencies] } : {}),
    ...(resolvedMilestones !== undefined
      ? {
          publicMilestones: [...resolvedMilestones],
          milestones: [...resolvedMilestones]
        }
      : {}),
    ...(doc.telemetry !== undefined ? { telemetry: [...doc.telemetry] } : {}),
    pinned: doc.pinned ?? false,
    archived: doc.archived ?? false,
    createdByAccountId: doc.createdByAccountId ?? doc.accountId,
    createdAtMs: doc.createdMs,
    updatedAtMs: doc.updatedMs
  }
}

export const mapStoreBackendError = (err: {
  readonly status?: number | undefined
  readonly message: string
}): TeamProjectStoreError => {
  const msg = err.message
  if (
    msg.includes("AccessDenied") ||
    msg.includes("Not authorized") ||
    msg.includes("Only team owners") ||
    msg.includes("Viewers cannot")
  ) {
    return new TeamProjectStoreError(msg, 403)
  }
  if (msg.includes("NotFound")) {
    return new TeamProjectStoreError(msg, 404)
  }
  if (msg.includes("InvalidTeamError") || msg.includes("InvalidProjectError")) {
    return new TeamProjectStoreError(msg, 400)
  }
  return new TeamProjectStoreError(msg, err.status ?? 500)
}
