/**
 * GitHub OAuth Integration, WorkOS Pipes PKCE Native Handoff, and Starter Credit Claim HTTP routes.
 */
import { createHash, randomBytes } from "node:crypto"
import { Effect, Layer } from "effect"
import { HttpRouter, type HttpServerRequest } from "effect/http"
import { STARTER_CREDIT_DOLLARS } from "@openagentsinc/shared/credits.ts"
import { signOAuthState, verifyOAuthState } from "../Auth.ts"
import {
  ApiRouteSharedContext,
  ApiRouteSharedContextLive,
  GH_STATE_COOKIE_NAME,
  ghPkceCookieSpec,
  ghStateCookieSpec,
  isAllowedNativeGitHubCallback,
  isSecureCookieRequest,
  jsonError,
  jsonResponse,
  mapAnyError,
  nativeGitHubDoneResponse,
  redirectResponse,
  resolveRequestOrigin,
  sanitizeReturnTo
} from "../http/apiRouteHelpers.ts"
import { declareRoute, type DeclaredRouteSpec } from "./routeAuth.ts"

const ROUTE_GITHUB_CONNECT_GET: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/auth/github/connect",
  authScope: "authenticated",
  summary: "Start browser GitHub OAuth or WorkOS Pipes PKCE connection flow"
}

const ROUTE_GITHUB_CONNECT_POST: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/auth/github/connect",
  authScope: "authenticated",
  summary: "Return GitHub OAuth or signed native handoff authorize URL as JSON"
}

const ROUTE_INTEGRATIONS_GITHUB_CONNECT_POST: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/integrations/github/connect",
  authScope: "authenticated",
  summary: "Return GitHub integration OAuth or signed native handoff authorize URL as JSON"
}

const ROUTE_GITHUB_NATIVE_START: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/auth/github/native-start",
  authScope: "oauth_scoped",
  summary: "Start native app GitHub OAuth handoff via WorkOS Pipes PKCE"
}

const ROUTE_GITHUB_NATIVE_COMPLETE: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/auth/github/native-complete",
  authScope: "oauth_scoped",
  summary: "Complete non-PKCE native GitHub connection trampoline and deep-link back to app"
}

const ROUTE_GITHUB_CALLBACK_LEGACY: DeclaredRouteSpec = {
  method: "GET",
  path: "/auth/github/callback",
  authScope: "oauth_scoped",
  summary: "Complete self-hosted GitHub OAuth authorization callback"
}

const ROUTE_GITHUB_CALLBACK_API: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/auth/github/callback",
  authScope: "oauth_scoped",
  summary: "Complete API-prefixed GitHub OAuth authorization callback"
}

const ROUTE_CREDITS_STATUS: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/credits/status",
  authScope: "authenticated",
  summary: "Fetch USD credit balance, starter grant eligibility, and GitHub verification status"
}

const ROUTE_CREDITS_CLAIM: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/credits/claim",
  authScope: "authenticated",
  summary: "Claim starter USD credits after verifying connected GitHub account age and uniqueness"
}

const ROUTE_GITHUB_DISCONNECT: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/auth/github/disconnect",
  authScope: "authenticated",
  summary: "Disconnect linked GitHub credentials from WorkOS Pipes and account store"
}

export const GITHUB_AUTH_ROUTE_SPECS: ReadonlyArray<DeclaredRouteSpec> = [
  ROUTE_GITHUB_CONNECT_GET,
  ROUTE_GITHUB_CONNECT_POST,
  ROUTE_INTEGRATIONS_GITHUB_CONNECT_POST,
  ROUTE_GITHUB_NATIVE_START,
  ROUTE_GITHUB_NATIVE_COMPLETE,
  ROUTE_GITHUB_CALLBACK_LEGACY,
  ROUTE_GITHUB_CALLBACK_API,
  ROUTE_CREDITS_STATUS,
  ROUTE_CREDITS_CLAIM,
  ROUTE_GITHUB_DISCONNECT
]

export const GithubAuthRoutes = HttpRouter.addAll(
  Effect.gen(function*() {
    const {
      auth,
      ghStore,
      workos,
      creditLedger,
      authenticate,
      resolveVerifiedGitHubIdentity,
      resolveCreditStatusForPrincipal,
      autoClaimStarterForNative
    } = yield* ApiRouteSharedContext

    const handleGitHubConnectJson = (req: HttpServerRequest.HttpServerRequest) =>
      Effect.gen(function*() {
        if (!ghStore.oauthConfigured && !workos.enabled) {
          return yield* jsonError(503, "GitHub integration is not configured.")
        }
        const principal = yield* authenticate(req)
        const rawBody = yield* req.json.pipe(Effect.orElseSucceed(() => ({})))
        const body =
          typeof rawBody === "object" && rawBody !== null && !Array.isArray(rawBody)
            ? (rawBody as Record<string, unknown>)
            : {}
        const returnTo = sanitizeReturnTo(
          typeof body["returnTo"] === "string"
            ? body["returnTo"]
            : typeof body["return_to"] === "string"
              ? body["return_to"]
              : "/claim?auto_claim=1",
          "/claim?auto_claim=1"
        )
        const nativeRedirectUri = isAllowedNativeGitHubCallback(
          typeof body["nativeRedirectUri"] === "string"
            ? body["nativeRedirectUri"]
            : typeof body["native_redirect_uri"] === "string"
              ? body["native_redirect_uri"]
              : undefined
        )
        const origin = resolveRequestOrigin(req)

        if (workos.enabled && principal.workosUserId) {
          if (nativeRedirectUri && auth.sessionSecret.length > 0) {
            const handoffToken = signOAuthState(
              {
                nonce: randomBytes(16).toString("hex"),
                returnTo,
                nativeRedirectUri,
                accountId: principal.accountId,
                workosUserId: principal.workosUserId,
                organizationId: principal.organizationId,
                email: principal.email,
                label: principal.label
              },
              auth.sessionSecret
            )
            const authorizeUrl = `${origin}/api/auth/github/native-start?token=${encodeURIComponent(handoffToken)}`
            return yield* jsonResponse({
              ok: true,
              authorizeUrl,
              url: authorizeUrl
            })
          }
          const authorizeUrl = yield* workos.getGitHubAuthorizeUrl({
            userId: principal.workosUserId,
            organizationId: principal.organizationId,
            returnTo: `${origin}${returnTo}`
          })
          return yield* jsonResponse({
            ok: true,
            authorizeUrl,
            url: authorizeUrl
          })
        }

        if (ghStore.oauthConfigured) {
          const state = signOAuthState(
            {
              nonce: randomBytes(16).toString("hex"),
              returnTo,
              accountId: principal.accountId,
              workosUserId: principal.workosUserId,
              organizationId: principal.organizationId,
              email: principal.email,
              label: principal.label,
              ...(nativeRedirectUri ? { nativeRedirectUri } : {})
            },
            auth.sessionSecret
          )
          const authorizeUrl = yield* ghStore.buildAuthorizeUrl({ state })
          return yield* jsonResponse({
            ok: true,
            authorizeUrl,
            url: authorizeUrl
          })
        }

        return yield* jsonError(503, "GitHub integration is not configured.")
      }).pipe(Effect.catch(mapAnyError))

    const handleGitHubOAuthCallback = (req: HttpServerRequest.HttpServerRequest) =>
      Effect.gen(function*() {
        const secure = isSecureCookieRequest(req)
        const clearGhState = ghStateCookieSpec("", secure, 0)
        const url = new URL(req.url, "http://localhost")
        const errorParam = (url.searchParams.get("error") ?? "").trim()
        const code = (url.searchParams.get("code") ?? "").trim()
        const stateParam = (url.searchParams.get("state") ?? "").trim()

        if (errorParam.length > 0) {
          yield* Effect.logWarning(`github.callback error=${errorParam}`)
          const codeKey = errorParam === "access_denied" ? "github_cancelled" : "github_link_failed"
          return redirectResponse(`/login?error=${codeKey}`, [clearGhState])
        }

        const cookieState = auth.readCookie(req.headers, GH_STATE_COOKIE_NAME)
        let verifiedState =
          cookieState && stateParam === cookieState
            ? verifyOAuthState(cookieState, auth.sessionSecret)
            : null
        let fromSignedNativeState = false
        if (!verifiedState && stateParam.length > 0) {
          const candidate = verifyOAuthState(stateParam, auth.sessionSecret)
          if (candidate && candidate.accountId) {
            verifiedState = candidate
            fromSignedNativeState = true
          }
        }
        if (!verifiedState || code.length === 0) {
          yield* Effect.logWarning("github.callback invalid_or_missing_state")
          return redirectResponse("/login?error=github_link_failed", [clearGhState])
        }

        const returnTo = sanitizeReturnTo(verifiedState.returnTo, "/chat")
        const cookiePrincipal = yield* authenticate(req).pipe(Effect.orElseSucceed(() => null))
        const targetPrincipal =
          cookiePrincipal ??
          (fromSignedNativeState && verifiedState.accountId
            ? {
                accountId: verifiedState.accountId,
                workosUserId: verifiedState.workosUserId,
                organizationId: verifiedState.organizationId,
                label: verifiedState.label ?? verifiedState.email ?? verifiedState.accountId,
                email: verifiedState.email
              }
            : null)
        if (!targetPrincipal) {
          return redirectResponse(`/login?next=${encodeURIComponent(returnTo)}`, [clearGhState])
        }

        const exchanged = yield* ghStore.exchangeCode({ code }).pipe(
          Effect.tapError((err) =>
            Effect.logError(`github.callback exchange_failed msg=${err.message}`)
          ),
          Effect.catch(() => Effect.succeed(null))
        )
        if (exchanged === null) {
          return redirectResponse("/login?error=github_link_failed", [clearGhState])
        }

        const profile = yield* ghStore.fetchProfile({
          accessToken: exchanged.accessToken,
          fallbackName: targetPrincipal.label,
          fallbackEmail: targetPrincipal.email
        })

        yield* ghStore
          .save(targetPrincipal.accountId, {
            token: exchanged.accessToken,
            login: profile.login,
            name: profile.name,
            email: profile.email,
            scopes: exchanged.scopes
          })
          .pipe(
            Effect.tapError((err) =>
              Effect.logError(`github.callback store_save_failed msg=${err.message}`)
            )
          )

        if (workos.enabled && targetPrincipal.workosUserId && workos.saveGitHubConnection) {
          yield* workos
            .saveGitHubConnection({
              userId: targetPrincipal.workosUserId,
              organizationId: targetPrincipal.organizationId,
              accessToken: exchanged.accessToken,
              scopes: exchanged.scopes,
              login: profile.login,
              name: profile.name
            })
            .pipe(
              Effect.tap(() =>
                Effect.logInfo(`github.callback synced_workos_pipes login=${profile.login}`)
              ),
              Effect.catch((err) =>
                Effect.logWarning(`github.callback workos_pipes_sync_skipped msg=${err.message}`)
              )
            )
        }

        yield* Effect.logInfo(
          `github.callback connected account=${targetPrincipal.accountId} login=${profile.login} scopes=${exchanged.scopes.join(",")}`
        )

        const nativeTarget = isAllowedNativeGitHubCallback(verifiedState.nativeRedirectUri)
        if (nativeTarget) {
          const cbUrl = new URL(nativeTarget)
          cbUrl.searchParams.set("connected", "1")
          if (profile.login) cbUrl.searchParams.set("login", profile.login)
          return redirectResponse(cbUrl.toString(), [clearGhState])
        }

        return redirectResponse(returnTo, [clearGhState])
      }).pipe(Effect.catch(mapAnyError))

    return [
      declareRoute(
        ROUTE_GITHUB_CONNECT_GET,
        (req) =>
          Effect.gen(function*() {
            if (!ghStore.oauthConfigured && !workos.enabled) {
              return yield* jsonError(503, "GitHub integration is not configured.")
            }
            const url = new URL(req.url, "http://localhost")
            const returnTo = sanitizeReturnTo(url.searchParams.get("return_to"))
            const principal = yield* authenticate(req).pipe(Effect.orElseSucceed(() => null))
            if (!principal || (!principal.workosUserId && auth.mode === "required")) {
              const chain = `/api/auth/github/connect?return_to=${encodeURIComponent(returnTo)}`
              return redirectResponse(`/login?next=${encodeURIComponent(chain)}`)
            }
            const origin = resolveRequestOrigin(req)
            const secure = isSecureCookieRequest(req)
            if (workos.enabled && principal.workosUserId) {
              const redirectUri =
                (process.env["WORKOS_REDIRECT_URI"] ?? "").trim() ||
                `${origin}/api/auth/workos/callback`
              const verifier = randomBytes(32).toString("base64url")
              const challenge = createHash("sha256").update(verifier).digest("base64url")
              const pkceAuthorizeUrl = yield* workos
                .getGitHubAuthorizeUrl({
                  userId: principal.workosUserId,
                  organizationId: principal.organizationId,
                  returnTo: redirectUri,
                  codeChallenge: challenge,
                  codeChallengeMethod: "S256"
                })
                .pipe(Effect.catch(() => Effect.succeed(null)))
              if (pkceAuthorizeUrl !== null) {
                const pkceToken = signOAuthState(
                  { nonce: verifier, returnTo },
                  auth.sessionSecret
                )
                return redirectResponse(pkceAuthorizeUrl, [ghPkceCookieSpec(pkceToken, secure)])
              }
              const authorizeUrl = yield* workos.getGitHubAuthorizeUrl({
                userId: principal.workosUserId,
                organizationId: principal.organizationId,
                returnTo: `${origin}${returnTo}`
              })
              return redirectResponse(authorizeUrl)
            }
            if (ghStore.oauthConfigured) {
              const state = signOAuthState(
                { nonce: randomBytes(16).toString("hex"), returnTo },
                auth.sessionSecret
              )
              const authorizeUrl = yield* ghStore.buildAuthorizeUrl({ state })
              return redirectResponse(authorizeUrl, [
                ghStateCookieSpec(state, origin.startsWith("https://"))
              ])
            }
            const chain = `/api/auth/github/connect?return_to=${encodeURIComponent(returnTo)}`
            return redirectResponse(`/login?next=${encodeURIComponent(chain)}`)
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(ROUTE_GITHUB_CONNECT_POST, handleGitHubConnectJson),
      declareRoute(ROUTE_INTEGRATIONS_GITHUB_CONNECT_POST, handleGitHubConnectJson),

      declareRoute(
        ROUTE_GITHUB_NATIVE_START,
        (req) =>
          Effect.gen(function*() {
            const url = new URL(req.url, "http://localhost")
            const rawToken = (url.searchParams.get("token") ?? "").trim()
            const verified =
              rawToken.length > 0 && auth.sessionSecret.length > 0
                ? verifyOAuthState(rawToken, auth.sessionSecret)
                : null
            const nativeTarget = isAllowedNativeGitHubCallback(verified?.nativeRedirectUri)
            if (!verified || !verified.workosUserId || !nativeTarget || !workos.enabled) {
              if (nativeTarget) {
                return nativeGitHubDoneResponse(nativeTarget, {
                  connected: false,
                  error: "github_handoff_expired"
                })
              }
              return redirectResponse("/login?error=github_link_failed")
            }
            const origin = resolveRequestOrigin(req)
            const secure = isSecureCookieRequest(req)
            const returnTo = sanitizeReturnTo(verified.returnTo, "/claim?auto_claim=1")
            const configuredRedirectUri = (process.env["WORKOS_REDIRECT_URI"] ?? "").trim()
            let redirectUri = `${origin}/api/auth/workos/callback`
            if (configuredRedirectUri) {
              try {
                if (new URL(configuredRedirectUri).origin === origin) {
                  redirectUri = configuredRedirectUri
                }
              } catch {
                // ignore malformed WORKOS_REDIRECT_URI and keep same-origin callback
              }
            }
            const verifier = randomBytes(32).toString("base64url")
            const challenge = createHash("sha256").update(verifier).digest("base64url")
            const pkceAuthorizeUrl = yield* workos
              .getGitHubAuthorizeUrl({
                userId: verified.workosUserId,
                organizationId: verified.organizationId,
                returnTo: redirectUri,
                codeChallenge: challenge,
                codeChallengeMethod: "S256"
              })
              .pipe(Effect.catch(() => Effect.succeed(null)))
            if (pkceAuthorizeUrl !== null) {
              const pkceToken = signOAuthState(
                {
                  nonce: verifier,
                  returnTo,
                  nativeRedirectUri: nativeTarget,
                  accountId: verified.accountId,
                  workosUserId: verified.workosUserId,
                  organizationId: verified.organizationId,
                  email: verified.email,
                  label: verified.label
                },
                auth.sessionSecret
              )
              return redirectResponse(pkceAuthorizeUrl, [ghPkceCookieSpec(pkceToken, secure)])
            }
            const completeToken = signOAuthState(
              {
                nonce: randomBytes(16).toString("hex"),
                returnTo,
                nativeRedirectUri: nativeTarget,
                accountId: verified.accountId,
                workosUserId: verified.workosUserId,
                organizationId: verified.organizationId,
                email: verified.email,
                label: verified.label
              },
              auth.sessionSecret
            )
            const fallbackReturnTo = `${origin}/api/auth/github/native-complete?token=${encodeURIComponent(completeToken)}`
            const authorizeUrl = yield* workos.getGitHubAuthorizeUrl({
              userId: verified.workosUserId,
              organizationId: verified.organizationId,
              returnTo: fallbackReturnTo
            })
            return redirectResponse(authorizeUrl)
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_GITHUB_NATIVE_COMPLETE,
        (req) =>
          Effect.gen(function*() {
            const url = new URL(req.url, "http://localhost")
            const rawToken = (url.searchParams.get("token") ?? "").trim()
            const verified =
              rawToken.length > 0 && auth.sessionSecret.length > 0
                ? verifyOAuthState(rawToken, auth.sessionSecret)
                : null
            const nativeTarget = isAllowedNativeGitHubCallback(verified?.nativeRedirectUri)
            if (!verified || !nativeTarget) {
              return redirectResponse("/login?error=github_link_failed")
            }
            const returnTo = sanitizeReturnTo(verified.returnTo, "/claim?auto_claim=1")
            let claimed = false
            let login: string | null = null
            if (returnTo.includes("auto_claim=1") && verified.accountId && verified.workosUserId) {
              const res = yield* autoClaimStarterForNative({
                accountId: verified.accountId,
                workosUserId: verified.workosUserId,
                organizationId: verified.organizationId,
                label: verified.label,
                email: verified.email
              })
              claimed = res.claimed
              login = res.login
            }
            return nativeGitHubDoneResponse(nativeTarget, {
              connected: true,
              claimed,
              login
            })
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(ROUTE_GITHUB_CALLBACK_LEGACY, handleGitHubOAuthCallback),
      declareRoute(ROUTE_GITHUB_CALLBACK_API, handleGitHubOAuthCallback),

      declareRoute(
        ROUTE_CREDITS_STATUS,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const status = yield* resolveCreditStatusForPrincipal(principal)
            return yield* jsonResponse(status, 200, { "cache-control": "no-store" })
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_CREDITS_CLAIM,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const identity = yield* resolveVerifiedGitHubIdentity(principal)
            if (identity === null || !identity.id) {
              const status = yield* resolveCreditStatusForPrincipal(principal)
              return yield* jsonResponse(
                {
                  ok: false,
                  code: "github_required",
                  error: `Connect your GitHub account to claim $${STARTER_CREDIT_DOLLARS} of credits.`,
                  status
                },
                400,
                { "cache-control": "no-store" }
              )
            }
            if (identity.createdAtMs === null || identity.createdAtMs <= 0) {
              const status = yield* resolveCreditStatusForPrincipal(principal)
              return yield* jsonResponse(
                {
                  ok: false,
                  code: "github_profile_unverified",
                  error:
                    "Unable to verify your GitHub account creation date. Please reconnect GitHub and try again.",
                  status
                },
                400,
                { "cache-control": "no-store" }
              )
            }
            const claimRes = yield* creditLedger.claimGitHubStarter({
              accountId: principal.accountId,
              githubUserId: identity.id,
              githubLogin: identity.login,
              githubCreatedAtMs: identity.createdAtMs
            })
            const status = yield* resolveCreditStatusForPrincipal(principal)
            if (!claimRes.ok) {
              const httpStatus =
                claimRes.code === "github_already_claimed" ||
                claimRes.code === "starter_cap_reached"
                  ? 409
                  : claimRes.code === "github_account_too_new"
                    ? 403
                    : 400
              return yield* jsonResponse(
                {
                  ok: false,
                  code: claimRes.code ?? "claim_failed",
                  error:
                    claimRes.message ??
                    `Unable to claim $${STARTER_CREDIT_DOLLARS} starter credits.`,
                  status
                },
                httpStatus,
                { "cache-control": "no-store" }
              )
            }
            return yield* jsonResponse(
              {
                ok: true,
                alreadyClaimedBySelf: claimRes.alreadyClaimedBySelf,
                status
              },
              200,
              { "cache-control": "no-store" }
            )
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_GITHUB_DISCONNECT,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            if (workos.enabled && principal.workosUserId) {
              yield* workos
                .disconnectGitHub({
                  userId: principal.workosUserId,
                  organizationId: principal.organizationId
                })
                .pipe(Effect.ignore)
            }
            yield* ghStore.remove(principal.accountId)
            return yield* jsonResponse({ ok: true })
          }).pipe(Effect.catch(mapAnyError))
      )
    ]
  })
).pipe(Layer.provide(ApiRouteSharedContextLive))
