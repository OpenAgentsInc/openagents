import { Effect, Option } from "effect"
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http"
import {
  MANAGED_PROVIDER_ACCOUNT_ID,
  sanitizeProviderModels,
  sanitizeProviderShortText,
  validateProviderBaseUrl,
  type LocalDiscoveredAccountInput,
  type ProviderAccountPublic,
  type ProviderBackend,
  type ProviderOAuthCallbackMode,
  type ProviderOAuthKind
} from "@openagentsinc/shared/provider-accounts.ts"
import { Auth, AuthError, signOAuthState, verifyOAuthState } from "../Auth.ts"
import { DesktopHostHub } from "../DesktopHostHub.ts"
import {
  ProviderAccountError,
  ProviderAccountService
} from "../ProviderAccountService.ts"
import { declareRoute, type DeclaredRouteSpec } from "./routeAuth.ts"

export const PROVIDER_OAUTH_STATE_COOKIE_NAME = "oa_provider_oauth_state"

const ROUTE_LIST: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/provider-accounts",
  authScope: "authenticated",
  summary: "List connected provider accounts (metadata only, zero secrets)"
}

const ROUTE_OAUTH_START: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/provider-accounts/:provider/oauth/start",
  authScope: "authenticated",
  summary: "Start PKCE S256 OAuth sign-in flow for OpenAI/Codex or Google/Gemini"
}

const ROUTE_OAUTH_CALLBACK_GET: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/provider-accounts/:provider/oauth/callback",
  authScope: "oauth_scoped",
  summary: "Complete browser redirect OAuth callback using single-use encrypted PKCE state"
}

const ROUTE_OAUTH_CALLBACK_POST: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/provider-accounts/:provider/oauth/callback",
  authScope: "authenticated",
  summary: "Complete manual redirect-URL or code paste OAuth callback fallback"
}

const ROUTE_SAVE_API_KEY: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/provider-accounts/api-key",
  authScope: "authenticated",
  summary: "Save encrypted API key, Claude setup-token, Bedrock, or Vertex AI credentials"
}

const ROUTE_DELETE_ACCOUNT: DeclaredRouteSpec = {
  method: "DELETE",
  path: "/api/provider-accounts/:id",
  authScope: "authenticated",
  summary: "Revoke and delete a connected provider account and its encrypted secret"
}

const ROUTE_REFRESH_ACCOUNT: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/provider-accounts/:id/refresh",
  authScope: "authenticated",
  summary: "Refresh OAuth access token under single-flight lock or refresh passive metadata/models"
}

const ROUTE_SYNC_LOCAL_DISCOVERED: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/provider-accounts/local-discovered",
  authScope: "authenticated",
  summary: "Sync passive local workstation CLI discovery metadata (strictly local_only)"
}

export const PROVIDER_ACCOUNT_ROUTE_SPECS: ReadonlyArray<DeclaredRouteSpec> = [
  ROUTE_LIST,
  ROUTE_OAUTH_START,
  ROUTE_OAUTH_CALLBACK_GET,
  ROUTE_OAUTH_CALLBACK_POST,
  ROUTE_SAVE_API_KEY,
  ROUTE_DELETE_ACCOUNT,
  ROUTE_REFRESH_ACCOUNT,
  ROUTE_SYNC_LOCAL_DISCOVERED
]

interface CookieSpec {
  readonly name: string
  readonly value: string
  readonly secure: boolean
  readonly maxAgeSeconds: number
}

const applyCookies = (
  res: HttpServerResponse.HttpServerResponse,
  cookies?: ReadonlyArray<CookieSpec>
): HttpServerResponse.HttpServerResponse => {
  if (!cookies || cookies.length === 0) return res
  let out = res
  for (const c of cookies) {
    out = HttpServerResponse.setCookieUnsafe(out, c.name, c.value, {
      path: "/",
      httpOnly: true,
      sameSite: "lax",
      secure: c.secure,
      maxAge: c.maxAgeSeconds <= 0 ? 0 : `${c.maxAgeSeconds} seconds`
    })
  }
  return out
}

const resolveRequestOrigin = (req: HttpServerRequest.HttpServerRequest): string => {
  const explicit = (process.env["OA_PUBLIC_ORIGIN"] ?? "").trim().replace(/\/+$/, "")
  if (explicit.length > 0) return explicit
  const fwdHost = req.headers["x-forwarded-host"]
  const rawHost =
    typeof fwdHost === "string" && fwdHost.length > 0 ? fwdHost : req.headers["host"]
  const fwdProto = req.headers["x-forwarded-proto"]
  if (
    (!rawHost || rawHost.trim().length === 0) &&
    (typeof fwdProto !== "string" || fwdProto.trim().length === 0) &&
    /^https?:\/\//i.test(req.originalUrl)
  ) {
    try {
      return new URL(req.originalUrl).origin
    } catch {
      // fall through
    }
  }
  const host = rawHost && rawHost.trim().length > 0 ? rawHost : "localhost:5173"
  const proto =
    typeof fwdProto === "string" && fwdProto.length > 0
      ? fwdProto.split(",")[0]!.trim()
      : /^https:/i.test(req.originalUrl)
        ? "https"
        : host.startsWith("localhost") || host.startsWith("127.0.0.1")
          ? "http"
          : "https"
  return `${proto}://${host}`
}

const isSecureCookieRequest = (req: HttpServerRequest.HttpServerRequest): boolean =>
  process.env["VERCEL"] === "1" ||
  process.env["NODE_ENV"] === "production" ||
  /^https:/i.test(req.originalUrl) ||
  resolveRequestOrigin(req).startsWith("https://")

const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/

const sanitizeReturnTo = (raw: string | undefined, fallback = "/settings/accounts"): string => {
  if (typeof raw !== "string") return fallback
  if (CONTROL_CHAR_RE.test(raw)) return fallback
  const trimmed = raw.trim()
  if (
    trimmed.length === 0 ||
    !trimmed.startsWith("/") ||
    trimmed.startsWith("//") ||
    trimmed.includes("\\")
  ) {
    return fallback
  }
  try {
    const parsed = new URL(trimmed, "https://openagents.invalid")
    if (
      parsed.origin !== "https://openagents.invalid" ||
      parsed.username !== "" ||
      parsed.password !== "" ||
      !parsed.pathname.startsWith("/") ||
      parsed.pathname.startsWith("//") ||
      parsed.pathname.toLowerCase().startsWith("/login")
    ) {
      return fallback
    }
    return `${parsed.pathname}${parsed.search}`
  } catch {
    return fallback
  }
}

const appendQueryParam = (pathWithQuery: string, key: string, value: string): string => {
  const safe = sanitizeReturnTo(pathWithQuery, "/settings/accounts")
  const url = new URL(safe, "https://openagents.invalid")
  url.searchParams.set(key, value)
  return `${url.pathname}${url.search}`
}

const jsonResponse = (
  body: unknown,
  status = 200,
  cookies?: ReadonlyArray<CookieSpec>
): Effect.Effect<HttpServerResponse.HttpServerResponse> =>
  HttpServerResponse.json(body, {
    status,
    headers: { "cache-control": "no-store" }
  }).pipe(
    Effect.map((res) => applyCookies(res, cookies)),
    Effect.orDie
  )

const redirectResponse = (
  location: string,
  cookies?: ReadonlyArray<CookieSpec>
): HttpServerResponse.HttpServerResponse =>
  applyCookies(
    HttpServerResponse.empty({
      status: 302,
      headers: { location, "cache-control": "no-store" }
    }),
    cookies
  )

const readJsonObject = (
  req: HttpServerRequest.HttpServerRequest
): Effect.Effect<Record<string, unknown>, ProviderAccountError> =>
  req.json.pipe(
    Effect.flatMap((raw) =>
      raw !== null && typeof raw === "object" && !Array.isArray(raw)
        ? Effect.succeed(raw as Record<string, unknown>)
        : Effect.fail(new ProviderAccountError("Expected a JSON object body.", 400, "invalid_input"))
    ),
    Effect.catch(() =>
      Effect.fail(new ProviderAccountError("Invalid JSON request body.", 400, "invalid_input"))
    )
  )

const optionalString = (obj: Record<string, unknown>, key: string): string | undefined => {
  const v = obj[key]
  if (typeof v !== "string") return undefined
  const trimmed = v.trim()
  return trimmed.length > 0 ? trimmed : undefined
}

const parseOAuthProvider = (raw: string | undefined): ProviderOAuthKind | null => {
  const clean = (raw ?? "").trim().toLowerCase()
  if (clean === "openai" || clean === "google") return clean
  return null
}

const mapError = (err: unknown): Effect.Effect<HttpServerResponse.HttpServerResponse> => {
  if (err instanceof AuthError) {
    return jsonResponse({ error: err.message, code: "unauthenticated" }, err.status)
  }
  if (err instanceof ProviderAccountError) {
    return jsonResponse(
      {
        error: err.message,
        code: err.code,
        ...(err.resetAtMs !== undefined ? { resetAtMs: err.resetAtMs } : {})
      },
      err.status
    )
  }
  return jsonResponse({ error: "Internal provider accounts error.", code: "internal_error" }, 500)
}

export const ProviderAccountRoutes = HttpRouter.addAll(
  Effect.gen(function*() {
    const auth = yield* Auth
    const providerAccounts = yield* ProviderAccountService
    const desktopHostsOpt = yield* Effect.serviceOption(DesktopHostHub)

    const authenticate = (req: HttpServerRequest.HttpServerRequest) =>
      auth.resolveHeaders(req.headers, req.method)

    const enrichHostPresence = (
      accountId: string,
      accounts: ReadonlyArray<ProviderAccountPublic>
    ): Effect.Effect<ReadonlyArray<ProviderAccountPublic>> =>
      Effect.gen(function*() {
        if (Option.isNone(desktopHostsOpt)) return accounts
        const needsHost = accounts.some((a) => Boolean(a.desktopHostId))
        if (!needsHost) return accounts
        const hostState = yield* desktopHostsOpt.value
          .listHosts(accountId)
          .pipe(Effect.catch(() => Effect.succeed({ hosts: [], audit: [] })))
        const byHostId = new Map(hostState.hosts.map((h) => [h.id, h]))
        return accounts.map((acc) => {
          if (!acc.desktopHostId) return acc
          const host = byHostId.get(acc.desktopHostId)
          return {
            ...acc,
            hostOnline: host ? host.online : false,
            ...(host?.label ? { desktopHostLabel: host.label } : {})
          }
        })
      })

    return [
      declareRoute(ROUTE_LIST, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const url = new URL(req.url, "http://localhost")
          const teamId = url.searchParams.get("teamId")?.trim() || undefined
          const rawAccounts = yield* providerAccounts.listAccounts(principal.accountId, {
            ...(teamId ? { teamId } : {})
          })
          const enriched = yield* enrichHostPresence(principal.accountId, rawAccounts)
          return yield* jsonResponse({
            accounts: enriched,
            checkedAtMs: Date.now()
          })
        }).pipe(Effect.catch(mapError))
      ),

      declareRoute(ROUTE_OAUTH_START, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const provider = parseOAuthProvider(params["provider"])
          if (!provider) {
            return yield* Effect.fail(
              new ProviderAccountError(
                'OAuth sign-in is supported for "openai" and "google" providers.',
                400,
                "invalid_input"
              )
            )
          }
          const body = yield* readJsonObject(req).pipe(Effect.orElseSucceed(() => ({})))
          const origin = resolveRequestOrigin(req)
          const secure = isSecureCookieRequest(req)
          const returnTo = sanitizeReturnTo(optionalString(body, "returnTo"), "/settings/accounts")
          const rawMode = optionalString(body, "callbackMode")
          const callbackMode: ProviderOAuthCallbackMode | undefined =
            rawMode === "redirect" || rawMode === "paste" ? rawMode : undefined
          const label = optionalString(body, "label")
          const teamId = optionalString(body, "teamId")

          const started = yield* providerAccounts.startOAuth(principal.accountId, {
            provider,
            origin,
            returnTo,
            ...(label !== undefined ? { label } : {}),
            ...(teamId !== undefined ? { teamId } : {}),
            ...(callbackMode !== undefined ? { callbackMode } : {})
          })

          const signedCookie = signOAuthState(
            { nonce: started.flowId, returnTo },
            auth.sessionSecret
          )

          return yield* jsonResponse(started, 200, [
            {
              name: PROVIDER_OAUTH_STATE_COOKIE_NAME,
              value: signedCookie,
              secure,
              maxAgeSeconds: 600
            }
          ])
        }).pipe(Effect.catch(mapError))
      ),

      declareRoute(ROUTE_OAUTH_CALLBACK_GET, (req) =>
        Effect.gen(function*() {
          const secure = isSecureCookieRequest(req)
          const clearCookie: CookieSpec = {
            name: PROVIDER_OAUTH_STATE_COOKIE_NAME,
            value: "",
            secure,
            maxAgeSeconds: 0
          }
          const params = yield* HttpRouter.params
          const provider = parseOAuthProvider(params["provider"])
          if (!provider) {
            return redirectResponse("/settings/accounts?oauth_error=unsupported_provider", [
              clearCookie
            ])
          }

          const url = new URL(req.url, "http://localhost")
          const rawStates = url.searchParams.getAll("state")
          const rawCodes = url.searchParams.getAll("code")
          const rawErrors = url.searchParams.getAll("error")
          const rawErrorDescs = url.searchParams.getAll("error_description")
          const rawClientIds = url.searchParams.getAll("client_id")
          const rawIssuers = url.searchParams.getAll("iss")

          const stateParam = rawStates.length === 1 ? rawStates[0]!.trim() : ""
          const flowId = stateParam.includes(".")
            ? stateParam.slice(0, stateParam.indexOf("."))
            : ""

          const cookieState = auth.readCookie(req.headers, PROVIDER_OAUTH_STATE_COOKIE_NAME)
          const verifiedCookie = cookieState
            ? verifyOAuthState(cookieState, auth.sessionSecret)
            : null
          const returnTo = sanitizeReturnTo(verifiedCookie?.returnTo, "/settings/accounts")

          if (
            rawStates.length !== 1 ||
            rawCodes.length > 1 ||
            rawErrors.length > 1 ||
            rawErrorDescs.length > 1 ||
            rawClientIds.length > 1 ||
            rawIssuers.length > 1 ||
            !verifiedCookie ||
            !flowId ||
            verifiedCookie.nonce !== flowId
          ) {
            return redirectResponse(
              appendQueryParam(returnTo, "oauth_error", "invalid_oauth_state"),
              [clearCookie]
            )
          }

          const codeParam = rawCodes[0]?.trim() ?? ""
          const errorParam = rawErrors[0]?.trim() ?? ""
          const errorDesc = rawErrorDescs[0]?.trim() ?? ""
          const clientIdParam = rawClientIds[0]?.trim() ?? ""
          const issParam = rawIssuers[0]?.trim() ?? ""

          const hasCode = codeParam.length > 0 && errorParam.length === 0
          const hasError = errorParam.length > 0 && codeParam.length === 0
          if (!hasCode && !hasError) {
            return redirectResponse(
              appendQueryParam(returnTo, "oauth_error", "invalid_oauth_state"),
              [clearCookie]
            )
          }

          if (
            provider === "google" &&
            issParam.length > 0 &&
            issParam !== "https://accounts.google.com"
          ) {
            return redirectResponse(
              appendQueryParam(returnTo, "oauth_error", "invalid_oauth_issuer"),
              [clearCookie]
            )
          }

          const principal = yield* authenticate(req).pipe(Effect.orElseSucceed(() => null))
          if (!principal) {
            return redirectResponse(`/login?next=${encodeURIComponent(returnTo)}`, [clearCookie])
          }

          const completed = yield* providerAccounts
            .completeOAuthCallback(principal.accountId, {
              provider,
              flowId,
              state: stateParam,
              ...(codeParam ? { code: codeParam } : {}),
              ...(errorParam ? { error: errorParam } : {}),
              ...(errorDesc ? { errorDescription: errorDesc } : {}),
              ...(clientIdParam ? { clientId: clientIdParam } : {})
            })
            .pipe(Effect.result)

          if (completed._tag === "Failure") {
            const codeKey =
              completed.failure instanceof ProviderAccountError
                ? completed.failure.code
                : "oauth_exchange_failed"
            return redirectResponse(
              appendQueryParam(returnTo, "oauth_error", codeKey),
              [clearCookie]
            )
          }

          const safeReturn = sanitizeReturnTo(completed.success.returnTo, "/settings/accounts")
          return redirectResponse(
            appendQueryParam(safeReturn, "connected", completed.success.account.providerAccountId),
            [clearCookie]
          )
        }).pipe(Effect.catch(mapError))
      ),

      declareRoute(ROUTE_OAUTH_CALLBACK_POST, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const provider = parseOAuthProvider(params["provider"])
          if (!provider) {
            return yield* Effect.fail(
              new ProviderAccountError(
                'OAuth callback is supported for "openai" and "google" providers.',
                400,
                "invalid_input"
              )
            )
          }
          const body = yield* readJsonObject(req)
          const flowId = optionalString(body, "flowId")
          const callbackUrl =
            optionalString(body, "callbackUrl") ?? optionalString(body, "callbackInput")
          const code = optionalString(body, "code")
          const state = optionalString(body, "state")
          const clientId = optionalString(body, "clientId")

          const completed = yield* providerAccounts.completeOAuthCallback(principal.accountId, {
            provider,
            ...(flowId !== undefined ? { flowId } : {}),
            ...(callbackUrl !== undefined ? { callbackUrl } : {}),
            ...(code !== undefined ? { code } : {}),
            ...(state !== undefined ? { state } : {}),
            ...(clientId !== undefined ? { clientId } : {})
          })

          const secure = isSecureCookieRequest(req)
          return yield* jsonResponse(
            { ok: true, account: completed.account },
            200,
            [
              {
                name: PROVIDER_OAUTH_STATE_COOKIE_NAME,
                value: "",
                secure,
                maxAgeSeconds: 0
              }
            ]
          )
        }).pipe(Effect.catch(mapError))
      ),

      declareRoute(ROUTE_SAVE_API_KEY, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const body = yield* readJsonObject(req)
          const rawProvider = optionalString(body, "provider")?.toLowerCase()
          if (rawProvider !== "anthropic" && rawProvider !== "openai" && rawProvider !== "google") {
            return yield* Effect.fail(
              new ProviderAccountError(
                'provider must be "anthropic", "openai", or "google".',
                400,
                "invalid_input"
              )
            )
          }

          const rawAuthKind = optionalString(body, "authKind") ?? "api_key"
          if (
            rawAuthKind !== "api_key" &&
            rawAuthKind !== "setup_token" &&
            rawAuthKind !== "vertex_adc"
          ) {
            return yield* Effect.fail(
              new ProviderAccountError(
                'authKind must be "api_key", "setup_token", or "vertex_adc".',
                400,
                "invalid_input"
              )
            )
          }

          const rawBackend = optionalString(body, "backend")
          const backend: ProviderBackend | undefined =
            rawBackend === "first_party" || rawBackend === "bedrock" || rawBackend === "vertex"
              ? rawBackend
              : undefined

          const providerAccountId = optionalString(body, "providerAccountId")
          if (
            providerAccountId !== undefined &&
            (providerAccountId.startsWith("oauth_pending:") ||
              providerAccountId === MANAGED_PROVIDER_ACCOUNT_ID ||
              providerAccountId.length > 160)
          ) {
            return yield* Effect.fail(
              new ProviderAccountError("Invalid providerAccountId.", 400, "invalid_input")
            )
          }
          const teamId = optionalString(body, "teamId")
          const label = optionalString(body, "label")
          const apiKey = optionalString(body, "apiKey") ?? optionalString(body, "secret")
          const setupToken = optionalString(body, "setupToken")
          const rawBaseUrl = optionalString(body, "baseUrl")
          let baseUrl: string | undefined
          if (rawBaseUrl !== undefined) {
            const checkedUrl = validateProviderBaseUrl(rawBaseUrl)
            if (!checkedUrl.ok) {
              return yield* Effect.fail(
                new ProviderAccountError(checkedUrl.message, 400, "invalid_input")
              )
            }
            baseUrl = checkedUrl.url
          }
          const organizationId = optionalString(body, "organizationId")
          const awsRegion = optionalString(body, "awsRegion") ?? optionalString(body, "region")
          const bedrockApiKey = optionalString(body, "bedrockApiKey")
          const awsAccessKeyId = optionalString(body, "awsAccessKeyId")
          const awsSecretAccessKey =
            optionalString(body, "awsSecretAccessKey") ?? optionalString(body, "secondarySecret")
          const awsSessionToken = optionalString(body, "awsSessionToken")
          const gcpProject = optionalString(body, "gcpProject") ?? optionalString(body, "projectId")
          const gcpLocation =
            optionalString(body, "gcpLocation") ?? optionalString(body, "region")
          const serviceAccountJson = optionalString(body, "serviceAccountJson")
          const vertexAccessToken = optionalString(body, "vertexAccessToken")

          const saved = yield* providerAccounts.saveCredential(principal.accountId, {
            provider: rawProvider,
            authKind: rawAuthKind,
            ...(backend !== undefined ? { backend } : {}),
            ...(providerAccountId !== undefined ? { providerAccountId } : {}),
            ...(teamId !== undefined ? { teamId } : {}),
            ...(label !== undefined ? { label } : {}),
            ...(apiKey !== undefined ? { apiKey } : {}),
            ...(setupToken !== undefined ? { setupToken } : {}),
            ...(baseUrl !== undefined ? { baseUrl } : {}),
            ...(organizationId !== undefined ? { organizationId } : {}),
            ...(awsRegion !== undefined ? { awsRegion } : {}),
            ...(bedrockApiKey !== undefined ? { bedrockApiKey } : {}),
            ...(awsAccessKeyId !== undefined ? { awsAccessKeyId } : {}),
            ...(awsSecretAccessKey !== undefined ? { awsSecretAccessKey } : {}),
            ...(awsSessionToken !== undefined ? { awsSessionToken } : {}),
            ...(gcpProject !== undefined ? { gcpProject } : {}),
            ...(gcpLocation !== undefined ? { gcpLocation } : {}),
            ...(serviceAccountJson !== undefined ? { serviceAccountJson } : {}),
            ...(vertexAccessToken !== undefined ? { vertexAccessToken } : {})
          })

          return yield* jsonResponse({ ok: true, account: saved }, 201)
        }).pipe(Effect.catch(mapError))
      ),

      declareRoute(ROUTE_DELETE_ACCOUNT, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const id = (params["id"] ?? "").trim()
          if (!id || id.length > 160) {
            return yield* Effect.fail(
              new ProviderAccountError("Invalid provider account id.", 400, "invalid_input")
            )
          }
          const result = yield* providerAccounts.disconnectAccount(principal.accountId, id)
          return yield* jsonResponse({
            ok: true,
            providerAccountId: id,
            disconnected: result.disconnected
          })
        }).pipe(Effect.catch(mapError))
      ),

      declareRoute(ROUTE_REFRESH_ACCOUNT, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const id = (params["id"] ?? "").trim()
          if (!id || id.length > 160) {
            return yield* Effect.fail(
              new ProviderAccountError("Invalid provider account id.", 400, "invalid_input")
            )
          }
          const body = yield* readJsonObject(req).pipe(
            Effect.orElseSucceed((): Record<string, unknown> => ({}))
          )
          const force = body["force"] === false ? false : true
          const updated = yield* providerAccounts.refreshAccount(principal.accountId, id, { force })
          const [enriched] = yield* enrichHostPresence(principal.accountId, [updated])
          return yield* jsonResponse({ ok: true, account: enriched ?? updated })
        }).pipe(Effect.catch(mapError))
      ),

      declareRoute(ROUTE_SYNC_LOCAL_DISCOVERED, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const body = yield* readJsonObject(req)
          const desktopHostId = optionalString(body, "desktopHostId")
          if (!desktopHostId || !/^[a-zA-Z0-9._-]{6,128}$/.test(desktopHostId)) {
            return yield* Effect.fail(
              new ProviderAccountError("Invalid desktopHostId.", 400, "invalid_input")
            )
          }
          const rawHostLabel = optionalString(body, "hostLabel")
          const hostLabel = rawHostLabel ? sanitizeProviderShortText(rawHostLabel, 48) : undefined
          const rawAccounts = Array.isArray(body["accounts"]) ? body["accounts"] : []
          const parsedAccounts: Array<LocalDiscoveredAccountInput> = []
          for (const item of rawAccounts) {
            if (!item || typeof item !== "object" || Array.isArray(item)) continue
            const rec = item as Record<string, unknown>
            const provider = rec["provider"]
            const providerAccountId =
              typeof rec["providerAccountId"] === "string" ? rec["providerAccountId"].trim() : ""
            if (
              providerAccountId.startsWith("oauth_pending:") ||
              providerAccountId === MANAGED_PROVIDER_ACCOUNT_ID ||
              providerAccountId.length > 160
            ) {
              return yield* Effect.fail(
                new ProviderAccountError(
                  "Invalid providerAccountId for local CLI discovery.",
                  400,
                  "invalid_input"
                )
              )
            }
            if (
              (provider !== "anthropic" && provider !== "openai" && provider !== "google") ||
              providerAccountId.length < 3
            ) {
              continue
            }
            const label =
              typeof rec["label"] === "string" && rec["label"].trim().length > 0
                ? sanitizeProviderShortText(rec["label"], 96) || `${provider} (Local CLI)`
                : `${provider} (Local CLI)`
            const identitySummary =
              typeof rec["identitySummary"] === "string" && rec["identitySummary"].trim().length > 0
                ? sanitizeProviderShortText(rec["identitySummary"], 160) || "Local workstation CLI"
                : "Local workstation CLI"
            const status =
              rec["status"] === "connected" ||
              rec["status"] === "needs_reauth" ||
              rec["status"] === "rate_limited" ||
              rec["status"] === "error" ||
              rec["status"] === "disconnected"
                ? rec["status"]
                : "connected"
            const statusDetail =
              typeof rec["statusDetail"] === "string" && rec["statusDetail"].trim().length > 0
                ? sanitizeProviderShortText(rec["statusDetail"], 240)
                : undefined
            const rawModels = Array.isArray(rec["availableModels"])
              ? rec["availableModels"].filter(
                  (m): m is {
                    readonly id: string
                    readonly label: string
                    readonly supportsEffort: boolean
                    readonly supportsPlan: boolean
                    readonly supportsVision: boolean
                    readonly contextWindow: number
                  } =>
                    typeof m === "object" &&
                    m !== null &&
                    typeof (m as Record<string, unknown>)["id"] === "string" &&
                    typeof (m as Record<string, unknown>)["label"] === "string" &&
                    typeof (m as Record<string, unknown>)["supportsEffort"] === "boolean" &&
                    typeof (m as Record<string, unknown>)["supportsPlan"] === "boolean" &&
                    typeof (m as Record<string, unknown>)["supportsVision"] === "boolean" &&
                    typeof (m as Record<string, unknown>)["contextWindow"] === "number"
                )
              : undefined
            const availableModels =
              rawModels !== undefined ? sanitizeProviderModels(rawModels) : undefined

            parsedAccounts.push({
              providerAccountId,
              provider,
              label,
              identitySummary,
              ...(availableModels !== undefined ? { availableModels } : {}),
              status,
              ...(statusDetail !== undefined ? { statusDetail } : {})
            })
            if (parsedAccounts.length >= 32) break
          }

          const synced = yield* providerAccounts.upsertLocalDiscoveredAccounts(
            principal.accountId,
            {
              desktopHostId,
              ...(hostLabel !== undefined ? { hostLabel } : {}),
              accounts: parsedAccounts
            }
          )
          return yield* jsonResponse({ ok: true, accounts: synced })
        }).pipe(Effect.catch(mapError))
      )
    ]
  })
)
