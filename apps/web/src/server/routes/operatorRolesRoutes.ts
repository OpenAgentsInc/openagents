// Effect v4.2.0 HTTP route module for Company-Aligned Operator Roles,
// Promise Ledger lifecycle, and Multi-Operator Handoffs (Phase O1 #14563).
import { Effect, Schema } from "effect"
import { HttpRouter, type HttpServerRequest } from "effect/http"
import {
  CompleteOperatorHandoffRequest,
  CreateOperatorPromiseRequest,
  DispatchOperatorHandoffRequest,
  HireOperatorRequest,
  OPERATOR_ROLE_TEMPLATES,
  OperatorRoleError,
  PromiseStatus,
  SnoozeOperatorPromiseRequest,
  UpdateOperatorRequest,
  VerifyOperatorPromiseRequest
} from "@openagentsinc/shared/operator-roles.ts"
import { Auth } from "../Auth.ts"
import {
  decodeJsonBody,
  jsonError,
  jsonResponse,
  mapAnyError
} from "../http/apiRouteHelpers.ts"
import { OperatorRoleService } from "../OperatorRoleService.ts"
import { PromiseLedgerService } from "../PromiseLedgerService.ts"
import { TeamProjectStore } from "../TeamProjectStore.ts"
import { declareRoute, type DeclaredRouteSpec } from "./routeAuth.ts"

const ApproveOperatorToolRequest = Schema.Struct({
  toolName: Schema.String
})

const ROUTE_LIST_TEAM_OPERATORS: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/teams/:id/operators",
  authScope: "team_member",
  summary: "List a team's hired Operators, Promise Ledger entries, Handoffs, and built-in Role Templates"
}

const ROUTE_HIRE_TEAM_OPERATOR: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/teams/:id/operators",
  authScope: "team_member",
  summary: "Hire a new Company-Aligned Operator from a built-in template or custom specification"
}

const ROUTE_LIST_TEAM_PROMISES: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/teams/:id/operators/promises",
  authScope: "team_member",
  summary: "List Operator Promise Ledger records for a team"
}

const ROUTE_CREATE_TEAM_PROMISE: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/teams/:id/operators/promises",
  authScope: "team_member",
  summary: "Create a new Operator Promise Ledger commitment"
}

const ROUTE_SWEEP_TEAM_PROMISES: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/teams/:id/operators/promises/sweep",
  authScope: "team_member",
  summary: "Run a Promise Ledger due-commitment verification and follow-up sweep for a team"
}

const ROUTE_VERIFY_TEAM_PROMISE: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/teams/:id/operators/promises/:promiseId/verify",
  authScope: "team_member",
  summary: "Mark an Operator promise verified_done with an evidence reference"
}

const ROUTE_SNOOZE_TEAM_PROMISE: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/teams/:id/operators/promises/:promiseId/snooze",
  authScope: "team_member",
  summary: "Snooze an Operator promise follow-up deadline"
}

const ROUTE_CANCEL_TEAM_PROMISE: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/teams/:id/operators/promises/:promiseId/cancel",
  authScope: "team_member",
  summary: "Cancel an open Operator promise"
}

const ROUTE_LIST_TEAM_HANDOFFS: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/teams/:id/operators/handoffs",
  authScope: "team_member",
  summary: "List multi-Operator handoff envelopes for a team"
}

const ROUTE_DISPATCH_TEAM_HANDOFF: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/teams/:id/operators/handoffs",
  authScope: "team_member",
  summary: "Dispatch a multi-Operator handoff enforcing depth <= 3, acyclicity, and monotonic taint propagation"
}

const ROUTE_COMPLETE_TEAM_HANDOFF: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/teams/:id/operators/handoffs/:handoffId/complete",
  authScope: "team_member",
  summary: "Complete a multi-Operator handoff and close its correlated promise with evidence"
}

const ROUTE_GET_TEAM_OPERATOR: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/teams/:id/operators/:operatorId",
  authScope: "team_member",
  summary: "Fetch a single Operator role spec along with its promises and handoffs"
}

const ROUTE_UPDATE_TEAM_OPERATOR: DeclaredRouteSpec = {
  method: "PATCH",
  path: "/api/teams/:id/operators/:operatorId",
  authScope: "team_member",
  summary: "Update an Operator role spec, goals, status, inbox, or USD budget cap"
}

const ROUTE_RUN_OPERATOR_DISCOVERY: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/teams/:id/operators/:operatorId/discovery",
  authScope: "team_member",
  summary: "Trigger an Operator onboarding discovery run populating stakeholders and starter promises"
}

const ROUTE_APPROVE_OPERATOR_TOOL: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/teams/:id/operators/:operatorId/tools/approve",
  authScope: "team_member",
  summary: "Record human first-use tool consent for an Operator (I2)"
}

export const OPERATOR_ROLES_ROUTE_SPECS: ReadonlyArray<DeclaredRouteSpec> = [
  ROUTE_LIST_TEAM_OPERATORS,
  ROUTE_HIRE_TEAM_OPERATOR,
  ROUTE_LIST_TEAM_PROMISES,
  ROUTE_CREATE_TEAM_PROMISE,
  ROUTE_SWEEP_TEAM_PROMISES,
  ROUTE_VERIFY_TEAM_PROMISE,
  ROUTE_SNOOZE_TEAM_PROMISE,
  ROUTE_CANCEL_TEAM_PROMISE,
  ROUTE_LIST_TEAM_HANDOFFS,
  ROUTE_DISPATCH_TEAM_HANDOFF,
  ROUTE_COMPLETE_TEAM_HANDOFF,
  ROUTE_GET_TEAM_OPERATOR,
  ROUTE_UPDATE_TEAM_OPERATOR,
  ROUTE_RUN_OPERATOR_DISCOVERY,
  ROUTE_APPROVE_OPERATOR_TOOL
]

const readParam = (name: string) =>
  Effect.gen(function*() {
    const params = yield* HttpRouter.params
    const val = params[name]
    if (!val || val.trim().length === 0) {
      return yield* Effect.fail(
        new OperatorRoleError({
          code: "invalid_payload",
          status: 400,
          message: `Missing path parameter :${name}`
        })
      )
    }
    return decodeURIComponent(val.trim())
  })

const mapOperatorError = (err: unknown) => {
  if (err instanceof OperatorRoleError) {
    return jsonError(err.status, err.message)
  }
  return mapAnyError(err)
}

const decodePromiseStatusQuery = Schema.decodeUnknownOption(PromiseStatus)

export const OperatorRolesRoutes = HttpRouter.addAll(
  Effect.gen(function*() {
    const auth = yield* Auth
    const roles = yield* OperatorRoleService
    const promises = yield* PromiseLedgerService
    const teamStoreOpt = yield* Effect.serviceOption(TeamProjectStore)

    const authenticateTeamMember = Effect.fn("OperatorRolesRoutes.authenticateTeamMember")(
      function*(req: HttpServerRequest.HttpServerRequest, teamId: string) {
        const principal = yield* auth.resolveHeaders(req.headers, req.method)
        if (teamStoreOpt._tag === "Some") {
          const team = yield* teamStoreOpt.value.getTeam(principal.accountId, teamId)
          if (!team) {
            return yield* Effect.fail(
              new OperatorRoleError({
                code: "not_found",
                status: 403,
                message: "Forbidden: active team membership required."
              })
            )
          }
        }
        return principal
      }
    )

    return [
      declareRoute(
        ROUTE_LIST_TEAM_OPERATORS,
        (req) =>
          Effect.gen(function*() {
            const teamId = yield* readParam("id")
            yield* authenticateTeamMember(req, teamId)
            const [operators, teamPromises, handoffs] = yield* Effect.all([
              roles.listOperators(teamId),
              promises.listPromises(teamId),
              roles.listHandoffs(teamId)
            ])
            return yield* jsonResponse(
              {
                teamId,
                operators,
                promises: teamPromises,
                handoffs,
                templates: OPERATOR_ROLE_TEMPLATES
              },
              200,
              { "cache-control": "no-store" }
            )
          }).pipe(Effect.catch(mapOperatorError))
      ),

      declareRoute(
        ROUTE_HIRE_TEAM_OPERATOR,
        (req) =>
          Effect.gen(function*() {
            const teamId = yield* readParam("id")
            const principal = yield* authenticateTeamMember(req, teamId)
            const payload = yield* decodeJsonBody(HireOperatorRequest, req)
            const hired = yield* roles.hireOperator(teamId, principal.accountId, payload)
            return yield* jsonResponse(hired, 201, { "cache-control": "no-store" })
          }).pipe(Effect.catch(mapOperatorError))
      ),

      declareRoute(
        ROUTE_LIST_TEAM_PROMISES,
        (req) =>
          Effect.gen(function*() {
            const teamId = yield* readParam("id")
            yield* authenticateTeamMember(req, teamId)
            const url = new URL(req.url, "http://localhost")
            const operatorId = url.searchParams.get("operatorId") ?? undefined
            const rawStatus = url.searchParams.get("status")
            const statusOpt = rawStatus ? decodePromiseStatusQuery(rawStatus) : undefined
            const items = yield* promises.listPromises(teamId, {
              operatorId,
              status: statusOpt && statusOpt._tag === "Some" ? statusOpt.value : undefined
            })
            return yield* jsonResponse({ teamId, promises: items }, 200, {
              "cache-control": "no-store"
            })
          }).pipe(Effect.catch(mapOperatorError))
      ),

      declareRoute(
        ROUTE_CREATE_TEAM_PROMISE,
        (req) =>
          Effect.gen(function*() {
            const teamId = yield* readParam("id")
            yield* authenticateTeamMember(req, teamId)
            const payload = yield* decodeJsonBody(CreateOperatorPromiseRequest, req)
            yield* roles.getOperator(teamId, payload.operatorId)
            const promise = yield* promises.createPromise(teamId, payload)
            return yield* jsonResponse({ promise }, 201, { "cache-control": "no-store" })
          }).pipe(Effect.catch(mapOperatorError))
      ),

      declareRoute(
        ROUTE_SWEEP_TEAM_PROMISES,
        (req) =>
          Effect.gen(function*() {
            const teamId = yield* readParam("id")
            yield* authenticateTeamMember(req, teamId)
            const summary = yield* promises.sweepDuePromises(teamId)
            return yield* jsonResponse(summary, 200, { "cache-control": "no-store" })
          }).pipe(Effect.catch(mapOperatorError))
      ),

      declareRoute(
        ROUTE_VERIFY_TEAM_PROMISE,
        (req) =>
          Effect.gen(function*() {
            const teamId = yield* readParam("id")
            const promiseId = yield* readParam("promiseId")
            yield* authenticateTeamMember(req, teamId)
            const payload = yield* decodeJsonBody(VerifyOperatorPromiseRequest, req)
            const promise = yield* promises.verifyPromise(
              teamId,
              promiseId,
              payload.closedEvidenceRef
            )
            return yield* jsonResponse({ promise }, 200, { "cache-control": "no-store" })
          }).pipe(Effect.catch(mapOperatorError))
      ),

      declareRoute(
        ROUTE_SNOOZE_TEAM_PROMISE,
        (req) =>
          Effect.gen(function*() {
            const teamId = yield* readParam("id")
            const promiseId = yield* readParam("promiseId")
            yield* authenticateTeamMember(req, teamId)
            const payload = yield* decodeJsonBody(SnoozeOperatorPromiseRequest, req)
            const promise = yield* promises.snoozePromise(teamId, promiseId, payload.snoozeMs)
            return yield* jsonResponse({ promise }, 200, { "cache-control": "no-store" })
          }).pipe(Effect.catch(mapOperatorError))
      ),

      declareRoute(
        ROUTE_CANCEL_TEAM_PROMISE,
        (req) =>
          Effect.gen(function*() {
            const teamId = yield* readParam("id")
            const promiseId = yield* readParam("promiseId")
            yield* authenticateTeamMember(req, teamId)
            const promise = yield* promises.cancelPromise(teamId, promiseId)
            return yield* jsonResponse({ promise }, 200, { "cache-control": "no-store" })
          }).pipe(Effect.catch(mapOperatorError))
      ),

      declareRoute(
        ROUTE_LIST_TEAM_HANDOFFS,
        (req) =>
          Effect.gen(function*() {
            const teamId = yield* readParam("id")
            yield* authenticateTeamMember(req, teamId)
            const url = new URL(req.url, "http://localhost")
            const operatorId = url.searchParams.get("operatorId") ?? undefined
            const handoffs = yield* roles.listHandoffs(teamId, operatorId)
            return yield* jsonResponse({ teamId, handoffs }, 200, { "cache-control": "no-store" })
          }).pipe(Effect.catch(mapOperatorError))
      ),

      declareRoute(
        ROUTE_DISPATCH_TEAM_HANDOFF,
        (req) =>
          Effect.gen(function*() {
            const teamId = yield* readParam("id")
            yield* authenticateTeamMember(req, teamId)
            const payload = yield* decodeJsonBody(DispatchOperatorHandoffRequest, req)
            const handoff = yield* roles.dispatchHandoff(teamId, payload)
            return yield* jsonResponse({ handoff }, 201, { "cache-control": "no-store" })
          }).pipe(Effect.catch(mapOperatorError))
      ),

      declareRoute(
        ROUTE_COMPLETE_TEAM_HANDOFF,
        (req) =>
          Effect.gen(function*() {
            const teamId = yield* readParam("id")
            const handoffId = yield* readParam("handoffId")
            yield* authenticateTeamMember(req, teamId)
            const payload = yield* decodeJsonBody(CompleteOperatorHandoffRequest, req)
            const handoff = yield* roles.completeHandoff(
              teamId,
              handoffId,
              payload.closedEvidenceRef
            )
            return yield* jsonResponse({ handoff }, 200, { "cache-control": "no-store" })
          }).pipe(Effect.catch(mapOperatorError))
      ),

      declareRoute(
        ROUTE_GET_TEAM_OPERATOR,
        (req) =>
          Effect.gen(function*() {
            const teamId = yield* readParam("id")
            const operatorId = yield* readParam("operatorId")
            yield* authenticateTeamMember(req, teamId)
            const [operator, operatorPromises, handoffs] = yield* Effect.all([
              roles.getOperator(teamId, operatorId),
              promises.listPromises(teamId, { operatorId }),
              roles.listHandoffs(teamId, operatorId)
            ])
            return yield* jsonResponse(
              { operator, promises: operatorPromises, handoffs },
              200,
              { "cache-control": "no-store" }
            )
          }).pipe(Effect.catch(mapOperatorError))
      ),

      declareRoute(
        ROUTE_UPDATE_TEAM_OPERATOR,
        (req) =>
          Effect.gen(function*() {
            const teamId = yield* readParam("id")
            const operatorId = yield* readParam("operatorId")
            yield* authenticateTeamMember(req, teamId)
            const payload = yield* decodeJsonBody(UpdateOperatorRequest, req)
            const operator = yield* roles.updateOperator(teamId, operatorId, payload)
            return yield* jsonResponse({ operator }, 200, { "cache-control": "no-store" })
          }).pipe(Effect.catch(mapOperatorError))
      ),

      declareRoute(
        ROUTE_RUN_OPERATOR_DISCOVERY,
        (req) =>
          Effect.gen(function*() {
            const teamId = yield* readParam("id")
            const operatorId = yield* readParam("operatorId")
            const principal = yield* authenticateTeamMember(req, teamId)
            const discovery = yield* roles.runOnboardingDiscovery(teamId, operatorId, {
              managerAccountId: principal.accountId,
              managerDisplayName: principal.label ?? undefined,
              managerEmail: principal.email ?? undefined
            })
            return yield* jsonResponse({ discovery }, 200, { "cache-control": "no-store" })
          }).pipe(Effect.catch(mapOperatorError))
      ),

      declareRoute(
        ROUTE_APPROVE_OPERATOR_TOOL,
        (req) =>
          Effect.gen(function*() {
            const teamId = yield* readParam("id")
            const operatorId = yield* readParam("operatorId")
            yield* authenticateTeamMember(req, teamId)
            const payload = yield* decodeJsonBody(ApproveOperatorToolRequest, req)
            const approvedTools = yield* roles.recordToolApproval(
              teamId,
              operatorId,
              payload.toolName
            )
            return yield* jsonResponse({ operatorId, approvedTools }, 200, {
              "cache-control": "no-store"
            })
          }).pipe(Effect.catch(mapOperatorError))
      )
    ]
  })
)
