// Effect v4.2.0 HTTP route module for Dedicated Operator Email Inbox &
// HMAC-verified Resend inbound webhook (Phase O1 #14563).
import { Effect } from "effect"
import { HttpRouter, type HttpServerRequest } from "effect/http"
import {
  ApproveOperatorEmailRequest,
  OperatorInboxError,
  SendOperatorEmailRequest
} from "@openagentsinc/shared/operator-roles.ts"
import { Auth } from "../Auth.ts"
import {
  decodeJsonBody,
  jsonError,
  jsonResponse,
  mapAnyError
} from "../http/apiRouteHelpers.ts"
import { OperatorInboxService } from "../OperatorInboxService.ts"
import { TeamProjectStore } from "../TeamProjectStore.ts"
import { declareRoute, type DeclaredRouteSpec } from "./routeAuth.ts"

const ROUTE_WEBHOOK_OPERATOR_EMAIL: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/webhooks/operator-email",
  authScope: "public",
  summary: "Ingest HMAC-SHA256 verified Resend inbound email for an Operator role inbox"
}

const ROUTE_LIST_OPERATOR_INBOX: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/teams/:id/operators/:operatorId/inbox",
  authScope: "team_member",
  summary: "List inbound/outbound email messages and pending external outbound approvals for an Operator"
}

const ROUTE_SEND_OPERATOR_EMAIL: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/teams/:id/operators/:operatorId/inbox/send",
  authScope: "team_member",
  summary: "Send an internal Operator email or queue an external email for human approval"
}

const ROUTE_APPROVE_OPERATOR_EMAIL: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/teams/:id/operators/:operatorId/inbox/approvals/:approvalId/approve",
  authScope: "team_member",
  summary: "Approve (optionally with human edits) and deliver a queued external Operator email"
}

const ROUTE_REJECT_OPERATOR_EMAIL: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/teams/:id/operators/:operatorId/inbox/approvals/:approvalId/reject",
  authScope: "team_member",
  summary: "Reject a queued external Operator email approval"
}

export const OPERATOR_INBOX_ROUTE_SPECS: ReadonlyArray<DeclaredRouteSpec> = [
  ROUTE_WEBHOOK_OPERATOR_EMAIL,
  ROUTE_LIST_OPERATOR_INBOX,
  ROUTE_SEND_OPERATOR_EMAIL,
  ROUTE_APPROVE_OPERATOR_EMAIL,
  ROUTE_REJECT_OPERATOR_EMAIL
]

const readParam = (name: string) =>
  Effect.gen(function*() {
    const params = yield* HttpRouter.params
    const val = params[name]
    if (!val || val.trim().length === 0) {
      return yield* Effect.fail(
        new OperatorInboxError({
          code: "invalid_payload",
          status: 400,
          message: `Missing path parameter :${name}`
        })
      )
    }
    return decodeURIComponent(val.trim())
  })

const mapInboxError = (err: unknown) => {
  if (err instanceof OperatorInboxError) {
    return jsonError(err.status, err.message)
  }
  return mapAnyError(err)
}

export const OperatorInboxRoutes = HttpRouter.addAll(
  Effect.gen(function*() {
    const auth = yield* Auth
    const inbox = yield* OperatorInboxService
    const teamStoreOpt = yield* Effect.serviceOption(TeamProjectStore)

    const authenticateTeamMember = Effect.fn("OperatorInboxRoutes.authenticateTeamMember")(
      function*(req: HttpServerRequest.HttpServerRequest, teamId: string) {
        const principal = yield* auth.resolveHeaders(req.headers, req.method)
        if (teamStoreOpt._tag === "Some") {
          const team = yield* teamStoreOpt.value.getTeam(principal.accountId, teamId)
          if (!team) {
            return yield* Effect.fail(
              new OperatorInboxError({
                code: "invalid_payload",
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
        ROUTE_WEBHOOK_OPERATOR_EMAIL,
        (req) =>
          Effect.gen(function*() {
            const rawBody = yield* req.text
            const signatureHeader =
              req.headers["x-oa-email-signature"] ?? req.headers["svix-signature"]
            const timestampHeader =
              req.headers["x-oa-email-timestamp"] ?? req.headers["svix-timestamp"]
            const result = yield* inbox.ingestInboundWebhook({
              rawBody,
              signatureHeader: typeof signatureHeader === "string" ? signatureHeader : undefined,
              timestampHeader: typeof timestampHeader === "string" ? timestampHeader : undefined
            })
            return yield* jsonResponse(result, result.duplicate ? 200 : 201, {
              "cache-control": "no-store"
            })
          }).pipe(Effect.catch(mapInboxError))
      ),

      declareRoute(
        ROUTE_LIST_OPERATOR_INBOX,
        (req) =>
          Effect.gen(function*() {
            const teamId = yield* readParam("id")
            const operatorId = yield* readParam("operatorId")
            yield* authenticateTeamMember(req, teamId)
            const [messages, pendingApprovals] = yield* Effect.all([
              inbox.listMessages(teamId, operatorId),
              inbox.listPendingApprovals(teamId, operatorId)
            ])
            return yield* jsonResponse(
              { teamId, operatorId, messages, pendingApprovals },
              200,
              { "cache-control": "no-store" }
            )
          }).pipe(Effect.catch(mapInboxError))
      ),

      declareRoute(
        ROUTE_SEND_OPERATOR_EMAIL,
        (req) =>
          Effect.gen(function*() {
            const teamId = yield* readParam("id")
            const operatorId = yield* readParam("operatorId")
            yield* authenticateTeamMember(req, teamId)
            const payload = yield* decodeJsonBody(SendOperatorEmailRequest, req)
            const result = yield* inbox.sendOrQueueOutboundEmail(teamId, operatorId, payload)
            return yield* jsonResponse(
              result,
              result.mode === "pending_approval" ? 202 : 201,
              { "cache-control": "no-store" }
            )
          }).pipe(Effect.catch(mapInboxError))
      ),

      declareRoute(
        ROUTE_APPROVE_OPERATOR_EMAIL,
        (req) =>
          Effect.gen(function*() {
            const teamId = yield* readParam("id")
            const operatorId = yield* readParam("operatorId")
            const approvalId = yield* readParam("approvalId")
            yield* authenticateTeamMember(req, teamId)
            const edits = yield* decodeJsonBody(ApproveOperatorEmailRequest, req).pipe(
              Effect.catch(() => Effect.succeed({} as ApproveOperatorEmailRequest))
            )
            const result = yield* inbox.approveOutboundEmail(
              teamId,
              operatorId,
              approvalId,
              edits
            )
            return yield* jsonResponse(result, 200, { "cache-control": "no-store" })
          }).pipe(Effect.catch(mapInboxError))
      ),

      declareRoute(
        ROUTE_REJECT_OPERATOR_EMAIL,
        (req) =>
          Effect.gen(function*() {
            const teamId = yield* readParam("id")
            const operatorId = yield* readParam("operatorId")
            const approvalId = yield* readParam("approvalId")
            yield* authenticateTeamMember(req, teamId)
            const approval = yield* inbox.rejectOutboundEmail(teamId, operatorId, approvalId)
            return yield* jsonResponse({ approval }, 200, { "cache-control": "no-store" })
          }).pipe(Effect.catch(mapInboxError))
      )
    ]
  })
)
