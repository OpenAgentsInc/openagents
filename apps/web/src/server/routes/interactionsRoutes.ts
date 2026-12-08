// Firm reason: 1 (Effect v4 HTTP route module inside @openagentsinc/web for Project-scoped Interactions, Attention Inbox projection, and HMAC-verified external reply webhooks).
import { Effect, Option, Schema } from "effect"
import { HttpRouter, type HttpServerRequest, HttpServerResponse } from "effect/http"
import {
  AckInteractionResumeRequest,
  CreateAttentionRoutingRuleRequest,
  CreateInteractionRequest,
  InboundInteractionWebhookRequest,
  InteractionState,
  type LocalSessionHarness,
  ResolveInteractionRequest,
  RouteInteractionRequest,
  WithdrawInteractionRequest
} from "@openagentsinc/shared/interactions.ts"
import { renderDarklitNoticePage } from "@openagentsinc/shared/outbound-layout.ts"
import { AttentionRoutingService } from "../AttentionRoutingService.ts"
import { Auth } from "../Auth.ts"
import { pollGmailThreadReplies } from "../connectors/GmailAdapter.ts"
import {
  decodeJsonBody,
  jsonError,
  jsonResponse,
  mapAnyError,
  resolveSandboxCallbackUrl
} from "../http/apiRouteHelpers.ts"
import {
  InteractionService,
  InteractionServiceError
} from "../InteractionService.ts"
import { declareRoute, type DeclaredRouteSpec } from "./routeAuth.ts"

const ROUTE_SYNC_PROJECT_INTERACTION_REPLIES: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/projects/:id/interactions/sync-replies",
  authScope: "team_member",
  summary: "Poll connected Gmail threads for open [ASK] interactions and ingest new external replies"
}

const ROUTE_LIST_PROJECT_INTERACTIONS: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/projects/:id/interactions",
  authScope: "team_member",
  summary: "List project-scoped human-in-the-loop Interactions ([ASK] digests, approvals, reply-ready asks)"
}

const ROUTE_CREATE_PROJECT_INTERACTION: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/projects/:id/interactions",
  authScope: "team_member",
  summary: "Create a project-scoped Interaction and optionally dispatch an [ASK] email or Slack digest"
}

const ROUTE_RESOLVE_PROJECT_INTERACTION: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/projects/:id/interactions/:interactionId/resolve",
  authScope: "team_member",
  summary: "Resolve a project Interaction (or confirm a pending external reply) and feed it back into the session"
}

const ROUTE_WITHDRAW_PROJECT_INTERACTION: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/projects/:id/interactions/:interactionId/withdraw",
  authScope: "team_member",
  summary: "Withdraw an open project Interaction"
}

const ROUTE_ATTENTION_PROJECTION: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/projections/attention",
  authScope: "authenticated",
  summary: "List cross-project open and reply-ready Interactions for the authenticated user's Attention Inbox"
}

const ROUTE_LIST_ATTENTION_RULES: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/projections/attention/rules",
  authScope: "authenticated",
  summary: "List persistent cross-project Attention Inbox routing rules"
}

const ROUTE_CREATE_ATTENTION_RULE: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/projections/attention/rules",
  authScope: "authenticated",
  summary: "Create or update a persistent Attention Inbox routing rule"
}

const ROUTE_DELETE_ATTENTION_RULE: DeclaredRouteSpec = {
  method: "DELETE",
  path: "/api/projections/attention/rules/:ruleId",
  authScope: "authenticated",
  summary: "Delete a persistent Attention Inbox routing rule"
}

const ROUTE_ROUTE_ATTENTION_INTERACTION: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/projections/attention/:interactionId/route",
  authScope: "authenticated",
  summary: "Route an Attention Inbox Interaction to a target Project and Session (optionally saving a routing rule)"
}

const ROUTE_INTERACTION_RESUME_QUEUE: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/interactions/resume-queue",
  authScope: "authenticated",
  summary: "List resolved or reply-ready Interactions bound to local CLI or Desktop sessions awaiting resume injection"
}

const ROUTE_ACK_INTERACTION_RESUME: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/interactions/:interactionId/ack-resume",
  authScope: "authenticated",
  summary: "Acknowledge local/Desktop session injection (and optionally confirm a pending external reply)"
}

const ROUTE_WEBHOOK_INTERACTION_REPLY: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/webhooks/interactions/reply",
  authScope: "public",
  summary: "Ingest HMAC-verified inbound email or Slack reply for an Interaction and stage or auto-resume the session"
}

const ROUTE_WEBHOOK_INTERACTION_ONE_CLICK: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/webhooks/interactions/one-click",
  authScope: "public",
  summary: "Handle 1-click signed [ASK] option selection from email or Slack with HMAC token verification"
}

export const INTERACTIONS_ROUTE_SPECS: ReadonlyArray<DeclaredRouteSpec> = [
  ROUTE_SYNC_PROJECT_INTERACTION_REPLIES,
  ROUTE_LIST_PROJECT_INTERACTIONS,
  ROUTE_CREATE_PROJECT_INTERACTION,
  ROUTE_RESOLVE_PROJECT_INTERACTION,
  ROUTE_WITHDRAW_PROJECT_INTERACTION,
  ROUTE_ATTENTION_PROJECTION,
  ROUTE_LIST_ATTENTION_RULES,
  ROUTE_CREATE_ATTENTION_RULE,
  ROUTE_DELETE_ATTENTION_RULE,
  ROUTE_ROUTE_ATTENTION_INTERACTION,
  ROUTE_INTERACTION_RESUME_QUEUE,
  ROUTE_ACK_INTERACTION_RESUME,
  ROUTE_WEBHOOK_INTERACTION_REPLY,
  ROUTE_WEBHOOK_INTERACTION_ONE_CLICK
]

const resolveOriginFromRequest = (req: HttpServerRequest.HttpServerRequest): string => {
  const host = (req.headers["x-forwarded-host"] ?? req.headers["host"] ?? "").trim()
  if (host.length > 0) {
    const protoHeader = (req.headers["x-forwarded-proto"] ?? "").split(",")[0]?.trim()
    const isLocal =
      host.startsWith("127.0.0.1") || host.startsWith("localhost") || host.startsWith("[::1]")
    const proto = protoHeader || (isLocal ? "http" : "https")
    return `${proto}://${host}`
  }
  return "https://openagents.com"
}

const parseOptionalStateQuery = (raw: string | null): InteractionState | undefined => {
  if (!raw) return undefined
  const clean = raw.trim()
  if (
    clean === "draft" ||
    clean === "open" ||
    clean === "viewed" ||
    clean === "resolved" ||
    clean === "declined" ||
    clean === "expired" ||
    clean === "withdrawn"
  ) {
    return clean
  }
  return undefined
}

const parseOptionalHarnessQuery = (raw: string | null): LocalSessionHarness | undefined => {
  if (!raw) return undefined
  const clean = raw.trim()
  if (
    clean === "claude" ||
    clean === "codex" ||
    clean === "openagents-desktop" ||
    clean === "cli"
  ) {
    return clean
  }
  return undefined
}

const mapInteractionRouteError = (err: unknown) => {
  if (err instanceof InteractionServiceError) {
    return jsonError(err.status, err.message)
  }
  return mapAnyError(err)
}

export const InteractionsRoutes = HttpRouter.addAll(
  Effect.gen(function*() {
    const auth = yield* Auth
    const interactions = yield* InteractionService
    const routingOpt = yield* Effect.serviceOption(AttentionRoutingService)

    const authenticate = (req: HttpServerRequest.HttpServerRequest) =>
      auth.resolveHeaders(
        req.headers as Readonly<Record<string, string | undefined>>,
        req.method
      )

    return [
      declareRoute(
        ROUTE_SYNC_PROJECT_INTERACTION_REPLIES,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const params = yield* HttpRouter.params
            const projectId = (params["id"] ?? "").trim()
            if (!projectId) return yield* jsonError(400, "Project id is required")
            const body = yield* decodeJsonBody(
              Schema.Struct({
                accessToken: Schema.optional(Schema.String),
                selfEmail: Schema.optional(Schema.String)
              }),
              req
            ).pipe(Effect.catch(() => Effect.succeed({ accessToken: undefined, selfEmail: undefined })))
            const accessToken = (body.accessToken ?? "").trim()
            const list = yield* interactions.listProjectInteractions(
              principal.accountId,
              projectId,
              { state: "open", limit: 50 }
            )
            let syncedCount = 0
            const syncedInteractionIds: Array<string> = []
            if (accessToken.length > 0) {
              for (const ixn of list.interactions) {
                const emailBinding = ixn.externalBindings.find(
                  (b) => b.channel === "email" && b.externalThreadId
                )
                if (!emailBinding?.externalThreadId) continue
                const replies = yield* pollGmailThreadReplies({
                  accessToken,
                  threadId: emailBinding.externalThreadId,
                  ...(emailBinding.externalMessageId
                    ? { sentMessageId: emailBinding.externalMessageId }
                    : {}),
                  ...(body.selfEmail ? { selfEmail: body.selfEmail } : {})
                })
                for (const reply of replies) {
                  if (ixn.pendingExternalReply?.externalMessageId === reply.messageId) continue
                  const resolved = yield* interactions
                    .resolveInteraction(principal.accountId, projectId, ixn.interactionId, {
                      freeformText: `${reply.sender}: ${reply.text}`,
                      injectIntoSession: ixn.resumeMode === "auto"
                    })
                    .pipe(Effect.catch(() => Effect.succeed(null)))
                  if (resolved) {
                    syncedCount += 1
                    syncedInteractionIds.push(ixn.interactionId)
                    break
                  }
                }
              }
            }
            return yield* jsonResponse(
              { ok: true, checked: list.interactions.length, syncedCount, syncedInteractionIds },
              200,
              { "cache-control": "no-store" }
            )
          }).pipe(Effect.catch(mapInteractionRouteError))
      ),

      declareRoute(
        ROUTE_LIST_PROJECT_INTERACTIONS,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const params = yield* HttpRouter.params
            const projectId = (params["id"] ?? "").trim()
            if (!projectId) return yield* jsonError(400, "Project id is required")
            const url = new URL(req.url, "http://localhost")
            const state = parseOptionalStateQuery(url.searchParams.get("state"))
            const limitRaw = Number(url.searchParams.get("limit") ?? "")
            const out = yield* interactions.listProjectInteractions(
              principal.accountId,
              projectId,
              {
                ...(state ? { state } : {}),
                ...(Number.isFinite(limitRaw) && limitRaw > 0 ? { limit: limitRaw } : {})
              }
            )
            return yield* jsonResponse(out, 200, { "cache-control": "no-store" })
          }).pipe(Effect.catch(mapInteractionRouteError))
      ),

      declareRoute(
        ROUTE_CREATE_PROJECT_INTERACTION,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const params = yield* HttpRouter.params
            const projectId = (params["id"] ?? "").trim()
            if (!projectId) return yield* jsonError(400, "Project id is required")
            const payload = yield* decodeJsonBody(CreateInteractionRequest, req)
            const out = yield* interactions.createInteraction(
              principal.accountId,
              projectId,
              payload,
              {
                origin: resolveOriginFromRequest(req),
                ...(principal.label ? { senderLabel: principal.label } : {}),
                ...(principal.email ? { senderEmail: principal.email } : {})
              }
            )
            if (Option.isSome(routingOpt)) {
              const routedIxn = yield* routingOpt.value.autoRouteInteractionIfMatched(
                principal.accountId,
                out.interaction
              )
              return yield* jsonResponse(
                { interaction: routedIxn, delivery: out.delivery },
                201,
                { "cache-control": "no-store" }
              )
            }
            return yield* jsonResponse(out, 201, { "cache-control": "no-store" })
          }).pipe(Effect.catch(mapInteractionRouteError))
      ),

      declareRoute(
        ROUTE_RESOLVE_PROJECT_INTERACTION,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const params = yield* HttpRouter.params
            const projectId = (params["id"] ?? "").trim()
            const interactionId = (params["interactionId"] ?? "").trim()
            if (!projectId || !interactionId) {
              return yield* jsonError(400, "Project id and interactionId are required")
            }
            const payload = yield* decodeJsonBody(ResolveInteractionRequest, req)
            const callbackUrl = resolveSandboxCallbackUrl(req)
            const out = yield* interactions.resolveInteraction(
              principal.accountId,
              projectId,
              interactionId,
              payload,
              {
                accountId: principal.accountId,
                accountKind: principal.kind,
                workosUserId: principal.workosUserId,
                organizationId: principal.organizationId,
                label: principal.label,
                email: principal.email,
                callbackUrl
              }
            )
            return yield* jsonResponse(out, 200, { "cache-control": "no-store" })
          }).pipe(Effect.catch(mapInteractionRouteError))
      ),

      declareRoute(
        ROUTE_WITHDRAW_PROJECT_INTERACTION,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const params = yield* HttpRouter.params
            const projectId = (params["id"] ?? "").trim()
            const interactionId = (params["interactionId"] ?? "").trim()
            if (!projectId || !interactionId) {
              return yield* jsonError(400, "Project id and interactionId are required")
            }
            const payload = yield* decodeJsonBody(WithdrawInteractionRequest, req).pipe(
              Effect.orElseSucceed(() => ({}))
            )
            const interaction = yield* interactions.withdrawInteraction(
              principal.accountId,
              projectId,
              interactionId,
              payload
            )
            return yield* jsonResponse({ interaction }, 200, { "cache-control": "no-store" })
          }).pipe(Effect.catch(mapInteractionRouteError))
      ),

      declareRoute(
        ROUTE_ATTENTION_PROJECTION,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const url = new URL(req.url, "http://localhost")
            const state = parseOptionalStateQuery(url.searchParams.get("state"))
            const limitRaw = Number(url.searchParams.get("limit") ?? "")
            const out = yield* interactions.listAttentionInbox(principal.accountId, {
              ...(state ? { state } : {}),
              ...(Number.isFinite(limitRaw) && limitRaw > 0 ? { limit: limitRaw } : {})
            })
            if (Option.isSome(routingOpt)) {
              const mapped = yield* Effect.all(
                out.interactions.map((ixn) =>
                  routingOpt.value.autoRouteInteractionIfMatched(principal.accountId, ixn)
                )
              )
              return yield* jsonResponse(
                { ...out, interactions: mapped },
                200,
                { "cache-control": "no-store" }
              )
            }
            return yield* jsonResponse(out, 200, { "cache-control": "no-store" })
          }).pipe(Effect.catch(mapInteractionRouteError))
      ),

      declareRoute(
        ROUTE_LIST_ATTENTION_RULES,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            if (Option.isNone(routingOpt)) {
              return yield* jsonResponse({ rules: [] }, 200, { "cache-control": "no-store" })
            }
            const out = yield* routingOpt.value.listRules(principal.accountId)
            return yield* jsonResponse(out, 200, { "cache-control": "no-store" })
          }).pipe(Effect.catch(mapInteractionRouteError))
      ),

      declareRoute(
        ROUTE_CREATE_ATTENTION_RULE,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            if (Option.isNone(routingOpt)) {
              return yield* jsonError(501, "AttentionRoutingService is not mounted")
            }
            const payload = yield* decodeJsonBody(CreateAttentionRoutingRuleRequest, req)
            const rule = yield* routingOpt.value.upsertRule(principal.accountId, payload)
            return yield* jsonResponse({ rule }, 201, { "cache-control": "no-store" })
          }).pipe(Effect.catch(mapInteractionRouteError))
      ),

      declareRoute(
        ROUTE_DELETE_ATTENTION_RULE,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            if (Option.isNone(routingOpt)) {
              return yield* jsonResponse({ deleted: false }, 200, { "cache-control": "no-store" })
            }
            const params = yield* HttpRouter.params
            const ruleId = (params["ruleId"] ?? "").trim()
            if (!ruleId) return yield* jsonError(400, "ruleId is required")
            const out = yield* routingOpt.value.deleteRule(principal.accountId, ruleId)
            return yield* jsonResponse(out, 200, { "cache-control": "no-store" })
          }).pipe(Effect.catch(mapInteractionRouteError))
      ),

      declareRoute(
        ROUTE_ROUTE_ATTENTION_INTERACTION,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            if (Option.isNone(routingOpt)) {
              return yield* jsonError(501, "AttentionRoutingService is not mounted")
            }
            const params = yield* HttpRouter.params
            const interactionId = (params["interactionId"] ?? "").trim()
            if (!interactionId) return yield* jsonError(400, "interactionId is required")
            const payload = yield* decodeJsonBody(RouteInteractionRequest, req)
            const callbackUrl = resolveSandboxCallbackUrl(req)
            const out = yield* routingOpt.value.routeInteraction(
              principal.accountId,
              interactionId,
              payload,
              {
                accountId: principal.accountId,
                accountKind: principal.kind,
                workosUserId: principal.workosUserId,
                organizationId: principal.organizationId,
                label: principal.label,
                email: principal.email,
                callbackUrl
              }
            )
            return yield* jsonResponse(out, 200, { "cache-control": "no-store" })
          }).pipe(Effect.catch(mapInteractionRouteError))
      ),

      declareRoute(
        ROUTE_INTERACTION_RESUME_QUEUE,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const url = new URL(req.url, "http://localhost")
            const harness = parseOptionalHarnessQuery(url.searchParams.get("harness"))
            const localSessionId = (url.searchParams.get("localSessionId") ?? "").trim()
            const cwd = (url.searchParams.get("cwd") ?? "").trim()
            const includeConfirmParam = url.searchParams.get("includeConfirm")
            const includeConfirm =
              includeConfirmParam === null ? true : includeConfirmParam !== "false"
            const limitRaw = Number(url.searchParams.get("limit") ?? "")
            const out = yield* interactions.listResumeQueue(principal.accountId, {
              ...(harness ? { harness } : {}),
              ...(localSessionId ? { localSessionId } : {}),
              ...(cwd ? { cwd } : {}),
              includeConfirm,
              ...(Number.isFinite(limitRaw) && limitRaw > 0 ? { limit: limitRaw } : {})
            })
            return yield* jsonResponse(out, 200, { "cache-control": "no-store" })
          }).pipe(Effect.catch(mapInteractionRouteError))
      ),

      declareRoute(
        ROUTE_ACK_INTERACTION_RESUME,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const params = yield* HttpRouter.params
            const interactionId = (params["interactionId"] ?? "").trim()
            if (!interactionId) return yield* jsonError(400, "interactionId is required")
            const payload = yield* decodeJsonBody(AckInteractionResumeRequest, req).pipe(
              Effect.orElseSucceed(() => ({}))
            )
            const callbackUrl = resolveSandboxCallbackUrl(req)
            const out = yield* interactions.ackResumeDelivery(
              principal.accountId,
              interactionId,
              payload,
              {
                accountId: principal.accountId,
                accountKind: principal.kind,
                workosUserId: principal.workosUserId,
                organizationId: principal.organizationId,
                label: principal.label,
                email: principal.email,
                callbackUrl
              }
            )
            return yield* jsonResponse(out, 200, { "cache-control": "no-store" })
          }).pipe(Effect.catch(mapInteractionRouteError))
      ),

      declareRoute(
        ROUTE_WEBHOOK_INTERACTION_REPLY,
        (req) =>
          Effect.gen(function*() {
            const payload = yield* decodeJsonBody(InboundInteractionWebhookRequest, req)
            const out = yield* interactions.ingestExternalReply(payload, {
              origin: resolveOriginFromRequest(req)
            })
            return yield* jsonResponse(out, 200, { "cache-control": "no-store" })
          }).pipe(Effect.catch(mapInteractionRouteError))
      ),

      declareRoute(
        ROUTE_WEBHOOK_INTERACTION_ONE_CLICK,
        (req) =>
          Effect.gen(function*() {
            const url = new URL(req.url, "http://localhost")
            const token = (url.searchParams.get("token") ?? "").trim()
            const choiceId = (url.searchParams.get("choice") ?? "").trim()
            const note = (url.searchParams.get("note") ?? "").trim()
            if (!token || !choiceId) {
              return HttpServerResponse.text(
                renderDarklitNoticePage({
                  title: "Link not valid",
                  line: "Open the message and choose again."
                }),
                {
                  status: 400,
                  contentType: "text/html; charset=utf-8"
                }
              )
            }
            const out = yield* interactions.ingestExternalReply(
              {
                replyToken: token,
                choiceId,
                ...(note ? { text: note } : {})
              },
              { origin: resolveOriginFromRequest(req) }
            )
            const html = renderDarklitNoticePage({
              title: out.interaction.title,
              line:
                out.status === "auto_resumed"
                  ? "We sent your answer to the agent."
                  : "We saved your answer for confirmation."
            })
            return HttpServerResponse.text(html, {
              status: 200,
              contentType: "text/html; charset=utf-8",
              headers: { "cache-control": "no-store" }
            })
          }).pipe(Effect.catch(mapInteractionRouteError))
      )
    ]
  })
)
