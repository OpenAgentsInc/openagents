import { Effect, Schema } from "effect"
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http"
import { Auth, AuthError } from "../Auth.ts"
import { RemoteRuntimeAdapter, RemoteRuntimeError } from "../runtimes/index.ts"
import { declareRoute, type DeclaredRouteSpec } from "./routeAuth.ts"

/**
 * Control-Plane Remote External Agent Loop HTTP Routes (#46 / ACP-5).
 *
 * Every route declares an explicit static `authScope` audited by
 * `scripts/check-architecture.mjs` (`pnpm check:arch`).
 */

const ROUTE_DEVIN_WEBHOOK: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/webhooks/runtimes/devin",
  authScope: "public",
  summary:
    "Ingest signed Cognition Devin API v3 webhooks (verified via constant-time HMAC-SHA256 + idempotent delivery deduplication)"
}

const ROUTE_SYNC_SESSIONS: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/runtimes/:id/sync-sessions",
  authScope: "authenticated",
  summary:
    "Discover and idempotently import external sessions (Devin API v3, OpenClaw Gateway, or ACP) into SessionEventStore"
}

const ROUTE_REMOTE_TURN: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/runtimes/:id/remote-turn",
  authScope: "authenticated",
  summary:
    "Start, steer, or cancel a control-plane turn against a remote external agent runtime (Devin, OpenClaw, Hermes/OpenAI-Compat, or A2A)"
}

const ROUTE_REMOTE_APPROVAL: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/runtimes/:id/remote-approval",
  authScope: "authenticated",
  summary:
    "Respond to a pending blocking tool approval or question from a remote external agent runtime"
}

const ROUTE_DISCOVER_AGENT_CARD: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/runtimes/:id/discover-agent-card",
  authScope: "authenticated",
  summary:
    "Run SSRF-guarded A2A /.well-known/agent.json Agent Card discovery for a remote agent runtime"
}

export const REMOTE_RUNTIME_ROUTE_SPECS: ReadonlyArray<DeclaredRouteSpec> = [
  ROUTE_DEVIN_WEBHOOK,
  ROUTE_SYNC_SESSIONS,
  ROUTE_REMOTE_TURN,
  ROUTE_REMOTE_APPROVAL,
  ROUTE_DISCOVER_AGENT_CARD
]

const StringRecord = Schema.Record(Schema.String, Schema.String)

const SyncSessionsBodySchema = Schema.Struct({
  limit: Schema.optional(Schema.Number),
  secretRef: Schema.optional(Schema.String)
})

const RemoteTurnMessageSchema = Schema.Struct({
  role: Schema.Literals(["system", "user", "assistant", "tool"]),
  content: Schema.String,
  name: Schema.optional(Schema.String),
  tool_call_id: Schema.optional(Schema.String)
})

const RemoteTurnBodySchema = Schema.Struct({
  action: Schema.optional(Schema.Literals(["start", "steer", "cancel"])),
  conversationId: Schema.optional(Schema.String),
  turnId: Schema.optional(Schema.String),
  prompt: Schema.optional(Schema.String),
  message: Schema.optional(Schema.String),
  title: Schema.optional(Schema.String),
  model: Schema.optional(Schema.String),
  profile: Schema.optional(Schema.String),
  externalSessionId: Schema.optional(Schema.String),
  externalTaskId: Schema.optional(Schema.String),
  agentId: Schema.optional(Schema.String),
  tags: Schema.optional(Schema.Array(Schema.String)),
  snapshotId: Schema.optional(Schema.String),
  playbookId: Schema.optional(Schema.String),
  messages: Schema.optional(Schema.Array(RemoteTurnMessageSchema)),
  extraHeaders: Schema.optional(StringRecord),
  secretRef: Schema.optional(Schema.String),
  discoverAgentCard: Schema.optional(Schema.Boolean)
})

const RemoteApprovalBodySchema = Schema.Struct({
  conversationId: Schema.String,
  turnId: Schema.optional(Schema.String),
  ticket: Schema.optional(Schema.Number),
  approvalId: Schema.optional(Schema.String),
  approved: Schema.Boolean,
  option: Schema.optional(Schema.String),
  reason: Schema.optional(Schema.String),
  answerText: Schema.optional(Schema.String),
  externalSessionId: Schema.optional(Schema.String),
  externalTaskId: Schema.optional(Schema.String),
  secretRef: Schema.optional(Schema.String)
})

const DiscoverAgentCardBodySchema = Schema.Struct({
  baseUrl: Schema.optional(Schema.String),
  secretRef: Schema.optional(Schema.String)
})

const jsonResponse = (
  body: unknown,
  status = 200
): Effect.Effect<HttpServerResponse.HttpServerResponse> =>
  HttpServerResponse.json(body, {
    status,
    headers: { "cache-control": "no-store" }
  }).pipe(Effect.orDie)

const decodeOptionalJsonBody = <S extends Schema.Top & { readonly DecodingServices: never }>(
  req: HttpServerRequest.HttpServerRequest,
  schema: S
): Effect.Effect<S["Type"], RemoteRuntimeError> =>
  req.text.pipe(
    Effect.mapError(() => new RemoteRuntimeError("Unable to read request body.", 400, "invalid_input")),
    Effect.flatMap((rawText) => {
      const trimmed = rawText.trim()
      if (trimmed.length === 0) {
        return Schema.decodeUnknownEffect(schema)({}).pipe(
          Effect.mapError(
            () => new RemoteRuntimeError("Missing required JSON request body.", 400, "invalid_input")
          )
        )
      }
      let parsed: unknown
      try {
        parsed = JSON.parse(trimmed)
      } catch {
        return Effect.fail(new RemoteRuntimeError("Invalid JSON request body.", 400, "invalid_input"))
      }
      return Schema.decodeUnknownEffect(schema)(parsed).pipe(
        Effect.mapError(
          (err) =>
            new RemoteRuntimeError(
              `Invalid request payload: ${String(err)}`,
              400,
              "invalid_input"
            )
        )
      )
    })
  )

const readRuntimeIdParam = (): Effect.Effect<string, RemoteRuntimeError, HttpRouter.RouteContext> =>
  Effect.gen(function*() {
    const params = yield* HttpRouter.params
    const raw = (params["id"] ?? "").trim()
    let id = raw
    try {
      id = decodeURIComponent(raw).trim()
    } catch {
      id = raw
    }
    if (id.length === 0 || id.length > 160) {
      return yield* Effect.fail(
        new RemoteRuntimeError("Invalid runtime id.", 400, "invalid_input")
      )
    }
    return id
  })

const readHeader = (
  req: HttpServerRequest.HttpServerRequest,
  names: ReadonlyArray<string>
): string | undefined => {
  for (const name of names) {
    const val = req.headers[name.toLowerCase()]
    if (typeof val === "string" && val.trim().length > 0) return val.trim()
  }
  return undefined
}

const mapError = (err: unknown): Effect.Effect<HttpServerResponse.HttpServerResponse> => {
  if (err instanceof AuthError) {
    return jsonResponse({ error: err.message, code: "unauthenticated" }, err.status)
  }
  if (err instanceof RemoteRuntimeError) {
    return jsonResponse({ error: err.message, code: err.code }, err.status)
  }
  return jsonResponse({ error: "Remote runtime adapter error.", code: "internal_error" }, 500)
}

export const RemoteRuntimeRoutes = HttpRouter.addAll(
  Effect.gen(function*() {
    const auth = yield* Auth
    const adapter = yield* RemoteRuntimeAdapter

    const authenticate = (req: HttpServerRequest.HttpServerRequest) =>
      auth.resolveHeaders(req.headers, req.method)

    return [
      declareRoute(ROUTE_DEVIN_WEBHOOK, (req) =>
        Effect.gen(function*() {
          const rawBody = yield* req.text.pipe(
            Effect.mapError(
              () => new RemoteRuntimeError("Unable to read webhook request body.", 400, "invalid_input")
            )
          )
          const signatureHeader = readHeader(req, [
            "x-devin-signature",
            "x-signature-256",
            "x-hub-signature-256"
          ])
          const deliveryIdHeader = readHeader(req, [
            "x-devin-delivery",
            "x-webhook-delivery",
            "x-delivery-id",
            "x-request-id"
          ])
          const url = new URL(req.url, "http://localhost")
          const runtimeId = url.searchParams.get("runtimeId")?.trim() || undefined
          const accountId = url.searchParams.get("accountId")?.trim() || undefined
          const conversationId = url.searchParams.get("conversationId")?.trim() || undefined
          const turnId = url.searchParams.get("turnId")?.trim() || undefined

          const result = yield* adapter.handleDevinWebhook({
            rawBody,
            signatureHeader,
            deliveryIdHeader,
            runtimeId,
            accountId,
            conversationId,
            turnId
          })

          return yield* jsonResponse(result, 200)
        }).pipe(Effect.catch(mapError))
      ),

      declareRoute(ROUTE_SYNC_SESSIONS, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const runtimeId = yield* readRuntimeIdParam()
          const body = yield* decodeOptionalJsonBody(req, SyncSessionsBodySchema)
          const result = yield* adapter.syncExternalSessions({
            accountId: principal.accountId,
            runtimeId,
            limit: body.limit,
            secretRef: body.secretRef
          })
          return yield* jsonResponse({ ok: true, ...result }, 200)
        }).pipe(Effect.catch(mapError))
      ),

      declareRoute(ROUTE_REMOTE_TURN, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const runtimeId = yield* readRuntimeIdParam()
          const body = yield* decodeOptionalJsonBody(req, RemoteTurnBodySchema)
          const action = body.action ?? "start"

          if (action === "steer") {
            const conversationId = body.conversationId?.trim() ?? ""
            const message = (body.message ?? body.prompt ?? "").trim()
            if (conversationId.length === 0 || message.length === 0) {
              return yield* Effect.fail(
                new RemoteRuntimeError(
                  "Steer requires both conversationId and message/prompt.",
                  400,
                  "invalid_input"
                )
              )
            }
            const steered = yield* adapter.steerTurn({
              accountId: principal.accountId,
              runtimeId,
              conversationId,
              externalSessionId: body.externalSessionId,
              message,
              secretRef: body.secretRef
            })
            return yield* jsonResponse(steered, 200)
          }

          if (action === "cancel") {
            const conversationId = body.conversationId?.trim() ?? ""
            if (conversationId.length === 0) {
              return yield* Effect.fail(
                new RemoteRuntimeError("Cancel requires conversationId.", 400, "invalid_input")
              )
            }
            const cancelled = yield* adapter.cancelTurn({
              accountId: principal.accountId,
              runtimeId,
              conversationId,
              turnId: body.turnId,
              externalSessionId: body.externalSessionId,
              externalTaskId: body.externalTaskId,
              secretRef: body.secretRef
            })
            return yield* jsonResponse({ ok: true, ...cancelled }, 200)
          }

          const prompt = (body.prompt ?? body.message ?? "").trim()
          if (prompt.length === 0) {
            return yield* Effect.fail(
              new RemoteRuntimeError("Remote turn requires a non-empty prompt.", 400, "invalid_input")
            )
          }
          const result = yield* adapter.startTurn({
            accountId: principal.accountId,
            runtimeId,
            conversationId: body.conversationId,
            turnId: body.turnId,
            prompt,
            title: body.title,
            model: body.model,
            profile: body.profile,
            externalSessionId: body.externalSessionId,
            agentId: body.agentId,
            tags: body.tags,
            snapshotId: body.snapshotId,
            playbookId: body.playbookId,
            messages: body.messages,
            extraHeaders: body.extraHeaders,
            secretRef: body.secretRef,
            discoverAgentCard: body.discoverAgentCard
          })
          return yield* jsonResponse({ ok: true, result }, 200)
        }).pipe(Effect.catch(mapError))
      ),

      declareRoute(ROUTE_REMOTE_APPROVAL, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const runtimeId = yield* readRuntimeIdParam()
          const body = yield* decodeOptionalJsonBody(req, RemoteApprovalBodySchema)
          const result = yield* adapter.respondApproval({
            accountId: principal.accountId,
            runtimeId,
            conversationId: body.conversationId,
            turnId: body.turnId,
            ticket: body.ticket,
            approvalId: body.approvalId,
            approved: body.approved,
            option: body.option,
            reason: body.reason,
            answerText: body.answerText,
            externalSessionId: body.externalSessionId,
            externalTaskId: body.externalTaskId,
            secretRef: body.secretRef
          })
          return yield* jsonResponse(result, 200)
        }).pipe(Effect.catch(mapError))
      ),

      declareRoute(ROUTE_DISCOVER_AGENT_CARD, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const runtimeId = yield* readRuntimeIdParam()
          const body = yield* decodeOptionalJsonBody(req, DiscoverAgentCardBodySchema)
          const card = yield* adapter.discoverAgentCard({
            accountId: principal.accountId,
            ...(body.baseUrl ? { baseUrl: body.baseUrl } : { runtimeId }),
            secretRef: body.secretRef
          })
          return yield* jsonResponse({ ok: true, agentCard: card }, 200)
        }).pipe(Effect.catch(mapError))
      )
    ]
  })
)
