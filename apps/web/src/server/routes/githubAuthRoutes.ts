/**
 * GitHub OAuth Integration, WorkOS Pipes PKCE Native Handoff, and Starter Credit Claim HTTP routes.
 */
import { createHash, randomBytes } from "node:crypto"
import http from "node:http"
import {
  executeGitHubToolCallEffect,
  GITHUB_OPENAI_TOOL_DEFINITIONS,
  GITHUB_TOOL_NAMES,
  isGitHubToolName,
  verifyGitHubPersonalAccessToken
} from "@openagentsinc/agent/tools/githubTools.ts"
import { Config, Effect, Layer, Option, Redacted } from "effect"
import { HttpRouter, type HttpServerRequest } from "effect/http"
import {
  AgentSelfRegistrationError,
  AgentSelfRegistrationService
} from "../AgentSelfRegistrationService.ts"
import { isProductionEnvironment, signOAuthState, verifyOAuthState } from "../Auth.ts"
import { isHeliumCreditsClaimEnabled, resolveHeliumCreditsMaxClaims } from "../CreditLedgerService.ts"
import { appendQueryParam, claimLaunchV1StarterCredit } from "../launchStarterCredits.ts"
import {
  renderAgentGitHubHtmlPage,
  renderAgentGitHubLinkedResponse
} from "./agentSelfRegistrationRoutes.ts"
import {
  ApiRouteSharedContext,
  ApiRouteSharedContextLive,
  applyCookies,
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

const ROUTE_INTEGRATIONS_GITHUB_TOKEN_GET: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/integrations/github/token",
  authScope: "authenticated",
  summary: "Read encrypted GitHub token connection status and enabled GitHub tool names without exposing secret bytes"
}

const ROUTE_INTEGRATIONS_GITHUB_TOKEN_POST: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/integrations/github/token",
  authScope: "authenticated",
  summary: "Verify and store an encrypted user-provided GitHub personal access token to enable GitHub tools"
}

const ROUTE_INTEGRATIONS_GITHUB_TOKEN_DELETE: DeclaredRouteSpec = {
  method: "DELETE",
  path: "/api/integrations/github/token",
  authScope: "authenticated",
  summary: "Delete stored GitHub token credentials and disable GitHub tools for the account"
}

const ROUTE_INTEGRATIONS_GITHUB_TOOLS_EXECUTE: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/integrations/github/tools/execute",
  authScope: "authenticated",
  summary: "Execute an enabled github_* tool server-side using the authenticated user's GitHub credentials"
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
  summary: "Disabled endpoint: starter USD credits program has ended (returns 410 Gone)"
}

const ROUTE_CREDITS_HELIUM_CLAIM: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/credits/helium/claim",
  authScope: "authenticated",
  summary: "Claim $50.00 3-day Helium-only credits (requires verified GitHub account >= 30 days old)"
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
  ROUTE_INTEGRATIONS_GITHUB_TOKEN_GET,
  ROUTE_INTEGRATIONS_GITHUB_TOKEN_POST,
  ROUTE_INTEGRATIONS_GITHUB_TOKEN_DELETE,
  ROUTE_INTEGRATIONS_GITHUB_TOOLS_EXECUTE,
  ROUTE_GITHUB_NATIVE_START,
  ROUTE_GITHUB_NATIVE_COMPLETE,
  ROUTE_GITHUB_CALLBACK_LEGACY,
  ROUTE_GITHUB_CALLBACK_API,
  ROUTE_CREDITS_STATUS,
  ROUTE_CREDITS_CLAIM,
  ROUTE_CREDITS_HELIUM_CLAIM,
  ROUTE_GITHUB_DISCONNECT
]

const DEV_EPHEMERAL_GH_STATE_SECRET = randomBytes(32).toString("hex")
const LOOPBACK_ORIGIN_RE = /^http:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d{1,5})?$/i

export const isLoopbackOrigin = (origin: string): boolean => LOOPBACK_ORIGIN_RE.test(origin.trim())

export const sanitizeLoopbackOrigin = (raw: string | undefined): string | null => {
  if (!raw) return null
  const trimmed = raw.trim().replace(/\/+$/, "")
  return LOOPBACK_ORIGIN_RE.test(trimmed) ? trimmed : null
}

export const makeLocalGitHubCallbackBridgeHandler = (
  getStateSecret: () => string,
  defaultPort = 4301
): http.RequestListener => {
  return (req, res) => {
    const method = (req.method ?? "GET").toUpperCase()
    const parsed = new URL(req.url ?? "/", `http://127.0.0.1:${defaultPort}`)
    if (
      method !== "GET" ||
      (parsed.pathname !== "/auth/github/callback" &&
        parsed.pathname !== "/api/auth/github/callback")
    ) {
      res.writeHead(404, { "content-type": "text/plain; charset=utf-8" })
      res.end("Not found")
      return
    }
    const stateParam = (parsed.searchParams.get("state") ?? "").trim()
    const verified = stateParam.length > 0 ? verifyOAuthState(stateParam, getStateSecret()) : null
    const targetOrigin =
      sanitizeLoopbackOrigin(verified?.returnOrigin) ?? "http://localhost:5179"
    try {
      const targetUrl = new URL(targetOrigin)
      const targetPort = targetUrl.port ? Number(targetUrl.port) : 80
      if (targetPort === defaultPort) {
        res.writeHead(400, { "content-type": "text/plain; charset=utf-8" })
        res.end("Callback loop detected")
        return
      }
    } catch {
      res.writeHead(400, { "content-type": "text/plain; charset=utf-8" })
      res.end("Invalid return origin")
      return
    }
    res.writeHead(302, {
      location: `${targetOrigin}${parsed.pathname}${parsed.search}`,
      "cache-control": "no-store"
    })
    res.end()
  }
}

interface GlobalBridgeHolder {
  __oaLocalGitHubCallbackBridge?: {
    getSecret: () => string
    servers: Array<http.Server>
  }
}

const ensureLocalGitHubCallbackBridge = (getStateSecret: () => string): void => {
  if (isProductionEnvironment()) return
  const rawPort = (process.env["OA_GITHUB_LOCAL_CALLBACK_PORT"] ?? "4301").trim()
  const port = Number.parseInt(rawPort, 10)
  if (!Number.isFinite(port) || port <= 0) return
  if (process.env["VITEST"] || process.env["NODE_ENV"] === "test") return

  const holder = globalThis as unknown as GlobalBridgeHolder
  if (holder.__oaLocalGitHubCallbackBridge) {
    holder.__oaLocalGitHubCallbackBridge.getSecret = getStateSecret
    return
  }

  const state = {
    getSecret: getStateSecret,
    servers: [] as Array<http.Server>
  }
  holder.__oaLocalGitHubCallbackBridge = state
  const listener = makeLocalGitHubCallbackBridgeHandler(() => state.getSecret(), port)

  for (const host of ["127.0.0.1", "::1"]) {
    const srv = http.createServer(listener)
    srv.on("error", () => {
      // Ignore EADDRINUSE / EADDRNOTAVAIL when the web server itself is on :4301 or IPv6 is disabled
    })
    srv.listen(port, host)
    srv.unref()
    state.servers.push(srv)
  }
}

export const GithubAuthRoutes = HttpRouter.addAll(
  Effect.gen(function*() {
    const {
      auth,
      ghStore,
      workos,
      creditLedger,
      authenticate,
      resolveGitHubStatus,
      resolveVerifiedGitHubIdentity,
      resolveCreditStatusForPrincipal,
      autoClaimStarterForNative
    } = yield* ApiRouteSharedContext
    const agentSelfRegOpt = yield* Effect.serviceOption(AgentSelfRegistrationService)
    const agentSelfReg = agentSelfRegOpt._tag === "Some" ? agentSelfRegOpt.value : null

    const resolveGhStateSecret = (): string =>
      auth.sessionSecret.length > 0
        ? auth.sessionSecret
        : !isProductionEnvironment()
          ? DEV_EPHEMERAL_GH_STATE_SECRET
          : ""

    if (ghStore.oauthConfigured) {
      ensureLocalGitHubCallbackBridge(resolveGhStateSecret)
    }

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
              : "/settings",
          "/settings"
        )
        const nativeRedirectUri = isAllowedNativeGitHubCallback(
          typeof body["nativeRedirectUri"] === "string"
            ? body["nativeRedirectUri"]
            : typeof body["native_redirect_uri"] === "string"
              ? body["native_redirect_uri"]
              : undefined
        )
        const origin = resolveRequestOrigin(req)
        const preferLocalDirectOAuth =
          ghStore.oauthConfigured && !nativeRedirectUri && isLoopbackOrigin(origin)

        if (!preferLocalDirectOAuth && workos.enabled && principal.workosUserId) {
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
          const authorizeUrl = yield* workos
            .getGitHubAuthorizeUrl({
              userId: principal.workosUserId,
              organizationId: principal.organizationId,
              returnTo: `${origin}${returnTo}`
            })
            .pipe(
              Effect.catch((err) =>
                ghStore.oauthConfigured ? Effect.succeed(null) : Effect.fail(err)
              )
            )
          if (authorizeUrl !== null) {
            return yield* jsonResponse({
              ok: true,
              authorizeUrl,
              url: authorizeUrl
            })
          }
        }

        if (ghStore.oauthConfigured) {
          const state = signOAuthState(
            {
              nonce: randomBytes(16).toString("hex"),
              returnTo,
              ...(isLoopbackOrigin(origin) ? { returnOrigin: origin } : {}),
              accountId: principal.accountId,
              workosUserId: principal.workosUserId,
              organizationId: principal.organizationId,
              email: principal.email,
              label: principal.label,
              ...(nativeRedirectUri ? { nativeRedirectUri } : {})
            },
            resolveGhStateSecret()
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

        const ghStateSecret = resolveGhStateSecret()
        const cookieState = auth.readCookie(req.headers, GH_STATE_COOKIE_NAME)
        let verifiedState =
          cookieState && stateParam === cookieState
            ? verifyOAuthState(cookieState, ghStateSecret)
            : null
        let fromSignedNativeState = false
        if (!verifiedState && stateParam.length > 0) {
          const candidate = verifyOAuthState(stateParam, ghStateSecret)
          if (candidate && (candidate.accountId || candidate.agentRegistrationId)) {
            verifiedState = candidate
            fromSignedNativeState = true
          }
        }

        if (errorParam.length > 0) {
          yield* Effect.logWarning(`github.callback error=${errorParam}`)
          if (verifiedState?.agentRegistrationId) {
            const cancelled = errorParam === "access_denied"
            const page = renderAgentGitHubHtmlPage({
              title: cancelled ? "OpenAgents — GitHub link cancelled" : "OpenAgents — GitHub link failed",
              heading: cancelled ? "GitHub link cancelled" : "GitHub link failed",
              summary: cancelled
                ? "You cancelled GitHub authorization. No credits were assigned and your agent remains unlinked."
                : "GitHub authorization did not complete. Ask your agent to send a fresh verification link and try again.",
              status: cancelled ? 200 : 400
            })
            return applyCookies(page, [clearGhState])
          }
          const codeKey = errorParam === "access_denied" ? "github_cancelled" : "github_link_failed"
          return redirectResponse(`/login?error=${codeKey}`, [clearGhState])
        }

        if (!verifiedState || code.length === 0) {
          yield* Effect.logWarning("github.callback invalid_or_missing_state")
          return redirectResponse("/login?error=github_link_failed", [clearGhState])
        }

        if (verifiedState.agentRegistrationId) {
          if (!agentSelfReg) {
            const page = renderAgentGitHubHtmlPage({
              title: "OpenAgents — Registration unavailable",
              heading: "Registration unavailable",
              summary: "Agent self-registration service is not enabled on this server.",
              status: 503
            })
            return applyCookies(page, [clearGhState])
          }
          const exchanged = yield* ghStore.exchangeCode({ code }).pipe(
            Effect.tapError((err) =>
              Effect.logError(`github.callback agent_exchange_failed msg=${err.message}`)
            ),
            Effect.catch(() => Effect.succeed(null))
          )
          if (exchanged === null) {
            const page = renderAgentGitHubHtmlPage({
              title: "OpenAgents — GitHub verification failed",
              heading: "GitHub verification failed",
              summary:
                "Could not exchange the GitHub authorization code. Ask your agent to generate a new verification link.",
              status: 502
            })
            return applyCookies(page, [clearGhState])
          }
          const profile = yield* ghStore.fetchProfile({
            accessToken: exchanged.accessToken,
            fallbackName: verifiedState.label,
            fallbackEmail: verifiedState.email
          })
          const completion = yield* agentSelfReg
            .completeGitHubLink({
              registrationId: verifiedState.agentRegistrationId,
              accessToken: exchanged.accessToken,
              scopes: exchanged.scopes,
              profile
            })
            .pipe(
              Effect.map((value) => ({ ok: true as const, value })),
              Effect.catch((err) => Effect.succeed({ ok: false as const, error: err }))
            )
          if (!completion.ok) {
            const err = completion.error
            const status = err instanceof AgentSelfRegistrationError ? err.status : 500
            const page = renderAgentGitHubHtmlPage({
              title: "OpenAgents — Could not link agent",
              heading: "Could not link agent",
              summary: err instanceof Error ? err.message : "Agent registration linking failed.",
              status
            })
            return applyCookies(page, [clearGhState])
          }
          yield* Effect.logInfo(
            `github.callback agent_linked reg=${completion.value.registrationId} account=${completion.value.accountId} login=${completion.value.githubLogin} creditStatus=${completion.value.creditGrantStatus}`
          )
          return renderAgentGitHubLinkedResponse(completion.value, [clearGhState])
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

        const ghExternalId = (profile.id || profile.login || "").trim()
        let nextReturnTo = returnTo
        if (ghExternalId.length > 0) {
          const ghClaim = yield* claimLaunchV1StarterCredit({
            creditLedger,
            accountId: targetPrincipal.accountId,
            provider: "github",
            externalId: ghExternalId,
            githubLogin: profile.login || undefined
          })
          yield* Effect.logInfo(
            `github.callback launch_starter status=${ghClaim.status} account=${targetPrincipal.accountId} gh=${profile.login || ghExternalId}`
          )
          if (ghClaim.status === "already_claimed_other") {
            nextReturnTo = appendQueryParam(nextReturnTo, "credit", "already_claimed")
          }
        }

        const nativeTarget = isAllowedNativeGitHubCallback(verifiedState.nativeRedirectUri)
        if (nativeTarget) {
          const cbUrl = new URL(nativeTarget)
          cbUrl.searchParams.set("connected", "1")
          if (profile.login) cbUrl.searchParams.set("login", profile.login)
          return redirectResponse(cbUrl.toString(), [clearGhState])
        }

        const bounceOrigin = sanitizeLoopbackOrigin(verifiedState.returnOrigin)
        const currentOrigin = resolveRequestOrigin(req)
        const finalRedirect =
          bounceOrigin && bounceOrigin !== currentOrigin
            ? `${bounceOrigin}${nextReturnTo}`
            : nextReturnTo
        return redirectResponse(finalRedirect, [clearGhState])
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
            const preferLocalDirectOAuth = ghStore.oauthConfigured && isLoopbackOrigin(origin)
            if (!preferLocalDirectOAuth && workos.enabled && principal.workosUserId) {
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
              const authorizeUrl = yield* workos
                .getGitHubAuthorizeUrl({
                  userId: principal.workosUserId,
                  organizationId: principal.organizationId,
                  returnTo: `${origin}${returnTo}`
                })
                .pipe(
                  Effect.catch((err) =>
                    ghStore.oauthConfigured ? Effect.succeed(null) : Effect.fail(err)
                  )
                )
              if (authorizeUrl !== null) {
                return redirectResponse(authorizeUrl)
              }
            }
            if (ghStore.oauthConfigured) {
              const state = signOAuthState(
                {
                  nonce: randomBytes(16).toString("hex"),
                  returnTo,
                  ...(isLoopbackOrigin(origin) ? { returnOrigin: origin } : {}),
                  accountId: principal.accountId,
                  workosUserId: principal.workosUserId,
                  organizationId: principal.organizationId,
                  email: principal.email,
                  label: principal.label
                },
                resolveGhStateSecret()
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
            const returnTo = sanitizeReturnTo(verified.returnTo, "/settings")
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
            let login: string | null = null
            if (verified.accountId && verified.workosUserId) {
              const res = yield* autoClaimStarterForNative({
                accountId: verified.accountId,
                workosUserId: verified.workosUserId,
                organizationId: verified.organizationId,
                label: verified.label,
                email: verified.email
              })
              login = res.login
            }
            return nativeGitHubDoneResponse(nativeTarget, {
              connected: true,
              claimed: false,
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
            const url = new URL(req.url, "http://localhost")
            const rawTeamId = (url.searchParams.get("teamId") ?? url.searchParams.get("team_id") ?? "").trim()
            const status = yield* resolveCreditStatusForPrincipal(
              principal,
              rawTeamId.length > 0 ? rawTeamId : undefined
            )
            return yield* jsonResponse(status, 200, { "cache-control": "no-store" })
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_CREDITS_CLAIM,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const status = yield* resolveCreditStatusForPrincipal(principal)
            return yield* jsonResponse(
              {
                ok: false,
                code: "starter_credits_disabled",
                error: "The free starter credits program has ended.",
                status
              },
              410,
              { "cache-control": "no-store" }
            )
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_CREDITS_HELIUM_CLAIM,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            if (!isHeliumCreditsClaimEnabled()) {
              const status = yield* resolveCreditStatusForPrincipal(principal)
              return yield* jsonResponse(
                {
                  ok: false,
                  code: "helium_credits_disabled",
                  error: "Self-serve Helium Credits claims are currently paused.",
                  status
                },
                410,
                { "cache-control": "no-store" }
              )
            }
            if (!creditLedger.claimGitHubHeliumCredits) {
              return yield* jsonError(503, "Helium Credits claim handler is unavailable.")
            }
            const ghIdentity = yield* resolveVerifiedGitHubIdentity(principal)
            if (!ghIdentity || !ghIdentity.id) {
              const status = yield* resolveCreditStatusForPrincipal(principal)
              return yield* jsonResponse(
                {
                  ok: false,
                  code: "github_not_connected",
                  error: "Connect a GitHub account (at least 30 days old) to claim $50.00 Helium Credits.",
                  status
                },
                403,
                { "cache-control": "no-store" }
              )
            }
            const claimRes = yield* creditLedger.claimGitHubHeliumCredits({
              accountId: principal.accountId,
              githubUserId: ghIdentity.id,
              githubLogin: ghIdentity.login,
              githubCreatedAtMs: ghIdentity.createdAtMs ?? 0,
              maxClaims: resolveHeliumCreditsMaxClaims()
            })
            const status = yield* resolveCreditStatusForPrincipal(principal)
            if (!claimRes.ok) {
              const httpStatus =
                claimRes.code === "github_account_too_new"
                  ? 403
                  : claimRes.code === "github_already_claimed"
                    ? 409
                    : claimRes.code === "helium_credits_cap_reached"
                      ? 410
                      : 400
              return yield* jsonResponse(
                {
                  ok: false,
                  code: claimRes.code ?? "claim_failed",
                  error: claimRes.message ?? "Could not claim Helium Credits.",
                  status
                },
                httpStatus,
                { "cache-control": "no-store" }
              )
            }
            return yield* jsonResponse(
              {
                ok: true,
                claimed: !claimRes.alreadyClaimedBySelf,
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
      ),

      declareRoute(
        ROUTE_INTEGRATIONS_GITHUB_TOKEN_GET,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const stored = yield* ghStore
              .get(principal.accountId)
              .pipe(Effect.orElseSucceed(() => null))
            if (stored !== null) {
              return yield* jsonResponse(
                {
                  ok: true,
                  connected: true,
                  source: "token",
                  login: stored.login || null,
                  name: stored.name || null,
                  scopes: stored.scopes,
                  toolsEnabled: true,
                  toolNames: GITHUB_TOOL_NAMES,
                  toolDefinitions: GITHUB_OPENAI_TOOL_DEFINITIONS
                },
                200,
                { "cache-control": "no-store" }
              )
            }
            const oauthStatus = yield* resolveGitHubStatus(principal)
            if (oauthStatus.connected) {
              return yield* jsonResponse(
                {
                  ok: true,
                  connected: true,
                  source: "oauth",
                  login: oauthStatus.login,
                  name: null,
                  scopes: oauthStatus.scopes,
                  toolsEnabled: true,
                  toolNames: GITHUB_TOOL_NAMES,
                  toolDefinitions: GITHUB_OPENAI_TOOL_DEFINITIONS
                },
                200,
                { "cache-control": "no-store" }
              )
            }
            return yield* jsonResponse(
              {
                ok: true,
                connected: false,
                source: null,
                login: null,
                name: null,
                scopes: [],
                toolsEnabled: false,
                toolNames: [],
                toolDefinitions: []
              },
              200,
              { "cache-control": "no-store" }
            )
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_INTEGRATIONS_GITHUB_TOKEN_POST,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const rawBody = yield* req.json.pipe(Effect.orElseSucceed(() => ({})))
            const body =
              typeof rawBody === "object" && rawBody !== null && !Array.isArray(rawBody)
                ? (rawBody as Record<string, unknown>)
                : {}
            const rawToken = typeof body["token"] === "string" ? body["token"].trim() : ""
            if (rawToken.length === 0) {
              return yield* jsonError(400, "GitHub token is required.")
            }
            if (/[\s\r\n]/.test(rawToken) || rawToken.length > 512) {
              return yield* jsonError(400, "Invalid GitHub token format.")
            }
            const ghApiBaseOpt = yield* Config.option(Config.String("GITHUB_API_BASE_URL")).pipe(
              Effect.orElseSucceed(() => Option.none<string>())
            )
            const verifiedResult = yield* Effect.tryPromise({
              try: () =>
                verifyGitHubPersonalAccessToken({
                  token: rawToken,
                  apiBaseUrl: Option.getOrUndefined(ghApiBaseOpt)
                }),
              catch: (err) => (err instanceof Error ? err.message : String(err))
            }).pipe(Effect.result)
            if (verifiedResult._tag === "Failure") {
              const errMsg = verifiedResult.failure
              const isAuthFailure = /\b(?:401|403|Bad credentials)\b/i.test(errMsg)
              return yield* jsonError(
                isAuthFailure ? 401 : 502,
                isAuthFailure ? "Invalid or expired GitHub token." : errMsg
              )
            }
            const verified = verifiedResult.success
            yield* ghStore.save(principal.accountId, {
              token: rawToken,
              login: verified.login,
              name: verified.name ?? "",
              email: verified.email ?? "",
              scopes: verified.scopes
            })
            return yield* jsonResponse(
              {
                ok: true,
                connected: true,
                source: "token",
                login: verified.login,
                name: verified.name,
                scopes: verified.scopes,
                toolsEnabled: true,
                toolNames: GITHUB_TOOL_NAMES
              },
              200,
              { "cache-control": "no-store" }
            )
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_INTEGRATIONS_GITHUB_TOKEN_DELETE,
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
            return yield* jsonResponse(
              {
                ok: true,
                connected: false,
                source: null,
                login: null,
                name: null,
                scopes: [],
                toolsEnabled: false,
                toolNames: [],
                toolDefinitions: []
              },
              200,
              { "cache-control": "no-store" }
            )
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_INTEGRATIONS_GITHUB_TOOLS_EXECUTE,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const rawBody = yield* req.json.pipe(Effect.orElseSucceed(() => ({})))
            const body =
              typeof rawBody === "object" && rawBody !== null && !Array.isArray(rawBody)
                ? (rawBody as Record<string, unknown>)
                : {}
            const toolName =
              typeof body["toolName"] === "string"
                ? body["toolName"].trim()
                : typeof body["name"] === "string"
                  ? body["name"].trim()
                  : ""
            if (!isGitHubToolName(toolName)) {
              return yield* jsonError(400, `Unsupported GitHub tool "${toolName}".`)
            }
            let parsedArgs: Record<string, unknown> = {}
            const rawArgs = body["arguments"]
            if (typeof rawArgs === "string") {
              if (rawArgs.trim().length > 0) {
                try {
                  const decoded: unknown = JSON.parse(rawArgs)
                  if (decoded && typeof decoded === "object" && !Array.isArray(decoded)) {
                    parsedArgs = decoded as Record<string, unknown>
                  }
                } catch {
                  return yield* jsonError(400, `Invalid JSON arguments for ${toolName}.`)
                }
              }
            } else if (rawArgs && typeof rawArgs === "object" && !Array.isArray(rawArgs)) {
              parsedArgs = rawArgs as Record<string, unknown>
            }

            let resolvedToken = ""
            let resolvedLogin: string | undefined
            const stored = yield* ghStore
              .get(principal.accountId)
              .pipe(Effect.orElseSucceed(() => null))
            if (stored !== null) {
              resolvedToken = Redacted.value(stored.token)
              resolvedLogin = stored.login || undefined
            } else if (workos.enabled && principal.workosUserId) {
              const creds = yield* workos
                .getGitHubCredentials({
                  userId: principal.workosUserId,
                  organizationId: principal.organizationId,
                  fallbackName: principal.label,
                  fallbackEmail: principal.email
                })
                .pipe(Effect.orElseSucceed(() => null))
              if (creds !== null) {
                resolvedToken = Redacted.value(creds.token)
                resolvedLogin = creds.login || undefined
              }
            }

            if (resolvedToken.trim().length === 0) {
              return yield* jsonError(
                403,
                "GitHub is not connected. Connect GitHub in Settings -> Connectors."
              )
            }

            const execResult = yield* executeGitHubToolCallEffect({
              toolName,
              args: parsedArgs,
              auth: {
                token: resolvedToken,
                ...(resolvedLogin ? { login: resolvedLogin } : {})
              }
            }).pipe(Effect.result)

            if (execResult._tag === "Failure") {
              return yield* jsonResponse(
                {
                  ok: false,
                  toolName,
                  error: execResult.failure.message
                },
                422,
                { "cache-control": "no-store" }
              )
            }

            return yield* jsonResponse(
              {
                ok: true,
                toolName,
                output: execResult.success
              },
              200,
              { "cache-control": "no-store" }
            )
          }).pipe(Effect.catch(mapAnyError))
      )
    ]
  })
).pipe(Layer.provide(ApiRouteSharedContextLive))
