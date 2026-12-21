import { Effect } from "effect"
import type { EnvironmentRepo } from "@openagentsinc/shared/environments.ts"
import type {
  InviteTeamMemberResponse,
  TeamDetails,
  TeamMemberSummary,
  TeamsListResponse,
  TeamSummary,
  UpsertProjectRequest
} from "@openagentsinc/shared/teams-projects.ts"
import type { ConvexAdminClientApi } from "../ConvexAdminClient.ts"
import {
  mapConvexError,
  mapConvexProjectDoc,
  TeamProjectStoreError,
  type ConvexProjectDoc,
  type PublicProjectProjection,
  type PublicTeamProjection,
  type TeamProjectStoreApi
} from "./teamProjectStoreTypes.ts"

const buildConvexUpsertPayload = (
  accountId: string,
  req: UpsertProjectRequest,
  projectIdOverride?: string
) => {
  const milestones = req.milestones ?? req.publicMilestones
  const planMarkdown = req.planMarkdown ?? req.memoryDoc
  const cleanProjectId = (projectIdOverride ?? req.id ?? req.projectId ?? "").trim()
  const cleanTeamId = (req.teamId ?? "").trim()
  const cleanParentId = (req.parentProjectId ?? "").trim()
  return {
    accountId,
    ...(cleanProjectId.length > 0 ? { projectId: cleanProjectId } : {}),
    ...(cleanTeamId.length > 0 ? { teamId: cleanTeamId } : {}),
    ...(cleanParentId.length > 0 ? { parentProjectId: cleanParentId } : {}),
    name: req.name,
    ...(req.slug !== undefined ? { slug: req.slug } : {}),
    ...(req.icon !== undefined ? { icon: req.icon } : {}),
    ...(req.visibility !== undefined ? { visibility: req.visibility } : {}),
    ...(req.statusLabel !== undefined ? { statusLabel: req.statusLabel } : {}),
    ...(req.description !== undefined ? { description: req.description } : {}),
    ...(req.publicSummary !== undefined ? { publicSummary: req.publicSummary } : {}),
    ...(req.goal !== undefined ? { goal: req.goal } : {}),
    ...(req.license !== undefined ? { license: req.license } : {}),
    ...(req.githubRepo !== undefined ? { githubRepo: req.githubRepo } : {}),
    ...(req.companionRepos !== undefined ? { companionRepos: [...req.companionRepos] } : {}),
    ...(req.githubMilestones !== undefined ? { githubMilestones: [...req.githubMilestones] } : {}),
    ...(req.trackedPaths !== undefined ? { trackedPaths: [...req.trackedPaths] } : {}),
    ...(req.issueQuery !== undefined ? { issueQuery: req.issueQuery } : {}),
    ...(req.dependencies !== undefined ? { dependencies: [...req.dependencies] } : {}),
    ...(milestones !== undefined ? { milestones: [...milestones] } : {}),
    ...(req.telemetry !== undefined ? { telemetry: [...req.telemetry] } : {}),
    ...(req.planDocPath !== undefined ? { planDocPath: req.planDocPath } : {}),
    ...(planMarkdown !== undefined ? { planMarkdown } : {}),
    ...(req.pinned !== undefined ? { pinned: req.pinned } : {}),
    ...(req.archived !== undefined ? { archived: req.archived } : {})
  }
}

const isMissingConvexFnError = (err: { readonly message: string }): boolean =>
  err.message.includes("Could not find public function") ||
  err.message.includes("Could not find function")

export const makeConvexTeamProjectStore = (client: ConvexAdminClientApi): TeamProjectStoreApi => ({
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
      .query<TeamDetails | null>("teams:getInternal", { accountId, teamId })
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
      .mutation<boolean>("teams:revokeInvitationInternal", { accountId, inviteId })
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
      .mutation<boolean>("teams:removeMemberInternal", { accountId, teamId, memberAccountId })
      .pipe(Effect.mapError(mapConvexError)),

  listProjects: (accountId, opts) =>
    client
      .query<ReadonlyArray<ConvexProjectDoc>>("publicProjects:listInternal", {
        accountId,
        ...(opts?.teamId ? { teamId: opts.teamId } : {}),
        ...(opts?.includeArchived !== undefined ? { includeArchived: opts.includeArchived } : {})
      })
      .pipe(
        Effect.map((docs) => docs.map(mapConvexProjectDoc)),
        Effect.mapError(mapConvexError)
      ),

  getProject: (accountId, projectId) =>
    client
      .query<ConvexProjectDoc | null>("publicProjects:getInternal", { accountId, projectId })
      .pipe(
        Effect.map((doc) => (doc ? mapConvexProjectDoc(doc) : null)),
        Effect.mapError(mapConvexError)
      ),

  upsertProject: (accountId, req) =>
    client
      .mutation<ConvexProjectDoc>(
        "publicProjects:upsertInternal",
        buildConvexUpsertPayload(accountId, req)
      )
      .pipe(Effect.map(mapConvexProjectDoc), Effect.mapError(mapConvexError)),

  patchProject: (accountId, projectId, req) =>
    Effect.gen(function*() {
      const existing = yield* client
        .query<ConvexProjectDoc | null>("publicProjects:getInternal", { accountId, projectId })
        .pipe(Effect.mapError(mapConvexError))
      if (!existing) {
        return yield* Effect.fail(new TeamProjectStoreError("Project not found.", 404))
      }
      const milestones = req.milestones ?? req.publicMilestones ?? existing.milestones
      const planMarkdown = req.planMarkdown ?? req.memoryDoc ?? existing.planMarkdown
      const updated = yield* client
        .mutation<ConvexProjectDoc>(
          "publicProjects:upsertInternal",
          buildConvexUpsertPayload(
            accountId,
            {
              projectId: existing.projectId,
              teamId: existing.teamId ?? null,
              name: req.name ?? existing.name,
              ...((req.slug ?? existing.slug) !== undefined ? { slug: req.slug ?? existing.slug } : {}),
              ...((req.parentProjectId ?? existing.parentProjectId) !== undefined
                ? { parentProjectId: req.parentProjectId ?? existing.parentProjectId }
                : {}),
              ...((req.icon ?? existing.icon) !== undefined ? { icon: req.icon ?? existing.icon } : {}),
              ...((req.visibility ?? existing.visibility) !== undefined
                ? { visibility: req.visibility ?? existing.visibility }
                : {}),
              ...((req.statusLabel ?? existing.statusLabel) !== undefined
                ? { statusLabel: req.statusLabel ?? existing.statusLabel }
                : {}),
              ...((req.description ?? existing.description) !== undefined
                ? { description: req.description ?? existing.description }
                : {}),
              ...((req.publicSummary ?? existing.publicSummary) !== undefined
                ? { publicSummary: req.publicSummary ?? existing.publicSummary }
                : {}),
              ...((req.goal ?? existing.goal) !== undefined ? { goal: req.goal ?? existing.goal } : {}),
              ...((req.license ?? existing.license) !== undefined
                ? { license: req.license ?? existing.license }
                : {}),
              githubRepo: req.githubRepo ?? existing.githubRepo,
              ...((req.companionRepos ?? existing.companionRepos) !== undefined
                ? { companionRepos: req.companionRepos ?? existing.companionRepos }
                : {}),
              ...((req.githubMilestones ?? existing.githubMilestones) !== undefined
                ? { githubMilestones: req.githubMilestones ?? existing.githubMilestones }
                : {}),
              ...((req.trackedPaths ?? existing.trackedPaths) !== undefined
                ? { trackedPaths: req.trackedPaths ?? existing.trackedPaths }
                : {}),
              ...((req.issueQuery ?? existing.issueQuery) !== undefined
                ? { issueQuery: req.issueQuery ?? existing.issueQuery }
                : {}),
              ...((req.dependencies ?? existing.dependencies) !== undefined
                ? { dependencies: req.dependencies ?? existing.dependencies }
                : {}),
              ...(milestones !== undefined ? { milestones } : {}),
              ...((req.telemetry ?? existing.telemetry) !== undefined
                ? { telemetry: req.telemetry ?? existing.telemetry }
                : {}),
              ...((req.planDocPath ?? existing.planDocPath) !== undefined
                ? { planDocPath: req.planDocPath ?? existing.planDocPath }
                : {}),
              ...(planMarkdown !== undefined ? { planMarkdown } : {}),
              ...((req.pinned ?? existing.pinned) !== undefined
                ? { pinned: req.pinned ?? existing.pinned }
                : {}),
              ...((req.archived ?? existing.archived) !== undefined
                ? { archived: req.archived ?? existing.archived }
                : {})
            },
            existing.projectId
          )
        )
        .pipe(Effect.mapError(mapConvexError))
      return mapConvexProjectDoc(updated)
    }),

  setProjectArchived: (accountId, projectId, archived) =>
    client
      .mutation<ConvexProjectDoc>("publicProjects:setArchivedInternal", {
        accountId,
        projectId,
        archived
      })
      .pipe(Effect.map(mapConvexProjectDoc), Effect.mapError(mapConvexError)),

  removeProject: (accountId, projectId) =>
    client
      .mutation<boolean>("publicProjects:removeInternal", { accountId, projectId })
      .pipe(Effect.mapError(mapConvexError)),

  listPublicTeams: () =>
    client.query<ReadonlyArray<PublicTeamProjection>>("teams:listPublicInternal", {}).pipe(
      Effect.catch((err) =>
        isMissingConvexFnError(err)
          ? Effect.succeed<ReadonlyArray<PublicTeamProjection>>([])
          : Effect.fail(mapConvexError(err))
      )
    ),

  getPublicTeamBySlug: (slug) =>
    client.query<PublicTeamProjection | null>("teams:getPublicBySlugInternal", { slug }).pipe(
      Effect.catch((err) =>
        isMissingConvexFnError(err)
          ? Effect.succeed<PublicTeamProjection | null>(null)
          : Effect.fail(mapConvexError(err))
      )
    ),

  listPublicProjects: (teamSlug) =>
    client
      .query<ReadonlyArray<PublicProjectProjection & { readonly repos?: ReadonlyArray<EnvironmentRepo> }>>(
        "publicProjects:listPublicInternal",
        teamSlug ? { teamSlug } : {}
      )
      .pipe(
        Effect.map((rows) =>
          rows.map((r) => ({
            ...r,
            repos: r.repos ?? (r.githubRepo.length > 0 ? [{ slug: r.githubRepo }] : [])
          }))
        ),
        Effect.catch((err) =>
          isMissingConvexFnError(err)
            ? Effect.succeed<ReadonlyArray<PublicProjectProjection>>([])
            : Effect.fail(mapConvexError(err))
        )
      ),

  getPublicProjectBySlug: (teamSlug, projectSlug) =>
    client
      .query<(PublicProjectProjection & { readonly repos?: ReadonlyArray<EnvironmentRepo> }) | null>(
        "publicProjects:getPublicBySlugInternal",
        { teamSlug, projectSlug }
      )
      .pipe(
        Effect.map((r) =>
          r
            ? {
                ...r,
                repos: r.repos ?? (r.githubRepo.length > 0 ? [{ slug: r.githubRepo }] : [])
              }
            : null
        ),
        Effect.catch((err) =>
          isMissingConvexFnError(err)
            ? Effect.succeed<PublicProjectProjection | null>(null)
            : Effect.fail(mapConvexError(err))
        )
      )
})
