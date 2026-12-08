import { Effect, Schema } from "effect"
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http"
import {
  CompleteConsumerOAuthRequestSchema,
  CONSUMER_OAUTH_PROVIDERS,
  EmailDraftDecisionRequestSchema,
  isConsumerOAuthProviderKind,
  RunEmailTriageRequestSchema,
  StartConsumerOAuthRequestSchema,
  type EmailDraftStatus
} from "@openagentsinc/shared/consumer-oauth.ts"
import { Auth, AuthError } from "../Auth.ts"
import { ConsumerOAuthError, ConsumerOAuthService } from "../ConsumerOAuthService.ts"
import { declareRoute, type DeclaredRouteSpec } from "./routeAuth.ts"

const ROUTE_LIST_CONSUMER_APPS: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/consumer-apps",
  authScope: "authenticated",
  summary:
    "List connected consumer OAuth apps (strictly non-secret metadata; zero access/refresh tokens)"
}

const ROUTE_CONNECT_CONSUMER_APP: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/consumer-apps/:provider/connect",
  authScope: "authenticated",
  summary:
    "Start 1-click OAuth 2.1 + PKCE S256 connect flow for a consumer provider (google_workspace, slack, notion)"
}

const ROUTE_CALLBACK_CONSUMER_APP: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/consumer-apps/:provider/callback",
  authScope: "authenticated",
  summary:
    "Verify anti-CSRF state and PKCE S256 verifier, exchange OAuth code, encrypt tokens with AES-256-GCM + AAD, and return non-secret metadata"
}

const ROUTE_REVOKE_CONSUMER_APP: DeclaredRouteSpec = {
  method: "DELETE",
  path: "/api/consumer-apps/:provider",
  authScope: "authenticated",
  summary:
    "Disconnect a consumer OAuth provider and permanently wipe encrypted token ciphertext"
}

const ROUTE_LIST_EMAIL_DRAFTS: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/consumer-apps/drafts",
  authScope: "authenticated",
  summary:
    "List email drafts awaiting approval or previously resolved for the authenticated account"
}

const ROUTE_DECIDE_EMAIL_DRAFT: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/consumer-apps/drafts/:draftId/decision",
  authScope: "authenticated",
  summary:
    "Apply an explicit user DraftApprovalCard decision (approve_send, edit, snooze, archive, reject) to a pending email draft"
}

const ROUTE_RUN_EMAIL_TRIAGE: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/consumer-apps/triage",
  authScope: "authenticated",
  summary:
    "Run conversational inbox triage to filter newsletters/slop, score VIP/actionable messages, generate pending drafts, and notify VIP drafts"
}

export const CONSUMER_OAUTH_ROUTE_SPECS: ReadonlyArray<DeclaredRouteSpec> = [
  ROUTE_LIST_CONSUMER_APPS,
  ROUTE_CONNECT_CONSUMER_APP,
  ROUTE_CALLBACK_CONSUMER_APP,
  ROUTE_REVOKE_CONSUMER_APP,
  ROUTE_LIST_EMAIL_DRAFTS,
  ROUTE_DECIDE_EMAIL_DRAFT,
  ROUTE_RUN_EMAIL_TRIAGE
]

const jsonResponse = (
  body: unknown,
  status = 200
): Effect.Effect<HttpServerResponse.HttpServerResponse> =>
  HttpServerResponse.json(body, {
    status,
    headers: { "cache-control": "no-store" }
  }).pipe(Effect.orDie)

const readJsonBody = <S extends Schema.Top & { readonly DecodingServices: never }>(
  req: HttpServerRequest.HttpServerRequest,
  schema: S,
  allowEmptyObject = false
): Effect.Effect<S["Type"], ConsumerOAuthError> =>
  req.text.pipe(
    Effect.mapError(
      () => new ConsumerOAuthError("Invalid JSON request body.", 400, "invalid_input")
    ),
    Effect.flatMap((text) => {
      const trimmed = text.trim()
      const decodedRaw =
        trimmed.length === 0 && allowEmptyObject
          ? Effect.succeed<unknown>({})
          : Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown))(trimmed).pipe(
              Effect.mapError(
                () => new ConsumerOAuthError("Invalid JSON request body.", 400, "invalid_input")
              )
            )
      return Effect.flatMap(decodedRaw, (raw) =>
        Schema.decodeUnknownEffect(schema)(raw).pipe(
          Effect.mapError(
            (err) =>
              new ConsumerOAuthError(
                `Invalid consumer OAuth payload: ${String(err)}`,
                400,
                "invalid_input"
              )
          )
        )
      )
    })
  )

const mapError = (err: unknown): Effect.Effect<HttpServerResponse.HttpServerResponse> => {
  if (err instanceof AuthError) {
    return jsonResponse({ error: err.message, code: "unauthenticated" }, err.status)
  }
  if (err instanceof ConsumerOAuthError) {
    return jsonResponse({ error: err.message, code: err.code }, err.status)
  }
  return jsonResponse({ error: "Internal consumer OAuth service error.", code: "upstream_error" }, 500)
}

const readProviderParam = Effect.gen(function*() {
  const params = yield* HttpRouter.params
  const raw = decodeURIComponent((params["provider"] ?? "").trim()).toLowerCase()
  if (!isConsumerOAuthProviderKind(raw)) {
    return yield* Effect.fail(
      new ConsumerOAuthError(
        `Unsupported consumer OAuth provider "${raw}". Supported: google_workspace, slack, notion.`,
        400,
        "invalid_provider"
      )
    )
  }
  return raw
})

const readDraftIdParam = Effect.gen(function*() {
  const params = yield* HttpRouter.params
  const draftId = decodeURIComponent((params["draftId"] ?? "").trim())
  if (draftId.length === 0 || draftId.length > 128) {
    return yield* Effect.fail(
      new ConsumerOAuthError("Invalid draftId parameter.", 400, "invalid_input")
    )
  }
  return draftId
})

const parseStatusFilter = (rawUrl: string): EmailDraftStatus | undefined => {
  try {
    const parsed = new URL(rawUrl, "http://localhost")
    const st = (parsed.searchParams.get("status") ?? "").trim()
    if (
      st === "pending_approval" ||
      st === "approved_sent" ||
      st === "snoozed" ||
      st === "archived" ||
      st === "rejected"
    ) {
      return st
    }
  } catch {
    // ignore
  }
  return undefined
}

export const ConsumerOAuthRoutes = HttpRouter.addAll(
  Effect.gen(function*() {
    const auth = yield* Auth
    const consumerOAuth = yield* ConsumerOAuthService

    const authenticate = (req: HttpServerRequest.HttpServerRequest) =>
      auth.resolveHeaders(req.headers, req.method)

    return [
      declareRoute(ROUTE_LIST_CONSUMER_APPS, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const connections = yield* consumerOAuth.listConnections(principal.accountId)
          return yield* jsonResponse({
            connections,
            providers: [
              CONSUMER_OAUTH_PROVIDERS.google_workspace,
              CONSUMER_OAUTH_PROVIDERS.slack,
              CONSUMER_OAUTH_PROVIDERS.notion
            ],
            checkedAtMs: Date.now()
          })
        }).pipe(Effect.catch(mapError))
      ),

      declareRoute(ROUTE_LIST_EMAIL_DRAFTS, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const status = parseStatusFilter(req.url)
          const drafts = yield* consumerOAuth.listDrafts(
            principal.accountId,
            status !== undefined ? { status } : undefined
          )
          return yield* jsonResponse({
            drafts,
            checkedAtMs: Date.now()
          })
        }).pipe(Effect.catch(mapError))
      ),

      declareRoute(ROUTE_RUN_EMAIL_TRIAGE, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const body = yield* readJsonBody(req, RunEmailTriageRequestSchema, true)
          const result = yield* consumerOAuth.runEmailTriage(principal.accountId, body)
          return yield* jsonResponse({ ok: true, ...result })
        }).pipe(Effect.catch(mapError))
      ),

      declareRoute(ROUTE_DECIDE_EMAIL_DRAFT, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const draftId = yield* readDraftIdParam
          const body = yield* readJsonBody(req, EmailDraftDecisionRequestSchema)

          switch (body.decision) {
            case "edit": {
              if (!body.body || body.body.trim().length === 0) {
                return yield* Effect.fail(
                  new ConsumerOAuthError("body is required when decision='edit'.", 400, "invalid_input")
                )
              }
              const updated = yield* consumerOAuth.updateDraftBody(
                principal.accountId,
                draftId,
                body.body
              )
              return yield* jsonResponse({ ok: true, draft: updated })
            }
            case "snooze": {
              const updated = yield* consumerOAuth.snoozeDraft(
                principal.accountId,
                draftId,
                body.snoozedUntilMs
              )
              return yield* jsonResponse({ ok: true, draft: updated })
            }
            case "archive": {
              const updated = yield* consumerOAuth.archiveDraft(principal.accountId, draftId)
              return yield* jsonResponse({ ok: true, draft: updated })
            }
            case "reject": {
              const updated = yield* consumerOAuth.rejectDraft(principal.accountId, draftId)
              return yield* jsonResponse({ ok: true, draft: updated })
            }
            case "approve_send": {
              // If user edited draft text inline inside DraftApprovalCard before clicking Approve & Send,
              // persist the edited body first (when no pre-issued approvalToken is supplied).
              if (
                body.body !== undefined &&
                body.body.trim().length > 0 &&
                body.approvalToken === undefined
              ) {
                yield* consumerOAuth.updateDraftBody(principal.accountId, draftId, body.body)
              }
              // If caller supplied an explicit approvalToken, validate & consume that exact token;
              // otherwise mint a single-use user confirmation token for this authenticated UI decision
              // and immediately verify + consume it inside `approveAndSendDraft`.
              let tokenToUse = body.approvalToken
              if (tokenToUse === undefined) {
                const issued = yield* consumerOAuth.issueDraftApprovalToken(
                  principal.accountId,
                  draftId
                )
                tokenToUse = issued.approvalToken
              }
              const sent = yield* consumerOAuth.approveAndSendDraft(
                principal.accountId,
                draftId,
                tokenToUse
              )
              return yield* jsonResponse({
                ok: true,
                draft: sent.draft,
                sent: sent.sent,
                providerMessageId: sent.providerMessageId
              })
            }
          }
        }).pipe(Effect.catch(mapError))
      ),

      declareRoute(ROUTE_CONNECT_CONSUMER_APP, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const provider = yield* readProviderParam
          const body = yield* readJsonBody(req, StartConsumerOAuthRequestSchema, true)
          const started = yield* consumerOAuth.startOAuthConnect(principal.accountId, provider, {
            ...body,
            ...(body.accountHint === undefined && principal.email
              ? { accountHint: principal.email }
              : {})
          })
          return yield* jsonResponse({ ok: true, ...started }, 201)
        }).pipe(Effect.catch(mapError))
      ),

      declareRoute(ROUTE_CALLBACK_CONSUMER_APP, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const provider = yield* readProviderParam
          const body = yield* readJsonBody(req, CompleteConsumerOAuthRequestSchema)
          const connection = yield* consumerOAuth.completeOAuthCallback(principal.accountId, {
            provider,
            state: body.state,
            code: body.code
          })
          return yield* jsonResponse({ ok: true, connection })
        }).pipe(Effect.catch(mapError))
      ),

      declareRoute(ROUTE_REVOKE_CONSUMER_APP, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const provider = yield* readProviderParam
          const res = yield* consumerOAuth.revokeConnection(principal.accountId, provider)
          return yield* jsonResponse({ ok: true, ...res })
        }).pipe(Effect.catch(mapError))
      )
    ]
  })
)
