/**
 * Teams Collaboration & Membership Management HTTP routes (`/api/teams*`).
 */
import { Effect, Layer } from "effect"
import { HttpRouter } from "effect/http"
import {
  CreateTeamRequest,
  InviteTeamMemberRequest,
  UpdateTeamMemberRoleRequest,
  UpdateTeamRequest
} from "@openagentsinc/shared/teams-projects.ts"
import {
  ApiRouteSharedContext,
  ApiRouteSharedContextLive,
  decodeJsonBody,
  jsonError,
  jsonResponse,
  mapAnyError,
  readSessionId,
  resolveRequestOrigin
} from "../http/apiRouteHelpers.ts"
import { declareRoute, type DeclaredRouteSpec } from "./routeAuth.ts"

const ROUTE_LIST_TEAMS: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/teams",
  authScope: "authenticated",
  summary: "List teams and pending invitations for the authenticated account"
}

const ROUTE_CREATE_TEAM: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/teams",
  authScope: "authenticated",
  summary: "Create a new team owned by the authenticated account"
}

const ROUTE_GET_TEAM: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/teams/:id",
  authScope: "team_member",
  summary: "Fetch team details, members, and pending invitations"
}

const ROUTE_PATCH_TEAM: DeclaredRouteSpec = {
  method: "PATCH",
  path: "/api/teams/:id",
  authScope: "team_member",
  summary: "Update team metadata or visibility settings"
}

const ROUTE_INVITE_MEMBER: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/teams/:id/members",
  authScope: "team_member",
  summary: "Invite or add a member to a team by email"
}

const ROUTE_UPDATE_MEMBER_ROLE: DeclaredRouteSpec = {
  method: "PATCH",
  path: "/api/teams/:id/members/:memberId",
  authScope: "team_member",
  summary: "Update a team member's role"
}

const ROUTE_REMOVE_MEMBER: DeclaredRouteSpec = {
  method: "DELETE",
  path: "/api/teams/:id/members/:memberId",
  authScope: "team_member",
  summary: "Remove a member from a team"
}

const ROUTE_ACCEPT_INVITATION: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/teams/invitations/:inviteId/accept",
  authScope: "authenticated",
  summary: "Accept a pending team invitation"
}

const ROUTE_REVOKE_INVITATION: DeclaredRouteSpec = {
  method: "DELETE",
  path: "/api/teams/invitations/:inviteId",
  authScope: "team_member",
  summary: "Revoke a pending team invitation"
}

export const TEAMS_ROUTE_SPECS: ReadonlyArray<DeclaredRouteSpec> = [
  ROUTE_LIST_TEAMS,
  ROUTE_CREATE_TEAM,
  ROUTE_GET_TEAM,
  ROUTE_PATCH_TEAM,
  ROUTE_INVITE_MEMBER,
  ROUTE_UPDATE_MEMBER_ROLE,
  ROUTE_REMOVE_MEMBER,
  ROUTE_ACCEPT_INVITATION,
  ROUTE_REVOKE_INVITATION
]

export const TeamsRoutes = HttpRouter.addAll(
  Effect.gen(function*() {
    const {
      teamProjectStore,
      teamEmail,
      workos,
      authenticate
    } = yield* ApiRouteSharedContext

    return [
      declareRoute(
        ROUTE_LIST_TEAMS,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const bundle = yield* teamProjectStore.listTeams(principal.accountId, principal.email)
            return yield* jsonResponse(bundle, 200, { "cache-control": "no-store" })
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_CREATE_TEAM,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const payload = yield* decodeJsonBody(CreateTeamRequest, req)
            const team = yield* teamProjectStore.createTeam(principal.accountId, payload, {
              email: principal.email,
              displayName: principal.label
            })
            return yield* jsonResponse({ team }, 201)
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_GET_TEAM,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const id = yield* readSessionId
            const details = yield* teamProjectStore.getTeam(principal.accountId, id)
            if (!details) return yield* jsonError(404, "Team not found")
            return yield* jsonResponse(details, 200, { "cache-control": "no-store" })
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_PATCH_TEAM,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const id = yield* readSessionId
            const payload = yield* decodeJsonBody(UpdateTeamRequest, req)
            const team = yield* teamProjectStore.updateTeam(principal.accountId, id, payload)
            return yield* jsonResponse({ team }, 200)
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_INVITE_MEMBER,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const id = yield* readSessionId
            const payload = yield* decodeJsonBody(InviteTeamMemberRequest, req)
            let resolvedTarget:
              | { readonly accountId: string; readonly displayName?: string | undefined }
              | undefined
            if (workos.enabled && workos.findUserByEmail) {
              const wosUser = yield* workos
                .findUserByEmail(payload.email)
                .pipe(Effect.orElseSucceed(() => null))
              if (wosUser !== null) {
                const fullName = [wosUser.firstName, wosUser.lastName]
                  .filter((p): p is string => typeof p === "string" && p.trim().length > 0)
                  .join(" ")
                resolvedTarget = {
                  accountId: `wos_${wosUser.id}`,
                  ...(fullName.length > 0 ? { displayName: fullName } : {})
                }
              }
            }
            const outcome = yield* teamProjectStore.inviteMember(
              principal.accountId,
              id,
              payload,
              resolvedTarget
            )
            const fallbackTeamDetails =
              outcome.invitation?.teamName && outcome.invitation.teamName.trim().length > 0
                ? null
                : yield* teamProjectStore
                    .getTeam(principal.accountId, id)
                    .pipe(Effect.orElseSucceed(() => null))
            const teamName =
              outcome.invitation?.teamName?.trim() ||
              fallbackTeamDetails?.team.name ||
              "OpenAgents Team"
            const recipientEmail =
              outcome.kind === "added"
                ? (outcome.member?.email ?? payload.email.trim().toLowerCase())
                : (outcome.invitation?.email ?? payload.email.trim().toLowerCase())
            const recipientRole =
              outcome.kind === "added"
                ? (outcome.member?.role ?? payload.role ?? "member")
                : (outcome.invitation?.role ?? payload.role ?? "member")
            const emailResult = yield* teamEmail.sendMembershipEmail({
              kind: outcome.kind,
              recipientEmail,
              recipientName:
                outcome.kind === "added"
                  ? (outcome.member?.displayName ?? resolvedTarget?.displayName ?? null)
                  : null,
              teamId: id,
              teamName,
              role: recipientRole,
              inviterLabel: principal.label,
              inviterEmail: principal.email ?? null,
              inviteId: outcome.invitation?.id ?? null,
              expiresAtMs: outcome.invitation?.expiresAtMs ?? null,
              origin: resolveRequestOrigin(req)
            })
            return yield* jsonResponse(
              {
                ...outcome,
                emailDelivered: emailResult.delivered,
                ...(emailResult.error !== null ? { emailError: emailResult.error } : {})
              },
              201
            )
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_UPDATE_MEMBER_ROLE,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const id = yield* readSessionId
            const params = yield* HttpRouter.params
            const memberId = (params["memberId"] ?? "").trim()
            if (memberId.length === 0) {
              return yield* jsonError(400, "Invalid member id")
            }
            const payload = yield* decodeJsonBody(UpdateTeamMemberRoleRequest, req)
            const member = yield* teamProjectStore.updateMemberRole(
              principal.accountId,
              id,
              memberId,
              payload.role
            )
            return yield* jsonResponse({ member }, 200)
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_REMOVE_MEMBER,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const id = yield* readSessionId
            const params = yield* HttpRouter.params
            const memberId = (params["memberId"] ?? "").trim()
            if (memberId.length === 0) {
              return yield* jsonError(400, "Invalid member id")
            }
            const removed = yield* teamProjectStore.removeMember(
              principal.accountId,
              id,
              memberId
            )
            return yield* jsonResponse({ ok: removed }, 200)
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_ACCEPT_INVITATION,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const params = yield* HttpRouter.params
            const inviteId = (params["inviteId"] ?? "").trim()
            if (inviteId.length === 0) {
              return yield* jsonError(400, "Invalid invitation id")
            }
            const team = yield* teamProjectStore.acceptInvitation(principal.accountId, inviteId, {
              email: principal.email,
              displayName: principal.label
            })
            return yield* jsonResponse({ team }, 200)
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_REVOKE_INVITATION,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const params = yield* HttpRouter.params
            const inviteId = (params["inviteId"] ?? "").trim()
            if (inviteId.length === 0) {
              return yield* jsonError(400, "Invalid invitation id")
            }
            const revoked = yield* teamProjectStore.revokeInvitation(principal.accountId, inviteId)
            return yield* jsonResponse({ ok: revoked }, 200)
          }).pipe(Effect.catch(mapAnyError))
      )
    ]
  })
).pipe(Layer.provide(ApiRouteSharedContextLive))
