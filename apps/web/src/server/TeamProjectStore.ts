import { randomUUID } from "node:crypto"
import { Data, Context, Effect, Layer } from "effect"
import { isRepoSlugValid } from "@openagentsinc/shared/cloud-wire.ts"
import type { EnvironmentRepo } from "@openagentsinc/shared/environments.ts"
import {
  canManageTeamRole,
  canWriteTeamRole,
  type CreateTeamRequest,
  type EffortLevel,
  type InviteTeamMemberRequest,
  type InviteTeamMemberResponse,
  type PatchProjectRequest,
  type ProjectDefaultExecutionTarget,
  type ProjectDependency,
  type ProjectHarnessSetting,
  type ProjectIssueQuery,
  type ProjectRecord,
  type ProjectVisibility,
  type PublicLink,
  type PublicProjectMilestone,
  type TeamDetails,
  type TeamInvitationSummary,
  type TeamMemberSummary,
  type TeamPlan,
  type TeamRole,
  type TeamSettings,
  type TeamsListResponse,
  type TeamStatus,
  type TeamSummary,
  type TeamVisibility,
  type UpdateTeamRequest,
  type UpsertProjectRequest
} from "@openagentsinc/shared/teams-projects.ts"
import {
  ConvexAdminClient,
  type ConvexAdminClientApi,
  type ConvexAdminClientConfig,
  type ConvexAdminError,
  resolveConvexAdminEnv
} from "./ConvexAdminClient.ts"

const normalizeGlobs = (globs: ReadonlyArray<string>): Array<string> =>
  globs.map((g) => g.trim()).filter((g) => g.length > 0)
const clampFixIterations = (v: number): number =>
  Math.max(0, Math.min(20, Math.floor(v)))
const clampWallClockMs = (v: number): number =>
  Math.max(1, Math.min(7 * 24 * 60 * 60 * 1000, Math.floor(v)))
const clampUsd = (v: number): number =>
  Math.max(0, Math.min(100_000, v))

const INVITATION_TTL_MS = 7 * 24 * 60 * 60 * 1000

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
  readonly description: string
  readonly publicSummary: string
  readonly goal: string
  readonly githubRepo: string
  readonly repos: ReadonlyArray<EnvironmentRepo>
  readonly trackedPaths: ReadonlyArray<string>
  readonly license: string
  readonly issueQuery?: ProjectIssueQuery | undefined
  readonly dependencies: ReadonlyArray<ProjectDependency>
  readonly publicMilestones: ReadonlyArray<PublicProjectMilestone>
  readonly memoryDoc: string
  readonly updatedAtMs: number
  readonly createdAtMs: number
}

export interface TeamProjectStoreApi {
  readonly mode: "convex" | "memory"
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
  /** Unauthenticated allowlist-projected public team directory (`visibility === "public"` only). */
  readonly listPublicTeams: () => Effect.Effect<
    ReadonlyArray<PublicTeamProjection>,
    TeamProjectStoreError
  >
  /** Unauthenticated allowlist-projected public team by slug (`visibility === "public"` only). */
  readonly getPublicTeamBySlug: (
    slug: string
  ) => Effect.Effect<PublicTeamProjection | null, TeamProjectStoreError>
  /**
   * Unauthenticated allowlist-projected public projects.
   * Requires BOTH `team.visibility === "public"` AND `project.visibility === "public"` AND `!project.archived`.
   */
  readonly listPublicProjects: (
    teamSlug?: string | undefined
  ) => Effect.Effect<ReadonlyArray<PublicProjectProjection>, TeamProjectStoreError>
  /**
   * Unauthenticated allowlist-projected public project by `(teamSlug, projectSlug)`.
   * Requires BOTH `team.visibility === "public"` AND `project.visibility === "public"` AND `!project.archived`.
   */
  readonly getPublicProjectBySlug: (
    teamSlug: string,
    projectSlug: string
  ) => Effect.Effect<PublicProjectProjection | null, TeamProjectStoreError>
}

const normalizeEmail = (raw: string): string => raw.trim().toLowerCase()

const isValidEmail = (raw: string): boolean => {
  const email = normalizeEmail(raw)
  if (email.length < 5 || email.length > 250) return false
  const at = email.indexOf("@")
  if (at <= 0 || email.indexOf("@", at + 1) !== -1) return false
  const dot = email.lastIndexOf(".")
  if (dot <= at + 1 || dot >= email.length - 1) return false
  return !/[\s"\\]/.test(email)
}

const slugify = (raw: string, fallback: string): string => {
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
  readonly description?: string | undefined
  readonly goal?: string | undefined
  readonly githubRepo: string
  readonly repos?: ReadonlyArray<EnvironmentRepo> | undefined
  readonly instructions: string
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
  readonly defaultTools?: ReadonlyArray<string> | undefined
  readonly visibility?: ProjectVisibility | undefined
  readonly parentProjectId?: string | undefined
  readonly trackedPaths?: ReadonlyArray<string> | undefined
  readonly publicSummary?: string | undefined
  readonly license?: string | undefined
  readonly issueQuery?: ProjectIssueQuery | undefined
  readonly dependencies?: ReadonlyArray<ProjectDependency> | undefined
  readonly publicMilestones?: ReadonlyArray<PublicProjectMilestone> | undefined
  readonly pinned?: boolean | undefined
  readonly archived?: boolean | undefined
  readonly createdByAccountId?: string | undefined
  readonly createdMs: number
  readonly updatedMs: number
}

export const mapConvexProjectDoc = (doc: ConvexProjectDoc): ProjectRecord => ({
  id: doc.projectId,
  accountId: doc.accountId,
  teamId: doc.teamId ?? null,
  name: doc.name,
  slug: doc.slug ?? slugify(doc.name, "project"),
  ...(doc.icon !== undefined ? { icon: doc.icon } : {}),
  description: doc.description ?? "",
  ...(doc.goal !== undefined ? { goal: doc.goal } : {}),
  githubRepo: doc.githubRepo,
  repos: doc.repos
    ? doc.repos.map((r) => ({
      slug: r.slug,
      ...(r.ref !== undefined ? { ref: r.ref } : {}),
      ...(r.dir !== undefined ? { dir: r.dir } : {})
    }))
    : doc.githubRepo.length > 0
      ? [{ slug: doc.githubRepo }]
      : [],
  instructions: doc.instructions,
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
  ...(doc.forbiddenPathGlobs !== undefined ? { forbiddenPathGlobs: [...doc.forbiddenPathGlobs] } : {}),
  ...(doc.maxFixIterationsPerPr !== undefined ? { maxFixIterationsPerPr: doc.maxFixIterationsPerPr } : {}),
  ...(doc.maxThreadWallClockMs !== undefined ? { maxThreadWallClockMs: doc.maxThreadWallClockMs } : {}),
  ...(doc.maxThreadCostUsd !== undefined ? { maxThreadCostUsd: doc.maxThreadCostUsd } : {}),
  ...(doc.dailyBudgetUsd !== undefined ? { dailyBudgetUsd: doc.dailyBudgetUsd } : {}),
  planBeforeStart: doc.planBeforeStart ?? false,
  autoContinueOnLimitReset: doc.autoContinueOnLimitReset ?? true,
  paused: doc.paused ?? false,
  memoryDoc: doc.memoryDoc ?? "",
  memoryUpdatedAtMs: doc.memoryUpdatedMs ?? null,
  defaultTools: doc.defaultTools ? [...doc.defaultTools] : [],
  visibility: doc.visibility ?? (doc.teamId ? "team" : "private"),
  ...(doc.parentProjectId !== undefined ? { parentProjectId: doc.parentProjectId } : {}),
  ...(doc.trackedPaths !== undefined ? { trackedPaths: [...doc.trackedPaths] } : {}),
  ...(doc.publicSummary !== undefined ? { publicSummary: doc.publicSummary } : {}),
  ...(doc.license !== undefined ? { license: doc.license } : {}),
  ...(doc.issueQuery !== undefined ? { issueQuery: doc.issueQuery } : {}),
  ...(doc.dependencies !== undefined ? { dependencies: [...doc.dependencies] } : {}),
  ...(doc.publicMilestones !== undefined ? { publicMilestones: [...doc.publicMilestones] } : {}),
  pinned: doc.pinned ?? false,
  archived: doc.archived ?? false,
  createdByAccountId: doc.createdByAccountId ?? doc.accountId,
  createdAtMs: doc.createdMs,
  updatedAtMs: doc.updatedMs
})

const mapConvexError = (err: ConvexAdminError): TeamProjectStoreError => {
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
  return new TeamProjectStoreError(msg, err.status)
}

export class TeamProjectStore extends Context.Service<
  TeamProjectStore,
  TeamProjectStoreApi
>()("openagents/TeamProjectStore") {
  static readonly makeMemory = (): TeamProjectStoreApi => {
    interface StoredTeam {
      readonly id: string
      readonly name: string
      readonly slug: string
      readonly description: string
      readonly visibility: TeamVisibility
      readonly publicDescription: string
      readonly publicLinks: ReadonlyArray<PublicLink>
      readonly plan: TeamPlan
      readonly status: TeamStatus
      readonly ownerAccountId: string
      readonly defaultModel: string | null
      readonly defaultEnvironmentId: string | null
      readonly allowGuestAccess: boolean
      readonly settings?: TeamSettings | undefined
      readonly createdAtMs: number
      readonly updatedAtMs: number
    }

    const teams = new Map<string, StoredTeam>()
    const members = new Map<string, TeamMemberSummary>()
    const invitations = new Map<string, TeamInvitationSummary>()
    const projects = new Map<string, ProjectRecord>()
    const knownEmails = new Map<string, { readonly accountId: string; readonly displayName: string | null }>()

    const memberKey = (teamId: string, accountId: string) => `${teamId}\0${accountId}`

    const recordActor = (accountId: string, actor?: ActorIdentity) => {
      if (actor?.email && isValidEmail(actor.email)) {
        knownEmails.set(normalizeEmail(actor.email), {
          accountId,
          displayName: actor.displayName?.trim() || null
        })
      }
    }

    const buildSummary = (team: StoredTeam, role: TeamRole): TeamSummary => {
      let memberCount = 0
      for (const m of members.values()) {
        if (m.teamId === team.id) memberCount += 1
      }
      let projectCount = 0
      for (const p of projects.values()) {
        if (p.teamId === team.id && !p.archived) projectCount += 1
      }
      return {
        id: team.id,
        name: team.name,
        slug: team.slug,
        description: team.description,
        visibility: team.visibility,
        ...(team.publicDescription.length > 0 ? { publicDescription: team.publicDescription } : {}),
        ...(team.publicLinks.length > 0 ? { publicLinks: [...team.publicLinks] } : {}),
        plan: team.plan,
        status: team.status,
        ownerAccountId: team.ownerAccountId,
        role,
        memberCount,
        projectCount,
        defaultModel: team.defaultModel,
        defaultEnvironmentId: team.defaultEnvironmentId,
        allowGuestAccess: team.allowGuestAccess,
        ...(team.settings !== undefined ? { settings: team.settings } : {}),
        createdAtMs: team.createdAtMs,
        updatedAtMs: team.updatedAtMs
      }
    }

    const findAccessibleProject = (
      accountId: string,
      projectId: string
    ): { readonly project: ProjectRecord | null; readonly role: TeamRole | null } => {
      const proj = projects.get(projectId)
      if (!proj) return { project: null, role: null }
      if (proj.teamId) {
        const m = members.get(memberKey(proj.teamId, accountId))
        if (!m) return { project: null, role: null }
        return { project: proj, role: m.role }
      }
      if (proj.accountId !== accountId) return { project: null, role: null }
      return { project: proj, role: "owner" }
    }

    const upsertProjectImpl = (
      accountId: string,
      req: UpsertProjectRequest
    ): Effect.Effect<ProjectRecord, TeamProjectStoreError> =>
      Effect.gen(function*() {
        const name = req.name.trim()
        if (name.length === 0 || name.length > 120) {
          return yield* Effect.fail(
            new TeamProjectStoreError("Project name must be between 1 and 120 characters.", 400)
          )
        }

        const repos: Array<EnvironmentRepo> = []
        if (req.repos !== undefined) {
          for (const r of req.repos.slice(0, 8)) {
            const slug = r.slug.trim()
            if (slug.length === 0) continue
            if (!isRepoSlugValid(slug)) {
              return yield* Effect.fail(
                new TeamProjectStoreError(`Invalid GitHub repository slug: "${slug}"`, 400)
              )
            }
            if (!repos.some((x) => x.slug.toLowerCase() === slug.toLowerCase())) {
              repos.push({
                slug,
                ...(r.ref && r.ref.trim().length > 0 ? { ref: r.ref.trim() } : {}),
                ...(r.dir && r.dir.trim().length > 0 ? { dir: r.dir.trim() } : {})
              })
            }
          }
        }
        const rawPrimary = (req.githubRepo ?? "").trim()
        if (rawPrimary.length > 0 && !isRepoSlugValid(rawPrimary)) {
          return yield* Effect.fail(
            new TeamProjectStoreError(`Invalid GitHub repository slug: "${rawPrimary}"`, 400)
          )
        }
        const primaryRepo = rawPrimary.length > 0 ? rawPrimary : (repos[0]?.slug ?? "")
        if (
          primaryRepo.length > 0 &&
          !repos.some((x) => x.slug.toLowerCase() === primaryRepo.toLowerCase())
        ) {
          repos.unshift({ slug: primaryRepo })
        }

        const requestedTeamId = (req.teamId ?? "").trim() || null
        if (requestedTeamId !== null) {
          const m = members.get(memberKey(requestedTeamId, accountId))
          if (!m) {
            return yield* Effect.fail(new TeamProjectStoreError("Not a member of this team.", 403))
          }
          if (!canWriteTeamRole(m.role)) {
            return yield* Effect.fail(
              new TeamProjectStoreError("Viewers cannot create or modify team projects.", 403)
            )
          }
        }

        const now = Date.now()
        const rawId = (req.id ?? req.projectId ?? "").trim()
        const id = rawId.length > 0 ? rawId : randomUUID()
        const existing = projects.get(id)

        if (existing) {
          const access = findAccessibleProject(accountId, id)
          if (!access.project || !access.role || !canWriteTeamRole(access.role)) {
            return yield* Effect.fail(
              new TeamProjectStoreError("Not authorized to update this project.", 403)
            )
          }
          const updated: ProjectRecord = {
            ...existing,
            name,
            slug: req.slug !== undefined && req.slug.trim().length > 0
              ? slugify(req.slug, "project")
              : existing.slug || slugify(name, "project"),
            ...(req.icon !== undefined ? { icon: req.icon.trim() } : existing.icon !== undefined ? { icon: existing.icon } : {}),
            description: req.description !== undefined ? req.description.trim() : existing.description,
            goal: req.goal !== undefined ? req.goal.slice(0, 8000) : (existing.goal ?? ""),
            githubRepo: primaryRepo,
            repos: req.repos !== undefined || primaryRepo.length > 0 ? repos : [...existing.repos],
            instructions: req.instructions !== undefined ? req.instructions.slice(0, 16000) : existing.instructions,
            coordinatorConversationId:
              req.coordinatorConversationId !== undefined
                ? (req.coordinatorConversationId?.trim() || null)
                : (existing.coordinatorConversationId ?? null),
            defaultEnvironmentId:
              req.defaultEnvironmentId !== undefined
                ? (req.defaultEnvironmentId?.trim() || null)
                : existing.defaultEnvironmentId,
            defaultModel:
              req.defaultModel !== undefined
                ? (req.defaultModel?.trim() || null)
                : existing.defaultModel,
            coordinatorProviderAccountId:
              req.coordinatorProviderAccountId !== undefined
                ? (req.coordinatorProviderAccountId?.trim() || null)
                : (existing.coordinatorProviderAccountId ?? null),
            coordinatorModel:
              req.coordinatorModel !== undefined
                ? (req.coordinatorModel?.trim() || null)
                : (existing.coordinatorModel ?? null),
            coordinatorEffort: req.coordinatorEffort ?? existing.coordinatorEffort ?? "low",
            coordinatorHarness: req.coordinatorHarness ?? existing.coordinatorHarness ?? "auto",
            threadProviderAccountId:
              req.threadProviderAccountId !== undefined
                ? (req.threadProviderAccountId?.trim() || null)
                : (existing.threadProviderAccountId ?? null),
            threadModel:
              req.threadModel !== undefined
                ? (req.threadModel?.trim() || null)
                : (existing.threadModel ?? null),
            threadEffort: req.threadEffort ?? existing.threadEffort ?? "medium",
            threadHarness: req.threadHarness ?? existing.threadHarness ?? "auto",
            defaultExecutionTarget:
              req.defaultExecutionTarget ?? existing.defaultExecutionTarget ?? "auto",
            maxConcurrentThreads:
              req.maxConcurrentThreads !== undefined
                ? Math.max(1, Math.min(16, Math.floor(req.maxConcurrentThreads)))
                : (existing.maxConcurrentThreads ?? 5),
            ...(req.allowedPathGlobs !== undefined
              ? { allowedPathGlobs: normalizeGlobs(req.allowedPathGlobs) }
              : existing.allowedPathGlobs !== undefined
                ? { allowedPathGlobs: [...existing.allowedPathGlobs] }
                : {}),
            ...(req.forbiddenPathGlobs !== undefined
              ? { forbiddenPathGlobs: normalizeGlobs(req.forbiddenPathGlobs) }
              : existing.forbiddenPathGlobs !== undefined
                ? { forbiddenPathGlobs: [...existing.forbiddenPathGlobs] }
                : {}),
            ...(req.maxFixIterationsPerPr !== undefined && Number.isFinite(req.maxFixIterationsPerPr)
              ? { maxFixIterationsPerPr: clampFixIterations(req.maxFixIterationsPerPr) }
              : existing.maxFixIterationsPerPr !== undefined
                ? { maxFixIterationsPerPr: existing.maxFixIterationsPerPr }
                : {}),
            ...(req.maxThreadWallClockMs !== undefined && Number.isFinite(req.maxThreadWallClockMs)
              ? { maxThreadWallClockMs: clampWallClockMs(req.maxThreadWallClockMs) }
              : existing.maxThreadWallClockMs !== undefined
                ? { maxThreadWallClockMs: existing.maxThreadWallClockMs }
                : {}),
            ...(req.maxThreadCostUsd !== undefined && Number.isFinite(req.maxThreadCostUsd)
              ? { maxThreadCostUsd: clampUsd(req.maxThreadCostUsd) }
              : existing.maxThreadCostUsd !== undefined
                ? { maxThreadCostUsd: existing.maxThreadCostUsd }
                : {}),
            ...(req.dailyBudgetUsd !== undefined && Number.isFinite(req.dailyBudgetUsd)
              ? { dailyBudgetUsd: clampUsd(req.dailyBudgetUsd) }
              : existing.dailyBudgetUsd !== undefined
                ? { dailyBudgetUsd: existing.dailyBudgetUsd }
                : {}),
            planBeforeStart: req.planBeforeStart ?? existing.planBeforeStart ?? false,
            autoContinueOnLimitReset:
              req.autoContinueOnLimitReset ?? existing.autoContinueOnLimitReset ?? true,
            paused: req.paused ?? existing.paused ?? false,
            memoryDoc:
              req.memoryDoc !== undefined ? req.memoryDoc.slice(0, 32000) : (existing.memoryDoc ?? ""),
            memoryUpdatedAtMs:
              req.memoryDoc !== undefined ? now : (existing.memoryUpdatedAtMs ?? null),
            defaultTools:
              req.defaultTools !== undefined ? [...req.defaultTools] : [...existing.defaultTools],
            visibility: req.visibility ?? existing.visibility,
            ...(req.parentProjectId !== undefined
              ? (req.parentProjectId && req.parentProjectId.trim().length > 0
                ? { parentProjectId: req.parentProjectId.trim() }
                : {})
              : existing.parentProjectId !== undefined
                ? { parentProjectId: existing.parentProjectId }
                : {}),
            ...(req.trackedPaths !== undefined
              ? { trackedPaths: normalizeGlobs(req.trackedPaths) }
              : existing.trackedPaths !== undefined
                ? { trackedPaths: [...existing.trackedPaths] }
                : {}),
            ...(req.publicSummary !== undefined
              ? { publicSummary: req.publicSummary.trim().slice(0, 2000) }
              : existing.publicSummary !== undefined
                ? { publicSummary: existing.publicSummary }
                : {}),
            ...(req.license !== undefined
              ? { license: req.license.trim().slice(0, 80) }
              : existing.license !== undefined
                ? { license: existing.license }
                : {}),
            ...(req.issueQuery !== undefined
              ? { issueQuery: req.issueQuery }
              : existing.issueQuery !== undefined
                ? { issueQuery: existing.issueQuery }
                : {}),
            ...(req.dependencies !== undefined
              ? { dependencies: [...req.dependencies] }
              : existing.dependencies !== undefined
                ? { dependencies: [...existing.dependencies] }
                : {}),
            ...(req.publicMilestones !== undefined
              ? { publicMilestones: [...req.publicMilestones] }
              : existing.publicMilestones !== undefined
                ? { publicMilestones: [...existing.publicMilestones] }
                : {}),
            pinned: req.pinned ?? existing.pinned,
            archived: req.archived ?? existing.archived,
            updatedAtMs: now
          }
          projects.set(id, updated)
          return updated
        }

        const created: ProjectRecord = {
          id,
          accountId,
          teamId: requestedTeamId,
          name,
          slug: req.slug !== undefined && req.slug.trim().length > 0
            ? slugify(req.slug, "project")
            : slugify(name, "project"),
          ...(req.icon !== undefined && req.icon.trim().length > 0 ? { icon: req.icon.trim() } : {}),
          description: (req.description ?? "").trim(),
          goal: (req.goal ?? "").slice(0, 8000),
          githubRepo: primaryRepo,
          repos,
          instructions: (req.instructions ?? "").slice(0, 16000),
          coordinatorConversationId: req.coordinatorConversationId?.trim() || randomUUID(),
          defaultEnvironmentId: req.defaultEnvironmentId?.trim() || null,
          defaultModel: req.defaultModel?.trim() || null,
          coordinatorProviderAccountId: req.coordinatorProviderAccountId?.trim() || null,
          coordinatorModel: req.coordinatorModel?.trim() || null,
          coordinatorEffort: req.coordinatorEffort ?? "low",
          coordinatorHarness: req.coordinatorHarness ?? "auto",
          threadProviderAccountId: req.threadProviderAccountId?.trim() || null,
          threadModel: req.threadModel?.trim() || null,
          threadEffort: req.threadEffort ?? "medium",
          threadHarness: req.threadHarness ?? "auto",
          defaultExecutionTarget: req.defaultExecutionTarget ?? "auto",
          maxConcurrentThreads:
            req.maxConcurrentThreads !== undefined
              ? Math.max(1, Math.min(16, Math.floor(req.maxConcurrentThreads)))
              : 5,
          ...(req.allowedPathGlobs !== undefined
            ? { allowedPathGlobs: normalizeGlobs(req.allowedPathGlobs) }
            : {}),
          ...(req.forbiddenPathGlobs !== undefined
            ? { forbiddenPathGlobs: normalizeGlobs(req.forbiddenPathGlobs) }
            : {}),
          ...(req.maxFixIterationsPerPr !== undefined && Number.isFinite(req.maxFixIterationsPerPr)
            ? { maxFixIterationsPerPr: clampFixIterations(req.maxFixIterationsPerPr) }
            : {}),
          ...(req.maxThreadWallClockMs !== undefined && Number.isFinite(req.maxThreadWallClockMs)
            ? { maxThreadWallClockMs: clampWallClockMs(req.maxThreadWallClockMs) }
            : {}),
          ...(req.maxThreadCostUsd !== undefined && Number.isFinite(req.maxThreadCostUsd)
            ? { maxThreadCostUsd: clampUsd(req.maxThreadCostUsd) }
            : {}),
          ...(req.dailyBudgetUsd !== undefined && Number.isFinite(req.dailyBudgetUsd)
            ? { dailyBudgetUsd: clampUsd(req.dailyBudgetUsd) }
            : {}),
          planBeforeStart: req.planBeforeStart ?? false,
          autoContinueOnLimitReset: req.autoContinueOnLimitReset ?? true,
          paused: req.paused ?? false,
          memoryDoc: (req.memoryDoc ?? "").slice(0, 32000),
          memoryUpdatedAtMs: req.memoryDoc && req.memoryDoc.trim().length > 0 ? now : null,
          defaultTools: req.defaultTools ? [...req.defaultTools] : [],
          visibility: req.visibility ?? (requestedTeamId ? "team" : "private"),
          ...(req.parentProjectId && req.parentProjectId.trim().length > 0
            ? { parentProjectId: req.parentProjectId.trim() }
            : {}),
          ...(req.trackedPaths !== undefined
            ? { trackedPaths: normalizeGlobs(req.trackedPaths) }
            : {}),
          ...(req.publicSummary !== undefined && req.publicSummary.trim().length > 0
            ? { publicSummary: req.publicSummary.trim().slice(0, 2000) }
            : {}),
          ...(req.license !== undefined && req.license.trim().length > 0
            ? { license: req.license.trim().slice(0, 80) }
            : {}),
          ...(req.issueQuery !== undefined ? { issueQuery: req.issueQuery } : {}),
          ...(req.dependencies !== undefined ? { dependencies: [...req.dependencies] } : {}),
          ...(req.publicMilestones !== undefined ? { publicMilestones: [...req.publicMilestones] } : {}),
          pinned: req.pinned ?? false,
          archived: req.archived ?? false,
          createdByAccountId: accountId,
          createdAtMs: now,
          updatedAtMs: now
        }
        projects.set(id, created)
        return created
      })

    return TeamProjectStore.of({
      mode: "memory",
      listTeams: (accountId, email) =>
        Effect.sync(() => {
          if (email) recordActor(accountId, { email })
          const out: Array<TeamSummary> = []
          for (const m of members.values()) {
            if (m.accountId !== accountId) continue
            const team = teams.get(m.teamId)
            if (team && team.status !== "archived") {
              out.push(buildSummary(team, m.role))
            }
          }
          out.sort((a, b) => b.updatedAtMs - a.updatedAtMs || a.name.localeCompare(b.name))

          const normEmail = email ? normalizeEmail(email) : null
          const now = Date.now()
          const pendingInvitations: Array<TeamInvitationSummary> = []
          if (normEmail) {
            for (const inv of invitations.values()) {
              if (inv.email === normEmail && inv.status === "pending" && inv.expiresAtMs > now) {
                const team = teams.get(inv.teamId)
                pendingInvitations.push({
                  ...inv,
                  ...(team ? { teamName: team.name } : {})
                })
              }
            }
          }
          return { teams: out, pendingInvitations }
        }),

      getTeam: (accountId, teamId) =>
        Effect.sync(() => {
          const membership = members.get(memberKey(teamId, accountId))
          if (!membership) return null
          const team = teams.get(teamId)
          if (!team) return null
          const teamMembers = Array.from(members.values()).filter((m) => m.teamId === teamId)
          const now = Date.now()
          const teamInvites = Array.from(invitations.values()).filter(
            (inv) => inv.teamId === teamId && inv.status === "pending" && inv.expiresAtMs > now
          )
          return {
            team: buildSummary(team, membership.role),
            members: teamMembers,
            invitations: teamInvites,
            currentUserRole: membership.role
          }
        }),

      createTeam: (accountId, req, actor) =>
        Effect.gen(function*() {
          recordActor(accountId, actor)
          const name = req.name.trim()
          if (name.length === 0 || name.length > 80) {
            return yield* Effect.fail(
              new TeamProjectStoreError("Team name must be between 1 and 80 characters.", 400)
            )
          }
          const now = Date.now()
          const id = randomUUID()
          const baseSlug = slugify(name, "team")
          const conflict = Array.from(teams.values()).some((t) => t.slug === baseSlug)
          const slug = conflict ? `${baseSlug}-${id.slice(-6)}` : baseSlug
          const stored: StoredTeam = {
            id,
            name,
            slug,
            description: (req.description ?? "").trim(),
            visibility: req.visibility ?? "private",
            publicDescription: (req.publicDescription ?? "").trim().slice(0, 2000),
            publicLinks: req.publicLinks ? [...req.publicLinks] : [],
            plan: req.plan ?? "free",
            status: "active",
            ownerAccountId: accountId,
            defaultModel: req.settings?.defaultModel || null,
            defaultEnvironmentId: req.settings?.defaultEnvironmentId || null,
            allowGuestAccess: req.settings?.allowGuestAccess ?? false,
            ...(req.settings !== undefined ? { settings: req.settings } : {}),
            createdAtMs: now,
            updatedAtMs: now
          }
          teams.set(id, stored)
          members.set(memberKey(id, accountId), {
            teamId: id,
            accountId,
            role: "owner",
            email: actor?.email ? normalizeEmail(actor.email) : null,
            displayName: actor?.displayName?.trim() || null,
            joinedAtMs: now
          })
          return buildSummary(stored, "owner")
        }),

      updateTeam: (accountId, teamId, req) =>
        Effect.gen(function*() {
          const team = teams.get(teamId)
          if (!team) {
            return yield* Effect.fail(new TeamProjectStoreError("Team not found.", 404))
          }
          const membership = members.get(memberKey(teamId, accountId))
          if (!membership || !canManageTeamRole(membership.role)) {
            return yield* Effect.fail(
              new TeamProjectStoreError("Only team owners and admins can update team settings.", 403)
            )
          }
          let name = team.name
          if (req.name !== undefined) {
            const trimmed = req.name.trim()
            if (trimmed.length === 0 || trimmed.length > 80) {
              return yield* Effect.fail(
                new TeamProjectStoreError("Team name must be between 1 and 80 characters.", 400)
              )
            }
            name = trimmed
          }
          const updated: StoredTeam = {
            ...team,
            name,
            description: req.description !== undefined ? req.description.trim() : team.description,
            visibility: req.visibility ?? team.visibility,
            publicDescription:
              req.publicDescription !== undefined
                ? req.publicDescription.trim().slice(0, 2000)
                : team.publicDescription,
            publicLinks: req.publicLinks !== undefined ? [...req.publicLinks] : team.publicLinks,
            plan: req.plan ?? team.plan,
            status: req.status ?? team.status,
            defaultModel:
              req.settings?.defaultModel !== undefined
                ? (req.settings.defaultModel.trim() || null)
                : team.defaultModel,
            defaultEnvironmentId:
              req.settings?.defaultEnvironmentId !== undefined
                ? (req.settings.defaultEnvironmentId.trim() || null)
                : team.defaultEnvironmentId,
            allowGuestAccess: req.settings?.allowGuestAccess ?? team.allowGuestAccess,
            ...(req.settings !== undefined
              ? {
                  settings: {
                    ...(team.settings ?? {}),
                    ...req.settings
                  }
                }
              : team.settings !== undefined
                ? { settings: team.settings }
                : {}),
            updatedAtMs: Date.now()
          }
          teams.set(teamId, updated)
          return buildSummary(updated, membership.role)
        }),

      inviteMember: (accountId, teamId, req, resolvedTarget) =>
        Effect.gen(function*() {
          const team = teams.get(teamId)
          if (!team) {
            return yield* Effect.fail(new TeamProjectStoreError("Team not found.", 404))
          }
          const actor = members.get(memberKey(teamId, accountId))
          if (!actor || !canManageTeamRole(actor.role)) {
            return yield* Effect.fail(
              new TeamProjectStoreError("Only team owners and admins can invite members.", 403)
            )
          }
          if (!isValidEmail(req.email)) {
            return yield* Effect.fail(
              new TeamProjectStoreError("Enter a valid member email address.", 400)
            )
          }
          const email = normalizeEmail(req.email)
          const role: TeamRole = req.role ?? "member"
          if (role === "owner" && actor.role !== "owner") {
            return yield* Effect.fail(
              new TeamProjectStoreError("Only a team owner can grant the owner role.", 403)
            )
          }
          const now = Date.now()
          const known =
            resolvedTarget !== undefined
              ? { accountId: resolvedTarget.accountId, displayName: resolvedTarget.displayName ?? null }
              : knownEmails.get(email)
          if (known) {
            if (members.has(memberKey(teamId, known.accountId))) {
              return yield* Effect.fail(
                new TeamProjectStoreError(`${email} is already a member of this team.`, 400)
              )
            }
            const added: TeamMemberSummary = {
              teamId,
              accountId: known.accountId,
              role,
              email,
              displayName: known.displayName,
              joinedAtMs: now
            }
            members.set(memberKey(teamId, known.accountId), added)
            teams.set(teamId, { ...team, updatedAtMs: now })
            return { kind: "added", member: added, invitation: null }
          }

          for (const existing of invitations.values()) {
            if (
              existing.teamId === teamId &&
              existing.email === email &&
              existing.status === "pending" &&
              existing.expiresAtMs > now
            ) {
              const refreshed: TeamInvitationSummary = {
                ...existing,
                role,
                expiresAtMs: now + INVITATION_TTL_MS
              }
              invitations.set(existing.id, refreshed)
              return { kind: "invited", member: null, invitation: refreshed }
            }
          }

          const inviteId = randomUUID()
          const inv: TeamInvitationSummary = {
            id: inviteId,
            teamId,
            teamName: team.name,
            email,
            role,
            invitedByAccountId: accountId,
            status: "pending",
            createdAtMs: now,
            expiresAtMs: now + INVITATION_TTL_MS,
            acceptedAtMs: null
          }
          invitations.set(inviteId, inv)
          return { kind: "invited", member: null, invitation: inv }
        }),

      acceptInvitation: (accountId, inviteId, actor) =>
        Effect.gen(function*() {
          recordActor(accountId, actor)
          const inv = invitations.get(inviteId)
          if (!inv) {
            return yield* Effect.fail(new TeamProjectStoreError("Invitation not found.", 404))
          }
          const now = Date.now()
          if (inv.status !== "pending" || inv.expiresAtMs <= now) {
            return yield* Effect.fail(
              new TeamProjectStoreError("This invitation is expired or no longer pending.", 400)
            )
          }
          if (actor?.email && normalizeEmail(actor.email) !== inv.email) {
            return yield* Effect.fail(
              new TeamProjectStoreError("This invitation is addressed to a different email.", 403)
            )
          }
          const existing = members.get(memberKey(inv.teamId, accountId))
          if (!existing) {
            members.set(memberKey(inv.teamId, accountId), {
              teamId: inv.teamId,
              accountId,
              role: inv.role,
              email: inv.email,
              displayName: actor?.displayName?.trim() || null,
              joinedAtMs: now
            })
          }
          invitations.set(inviteId, { ...inv, status: "accepted", acceptedAtMs: now })
          const team = teams.get(inv.teamId)
          if (!team) {
            return yield* Effect.fail(new TeamProjectStoreError("Team not found.", 404))
          }
          return buildSummary(team, existing?.role ?? inv.role)
        }),

      revokeInvitation: (accountId, inviteId) =>
        Effect.gen(function*() {
          const inv = invitations.get(inviteId)
          if (!inv) {
            return yield* Effect.fail(new TeamProjectStoreError("Invitation not found.", 404))
          }
          const actor = members.get(memberKey(inv.teamId, accountId))
          if (!actor || !canManageTeamRole(actor.role)) {
            return yield* Effect.fail(
              new TeamProjectStoreError("Only team owners and admins can revoke invitations.", 403)
            )
          }
          invitations.set(inviteId, { ...inv, status: "revoked" })
          return true
        }),

      updateMemberRole: (accountId, teamId, memberAccountId, role) =>
        Effect.gen(function*() {
          const actor = members.get(memberKey(teamId, accountId))
          if (!actor || !canManageTeamRole(actor.role)) {
            return yield* Effect.fail(
              new TeamProjectStoreError("Only team owners and admins can change member roles.", 403)
            )
          }
          const target = members.get(memberKey(teamId, memberAccountId))
          if (!target) {
            return yield* Effect.fail(new TeamProjectStoreError("Team member not found.", 404))
          }
          if ((target.role === "owner" || role === "owner") && actor.role !== "owner") {
            return yield* Effect.fail(
              new TeamProjectStoreError("Only a team owner can promote or demote an owner.", 403)
            )
          }
          if (target.role === "owner" && role !== "owner") {
            const ownerCount = Array.from(members.values()).filter(
              (m) => m.teamId === teamId && m.role === "owner"
            ).length
            if (ownerCount <= 1) {
              return yield* Effect.fail(
                new TeamProjectStoreError("Cannot demote the last owner of a team.", 400)
              )
            }
          }
          const updated: TeamMemberSummary = { ...target, role }
          members.set(memberKey(teamId, memberAccountId), updated)
          return updated
        }),

      removeMember: (accountId, teamId, memberAccountId) =>
        Effect.gen(function*() {
          const actor = members.get(memberKey(teamId, accountId))
          if (!actor) {
            return yield* Effect.fail(new TeamProjectStoreError("Not a member of this team.", 403))
          }
          const isSelf = accountId === memberAccountId
          if (!isSelf && !canManageTeamRole(actor.role)) {
            return yield* Effect.fail(
              new TeamProjectStoreError("Only team owners and admins can remove other members.", 403)
            )
          }
          const target = members.get(memberKey(teamId, memberAccountId))
          if (!target) {
            return yield* Effect.fail(new TeamProjectStoreError("Team member not found.", 404))
          }
          if (target.role === "owner") {
            if (!isSelf && actor.role !== "owner") {
              return yield* Effect.fail(
                new TeamProjectStoreError("Only an owner can remove another owner.", 403)
              )
            }
            const ownerCount = Array.from(members.values()).filter(
              (m) => m.teamId === teamId && m.role === "owner"
            ).length
            if (ownerCount <= 1) {
              return yield* Effect.fail(
                new TeamProjectStoreError("Cannot remove the last owner of a team.", 400)
              )
            }
          }
          members.delete(memberKey(teamId, memberAccountId))
          return true
        }),

      listProjects: (accountId, opts) =>
        Effect.sync(() => {
          const teamId = opts?.teamId?.trim() || null
          const includeArchived = opts?.includeArchived === true
          if (teamId !== null) {
            if (!members.has(memberKey(teamId, accountId))) return []
            return Array.from(projects.values())
              .filter((p) => p.teamId === teamId && (includeArchived || !p.archived))
              .sort((a, b) => {
                if (a.pinned !== b.pinned) return a.pinned ? -1 : 1
                return b.updatedAtMs - a.updatedAtMs
              })
          }
          return Array.from(projects.values())
            .filter(
              (p) => p.accountId === accountId && p.teamId === null && (includeArchived || !p.archived)
            )
            .sort((a, b) => {
              if (a.pinned !== b.pinned) return a.pinned ? -1 : 1
              return b.updatedAtMs - a.updatedAtMs
            })
        }),

      getProject: (accountId, projectId) =>
        Effect.sync(() => findAccessibleProject(accountId, projectId).project),

      upsertProject: upsertProjectImpl,

      patchProject: (accountId, projectId, req) =>
        Effect.gen(function*() {
          const existing = findAccessibleProject(accountId, projectId).project
          if (!existing) {
            return yield* Effect.fail(new TeamProjectStoreError("Project not found.", 404))
          }
          const hasNonArchiveFields =
            req.name !== undefined ||
            req.icon !== undefined ||
            req.description !== undefined ||
            req.goal !== undefined ||
            req.githubRepo !== undefined ||
            req.repos !== undefined ||
            req.instructions !== undefined ||
            req.coordinatorConversationId !== undefined ||
            req.defaultEnvironmentId !== undefined ||
            req.defaultModel !== undefined ||
            req.coordinatorProviderAccountId !== undefined ||
            req.coordinatorModel !== undefined ||
            req.coordinatorEffort !== undefined ||
            req.coordinatorHarness !== undefined ||
            req.threadProviderAccountId !== undefined ||
            req.threadModel !== undefined ||
            req.threadEffort !== undefined ||
            req.threadHarness !== undefined ||
            req.defaultExecutionTarget !== undefined ||
            req.maxConcurrentThreads !== undefined ||
            req.allowedPathGlobs !== undefined ||
            req.forbiddenPathGlobs !== undefined ||
            req.maxFixIterationsPerPr !== undefined ||
            req.maxThreadWallClockMs !== undefined ||
            req.maxThreadCostUsd !== undefined ||
            req.dailyBudgetUsd !== undefined ||
            req.planBeforeStart !== undefined ||
            req.autoContinueOnLimitReset !== undefined ||
            req.paused !== undefined ||
            req.memoryDoc !== undefined ||
            req.defaultTools !== undefined ||
            req.visibility !== undefined ||
            req.slug !== undefined ||
            req.parentProjectId !== undefined ||
            req.trackedPaths !== undefined ||
            req.publicSummary !== undefined ||
            req.license !== undefined ||
            req.issueQuery !== undefined ||
            req.dependencies !== undefined ||
            req.publicMilestones !== undefined ||
            req.pinned !== undefined
          if (req.archived !== undefined && !hasNonArchiveFields) {
            const access = findAccessibleProject(accountId, projectId)
            if (!access.role || !canWriteTeamRole(access.role)) {
              return yield* Effect.fail(
                new TeamProjectStoreError("Not authorized to archive this project.", 403)
              )
            }
            const next: ProjectRecord = { ...existing, archived: req.archived, updatedAtMs: Date.now() }
            projects.set(projectId, next)
            return next
          }
          return yield* upsertProjectImpl(accountId, {
            id: existing.id,
            teamId: existing.teamId,
            name: req.name ?? existing.name,
            ...(req.icon !== undefined ? { icon: req.icon } : existing.icon !== undefined ? { icon: existing.icon } : {}),
            description: req.description ?? existing.description,
            ...(req.goal !== undefined ? { goal: req.goal } : existing.goal !== undefined ? { goal: existing.goal } : {}),
            githubRepo: req.githubRepo ?? existing.githubRepo,
            repos: req.repos ?? existing.repos,
            instructions: req.instructions ?? existing.instructions,
            coordinatorConversationId:
              req.coordinatorConversationId !== undefined
                ? req.coordinatorConversationId
                : (existing.coordinatorConversationId ?? null),
            defaultEnvironmentId:
              req.defaultEnvironmentId !== undefined
                ? req.defaultEnvironmentId
                : existing.defaultEnvironmentId,
            defaultModel:
              req.defaultModel !== undefined ? req.defaultModel : existing.defaultModel,
            coordinatorProviderAccountId:
              req.coordinatorProviderAccountId !== undefined
                ? req.coordinatorProviderAccountId
                : (existing.coordinatorProviderAccountId ?? null),
            coordinatorModel:
              req.coordinatorModel !== undefined
                ? req.coordinatorModel
                : (existing.coordinatorModel ?? null),
            ...(req.coordinatorEffort !== undefined
              ? { coordinatorEffort: req.coordinatorEffort }
              : existing.coordinatorEffort !== undefined
                ? { coordinatorEffort: existing.coordinatorEffort }
                : {}),
            ...(req.coordinatorHarness !== undefined
              ? { coordinatorHarness: req.coordinatorHarness }
              : existing.coordinatorHarness !== undefined
                ? { coordinatorHarness: existing.coordinatorHarness }
                : {}),
            threadProviderAccountId:
              req.threadProviderAccountId !== undefined
                ? req.threadProviderAccountId
                : (existing.threadProviderAccountId ?? null),
            threadModel:
              req.threadModel !== undefined ? req.threadModel : (existing.threadModel ?? null),
            ...(req.threadEffort !== undefined
              ? { threadEffort: req.threadEffort }
              : existing.threadEffort !== undefined
                ? { threadEffort: existing.threadEffort }
                : {}),
            ...(req.threadHarness !== undefined
              ? { threadHarness: req.threadHarness }
              : existing.threadHarness !== undefined
                ? { threadHarness: existing.threadHarness }
                : {}),
            ...(req.defaultExecutionTarget !== undefined
              ? { defaultExecutionTarget: req.defaultExecutionTarget }
              : existing.defaultExecutionTarget !== undefined
                ? { defaultExecutionTarget: existing.defaultExecutionTarget }
                : {}),
            ...(req.maxConcurrentThreads !== undefined
              ? { maxConcurrentThreads: req.maxConcurrentThreads }
              : existing.maxConcurrentThreads !== undefined
                ? { maxConcurrentThreads: existing.maxConcurrentThreads }
                : {}),
            ...(req.allowedPathGlobs !== undefined
              ? { allowedPathGlobs: req.allowedPathGlobs }
              : existing.allowedPathGlobs !== undefined
                ? { allowedPathGlobs: existing.allowedPathGlobs }
                : {}),
            ...(req.forbiddenPathGlobs !== undefined
              ? { forbiddenPathGlobs: req.forbiddenPathGlobs }
              : existing.forbiddenPathGlobs !== undefined
                ? { forbiddenPathGlobs: existing.forbiddenPathGlobs }
                : {}),
            ...(req.maxFixIterationsPerPr !== undefined
              ? { maxFixIterationsPerPr: req.maxFixIterationsPerPr }
              : existing.maxFixIterationsPerPr !== undefined
                ? { maxFixIterationsPerPr: existing.maxFixIterationsPerPr }
                : {}),
            ...(req.maxThreadWallClockMs !== undefined
              ? { maxThreadWallClockMs: req.maxThreadWallClockMs }
              : existing.maxThreadWallClockMs !== undefined
                ? { maxThreadWallClockMs: existing.maxThreadWallClockMs }
                : {}),
            ...(req.maxThreadCostUsd !== undefined
              ? { maxThreadCostUsd: req.maxThreadCostUsd }
              : existing.maxThreadCostUsd !== undefined
                ? { maxThreadCostUsd: existing.maxThreadCostUsd }
                : {}),
            ...(req.dailyBudgetUsd !== undefined
              ? { dailyBudgetUsd: req.dailyBudgetUsd }
              : existing.dailyBudgetUsd !== undefined
                ? { dailyBudgetUsd: existing.dailyBudgetUsd }
                : {}),
            ...(req.planBeforeStart !== undefined
              ? { planBeforeStart: req.planBeforeStart }
              : existing.planBeforeStart !== undefined
                ? { planBeforeStart: existing.planBeforeStart }
                : {}),
            ...(req.autoContinueOnLimitReset !== undefined
              ? { autoContinueOnLimitReset: req.autoContinueOnLimitReset }
              : existing.autoContinueOnLimitReset !== undefined
                ? { autoContinueOnLimitReset: existing.autoContinueOnLimitReset }
                : {}),
            ...(req.paused !== undefined
              ? { paused: req.paused }
              : existing.paused !== undefined
                ? { paused: existing.paused }
                : {}),
            ...(req.memoryDoc !== undefined ? { memoryDoc: req.memoryDoc } : {}),
            defaultTools: req.defaultTools ?? existing.defaultTools,
            visibility: req.visibility ?? existing.visibility,
            ...(req.slug !== undefined ? { slug: req.slug } : { slug: existing.slug }),
            ...(req.parentProjectId !== undefined
              ? { parentProjectId: req.parentProjectId }
              : existing.parentProjectId !== undefined
                ? { parentProjectId: existing.parentProjectId }
                : {}),
            ...(req.trackedPaths !== undefined
              ? { trackedPaths: req.trackedPaths }
              : existing.trackedPaths !== undefined
                ? { trackedPaths: existing.trackedPaths }
                : {}),
            ...(req.publicSummary !== undefined
              ? { publicSummary: req.publicSummary }
              : existing.publicSummary !== undefined
                ? { publicSummary: existing.publicSummary }
                : {}),
            ...(req.license !== undefined
              ? { license: req.license }
              : existing.license !== undefined
                ? { license: existing.license }
                : {}),
            ...(req.issueQuery !== undefined
              ? { issueQuery: req.issueQuery }
              : existing.issueQuery !== undefined
                ? { issueQuery: existing.issueQuery }
                : {}),
            ...(req.dependencies !== undefined
              ? { dependencies: req.dependencies }
              : existing.dependencies !== undefined
                ? { dependencies: existing.dependencies }
                : {}),
            ...(req.publicMilestones !== undefined
              ? { publicMilestones: req.publicMilestones }
              : existing.publicMilestones !== undefined
                ? { publicMilestones: existing.publicMilestones }
                : {}),
            pinned: req.pinned ?? existing.pinned,
            archived: req.archived ?? existing.archived
          })
        }),

      setProjectArchived: (accountId, projectId, archived) =>
        Effect.gen(function*() {
          const access = findAccessibleProject(accountId, projectId)
          if (!access.project) {
            return yield* Effect.fail(new TeamProjectStoreError("Project not found.", 404))
          }
          if (!access.role || !canWriteTeamRole(access.role)) {
            return yield* Effect.fail(
              new TeamProjectStoreError("Not authorized to archive this project.", 403)
            )
          }
          const updated: ProjectRecord = {
            ...access.project,
            archived,
            updatedAtMs: Date.now()
          }
          projects.set(projectId, updated)
          return updated
        }),

      removeProject: (accountId, projectId) =>
        Effect.gen(function*() {
          const access = findAccessibleProject(accountId, projectId)
          if (!access.project) {
            return yield* Effect.fail(new TeamProjectStoreError("Project not found.", 404))
          }
          if (!access.role || !canWriteTeamRole(access.role)) {
            return yield* Effect.fail(
              new TeamProjectStoreError("Not authorized to delete this project.", 403)
            )
          }
          return projects.delete(projectId)
        }),

      listPublicTeams: () =>
        Effect.sync(() => {
          const out: Array<PublicTeamProjection> = []
          for (const team of teams.values()) {
            if (team.status !== "active" || team.visibility !== "public") continue
            let publicProjectCount = 0
            for (const p of projects.values()) {
              if (p.teamId === team.id && !p.archived && p.visibility === "public") {
                publicProjectCount += 1
              }
            }
            out.push({
              id: team.id,
              slug: team.slug,
              name: team.name,
              description: team.description,
              publicDescription: team.publicDescription || team.description,
              publicLinks: [...team.publicLinks],
              publicProjectCount,
              createdAtMs: team.createdAtMs,
              updatedAtMs: team.updatedAtMs
            })
          }
          out.sort((a, b) => b.updatedAtMs - a.updatedAtMs || a.name.localeCompare(b.name))
          return out
        }),

      getPublicTeamBySlug: (slug) =>
        Effect.sync(() => {
          const norm = slug.trim().toLowerCase()
          for (const team of teams.values()) {
            if (team.status !== "active" || team.visibility !== "public") continue
            if (team.slug.toLowerCase() !== norm) continue
            let publicProjectCount = 0
            for (const p of projects.values()) {
              if (p.teamId === team.id && !p.archived && p.visibility === "public") {
                publicProjectCount += 1
              }
            }
            return {
              id: team.id,
              slug: team.slug,
              name: team.name,
              description: team.description,
              publicDescription: team.publicDescription || team.description,
              publicLinks: [...team.publicLinks],
              publicProjectCount,
              createdAtMs: team.createdAtMs,
              updatedAtMs: team.updatedAtMs
            }
          }
          return null
        }),

      listPublicProjects: (teamSlug) =>
        Effect.sync(() => {
          const normTeam = teamSlug?.trim().toLowerCase() || null
          const publicTeamsById = new Map<string, StoredTeam>()
          for (const team of teams.values()) {
            if (team.status !== "active" || team.visibility !== "public") continue
            if (normTeam !== null && team.slug.toLowerCase() !== normTeam) continue
            publicTeamsById.set(team.id, team)
          }
          const out: Array<PublicProjectProjection> = []
          for (const p of projects.values()) {
            if (p.archived || p.visibility !== "public" || !p.teamId) continue
            const team = publicTeamsById.get(p.teamId)
            if (!team) continue
            out.push({
              id: p.id,
              teamId: team.id,
              teamSlug: team.slug,
              teamName: team.name,
              parentProjectId: p.parentProjectId ?? null,
              name: p.name,
              slug: p.slug,
              ...(p.icon !== undefined ? { icon: p.icon } : {}),
              description: p.description,
              publicSummary: p.publicSummary ?? p.description,
              goal: p.goal ?? "",
              githubRepo: p.githubRepo,
              repos: [...p.repos],
              trackedPaths: p.trackedPaths ? [...p.trackedPaths] : p.allowedPathGlobs ? [...p.allowedPathGlobs] : [],
              license: p.license ?? "Apache-2.0",
              ...(p.issueQuery !== undefined ? { issueQuery: p.issueQuery } : {}),
              dependencies: p.dependencies ? [...p.dependencies] : [],
              publicMilestones: p.publicMilestones ? [...p.publicMilestones] : [],
              memoryDoc: p.memoryDoc ?? "",
              updatedAtMs: p.updatedAtMs,
              createdAtMs: p.createdAtMs
            })
          }
          out.sort((a, b) => b.updatedAtMs - a.updatedAtMs || a.name.localeCompare(b.name))
          return out
        }),

      getPublicProjectBySlug: (teamSlug, projectSlug) =>
        Effect.sync(() => {
          const normTeam = teamSlug.trim().toLowerCase()
          const normProject = projectSlug.trim().toLowerCase()
          let matchedTeam: StoredTeam | null = null
          for (const team of teams.values()) {
            if (team.status === "active" && team.visibility === "public" && team.slug.toLowerCase() === normTeam) {
              matchedTeam = team
              break
            }
          }
          if (!matchedTeam) return null
          for (const p of projects.values()) {
            if (p.teamId !== matchedTeam.id || p.archived || p.visibility !== "public") continue
            if (p.slug.toLowerCase() !== normProject) continue
            return {
              id: p.id,
              teamId: matchedTeam.id,
              teamSlug: matchedTeam.slug,
              teamName: matchedTeam.name,
              parentProjectId: p.parentProjectId ?? null,
              name: p.name,
              slug: p.slug,
              ...(p.icon !== undefined ? { icon: p.icon } : {}),
              description: p.description,
              publicSummary: p.publicSummary ?? p.description,
              goal: p.goal ?? "",
              githubRepo: p.githubRepo,
              repos: [...p.repos],
              trackedPaths: p.trackedPaths ? [...p.trackedPaths] : p.allowedPathGlobs ? [...p.allowedPathGlobs] : [],
              license: p.license ?? "Apache-2.0",
              ...(p.issueQuery !== undefined ? { issueQuery: p.issueQuery } : {}),
              dependencies: p.dependencies ? [...p.dependencies] : [],
              publicMilestones: p.publicMilestones ? [...p.publicMilestones] : [],
              memoryDoc: p.memoryDoc ?? "",
              updatedAtMs: p.updatedAtMs,
              createdAtMs: p.createdAtMs
            }
          }
          return null
        })
    })
  }

  static readonly layerMemory = Layer.sync(TeamProjectStore, () =>
    TeamProjectStore.makeMemory()
  )

  static readonly makeConvex = (client: ConvexAdminClientApi): TeamProjectStoreApi => {
    const getProjectConvex = (accountId: string, projectId: string) =>
      client
        .query<ConvexProjectDoc | null>("projects:getInternal", {
          accountId,
          projectId
        })
        .pipe(
          Effect.map((doc) => (doc ? mapConvexProjectDoc(doc) : null)),
          Effect.mapError(mapConvexError)
        )

    const upsertProjectConvex = (accountId: string, req: UpsertProjectRequest) =>
      client
        .mutation<ConvexProjectDoc>("projects:upsertInternal", {
          accountId,
          ...((req.id ?? req.projectId) ? { projectId: (req.id ?? req.projectId)! } : {}),
          ...(req.teamId ? { teamId: req.teamId } : {}),
          name: req.name,
          ...(req.icon !== undefined ? { icon: req.icon } : {}),
          ...(req.description !== undefined ? { description: req.description } : {}),
          ...(req.goal !== undefined ? { goal: req.goal } : {}),
          ...(req.githubRepo !== undefined ? { githubRepo: req.githubRepo } : {}),
          ...(req.repos !== undefined ? { repos: [...req.repos] } : {}),
          ...(req.instructions !== undefined ? { instructions: req.instructions } : {}),
          ...(req.coordinatorConversationId !== undefined && req.coordinatorConversationId !== null
            ? { coordinatorConversationId: req.coordinatorConversationId }
            : {}),
          ...(req.defaultEnvironmentId !== undefined && req.defaultEnvironmentId !== null
            ? { defaultEnvironmentId: req.defaultEnvironmentId }
            : {}),
          ...(req.defaultModel !== undefined && req.defaultModel !== null
            ? { defaultModel: req.defaultModel }
            : {}),
          ...(req.coordinatorProviderAccountId !== undefined
            ? { coordinatorProviderAccountId: req.coordinatorProviderAccountId ?? "" }
            : {}),
          ...(req.coordinatorModel !== undefined && req.coordinatorModel !== null
            ? { coordinatorModel: req.coordinatorModel }
            : {}),
          ...(req.coordinatorEffort !== undefined ? { coordinatorEffort: req.coordinatorEffort } : {}),
          ...(req.coordinatorHarness !== undefined
            ? { coordinatorHarness: req.coordinatorHarness }
            : {}),
          ...(req.threadProviderAccountId !== undefined
            ? { threadProviderAccountId: req.threadProviderAccountId ?? "" }
            : {}),
          ...(req.threadModel !== undefined && req.threadModel !== null
            ? { threadModel: req.threadModel }
            : {}),
          ...(req.threadEffort !== undefined ? { threadEffort: req.threadEffort } : {}),
          ...(req.threadHarness !== undefined ? { threadHarness: req.threadHarness } : {}),
          ...(req.defaultExecutionTarget !== undefined
            ? { defaultExecutionTarget: req.defaultExecutionTarget }
            : {}),
          ...(req.maxConcurrentThreads !== undefined
            ? { maxConcurrentThreads: req.maxConcurrentThreads }
            : {}),
          ...(req.allowedPathGlobs !== undefined
            ? { allowedPathGlobs: [...req.allowedPathGlobs] }
            : {}),
          ...(req.forbiddenPathGlobs !== undefined
            ? { forbiddenPathGlobs: [...req.forbiddenPathGlobs] }
            : {}),
          ...(req.maxFixIterationsPerPr !== undefined
            ? { maxFixIterationsPerPr: req.maxFixIterationsPerPr }
            : {}),
          ...(req.maxThreadWallClockMs !== undefined
            ? { maxThreadWallClockMs: req.maxThreadWallClockMs }
            : {}),
          ...(req.maxThreadCostUsd !== undefined
            ? { maxThreadCostUsd: req.maxThreadCostUsd }
            : {}),
          ...(req.dailyBudgetUsd !== undefined
            ? { dailyBudgetUsd: req.dailyBudgetUsd }
            : {}),
          ...(req.planBeforeStart !== undefined ? { planBeforeStart: req.planBeforeStart } : {}),
          ...(req.autoContinueOnLimitReset !== undefined
            ? { autoContinueOnLimitReset: req.autoContinueOnLimitReset }
            : {}),
          ...(req.paused !== undefined ? { paused: req.paused } : {}),
          ...(req.memoryDoc !== undefined ? { memoryDoc: req.memoryDoc } : {}),
          ...(req.defaultTools !== undefined ? { defaultTools: [...req.defaultTools] } : {}),
          ...(req.visibility !== undefined ? { visibility: req.visibility } : {}),
          ...(req.slug !== undefined ? { slug: req.slug } : {}),
          ...(req.parentProjectId !== undefined && req.parentProjectId !== null
            ? { parentProjectId: req.parentProjectId }
            : {}),
          ...(req.trackedPaths !== undefined ? { trackedPaths: [...req.trackedPaths] } : {}),
          ...(req.publicSummary !== undefined ? { publicSummary: req.publicSummary } : {}),
          ...(req.license !== undefined ? { license: req.license } : {}),
          ...(req.issueQuery !== undefined ? { issueQuery: req.issueQuery } : {}),
          ...(req.dependencies !== undefined ? { dependencies: [...req.dependencies] } : {}),
          ...(req.publicMilestones !== undefined ? { publicMilestones: [...req.publicMilestones] } : {}),
          ...(req.pinned !== undefined ? { pinned: req.pinned } : {}),
          ...(req.archived !== undefined ? { archived: req.archived } : {})
        })
        .pipe(Effect.map(mapConvexProjectDoc), Effect.mapError(mapConvexError))

    const setProjectArchivedConvex = (accountId: string, projectId: string, archived: boolean) =>
      client
        .mutation<ConvexProjectDoc>("projects:setArchivedInternal", {
          accountId,
          projectId,
          archived
        })
        .pipe(Effect.map(mapConvexProjectDoc), Effect.mapError(mapConvexError))

    return TeamProjectStore.of({
      mode: "convex",
      listTeams: (accountId, email) =>
        client
          .query<TeamsListResponse>("teams:listInternal", {
            accountId,
            ...(email !== undefined ? { email } : {})
          })
          .pipe(Effect.mapError(mapConvexError)),

      getTeam: (accountId, teamId) =>
        client
          .query<TeamDetails | null>("teams:getInternal", {
            accountId,
            teamId
          })
          .pipe(Effect.mapError(mapConvexError)),

      createTeam: (accountId, req, actor) =>
        client
          .mutation<TeamSummary>("teams:createInternal", {
            accountId,
            ...(actor?.email !== undefined ? { email: actor.email } : {}),
            ...(actor?.displayName !== undefined ? { displayName: actor.displayName } : {}),
            name: req.name,
            ...(req.description !== undefined ? { description: req.description } : {}),
            ...(req.visibility !== undefined ? { visibility: req.visibility } : {}),
            ...(req.publicDescription !== undefined ? { publicDescription: req.publicDescription } : {}),
            ...(req.publicLinks !== undefined ? { publicLinks: [...req.publicLinks] } : {}),
            ...(req.plan !== undefined ? { plan: req.plan } : {}),
            ...(req.settings !== undefined ? { settings: req.settings } : {})
          })
          .pipe(Effect.mapError(mapConvexError)),

      updateTeam: (accountId, teamId, req) =>
        client
          .mutation<TeamSummary>("teams:updateInternal", {
            accountId,
            teamId,
            ...(req.name !== undefined ? { name: req.name } : {}),
            ...(req.description !== undefined ? { description: req.description } : {}),
            ...(req.visibility !== undefined ? { visibility: req.visibility } : {}),
            ...(req.publicDescription !== undefined ? { publicDescription: req.publicDescription } : {}),
            ...(req.publicLinks !== undefined ? { publicLinks: [...req.publicLinks] } : {}),
            ...(req.plan !== undefined ? { plan: req.plan } : {}),
            ...(req.status !== undefined ? { status: req.status } : {}),
            ...(req.settings !== undefined ? { settings: req.settings } : {})
          })
          .pipe(Effect.mapError(mapConvexError)),

      inviteMember: (accountId, teamId, req, resolvedTarget) =>
        client
          .mutation<InviteTeamMemberResponse>("teams:inviteMemberInternal", {
            accountId,
            teamId,
            email: req.email,
            ...(req.role !== undefined ? { role: req.role } : {}),
            ...(resolvedTarget?.accountId ? { targetAccountId: resolvedTarget.accountId } : {}),
            ...(resolvedTarget?.displayName ? { targetDisplayName: resolvedTarget.displayName } : {})
          })
          .pipe(Effect.mapError(mapConvexError)),

      acceptInvitation: (accountId, inviteId, actor) =>
        client
          .mutation<TeamSummary>("teams:acceptInvitationInternal", {
            accountId,
            ...(actor?.email !== undefined ? { email: actor.email } : {}),
            ...(actor?.displayName !== undefined ? { displayName: actor.displayName } : {}),
            inviteId
          })
          .pipe(Effect.mapError(mapConvexError)),

      revokeInvitation: (accountId, inviteId) =>
        client
          .mutation<boolean>("teams:revokeInvitationInternal", {
            accountId,
            inviteId
          })
          .pipe(Effect.mapError(mapConvexError)),

      updateMemberRole: (accountId, teamId, memberAccountId, role) =>
        client
          .mutation<TeamMemberSummary>("teams:updateMemberRoleInternal", {
            accountId,
            teamId,
            memberAccountId,
            role
          })
          .pipe(Effect.mapError(mapConvexError)),

      removeMember: (accountId, teamId, memberAccountId) =>
        client
          .mutation<boolean>("teams:removeMemberInternal", {
            accountId,
            teamId,
            memberAccountId
          })
          .pipe(Effect.mapError(mapConvexError)),

      listProjects: (accountId, opts) =>
        client
          .query<ReadonlyArray<ConvexProjectDoc>>("projects:listInternal", {
            accountId,
            ...(opts?.teamId !== undefined && opts.teamId.length > 0 ? { teamId: opts.teamId } : {}),
            ...(opts?.includeArchived !== undefined ? { includeArchived: opts.includeArchived } : {})
          })
          .pipe(
            Effect.map((docs) => docs.map(mapConvexProjectDoc)),
            Effect.mapError(mapConvexError)
          ),

      getProject: getProjectConvex,

      upsertProject: upsertProjectConvex,

      patchProject: (accountId, projectId, req) =>
        Effect.gen(function*() {
          const existing = yield* getProjectConvex(accountId, projectId)
          if (!existing) {
            return yield* Effect.fail(new TeamProjectStoreError("Project not found.", 404))
          }
          const hasNonArchiveFields =
            req.name !== undefined ||
            req.icon !== undefined ||
            req.description !== undefined ||
            req.goal !== undefined ||
            req.githubRepo !== undefined ||
            req.repos !== undefined ||
            req.instructions !== undefined ||
            req.coordinatorConversationId !== undefined ||
            req.defaultEnvironmentId !== undefined ||
            req.defaultModel !== undefined ||
            req.coordinatorProviderAccountId !== undefined ||
            req.coordinatorModel !== undefined ||
            req.coordinatorEffort !== undefined ||
            req.coordinatorHarness !== undefined ||
            req.threadProviderAccountId !== undefined ||
            req.threadModel !== undefined ||
            req.threadEffort !== undefined ||
            req.threadHarness !== undefined ||
            req.defaultExecutionTarget !== undefined ||
            req.maxConcurrentThreads !== undefined ||
            req.allowedPathGlobs !== undefined ||
            req.forbiddenPathGlobs !== undefined ||
            req.maxFixIterationsPerPr !== undefined ||
            req.maxThreadWallClockMs !== undefined ||
            req.maxThreadCostUsd !== undefined ||
            req.dailyBudgetUsd !== undefined ||
            req.planBeforeStart !== undefined ||
            req.autoContinueOnLimitReset !== undefined ||
            req.paused !== undefined ||
            req.memoryDoc !== undefined ||
            req.defaultTools !== undefined ||
            req.visibility !== undefined ||
            req.slug !== undefined ||
            req.parentProjectId !== undefined ||
            req.trackedPaths !== undefined ||
            req.publicSummary !== undefined ||
            req.license !== undefined ||
            req.issueQuery !== undefined ||
            req.dependencies !== undefined ||
            req.publicMilestones !== undefined ||
            req.pinned !== undefined
          if (req.archived !== undefined && !hasNonArchiveFields) {
            return yield* setProjectArchivedConvex(accountId, projectId, req.archived)
          }
          return yield* upsertProjectConvex(accountId, {
            id: existing.id,
            teamId: existing.teamId,
            name: req.name ?? existing.name,
            ...(req.icon !== undefined ? { icon: req.icon } : existing.icon !== undefined ? { icon: existing.icon } : {}),
            description: req.description ?? existing.description,
            ...(req.goal !== undefined ? { goal: req.goal } : existing.goal !== undefined ? { goal: existing.goal } : {}),
            githubRepo: req.githubRepo ?? existing.githubRepo,
            repos: req.repos ?? existing.repos,
            instructions: req.instructions ?? existing.instructions,
            coordinatorConversationId:
              req.coordinatorConversationId !== undefined
                ? req.coordinatorConversationId
                : (existing.coordinatorConversationId ?? null),
            defaultEnvironmentId:
              req.defaultEnvironmentId !== undefined
                ? req.defaultEnvironmentId
                : existing.defaultEnvironmentId,
            defaultModel:
              req.defaultModel !== undefined ? req.defaultModel : existing.defaultModel,
            coordinatorProviderAccountId:
              req.coordinatorProviderAccountId !== undefined
                ? req.coordinatorProviderAccountId
                : (existing.coordinatorProviderAccountId ?? null),
            coordinatorModel:
              req.coordinatorModel !== undefined
                ? req.coordinatorModel
                : (existing.coordinatorModel ?? null),
            ...(req.coordinatorEffort !== undefined
              ? { coordinatorEffort: req.coordinatorEffort }
              : existing.coordinatorEffort !== undefined
                ? { coordinatorEffort: existing.coordinatorEffort }
                : {}),
            ...(req.coordinatorHarness !== undefined
              ? { coordinatorHarness: req.coordinatorHarness }
              : existing.coordinatorHarness !== undefined
                ? { coordinatorHarness: existing.coordinatorHarness }
                : {}),
            threadProviderAccountId:
              req.threadProviderAccountId !== undefined
                ? req.threadProviderAccountId
                : (existing.threadProviderAccountId ?? null),
            threadModel:
              req.threadModel !== undefined ? req.threadModel : (existing.threadModel ?? null),
            ...(req.threadEffort !== undefined
              ? { threadEffort: req.threadEffort }
              : existing.threadEffort !== undefined
                ? { threadEffort: existing.threadEffort }
                : {}),
            ...(req.threadHarness !== undefined
              ? { threadHarness: req.threadHarness }
              : existing.threadHarness !== undefined
                ? { threadHarness: existing.threadHarness }
                : {}),
            ...(req.defaultExecutionTarget !== undefined
              ? { defaultExecutionTarget: req.defaultExecutionTarget }
              : existing.defaultExecutionTarget !== undefined
                ? { defaultExecutionTarget: existing.defaultExecutionTarget }
                : {}),
            ...(req.maxConcurrentThreads !== undefined
              ? { maxConcurrentThreads: req.maxConcurrentThreads }
              : existing.maxConcurrentThreads !== undefined
                ? { maxConcurrentThreads: existing.maxConcurrentThreads }
                : {}),
            ...(req.allowedPathGlobs !== undefined
              ? { allowedPathGlobs: req.allowedPathGlobs }
              : existing.allowedPathGlobs !== undefined
                ? { allowedPathGlobs: existing.allowedPathGlobs }
                : {}),
            ...(req.forbiddenPathGlobs !== undefined
              ? { forbiddenPathGlobs: req.forbiddenPathGlobs }
              : existing.forbiddenPathGlobs !== undefined
                ? { forbiddenPathGlobs: existing.forbiddenPathGlobs }
                : {}),
            ...(req.maxFixIterationsPerPr !== undefined
              ? { maxFixIterationsPerPr: req.maxFixIterationsPerPr }
              : existing.maxFixIterationsPerPr !== undefined
                ? { maxFixIterationsPerPr: existing.maxFixIterationsPerPr }
                : {}),
            ...(req.maxThreadWallClockMs !== undefined
              ? { maxThreadWallClockMs: req.maxThreadWallClockMs }
              : existing.maxThreadWallClockMs !== undefined
                ? { maxThreadWallClockMs: existing.maxThreadWallClockMs }
                : {}),
            ...(req.maxThreadCostUsd !== undefined
              ? { maxThreadCostUsd: req.maxThreadCostUsd }
              : existing.maxThreadCostUsd !== undefined
                ? { maxThreadCostUsd: existing.maxThreadCostUsd }
                : {}),
            ...(req.dailyBudgetUsd !== undefined
              ? { dailyBudgetUsd: req.dailyBudgetUsd }
              : existing.dailyBudgetUsd !== undefined
                ? { dailyBudgetUsd: existing.dailyBudgetUsd }
                : {}),
            ...(req.planBeforeStart !== undefined
              ? { planBeforeStart: req.planBeforeStart }
              : existing.planBeforeStart !== undefined
                ? { planBeforeStart: existing.planBeforeStart }
                : {}),
            ...(req.autoContinueOnLimitReset !== undefined
              ? { autoContinueOnLimitReset: req.autoContinueOnLimitReset }
              : existing.autoContinueOnLimitReset !== undefined
                ? { autoContinueOnLimitReset: existing.autoContinueOnLimitReset }
                : {}),
            ...(req.paused !== undefined
              ? { paused: req.paused }
              : existing.paused !== undefined
                ? { paused: existing.paused }
                : {}),
            ...(req.memoryDoc !== undefined ? { memoryDoc: req.memoryDoc } : {}),
            defaultTools: req.defaultTools ?? existing.defaultTools,
            visibility: req.visibility ?? existing.visibility,
            ...(req.slug !== undefined ? { slug: req.slug } : { slug: existing.slug }),
            ...(req.parentProjectId !== undefined
              ? { parentProjectId: req.parentProjectId }
              : existing.parentProjectId !== undefined
                ? { parentProjectId: existing.parentProjectId }
                : {}),
            ...(req.trackedPaths !== undefined
              ? { trackedPaths: req.trackedPaths }
              : existing.trackedPaths !== undefined
                ? { trackedPaths: existing.trackedPaths }
                : {}),
            ...(req.publicSummary !== undefined
              ? { publicSummary: req.publicSummary }
              : existing.publicSummary !== undefined
                ? { publicSummary: existing.publicSummary }
                : {}),
            ...(req.license !== undefined
              ? { license: req.license }
              : existing.license !== undefined
                ? { license: existing.license }
                : {}),
            ...(req.issueQuery !== undefined
              ? { issueQuery: req.issueQuery }
              : existing.issueQuery !== undefined
                ? { issueQuery: existing.issueQuery }
                : {}),
            ...(req.dependencies !== undefined
              ? { dependencies: req.dependencies }
              : existing.dependencies !== undefined
                ? { dependencies: existing.dependencies }
                : {}),
            ...(req.publicMilestones !== undefined
              ? { publicMilestones: req.publicMilestones }
              : existing.publicMilestones !== undefined
                ? { publicMilestones: existing.publicMilestones }
                : {}),
            pinned: req.pinned ?? existing.pinned,
            archived: req.archived ?? existing.archived
          })
        }),

      setProjectArchived: setProjectArchivedConvex,

      removeProject: (accountId, projectId) =>
        client
          .mutation<null>("projects:removeInternal", {
            accountId,
            projectId
          })
          .pipe(Effect.as(true), Effect.mapError(mapConvexError)),

      listPublicTeams: () =>
        client
          .query<ReadonlyArray<PublicTeamProjection>>("teams:listPublicInternal", {})
          .pipe(
            Effect.catch((err) => {
              if (err.message.includes("Could not find public function") || err.message.includes("Could not find function")) {
                return Effect.succeed<ReadonlyArray<PublicTeamProjection>>([])
              }
              return Effect.fail(mapConvexError(err))
            })
          ),

      getPublicTeamBySlug: (slug) =>
        client
          .query<PublicTeamProjection | null>("teams:getPublicBySlugInternal", { slug })
          .pipe(
            Effect.catch((err) => {
              if (err.message.includes("Could not find public function") || err.message.includes("Could not find function")) {
                return Effect.succeed<PublicTeamProjection | null>(null)
              }
              return Effect.fail(mapConvexError(err))
            })
          ),

      listPublicProjects: (teamSlug) =>
        client
          .query<ReadonlyArray<Omit<PublicProjectProjection, "repos" | "memoryDoc"> & { readonly memoryDoc?: string | undefined }>>(
            "projects:listPublicInternal",
            teamSlug !== undefined && teamSlug.trim().length > 0 ? { teamSlug: teamSlug.trim() } : {}
          )
          .pipe(
            Effect.map((docs): ReadonlyArray<PublicProjectProjection> =>
              docs.map((doc) => ({
                ...doc,
                repos: doc.githubRepo.length > 0 ? [{ slug: doc.githubRepo }] : [],
                memoryDoc: doc.memoryDoc ?? ""
              }))
            ),
            Effect.catch((err) => {
              if (err.message.includes("Could not find public function") || err.message.includes("Could not find function")) {
                return Effect.succeed<ReadonlyArray<PublicProjectProjection>>([])
              }
              return Effect.fail(mapConvexError(err))
            })
          ),

      getPublicProjectBySlug: (teamSlug, projectSlug) =>
        client
          .query<
            (Omit<PublicProjectProjection, "repos" | "memoryDoc"> & { readonly memoryDoc?: string | undefined }) | null
          >("projects:getPublicBySlugInternal", {
            teamSlug: teamSlug.trim(),
            projectSlug: projectSlug.trim()
          })
          .pipe(
            Effect.map((doc): PublicProjectProjection | null =>
              doc === null
                ? null
                : {
                    ...doc,
                    repos: doc.githubRepo.length > 0 ? [{ slug: doc.githubRepo }] : [],
                    memoryDoc: doc.memoryDoc ?? ""
                  }
            ),
            Effect.catch((err) => {
              if (err.message.includes("Could not find public function") || err.message.includes("Could not find function")) {
                return Effect.succeed<PublicProjectProjection | null>(null)
              }
              return Effect.fail(mapConvexError(err))
            })
          )
    })
  }

  static readonly layerConvex = (
    config: ConvexAdminClientConfig
  ): Layer.Layer<TeamProjectStore> =>
    Layer.sync(TeamProjectStore, () =>
      TeamProjectStore.makeConvex(ConvexAdminClient.make(config))
    )

  static readonly layerFromEnv: Layer.Layer<TeamProjectStore> = Layer.unwrap(
    Effect.sync(() => {
      const convex = resolveConvexAdminEnv()
      if (convex !== null) {
        return TeamProjectStore.layerConvex(convex)
      }
      return TeamProjectStore.layerMemory
    })
  )
}
