import { Effect, Schema } from "effect"
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http"
import {
  ApproveBrowserActionRequestSchema,
  BrowserActionRequestSchema,
  CompleteBrowserSignInRequestSchema,
  StartBrowserSignInRequestSchema
} from "@openagentsinc/shared/browser-policy-schema.ts"
import { Auth, AuthError } from "../Auth.ts"
import {
  BrowserSessionVault,
  BrowserSessionVaultError
} from "../BrowserSessionVault.ts"
import { declareRoute, type DeclaredRouteSpec } from "./routeAuth.ts"

const ROUTE_LIST_BROWSER_SESSIONS: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/browser-sessions",
  authScope: "authenticated",
  summary:
    "List authenticated external browser sessions (non-secret metadata only; zero cookies or ciphertext)"
}

const ROUTE_START_BROWSER_SIGNIN: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/browser-sessions/signin",
  authScope: "authenticated",
  summary:
    "Initiate a Human-Supremacy browser sign-in flow for an explicit public https:// origin"
}

const ROUTE_COMPLETE_BROWSER_SIGNIN: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/browser-sessions/:id/complete",
  authScope: "authenticated",
  summary:
    "Persist an AES-256-GCM encrypted browser cookie/storage snapshot after human sign-in handback"
}

const ROUTE_ACT_BROWSER_SESSION: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/browser-sessions/:id/act",
  authScope: "authenticated",
  summary:
    "Evaluate and execute a policy-guarded action on an authenticated browser session (pausing with ApprovalCard on writes)"
}

const ROUTE_APPROVE_BROWSER_ACTION: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/browser-sessions/:id/approve",
  authScope: "authenticated",
  summary:
    "Confirm a pending ApprovalCard challenge and mint a single-use approvalToken for a write browser action"
}

const ROUTE_REVOKE_BROWSER_SESSION: DeclaredRouteSpec = {
  method: "DELETE",
  path: "/api/browser-sessions/:id",
  authScope: "authenticated",
  summary:
    "One-click wipe and revoke an authenticated browser session, permanently erasing encrypted cookies/storage"
}

export const BROWSER_SESSION_ROUTE_SPECS: ReadonlyArray<DeclaredRouteSpec> = [
  ROUTE_LIST_BROWSER_SESSIONS,
  ROUTE_START_BROWSER_SIGNIN,
  ROUTE_COMPLETE_BROWSER_SIGNIN,
  ROUTE_ACT_BROWSER_SESSION,
  ROUTE_APPROVE_BROWSER_ACTION,
  ROUTE_REVOKE_BROWSER_SESSION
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
  schema: S
): Effect.Effect<S["Type"], BrowserSessionVaultError> =>
  req.json.pipe(
    Effect.mapError(
      () => new BrowserSessionVaultError("Invalid JSON request body.", 400, "invalid_input")
    ),
    Effect.flatMap((raw) => {
      // Strictly reject raw password fields in any browser session API request (Zero Password Capture)
      if (raw && typeof raw === "object" && !Array.isArray(raw)) {
        const rec = raw as Record<string, unknown>
        if ("password" in rec || "passwd" in rec || "rawPassword" in rec) {
          return Effect.fail(
            new BrowserSessionVaultError(
              "Raw passwords are never accepted by Authenticated Browser Sessions. Sign in directly inside the browser viewport via Take Control.",
              400,
              "invalid_input"
            )
          )
        }
      }
      return Schema.decodeUnknownEffect(schema)(raw).pipe(
        Effect.mapError(
          (err) =>
            new BrowserSessionVaultError(
              `Invalid browser session payload: ${String(err)}`,
              400,
              "invalid_input"
            )
        )
      )
    })
  )

const mapError = (err: unknown): Effect.Effect<HttpServerResponse.HttpServerResponse> => {
  if (err instanceof AuthError) {
    return jsonResponse({ error: err.message, code: "unauthenticated" }, err.status)
  }
  if (err instanceof BrowserSessionVaultError) {
    return jsonResponse({ error: err.message, code: err.code }, err.status)
  }
  return jsonResponse({ error: "Internal browser session vault error.", code: "persistence_error" }, 500)
}

const readSessionIdParam = Effect.gen(function*() {
  const params = yield* HttpRouter.params
  const id = decodeURIComponent((params["id"] ?? "").trim())
  if (!id || id.length > 128) {
    return yield* Effect.fail(
      new BrowserSessionVaultError("Invalid browser session id.", 400, "invalid_input")
    )
  }
  return id
})

export const BrowserSessionRoutes = HttpRouter.addAll(
  Effect.gen(function*() {
    const auth = yield* Auth
    const vault = yield* BrowserSessionVault

    const authenticate = (req: HttpServerRequest.HttpServerRequest) =>
      auth.resolveHeaders(req.headers, req.method)

    return [
      declareRoute(ROUTE_LIST_BROWSER_SESSIONS, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const sessions = yield* vault.listSessions(principal.accountId)
          return yield* jsonResponse({
            sessions,
            policy: vault.policySummary(),
            checkedAtMs: Date.now()
          })
        }).pipe(Effect.catch(mapError))
      ),

      declareRoute(ROUTE_START_BROWSER_SIGNIN, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const body = yield* readJsonBody(req, StartBrowserSignInRequestSchema)
          const started = yield* vault.startSignIn(principal.accountId, body)
          return yield* jsonResponse({ ok: true, ...started }, 201)
        }).pipe(Effect.catch(mapError))
      ),

      declareRoute(ROUTE_COMPLETE_BROWSER_SIGNIN, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const id = yield* readSessionIdParam
          const body = yield* readJsonBody(req, CompleteBrowserSignInRequestSchema)
          const session = yield* vault.completeSignIn(principal.accountId, id, body)
          return yield* jsonResponse({ ok: true, session })
        }).pipe(Effect.catch(mapError))
      ),

      declareRoute(ROUTE_ACT_BROWSER_SESSION, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const id = yield* readSessionIdParam
          const body = yield* readJsonBody(req, BrowserActionRequestSchema)
          const result = yield* vault.evaluateAction(principal.accountId, id, body)
          if (result.status === "approval_required") {
            return yield* jsonResponse({ ok: false, ...result }, 202)
          }
          return yield* jsonResponse({ ok: true, ...result }, 200)
        }).pipe(Effect.catch(mapError))
      ),

      declareRoute(ROUTE_APPROVE_BROWSER_ACTION, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const id = yield* readSessionIdParam
          const body = yield* readJsonBody(req, ApproveBrowserActionRequestSchema)
          const approved = yield* vault.approvePendingAction(
            principal.accountId,
            id,
            body.approvalId
          )
          return yield* jsonResponse({ ok: true, ...approved })
        }).pipe(Effect.catch(mapError))
      ),

      declareRoute(ROUTE_REVOKE_BROWSER_SESSION, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const id = yield* readSessionIdParam
          const result = yield* vault.revokeSession(principal.accountId, id)
          return yield* jsonResponse({
            ok: true,
            sessionId: id,
            revoked: result.revoked
          })
        }).pipe(Effect.catch(mapError))
      )
    ]
  })
)
