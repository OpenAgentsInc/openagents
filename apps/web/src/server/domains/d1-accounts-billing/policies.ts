/**
 * Domain D1 Authorization Policies (`@openagentsinc/server-core/server` `Policy.define`).
 *
 * Centralizes RBAC decisions for `Team` (`owner`, `admin`, `member`, `viewer`) and
 * `PublicProject` (`private`, `team`, `public`) across HTTP routes, repositories, and
 * `D1_LIVE_QUERIES`.
 */
import { Policy } from "@openagentsinc/server-core/server"
import {
  canManageTeamRole,
  canWriteTeamRole,
  type ProjectVisibility,
  type TeamRole,
  type TeamStatus,
  type TeamVisibility
} from "@openagentsinc/shared/teams-projects.ts"

export interface D1PolicyActor {
  readonly id: string
  readonly roles: ReadonlyArray<string>
}

export interface TeamPolicyResource {
  readonly teamId: string
  readonly status: TeamStatus
  readonly visibility: TeamVisibility
  readonly memberRole: TeamRole | null
}

export interface PublicProjectPolicyResource {
  readonly projectId: string
  readonly accountId: string
  readonly teamId: string | null
  readonly visibility: ProjectVisibility
  readonly archived: boolean
  readonly teamIsPublicActive: boolean
  readonly memberRole: TeamRole | null
}

export const toD1PolicyActor = (
  accountId: string | null | undefined,
  roles: ReadonlyArray<string> = []
): D1PolicyActor | null => {
  const trimmed = (accountId ?? "").trim()
  if (trimmed.length === 0) return null
  return {
    id: trimmed,
    roles
  }
}

export const TeamPolicy = Policy.define<D1PolicyActor | null, TeamPolicyResource>("Team", {
  view: (actor: D1PolicyActor | null, team: TeamPolicyResource) =>
    actor !== null && team.memberRole !== null,
  viewPublic: (_actor: D1PolicyActor | null, team: TeamPolicyResource) =>
    team.status === "active" && team.visibility === "public",
  write: (actor: D1PolicyActor | null, team: TeamPolicyResource) =>
    actor !== null && team.memberRole !== null && canWriteTeamRole(team.memberRole),
  manage: (actor: D1PolicyActor | null, team: TeamPolicyResource) =>
    actor !== null && team.memberRole !== null && canManageTeamRole(team.memberRole),
  manageOwner: (actor: D1PolicyActor | null, team: TeamPolicyResource) =>
    actor !== null && team.memberRole === "owner"
})

export const PublicProjectPolicy = Policy.define<
  D1PolicyActor | null,
  PublicProjectPolicyResource
>("PublicProject", {
  viewPublic: (_actor: D1PolicyActor | null, proj: PublicProjectPolicyResource) =>
    !proj.archived &&
    proj.visibility === "public" &&
    proj.teamId !== null &&
    proj.teamIsPublicActive,
  view: (actor: D1PolicyActor | null, proj: PublicProjectPolicyResource) => {
    if (
      !proj.archived &&
      proj.visibility === "public" &&
      proj.teamId !== null &&
      proj.teamIsPublicActive
    ) {
      return true
    }
    if (actor === null) return false
    if (proj.teamId !== null) {
      return proj.memberRole !== null
    }
    return proj.accountId === actor.id
  },
  write: (actor: D1PolicyActor | null, proj: PublicProjectPolicyResource) => {
    if (actor === null) return false
    if (proj.teamId !== null) {
      return proj.memberRole !== null && canWriteTeamRole(proj.memberRole)
    }
    return proj.accountId === actor.id
  },
  delete: (actor: D1PolicyActor | null, proj: PublicProjectPolicyResource) => {
    if (actor === null) return false
    if (proj.teamId !== null) {
      return proj.memberRole !== null && canWriteTeamRole(proj.memberRole)
    }
    return proj.accountId === actor.id
  }
})
