/**
 * WorkOS AuthKit, Magic Auth, Token Refresh, Session Logout, and RFC 7009 Revocation HTTP routes.
 */
import { randomBytes } from "node:crypto"
import { Duration, Effect, Layer, Option, Schema } from "effect"
import { HttpRouter, type HttpServerRequest, HttpServerResponse } from "effect/http"
import { verifyMcpAccessToken } from "../../mcp/OAuthServer.ts"
import { AgentDeviceAuthService } from "../AgentDeviceAuthService.ts"
import { resolveMcpSigningSecret } from "../crypto/McpTokenCodec.ts"
import {
  generateSessionId,
  OAUTH_STATE_COOKIE_NAME,
  resolvePrincipalSessionId,
  signNativeAccessToken,
  signNativeRefreshToken,
  signOAuthState,
  signPendingMagicEmail,
  signSessionToken,
  verifyOAuthState,
  verifyPendingMagicEmail,
  verifyRefreshToken,
  verifySessionToken
} from "../Auth.ts"
import { formatRateLimitHeaders } from "../RateLimitService.ts"
import { appendQueryParam, claimLaunchV1StarterCredit } from "../launchStarterCredits.ts"
import { PrereleaseGateConfig, resolvePrereleaseSurfaceState } from "../prereleaseGate.ts"
import { WorkOSError } from "../WorkOSContract.ts"
import {
  ApiRouteSharedContext,
  ApiRouteSharedContextLive,
  applyCookies,
  clearSessionCookieSpec,
  decodeJsonBody,
  GH_PKCE_COOKIE_NAME,
  ghPkceCookieSpec,
  isAllowedNativeGitHubCallback,
  isSecureCookieRequest,
  isValidEmail,
  jsonError,
  jsonResponse,
  mapAnyError,
  nativeGitHubDoneResponse,
  normalizeOAuthProvider,
  oauthStateCookieSpec,
  problemDetailsResponse,
  readClientIp,
  redirectResponse,
  resolveRequestOrigin,
  sanitizeReturnTo,
  sessionCookieSpec
} from "../http/apiRouteHelpers.ts"
import { declareRoute, type DeclaredRouteSpec } from "./routeAuth.ts"

const ROUTE_WORKOS_CONFIG: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/auth/workos/config",
  authScope: "public",
  summary: "Return WorkOS AuthKit client configuration and enabled login providers"
}

const ROUTE_WORKOS_OAUTH_START: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/auth/workos/oauth/start",
  authScope: "public",
  summary: "Initiate WorkOS AuthKit OAuth login flow for Google, Apple, or GitHub"
}

const ROUTE_WORKOS_MAGIC_START: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/auth/workos/magic/start",
  authScope: "public",
  summary: "Start rate-limited WorkOS Magic Auth email verification code flow"
}

const ROUTE_WORKOS_MAGIC_VERIFY: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/auth/workos/magic/verify",
  authScope: "public",
  summary: "Verify a 6-digit WorkOS Magic Auth code and mint web/native session tokens"
}

const ROUTE_WORKOS_EXCHANGE: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/auth/workos/exchange",
  authScope: "oauth_scoped",
  summary: "Exchange a WorkOS AuthKit authorization code (PKCE) for session and native tokens"
}

const ROUTE_AUTH_REFRESH: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/auth/refresh",
  authScope: "oauth_scoped",
  summary: "Exchange a valid native refresh token for rotated access and refresh tokens"
}

const ROUTE_AUTH_LOGIN: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/auth/login",
  authScope: "public",
  summary: "Redirect to hosted WorkOS AuthKit login or sign-up screen with CSRF state cookie"
}

const ROUTE_WORKOS_ACTION: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/auth/workos/action",
  authScope: "internal_secret",
  summary: "Handle WorkOS signed authentication action callbacks"
}

const ROUTE_WORKOS_WEBHOOK: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/auth/workos/webhook",
  authScope: "public",
  summary: "Verify and process WorkOS webhook events"
}

const ROUTE_WORKOS_CALLBACK: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/auth/workos/callback",
  authScope: "oauth_scoped",
  summary: "Complete WorkOS AuthKit OAuth, Pipes PKCE GitHub link, or RFC 8252 desktop loopback callback"
}

const ROUTE_LOGOUT_GET: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/auth/logout",
  authScope: "public",
  summary: "Revoke current session and clear session cookie with redirect to root"
}

const ROUTE_LOGOUT_POST: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/auth/logout",
  authScope: "public",
  summary: "Revoke current session and clear session cookie with JSON receipt"
}

const ROUTE_AUTH_REVOKE: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/auth/revoke",
  authScope: "public",
  summary: "Revoke an access, session, refresh, or MCP token per RFC 7009"
}

export const AUTH_WORKOS_ROUTE_SPECS: ReadonlyArray<DeclaredRouteSpec> = [
  ROUTE_WORKOS_CONFIG,
  ROUTE_WORKOS_OAUTH_START,
  ROUTE_WORKOS_MAGIC_START,
  ROUTE_WORKOS_MAGIC_VERIFY,
  ROUTE_WORKOS_EXCHANGE,
  ROUTE_AUTH_REFRESH,
  ROUTE_AUTH_LOGIN,
  ROUTE_WORKOS_ACTION,
  ROUTE_WORKOS_WEBHOOK,
  ROUTE_WORKOS_CALLBACK,
  ROUTE_LOGOUT_GET,
  ROUTE_LOGOUT_POST,
  ROUTE_AUTH_REVOKE
]

const MagicStartRequest = Schema.Struct({
  email: Schema.String,
  client: Schema.optional(Schema.String)
})

const MagicVerifyRequest = Schema.Struct({
  email: Schema.optional(Schema.String),
  pending: Schema.optional(Schema.String),
  code: Schema.String,
  next: Schema.optional(Schema.String),
  client: Schema.optional(Schema.String)
})

const WorkOSExchangeRequest = Schema.Struct({
  code: Schema.String,
  code_verifier: Schema.optional(Schema.String),
  redirect_uri: Schema.optional(Schema.String),
  client: Schema.optional(Schema.String)
})

const resolveWorkosMagicTimeoutMs = (): number => {
  const raw = (process.env["OA_WORKOS_MAGIC_TIMEOUT_MS"] ?? "").trim()
  if (raw.length > 0) {
    const parsed = Number(raw)
    if (Number.isFinite(parsed) && parsed >= 10) {
      return Math.min(60_000, Math.floor(parsed))
    }
  }
  return 10_000
}

const withWorkosMagicTimeout = <A>(
  opName: string,
  run: (signal: AbortSignal) => Effect.Effect<A, WorkOSError>
): Effect.Effect<A, WorkOSError> =>
  Effect.gen(function*() {
    const timeoutMs = resolveWorkosMagicTimeoutMs()
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    timer.unref?.()
    const timedOpt = yield* run(controller.signal).pipe(
      Effect.catch((err) =>
        controller.signal.aborted
          ? Effect.fail(
              new WorkOSError(
                "Login provider timed out. Please try again in a moment.",
                504,
                "workos_timeout"
              )
            )
          : Effect.fail(err)
      ),
      Effect.timeoutOption(Duration.millis(timeoutMs)),
      Effect.ensuring(
        Effect.sync(() => {
          clearTimeout(timer)
          controller.abort()
        })
      )
    )
    if (Option.isNone(timedOpt)) {
      yield* Effect.logError(`workos.${opName} timed_out after=${timeoutMs}ms`)
      return yield* Effect.fail(
        new WorkOSError(
          "Login provider timed out. Please try again in a moment.",
          504,
          "workos_timeout"
        )
      )
    }
    return timedOpt.value
  })

export const AuthWorkosRoutes = HttpRouter.addAll(
  Effect.gen(function*() {
    const {
      auth,
      workos,
      creditLedger,
      syncTokens,
      authRateLimitStore,
      authenticate,
      autoClaimStarterForNative
    } = yield* ApiRouteSharedContext
    const prereleaseCfgOpt = yield* Effect.serviceOption(PrereleaseGateConfig)
    const prereleaseCfg =
      prereleaseCfgOpt._tag === "Some"
        ? prereleaseCfgOpt.value
        : {
            prereleaseDefault: false,
            apiConsoleDefault: false,
            simpleDec14LaunchDefault: false
          }

    return [
      declareRoute(
        ROUTE_WORKOS_CONFIG,
        (req: HttpServerRequest.HttpServerRequest) => {
          const url = new URL(req.url, "http://localhost")
          if (url.searchParams.get("as") === "lines") {
            const lines =
              `enabled ${workos.enabled ? 1 : 0}\n` +
              `client_id ${workos.clientId}\n` +
              `providers magic,google,apple\n`
            return Effect.succeed(HttpServerResponse.text(lines, { status: 200 }))
          }
          return jsonResponse({
            enabled: workos.enabled,
            client_id: workos.clientId,
            providers: ["magic", "google", "apple"]
          })
        }
      ),

      declareRoute(
        ROUTE_WORKOS_OAUTH_START,
        (req) =>
          Effect.gen(function*() {
            if (!workos.enabled) {
              return yield* jsonError(
                503,
                "WorkOS is not configured. Set WORKOS_API_KEY and WORKOS_CLIENT_ID."
              )
            }
            if (auth.sessionSecret.length === 0) {
              return yield* jsonError(500, "OA_SESSION_SECRET is required for OAuth login.")
            }
            const url = new URL(req.url, "http://localhost")
            const provider = normalizeOAuthProvider(url.searchParams.get("provider"))
            if (!provider) {
              return yield* jsonError(400, "Choose Google, Apple, or GitHub to log in.")
            }
            const returnTo = sanitizeReturnTo(
              url.searchParams.get("next") ?? url.searchParams.get("return_to")
            )
            const loginHint = (url.searchParams.get("login_hint") ?? "").trim() || undefined
            const origin = resolveRequestOrigin(req)
            const secure = isSecureCookieRequest(req)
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
            const nonce = randomBytes(16).toString("hex")
            const oauthProvider =
              provider === "GoogleOAuth"
                ? ("google" as const)
                : provider === "AppleOAuth"
                  ? ("apple" as const)
                  : provider === "GitHubOAuth"
                    ? ("github" as const)
                    : undefined
            const state = signOAuthState(
              { nonce, returnTo, ...(oauthProvider ? { oauthProvider } : {}) },
              auth.sessionSecret
            )
            const authorizeUrl = yield* workos.getAuthKitUrl({
              provider,
              redirectUri,
              state,
              loginHint
            })
            return redirectResponse(authorizeUrl, [oauthStateCookieSpec(state, secure)])
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_WORKOS_MAGIC_START,
        (req) =>
          Effect.gen(function*() {
            if (!workos.enabled) {
              return yield* jsonError(503, "That login method isn't enabled here.")
            }
            const payload = yield* decodeJsonBody(MagicStartRequest, req)
            const email = payload.email.trim().toLowerCase()
            if (!isValidEmail(email)) {
              return yield* jsonError(400, "Enter a valid email address.")
            }
            if (process.env["OA_DISABLE_RATE_LIMIT"] !== "1") {
              const emailLimit = yield* authRateLimitStore.checkAndConsumeMagicStart(email)
              if (!emailLimit.allowed) {
                const origin = resolveRequestOrigin(req)
                const detail = `Too many login codes requested for this email. Wait ${emailLimit.resetSeconds}s before requesting another code.`
                return HttpServerResponse.text(
                  JSON.stringify(
                    {
                      type: `${origin}/docs/api#errors`,
                      title: "Too Many Requests",
                      status: 429,
                      code: "rate_limit_exceeded",
                      detail,
                      error: detail,
                      instance: `${origin}/api/auth/workos/magic/start`,
                      resolution: `Wait ${emailLimit.resetSeconds} seconds (see Retry-After) before requesting another verification code.`,
                      documentation_url: `${origin}/docs/api`
                    },
                    null,
                    2
                  ) + "\n",
                  {
                    status: 429,
                    headers: {
                      "content-type": "application/problem+json; charset=utf-8",
                      "cache-control": "no-store",
                      ...formatRateLimitHeaders(emailLimit)
                    }
                  }
                )
              }
            }
            const ipAddress = readClientIp(req)
            const ua = req.headers["user-agent"]
            const userAgent = typeof ua === "string" && ua.trim().length > 0 ? ua.trim() : undefined
            yield* withWorkosMagicTimeout("magic_start", (signal) =>
              workos.startMagicAuth({ email, ipAddress, userAgent, signal })
            ).pipe(
              Effect.tapError((err) =>
                Effect.logError(
                  `workos.magic_start failed status=${err.status} code=${err.code} msg=${err.message}`
                )
              )
            )
            const pending =
              auth.sessionSecret.length > 0
                ? signPendingMagicEmail(email, auth.sessionSecret)
                : ""
            return yield* jsonResponse({
              ok: true,
              state: "sent",
              expires_in: 600,
              tries: 5,
              ...(pending.length > 0 ? { pending } : {})
            })
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_WORKOS_MAGIC_VERIFY,
        (req) =>
          Effect.gen(function*() {
            if (!workos.enabled) {
              return yield* jsonError(503, "That login method isn't enabled here.")
            }
            if (auth.sessionSecret.length === 0) {
              return yield* jsonError(500, "OA_SESSION_SECRET is required for login.")
            }
            const payload = yield* decodeJsonBody(MagicVerifyRequest, req)
            const rawEmail =
              typeof payload.email === "string" && payload.email.trim().length > 0
                ? payload.email.trim().toLowerCase()
                : typeof payload.pending === "string" && payload.pending.trim().length > 0
                  ? (verifyPendingMagicEmail(payload.pending.trim(), auth.sessionSecret) ?? "")
                  : ""
            if (!isValidEmail(rawEmail)) {
              return yield* jsonError(400, "Enter a valid email address or request a new code.")
            }
            const email = rawEmail
            const rateLimitActive = process.env["OA_DISABLE_RATE_LIMIT"] !== "1"
            if (rateLimitActive) {
              const emailLimit = yield* authRateLimitStore.checkMagicVerifyAllowed(email)
              if (!emailLimit.allowed) {
                const origin = resolveRequestOrigin(req)
                const detail = `Too many verification attempts for this email. Request a new code or retry after ${emailLimit.resetSeconds}s.`
                return HttpServerResponse.text(
                  JSON.stringify(
                    {
                      type: `${origin}/docs/api#errors`,
                      title: "Too Many Requests",
                      status: 429,
                      code: "rate_limit_exceeded",
                      detail,
                      error: detail,
                      instance: `${origin}/api/auth/workos/magic/verify`,
                      resolution: `Wait ${emailLimit.resetSeconds} seconds (see Retry-After) or request a new login code.`,
                      documentation_url: `${origin}/docs/api`
                    },
                    null,
                    2
                  ) + "\n",
                  {
                    status: 429,
                    headers: {
                      "content-type": "application/problem+json; charset=utf-8",
                      "cache-control": "no-store",
                      ...formatRateLimitHeaders(emailLimit)
                    }
                  }
                )
              }
            }
            const digits = payload.code.replace(/\D/g, "")
            if (digits.length !== 6) {
              if (rateLimitActive) {
                yield* authRateLimitStore.recordMagicVerifyFailure(email)
              }
              return yield* jsonError(400, "Enter the 6-digit verification code from your email.")
            }
            const ipAddress = readClientIp(req)
            const ua = req.headers["user-agent"]
            const userAgent = typeof ua === "string" && ua.trim().length > 0 ? ua.trim() : undefined
            const user = yield* withWorkosMagicTimeout("magic_verify", (signal) =>
              workos.verifyMagicAuth({
                email,
                code: digits,
                ipAddress,
                userAgent,
                signal
              })
            ).pipe(
              Effect.tapError((err) =>
                Effect.gen(function*() {
                  yield* Effect.logError(
                    `workos.magic_verify failed status=${err.status} code=${err.code} msg=${err.message}`
                  )
                  if (
                    rateLimitActive &&
                    err.code !== "workos_timeout" &&
                    err.status !== 503 &&
                    err.status !== 504
                  ) {
                    yield* authRateLimitStore.recordMagicVerifyFailure(email)
                  }
                })
              )
            )
            if (rateLimitActive) {
              yield* authRateLimitStore.resetMagicVerify(email)
            }
            const fullName = [user.firstName, user.lastName]
              .filter((p): p is string => typeof p === "string" && p.trim().length > 0)
              .join(" ")
            const principalData = {
              accountId: `wos_${user.id}`,
              kind: "person" as const,
              authProvider: "magic" as const,
              label: fullName || user.email,
              sessionId: generateSessionId(),
              workosUserId: user.id,
              email: user.email,
              organizationId: user.organizationId ?? undefined
            }
            const token = signSessionToken(principalData, auth.sessionSecret)
            const accessToken = signNativeAccessToken(principalData, auth.sessionSecret)
            const refreshToken = signNativeRefreshToken(principalData, auth.sessionSecret)
            const secure = isSecureCookieRequest(req)
            let nextPath = sanitizeReturnTo(payload.next, "/")
            const creditSummary = yield* creditLedger.getAccountSummary(principalData.accountId)
            const creditsClaimRequired = false
            const isClaimTarget = nextPath === "/claim" || nextPath.startsWith("/claim?")
            if (isClaimTarget) {
              nextPath = "/"
            }
            const magicSurface = resolvePrereleaseSurfaceState({
              principal: { ...principalData, authMethod: "session_cookie" },
              prereleaseDefault: prereleaseCfg.prereleaseDefault,
              apiConsoleDefault: prereleaseCfg.apiConsoleDefault,
              simpleDec14LaunchDefault: prereleaseCfg.simpleDec14LaunchDefault
            })
            if (magicSurface.apiConsoleOnly && nextPath === "/") {
              nextPath = "/console"
            } else if (
              magicSurface.simpleDec14Launch &&
              !magicSurface.apiConsoleOnly &&
              (nextPath === "/console" || nextPath.startsWith("/console?"))
            ) {
              nextPath = nextPath.replace(/^\/console/, "/")
            }
            const res = yield* jsonResponse(
              {
                ok: true,
                next: nextPath,
                account: principalData.accountId,
                access_token: accessToken,
                refresh_token: refreshToken,
                expires_in: 3600,
                credits_claim_required: creditsClaimRequired,
                usd_credits_micros: creditSummary.balanceUsdMicros,
                user: {
                  id: user.id,
                  email: user.email,
                  label: fullName || user.email
                }
              },
              200,
              { "cache-control": "no-store" }
            )
            return applyCookies(res, [sessionCookieSpec(token, secure)])
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_WORKOS_EXCHANGE,
        (req) =>
          Effect.gen(function*() {
            if (!workos.enabled) {
              return yield* jsonError(503, "WorkOS is not configured.")
            }
            if (auth.sessionSecret.length === 0) {
              return yield* jsonError(500, "OA_SESSION_SECRET is required for login.")
            }
            const payload = yield* decodeJsonBody(WorkOSExchangeRequest, req)
            const code = payload.code.trim()
            if (code.length === 0) {
              return yield* jsonError(400, "Missing authorization code.")
            }
            const codeVerifier =
              typeof payload.code_verifier === "string" && payload.code_verifier.trim().length > 0
                ? payload.code_verifier.trim()
                : undefined
            const ipAddress = readClientIp(req)
            const ua = req.headers["user-agent"]
            const userAgent = typeof ua === "string" && ua.trim().length > 0 ? ua.trim() : undefined
            const user = yield* workos
              .authenticateWithCode({
                code,
                codeVerifier,
                ipAddress,
                userAgent
              })
              .pipe(
                Effect.tapError((err) =>
                  Effect.logError(
                    `workos.exchange failed status=${err.status} code=${err.code} msg=${err.message}`
                  )
                )
              )
            const fullName = [user.firstName, user.lastName]
              .filter((p): p is string => typeof p === "string" && p.trim().length > 0)
              .join(" ")
            const principalData = {
              accountId: `wos_${user.id}`,
              kind: "person" as const,
              label: fullName || user.email,
              sessionId: generateSessionId(),
              workosUserId: user.id,
              email: user.email,
              organizationId: user.organizationId ?? undefined
            }
            const token = signSessionToken(principalData, auth.sessionSecret)
            const accessToken = signNativeAccessToken(principalData, auth.sessionSecret)
            const refreshToken = signNativeRefreshToken(principalData, auth.sessionSecret)
            const secure = isSecureCookieRequest(req)
            const res = yield* jsonResponse(
              {
                ok: true,
                account: principalData.accountId,
                access_token: accessToken,
                refresh_token: refreshToken,
                expires_in: 3600,
                user: {
                  id: user.id,
                  email: user.email,
                  label: fullName || user.email
                }
              },
              200,
              { "cache-control": "no-store" }
            )
            return applyCookies(res, [sessionCookieSpec(token, secure)])
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_AUTH_REFRESH,
        (req) =>
          Effect.gen(function*() {
            const origin = resolveRequestOrigin(req)
            const invalidRefreshPayload = (detail: string) =>
              problemDetailsResponse({
                origin,
                status: 400,
                code: "invalid_request",
                title: "Invalid request",
                detail,
                instance: `${origin}/api/auth/refresh`,
                resolution:
                  'Send Content-Type: application/json with {"refresh_token":"<token>"} obtained from login or exchange.'
              })

            if (auth.sessionSecret.length === 0) {
              return yield* jsonError(500, "OA_SESSION_SECRET is required.")
            }
            const rawJson = yield* req.json.pipe(Effect.result)
            if (
              rawJson._tag === "Failure" ||
              typeof rawJson.success !== "object" ||
              rawJson.success === null ||
              Array.isArray(rawJson.success)
            ) {
              return invalidRefreshPayload(
                "Request body must be a valid JSON object containing a non-empty 'refresh_token' string."
              )
            }
            const rec = rawJson.success as Record<string, unknown>
            const rawRefreshToken = rec["refresh_token"]
            if (typeof rawRefreshToken !== "string" || rawRefreshToken.trim().length === 0) {
              return invalidRefreshPayload(
                "Missing or invalid 'refresh_token' field in request body."
              )
            }
            const principal = verifyRefreshToken(rawRefreshToken.trim(), auth.sessionSecret)
            if (!principal) {
              return problemDetailsResponse({
                origin,
                status: 401,
                code: "invalid_token",
                title: "Authentication required",
                detail: "Refresh token is invalid or expired. Log in again.",
                instance: `${origin}/api/auth/refresh`,
                resolution: `Re-authenticate to obtain a fresh refresh token. See ${origin}/auth.md.`
              })
            }
            const sid = resolvePrincipalSessionId(principal)
            if (syncTokens.isSessionRevoked(sid)) {
              return problemDetailsResponse({
                origin,
                status: 401,
                code: "session_revoked",
                title: "Authentication required",
                detail: "Session has been revoked. Log in again.",
                instance: `${origin}/api/auth/refresh`,
                resolution: `Re-authenticate to obtain a new session. See ${origin}/auth.md.`
              })
            }
            const principalData = {
              accountId: principal.accountId,
              kind: principal.kind,
              label: principal.label,
              sessionId: sid,
              workosUserId: principal.workosUserId,
              email: principal.email,
              organizationId: principal.organizationId
            }
            const accessToken = signNativeAccessToken(principalData, auth.sessionSecret)
            const refreshToken = signNativeRefreshToken(principalData, auth.sessionSecret)
            return yield* jsonResponse(
              {
                ok: true,
                account: principal.accountId,
                access_token: accessToken,
                refresh_token: refreshToken,
                expires_in: 3600
              },
              200,
              { "cache-control": "no-store" }
            )
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_AUTH_LOGIN,
        (req) =>
          Effect.gen(function*() {
            if (!workos.enabled) {
              return yield* jsonError(
                503,
                "WorkOS AuthKit is not configured. Set WORKOS_API_KEY and WORKOS_CLIENT_ID."
              )
            }
            if (auth.sessionSecret.length === 0) {
              return yield* jsonError(500, "OA_SESSION_SECRET is required for OAuth login.")
            }
            const url = new URL(req.url, "http://localhost")
            const returnTo = sanitizeReturnTo(
              url.searchParams.get("return_to") ?? url.searchParams.get("next")
            )
            const screenHintRaw = url.searchParams.get("screen_hint")
            const screenHint =
              screenHintRaw === "sign-up" || screenHintRaw === "sign-in"
                ? screenHintRaw
                : undefined
            const origin = resolveRequestOrigin(req)
            const secure = isSecureCookieRequest(req)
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
            const nonce = randomBytes(16).toString("hex")
            const state = signOAuthState({ nonce, returnTo }, auth.sessionSecret)
            const authorizeUrl = yield* workos.getAuthKitUrl({
              redirectUri,
              state,
              screenHint
            })
            return redirectResponse(authorizeUrl, [oauthStateCookieSpec(state, secure)])
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_WORKOS_ACTION,
        (req) =>
          Effect.gen(function*() {
            const sigHeader = req.headers["workos-signature"]
            if (typeof sigHeader !== "string" || sigHeader.trim().length === 0) {
              yield* Effect.logWarning("workos.action missing WorkOS-Signature header")
              return yield* jsonError(401, "Missing WorkOS-Signature.")
            }
            const rawBody = yield* req.text.pipe(
              Effect.mapError(() => new WorkOSError("Failed to read Action body", 400, "bad_body"))
            )
            const signed = yield* workos.handleAction({ rawBody, sigHeader: sigHeader.trim() }).pipe(
              Effect.tapError((err) =>
                Effect.logError(
                  `workos.action failed status=${err.status} code=${err.code} msg=${err.message}`
                )
              )
            )
            yield* Effect.logInfo(
              `workos.action ok object=${signed.object} verdict=${signed.payload.verdict}`
            )
            return yield* jsonResponse(signed, 200)
          }).pipe(
            Effect.catch((err) => {
              if (err instanceof WorkOSError) {
                const status =
                  err.status === 503
                    ? 503
                    : err.status === 400
                      ? 400
                      : 401
                return jsonError(status, err.message)
              }
              return mapAnyError(err)
            })
          )
      ),

      declareRoute(
        ROUTE_WORKOS_WEBHOOK,
        (req) =>
          Effect.gen(function*() {
            const sigHeader = req.headers["workos-signature"]
            if (typeof sigHeader !== "string" || sigHeader.trim().length === 0) {
              yield* Effect.logWarning("workos.webhook missing WorkOS-Signature header")
              return yield* jsonError(401, "Missing WorkOS-Signature.")
            }
            const rawBody = yield* req.text.pipe(
              Effect.mapError(() => new WorkOSError("Failed to read Webhook body", 400, "bad_body"))
            )
            const ev = yield* workos.verifyWebhook({ rawBody, sigHeader: sigHeader.trim() }).pipe(
              Effect.tapError((err) =>
                Effect.logError(
                  `workos.webhook failed status=${err.status} code=${err.code} msg=${err.message}`
                )
              )
            )
            yield* Effect.logInfo(`workos.webhook ok id=${ev.id} event=${ev.event}`)
            return yield* jsonResponse({ ok: true, id: ev.id, event: ev.event }, 200)
          }).pipe(
            Effect.catch((err) => {
              if (err instanceof WorkOSError) {
                const status = err.status === 503 ? 503 : 401
                return jsonError(status, err.message)
              }
              return mapAnyError(err)
            })
          )
      ),

      declareRoute(
        ROUTE_WORKOS_CALLBACK,
        (req) =>
          Effect.gen(function*() {
            if (!workos.enabled) {
              return yield* jsonError(503, "WorkOS AuthKit is not configured.")
            }
            const secure = isSecureCookieRequest(req)
            const clearState = oauthStateCookieSpec("", secure, 0)
            const clearGhPkce = ghPkceCookieSpec("", secure, 0)
            const url = new URL(req.url, "http://localhost")
            const errMsg = url.searchParams.get("error_description") ?? url.searchParams.get("error")
            const connectCode = (url.searchParams.get("connect_code") ?? "").trim()
            const pkceCookie = auth.readCookie(req.headers, GH_PKCE_COOKIE_NAME)

            // Handle WorkOS Pipes PKCE GitHub connection callback (direct redirect, no interstitial).
            if (connectCode.length > 0 || (pkceCookie && !url.searchParams.get("code"))) {
              const verifiedPkce = pkceCookie ? verifyOAuthState(pkceCookie, auth.sessionSecret) : null
              const targetNext = sanitizeReturnTo(verifiedPkce?.returnTo, "/")
              const nativeTarget = isAllowedNativeGitHubCallback(verifiedPkce?.nativeRedirectUri)
              if (errMsg || !connectCode || !verifiedPkce) {
                yield* Effect.logWarning(
                  `workos.pipes_callback failed err=${errMsg ?? "missing_code_or_pkce"}`
                )
                if (nativeTarget) {
                  return nativeGitHubDoneResponse(nativeTarget, {
                    connected: false,
                    error: "github_link_failed",
                    cookies: [clearGhPkce]
                  })
                }
                return redirectResponse(targetNext, [clearGhPkce])
              }
              const principal = yield* authenticate(req).pipe(Effect.orElseSucceed(() => null))
              const resolvedWorkosUserId = verifiedPkce.workosUserId ?? principal?.workosUserId
              const pipesState = (url.searchParams.get("state") ?? "").trim() || undefined
              if (workos.finishGitHubConnection) {
                const finished = yield* workos
                  .finishGitHubConnection({
                    connectCode,
                    codeVerifier: verifiedPkce.nonce,
                    state: pipesState,
                    userId: resolvedWorkosUserId
                  })
                  .pipe(
                    Effect.as(true),
                    Effect.tapError((err) =>
                      Effect.logError(
                        `workos.pipes_finish failed status=${err.status} code=${err.code} msg=${err.message}`
                      )
                    ),
                    Effect.catch(() => Effect.succeed(false))
                  )
                if (!finished) {
                  if (nativeTarget) {
                    return nativeGitHubDoneResponse(nativeTarget, {
                      connected: false,
                      error: "github_link_failed",
                      cookies: [clearGhPkce]
                    })
                  }
                  return redirectResponse("/login?error=github_link_failed", [clearGhPkce])
                }
              }
              yield* Effect.logInfo(
                `workos.pipes_callback ok next=${targetNext} native=${Boolean(nativeTarget)}`
              )
              let pipesRedirectTarget = targetNext
              const pipesAccountId =
                verifiedPkce.accountId ??
                principal?.accountId ??
                (resolvedWorkosUserId ? `wos_${resolvedWorkosUserId}` : undefined)
              if (!nativeTarget && pipesAccountId && resolvedWorkosUserId) {
                const ghCreds = yield* workos
                  .getGitHubCredentials({
                    userId: resolvedWorkosUserId,
                    organizationId: verifiedPkce.organizationId ?? principal?.organizationId,
                    fallbackName: verifiedPkce.label ?? principal?.label,
                    fallbackEmail: verifiedPkce.email ?? principal?.email
                  })
                  .pipe(Effect.orElseSucceed(() => null))
                const ghExternalId = (ghCreds?.id ?? ghCreds?.login ?? "").trim()
                if (ghExternalId.length > 0) {
                  const claim = yield* claimLaunchV1StarterCredit({
                    creditLedger,
                    accountId: pipesAccountId,
                    provider: "github",
                    externalId: ghExternalId,
                    githubLogin: ghCreds?.login || undefined
                  })
                  yield* Effect.logInfo(
                    `workos.pipes_callback launch_starter status=${claim.status} account=${pipesAccountId} gh=${ghCreds?.login ?? ghExternalId}`
                  )
                  if (claim.status === "already_claimed_other") {
                    pipesRedirectTarget = appendQueryParam(
                      pipesRedirectTarget,
                      "credit",
                      "already_claimed"
                    )
                  }
                }
              }
              if (nativeTarget) {
                let claimed = false
                let login: string | null = null
                if (
                  targetNext.includes("auto_claim=1") &&
                  verifiedPkce.accountId &&
                  resolvedWorkosUserId
                ) {
                  const res = yield* autoClaimStarterForNative({
                    accountId: verifiedPkce.accountId,
                    workosUserId: resolvedWorkosUserId,
                    organizationId: verifiedPkce.organizationId ?? principal?.organizationId,
                    label: verifiedPkce.label ?? principal?.label,
                    email: verifiedPkce.email ?? principal?.email
                  })
                  claimed = res.claimed
                  login = res.login
                }
                return nativeGitHubDoneResponse(nativeTarget, {
                  connected: true,
                  claimed,
                  login,
                  cookies: [clearGhPkce]
                })
              }
              return redirectResponse(pipesRedirectTarget, [clearGhPkce])
            }

            // Handle RFC 8252 native desktop loopback OAuth bridge (Linux / Windows)
            // and native mobile PKCE custom-scheme callback (iOS ASWebAuthenticationSession / Android Custom Tabs).
            const rawStateParam = (url.searchParams.get("state") ?? "").trim()
            const mobileMatch = /^oa_mobile:(psioniccode|openagents):([A-Za-z0-9_-]{24,128})$/.exec(
              rawStateParam
            )
            if (mobileMatch) {
              const scheme = mobileMatch[1]!
              const mobileUrl = new URL(`${scheme}://oauth-callback`)
              mobileUrl.searchParams.set("state", rawStateParam)
              const cbCode = (url.searchParams.get("code") ?? "").trim()
              if (cbCode.length > 0) {
                mobileUrl.searchParams.set("code", cbCode)
              }
              const rawErr = url.searchParams.get("error")
              const rawErrDesc = url.searchParams.get("error_description")
              if (rawErr) mobileUrl.searchParams.set("error", rawErr)
              if (rawErrDesc) mobileUrl.searchParams.set("error_description", rawErrDesc)
              return HttpServerResponse.empty({
                status: 302,
                headers: {
                  location: mobileUrl.toString(),
                  "cache-control": "no-store",
                  "referrer-policy": "no-referrer"
                }
              })
            }
            const loopbackMatch = /^oa_loopback:([1-9][0-9]{3,4}):([A-Za-z0-9_-]{24,128})$/.exec(
              rawStateParam
            )
            if (loopbackMatch) {
              const port = Number(loopbackMatch[1])
              if (Number.isInteger(port) && port >= 1024 && port <= 65535) {
                const loopbackUrl = new URL(`http://127.0.0.1:${port}/auth/callback`)
                loopbackUrl.searchParams.set("state", rawStateParam)
                const cbCode = (url.searchParams.get("code") ?? "").trim()
                if (cbCode.length > 0) {
                  loopbackUrl.searchParams.set("code", cbCode)
                }
                const rawErr = url.searchParams.get("error")
                const rawErrDesc = url.searchParams.get("error_description")
                if (rawErr) loopbackUrl.searchParams.set("error", rawErr)
                if (rawErrDesc) loopbackUrl.searchParams.set("error_description", rawErrDesc)
                return HttpServerResponse.empty({
                  status: 302,
                  headers: {
                    location: loopbackUrl.toString(),
                    "cache-control": "no-store",
                    "referrer-policy": "no-referrer"
                  }
                })
              }
            }

            if (errMsg) {
              yield* Effect.logError(`workos.callback provider_error=${errMsg}`)
              return redirectResponse("/login?error=oauth_failed", [clearState])
            }
            const code = (url.searchParams.get("code") ?? "").trim()
            const stateParam = rawStateParam
            const stateCookie = auth.readCookie(req.headers, OAUTH_STATE_COOKIE_NAME)
            if (!code || !stateParam || !stateCookie || stateParam !== stateCookie) {
              yield* Effect.logWarning(
                `workos.callback state_mismatch hasCode=${Boolean(code)} hasState=${Boolean(stateParam)} hasCookie=${Boolean(stateCookie)} eq=${stateParam === stateCookie}`
              )
              return redirectResponse("/login?error=oauth_failed", [clearState])
            }
            const verifiedState = verifyOAuthState(stateParam, auth.sessionSecret)
            if (!verifiedState) {
              yield* Effect.logWarning("workos.callback state_expired")
              return redirectResponse("/login?error=oauth_failed", [clearState])
            }
            const ipAddress = readClientIp(req)
            const ua = req.headers["user-agent"]
            const userAgent = typeof ua === "string" && ua.trim().length > 0 ? ua.trim() : undefined
            const user = yield* workos.authenticateWithCode({ code, ipAddress, userAgent }).pipe(
              Effect.tapError((err) =>
                Effect.logError(
                  `workos.callback exchange_failed status=${err.status} code=${err.code} msg=${err.message}`
                )
              ),
              Effect.catch(() => Effect.succeed(null))
            )
            if (!user) {
              return redirectResponse("/login?error=oauth_exchange_failed", [clearState])
            }
            const fullName = [user.firstName, user.lastName]
              .filter((p): p is string => typeof p === "string" && p.trim().length > 0)
              .join(" ")
            const accountId = `wos_${user.id}`
            const oauthProvider = verifiedState.oauthProvider ?? "google"
            const token = signSessionToken(
              {
                accountId,
                kind: "person",
                authProvider: oauthProvider,
                label: fullName || user.email,
                workosUserId: user.id,
                email: user.email,
                organizationId: user.organizationId ?? undefined
              },
              auth.sessionSecret
            )
            const oauthClaim = yield* claimLaunchV1StarterCredit({
              creditLedger,
              accountId,
              provider: oauthProvider,
              externalId: user.id
            })
            yield* Effect.logInfo(
              `workos.callback launch_starter status=${oauthClaim.status} provider=${oauthProvider} account=${accountId}`
            )
            let redirectTarget = sanitizeReturnTo(verifiedState.returnTo, "/")
            const isClaimRedirect =
              redirectTarget === "/claim" || redirectTarget.startsWith("/claim?")
            if (isClaimRedirect) {
              redirectTarget = "/"
            }
            const callbackSurface = resolvePrereleaseSurfaceState({
              principal: {
                accountId,
                kind: "person",
                authProvider: oauthProvider,
                label: fullName || user.email,
                workosUserId: user.id,
                email: user.email,
                organizationId: user.organizationId ?? undefined,
                authMethod: "session_cookie"
              },
              prereleaseDefault: prereleaseCfg.prereleaseDefault,
              apiConsoleDefault: prereleaseCfg.apiConsoleDefault,
              simpleDec14LaunchDefault: prereleaseCfg.simpleDec14LaunchDefault
            })
            if (callbackSurface.apiConsoleOnly && redirectTarget === "/") {
              redirectTarget = "/console"
            } else if (
              callbackSurface.simpleDec14Launch &&
              !callbackSurface.apiConsoleOnly &&
              (redirectTarget === "/console" || redirectTarget.startsWith("/console?"))
            ) {
              redirectTarget = redirectTarget.replace(/^\/console/, "/")
            }
            if (oauthClaim.status === "already_claimed_other") {
              redirectTarget = appendQueryParam(redirectTarget, "credit", "already_claimed")
            }
            yield* Effect.logInfo(`workos.callback ok userId=${user.id} next=${redirectTarget}`)
            return redirectResponse(redirectTarget, [
              sessionCookieSpec(token, secure),
              clearState
            ])
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_LOGOUT_GET,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req).pipe(Effect.orElseSucceed(() => null))
            if (principal && principal.authMethod !== "dev_local") {
              const sid = resolvePrincipalSessionId(principal)
              yield* syncTokens.revokeSession(principal.accountId, sid).pipe(
                Effect.catch((err) =>
                  Effect.logWarning(`auth.logout revoke_failed sid=${sid} msg=${String(err)}`)
                )
              )
            }
            const origin = resolveRequestOrigin(req)
            return redirectResponse("/", [clearSessionCookieSpec(origin.startsWith("https://"))])
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_LOGOUT_POST,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req).pipe(Effect.orElseSucceed(() => null))
            if (principal && principal.authMethod !== "dev_local") {
              const sid = resolvePrincipalSessionId(principal)
              yield* syncTokens.revokeSession(principal.accountId, sid).pipe(
                Effect.catch((err) =>
                  Effect.logWarning(`auth.logout revoke_failed sid=${sid} msg=${String(err)}`)
                )
              )
            }
            const origin = resolveRequestOrigin(req)
            const res = yield* jsonResponse({ ok: true }, 200, { "cache-control": "no-store" })
            return applyCookies(res, [clearSessionCookieSpec(origin.startsWith("https://"))])
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_AUTH_REVOKE,
        (req) =>
          Effect.gen(function*() {
            const origin = resolveRequestOrigin(req)
            const invalidRevokeRequest = (detail: string) =>
              problemDetailsResponse({
                origin,
                status: 400,
                code: "invalid_request",
                title: "Invalid request",
                detail,
                instance: `${origin}/api/auth/revoke`,
                resolution:
                  'Send application/x-www-form-urlencoded ("token=<token>") or application/json ({"token":"<token>"}) to revoke an access or refresh token per RFC 7009.'
              })

            const rawBody = yield* req.text.pipe(Effect.orElseSucceed(() => ""))
            const contentType = (req.headers["content-type"] ?? "").toLowerCase()
            let token: string | null = null
            let tokenTypeHint: string | null = null

            if (contentType.includes("application/x-www-form-urlencoded")) {
              const params = new URLSearchParams(rawBody)
              token = params.get("token")
              tokenTypeHint = params.get("token_type_hint")
            } else if (
              contentType.includes("application/json") ||
              rawBody.trim().startsWith("{")
            ) {
              const parsedOpt = yield* Schema.decodeUnknownEffect(
                Schema.fromJsonString(Schema.Unknown)
              )(rawBody).pipe(Effect.option)
              if (Option.isNone(parsedOpt)) {
                return invalidRevokeRequest(
                  "Request body must be valid JSON or application/x-www-form-urlencoded."
                )
              }
              const parsed = parsedOpt.value
              if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
                return invalidRevokeRequest(
                  "Request body must be a JSON object with a non-empty 'token' string."
                )
              }
              const rec = parsed as Record<string, unknown>
              if (rec["token"] !== undefined && typeof rec["token"] !== "string") {
                return invalidRevokeRequest("The 'token' parameter must be a string.")
              }
              token = typeof rec["token"] === "string" ? rec["token"] : null
              tokenTypeHint =
                typeof rec["token_type_hint"] === "string" ? rec["token_type_hint"] : null
            } else if (rawBody.includes("=")) {
              const params = new URLSearchParams(rawBody)
              token = params.get("token")
              tokenTypeHint = params.get("token_type_hint")
            }

            const cleanToken = typeof token === "string" ? token.trim() : ""
            if (cleanToken.length === 0) {
              return invalidRevokeRequest("Missing or empty 'token' parameter.")
            }

            let revocationTarget: { readonly accountId: string; readonly sid: string } | null = null
            const mcpSecret = resolveMcpSigningSecret(auth.sessionSecret)
            const tryMcpToken = () => {
              if (mcpSecret.length === 0) return null
              const check = verifyMcpAccessToken(cleanToken, mcpSecret)
              return check.status === "ok"
                ? { accountId: check.payload.accountId, sid: check.payload.sessionId }
                : null
            }
            if (auth.sessionSecret.length > 0) {
              const tryRefresh = () => {
                const p = verifyRefreshToken(cleanToken, auth.sessionSecret)
                return p
                  ? { accountId: p.accountId, sid: resolvePrincipalSessionId(p) }
                  : null
              }
              const trySessionOrAccess = () => {
                const p = verifySessionToken(cleanToken, auth.sessionSecret)
                return p
                  ? { accountId: p.accountId, sid: resolvePrincipalSessionId(p) }
                  : null
              }
              revocationTarget =
                tokenTypeHint === "refresh_token"
                  ? tryRefresh() ?? trySessionOrAccess() ?? tryMcpToken()
                  : trySessionOrAccess() ?? tryRefresh() ?? tryMcpToken()
            } else {
              revocationTarget = tryMcpToken()
            }

            if (revocationTarget === null) {
              const bearerPrincipal = yield* auth
                .resolveHeaders({ authorization: `Bearer ${cleanToken}` }, "POST")
                .pipe(Effect.orElseSucceed(() => null))
              if (bearerPrincipal && bearerPrincipal.authMethod === "bearer") {
                revocationTarget = {
                  accountId: bearerPrincipal.accountId,
                  sid: resolvePrincipalSessionId(bearerPrincipal)
                }
              }
            }

            if (revocationTarget !== null) {
              const { accountId, sid } = revocationTarget
              yield* syncTokens.revokeSession(accountId, sid).pipe(
                Effect.catch((err) =>
                  Effect.logWarning(`auth.revoke failed sid=${sid} msg=${String(err)}`)
                )
              )
              const deviceAuthOpt = yield* Effect.serviceOption(AgentDeviceAuthService)
              if (deviceAuthOpt._tag === "Some") {
                yield* deviceAuthOpt.value
                  .revokeToken(accountId, sid)
                  .pipe(Effect.catch(() => Effect.void))
              }
            }

            return yield* jsonResponse({ ok: true }, 200, { "cache-control": "no-store" })
          }).pipe(Effect.catch(mapAnyError))
      )
    ]
  })
).pipe(Layer.provide(ApiRouteSharedContextLive))
