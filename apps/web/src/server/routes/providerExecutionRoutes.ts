import { createSign, timingSafeEqual } from "node:crypto"
import { Effect, Redacted } from "effect"
import { HttpRouter, type HttpServerRequest, HttpServerResponse } from "effect/http"
import type { SandboxExecutionCredential } from "../../sandbox/providers.ts"
import {
  redactProviderSecrets,
  sanitizeProviderShortText,
  validateAwsRegion,
  validateGcpLocation,
  validateGcpProject,
  validateProviderBaseUrl
} from "@openagentsinc/shared/provider-security.ts"
import { Auth, AuthError } from "../Auth.ts"
import {
  ProviderAccountError,
  ProviderAccountService,
  type ResolvedExecutionCredentials
} from "../ProviderAccountService.ts"
import { declareRoute, type DeclaredRouteSpec } from "./routeAuth.ts"

const ROUTE_SANDBOX_PROVIDER_TOKEN: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/internal/sandbox/provider-token",
  authScope: "internal_secret",
  summary:
    "Mint or resolve short-lived provider execution credentials for an authenticated Cloud Sandbox session (zero refresh tokens)"
}

const ROUTE_SANDBOX_PROVIDER_STATUS: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/internal/sandbox/provider-status",
  authScope: "internal_secret",
  summary:
    "Report upstream rate-limit, auth-error, or recovery status from Cloud Sandbox proxy into providerAccounts"
}

const ROUTE_LOCAL_EXECUTION_LEASE: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/provider-accounts/:id/execution-lease",
  authScope: "authenticated",
  summary:
    "Issue a short-lived local execution lease (zero refresh tokens) for an authenticated desktop workstation Bearer token (browser session cookies forbidden)"
}

export const PROVIDER_EXECUTION_ROUTE_SPECS: ReadonlyArray<DeclaredRouteSpec> = [
  ROUTE_SANDBOX_PROVIDER_TOKEN,
  ROUTE_SANDBOX_PROVIDER_STATUS,
  ROUTE_LOCAL_EXECUTION_LEASE
]

const SESSION_ID_RE = /^[a-zA-Z0-9._-]{1,64}$/
const ALLOWED_STATUSES = new Set(["connected", "rate_limited", "needs_reauth", "error"])

const jsonResponse = (
  body: unknown,
  status = 200
): Effect.Effect<HttpServerResponse.HttpServerResponse> =>
  HttpServerResponse.json(body, {
    status,
    headers: { "cache-control": "no-store" }
  }).pipe(Effect.orDie)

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

const verifySandboxBridgeToken = (req: HttpServerRequest.HttpServerRequest): boolean => {
  const expected = (process.env["OA_SANDBOX_BRIDGE_TOKEN"] ?? "").trim()
  if (expected.length === 0) return false
  const headerToken = req.headers["x-oa-sandbox-token"]
  const authHeader = req.headers["authorization"]
  let provided = typeof headerToken === "string" ? headerToken.trim() : ""
  if (provided.length === 0 && typeof authHeader === "string" && authHeader.toLowerCase().startsWith("bearer ")) {
    provided = authHeader.slice(7).trim()
  }
  if (provided.length === 0) return false
  const a = Buffer.from(provided, "utf8")
  const b = Buffer.from(expected, "utf8")
  return a.length === b.length && timingSafeEqual(a, b)
}

const base64UrlEncode = (input: string | Buffer): string =>
  Buffer.from(input)
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "")

const ALLOWED_GOOGLE_TOKEN_URI_HOSTS = new Set([
  "oauth2.googleapis.com",
  "www.googleapis.com",
  "accounts.google.com",
  "sts.googleapis.com"
])
const GOOGLE_JWT_EXCHANGE_TIMEOUT_MS = 15_000

const exchangeGoogleServiceAccountJwt = async (
  serviceAccountJson: string,
  fetchImpl: typeof fetch = fetch
): Promise<{ readonly accessToken: string; readonly expiresAtMs?: number | undefined }> => {
  let parsed: Record<string, unknown>
  try {
    parsed = JSON.parse(serviceAccountJson) as Record<string, unknown>
  } catch {
    throw new ProviderAccountError("Stored Vertex service account JSON is invalid.", 400, "invalid_input")
  }
  const clientEmail = typeof parsed["client_email"] === "string" ? parsed["client_email"].trim() : ""
  const privateKey = typeof parsed["private_key"] === "string" ? parsed["private_key"] : ""
  const rawTokenUri =
    typeof parsed["token_uri"] === "string" && parsed["token_uri"].trim().length > 0
      ? parsed["token_uri"].trim()
      : "https://oauth2.googleapis.com/token"
  if (!clientEmail || !privateKey) {
    throw new ProviderAccountError(
      "Vertex service account JSON is missing client_email or private_key.",
      400,
      "invalid_input"
    )
  }
  const validatedUri = validateProviderBaseUrl(rawTokenUri)
  if (!validatedUri.ok) {
    throw new ProviderAccountError(
      `Invalid Google token_uri: ${validatedUri.message}`,
      400,
      "invalid_input"
    )
  }
  const parsedTokenUri = new URL(validatedUri.url)
  if (
    parsedTokenUri.protocol !== "https:" ||
    !ALLOWED_GOOGLE_TOKEN_URI_HOSTS.has(parsedTokenUri.hostname.toLowerCase()) ||
    (parsedTokenUri.port !== "" && parsedTokenUri.port !== "443")
  ) {
    throw new ProviderAccountError(
      "Google service account token_uri must target an official Google OAuth HTTPS endpoint on standard port 443.",
      400,
      "invalid_input"
    )
  }

  const nowSec = Math.floor(Date.now() / 1000)
  const headerB64 = base64UrlEncode(JSON.stringify({ alg: "RS256", typ: "JWT" }))
  const claimsB64 = base64UrlEncode(
    JSON.stringify({
      iss: clientEmail,
      scope: "https://www.googleapis.com/auth/cloud-platform",
      aud: validatedUri.url,
      iat: nowSec,
      exp: nowSec + 3600
    })
  )
  const unsigned = `${headerB64}.${claimsB64}`
  const signer = createSign("RSA-SHA256")
  signer.update(unsigned)
  signer.end()
  const sigB64 = base64UrlEncode(signer.sign(privateKey))
  const assertion = `${unsigned}.${sigB64}`

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), GOOGLE_JWT_EXCHANGE_TIMEOUT_MS)
  let res: Response
  let text: string
  try {
    res = await fetchImpl(validatedUri.url, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
        assertion
      }).toString(),
      redirect: "error",
      signal: controller.signal
    })
    text = await res.text()
  } finally {
    clearTimeout(timer)
  }
  if (!res.ok) {
    throw new ProviderAccountError(
      redactProviderSecrets(`Google service account token exchange failed (HTTP ${res.status}): ${text.slice(0, 200)}`),
      502,
      "upstream_error"
    )
  }
  let tokenData: Record<string, unknown>
  try {
    const rawParsed: unknown = JSON.parse(text)
    if (rawParsed === null || typeof rawParsed !== "object" || Array.isArray(rawParsed)) {
      throw new Error("not_an_object")
    }
    tokenData = rawParsed as Record<string, unknown>
  } catch {
    throw new ProviderAccountError(
      "Google service account token exchange returned invalid JSON.",
      502,
      "upstream_error"
    )
  }
  const accessToken = typeof tokenData["access_token"] === "string" ? tokenData["access_token"].trim() : ""
  if (!accessToken) {
    throw new ProviderAccountError(
      "Google service account token exchange returned empty access_token.",
      502,
      "upstream_error"
    )
  }
  const expiresIn =
    typeof tokenData["expires_in"] === "number" && Number.isFinite(tokenData["expires_in"])
      ? tokenData["expires_in"]
      : 3600
  return {
    accessToken,
    expiresAtMs: Date.now() + expiresIn * 1000
  }
}

export interface SerializedExecutionCredentialPayload {
  readonly credential: SandboxExecutionCredential
  readonly token?: string | undefined
  readonly expiresAtMs?: number | undefined
}

/**
 * Unwraps `Redacted` execution credentials strictly at the control-plane →
 * loopback-proxy boundary, guaranteeing ZERO `refreshToken`, `clientSecret`,
 * or raw `serviceAccountJson` private keys ever leave the control plane.
 */
export const serializeResolvedCredentialsForExecution = (
  resolved: ResolvedExecutionCredentials,
  fetchImpl: typeof fetch = fetch
): Effect.Effect<SerializedExecutionCredentialPayload, ProviderAccountError> =>
  Effect.gen(function*() {
    switch (resolved.kind) {
      case "managed_credits":
        return { credential: { kind: "managed_credits" } }

      case "oauth_subscription": {
        const accessToken = Redacted.value(resolved.accessToken)
        return {
          credential: {
            kind: "oauth_subscription",
            accessToken,
            tokenType: resolved.tokenType || "Bearer",
            ...(resolved.expiresAtMs !== undefined ? { expiresAtMs: resolved.expiresAtMs } : {}),
            issuer: resolved.issuer,
            ...(resolved.resource !== undefined ? { resource: resolved.resource } : {})
          },
          token: accessToken,
          ...(resolved.expiresAtMs !== undefined ? { expiresAtMs: resolved.expiresAtMs } : {})
        }
      }

      case "api_key":
        return {
          credential: {
            kind: "api_key",
            apiKey: Redacted.value(resolved.apiKey),
            ...(resolved.baseUrl !== undefined ? { baseUrl: resolved.baseUrl } : {}),
            ...(resolved.organizationId !== undefined
              ? { organizationId: resolved.organizationId }
              : {})
          }
        }

      case "setup_token": {
        const accessToken = Redacted.value(resolved.accessToken)
        return {
          credential: {
            kind: "setup_token",
            accessToken,
            ...(resolved.baseUrl !== undefined ? { baseUrl: resolved.baseUrl } : {})
          },
          token: accessToken
        }
      }

      case "bedrock": {
        const regionCheck = validateAwsRegion(resolved.awsRegion)
        if (!regionCheck.ok) {
          return yield* Effect.fail(
            new ProviderAccountError(regionCheck.message, 400, "invalid_input")
          )
        }
        if (resolved.bedrockApiKey === undefined) {
          return yield* Effect.fail(
            new ProviderAccountError(
              "Amazon Bedrock execution requires a Bedrock API key; AWS IAM SigV4 signing is not supported by the loopback proxy.",
              400,
              "unsupported_auth_kind"
            )
          )
        }
        return {
          credential: {
            kind: "bedrock",
            awsRegion: regionCheck.value,
            bedrockApiKey: Redacted.value(resolved.bedrockApiKey),
            ...(resolved.baseUrl !== undefined ? { baseUrl: resolved.baseUrl } : {})
          }
        }
      }

      case "vertex_adc": {
        const projectCheck = validateGcpProject(resolved.gcpProject)
        if (!projectCheck.ok) {
          return yield* Effect.fail(
            new ProviderAccountError(projectCheck.message, 400, "invalid_input")
          )
        }
        const locationCheck = validateGcpLocation(resolved.gcpLocation)
        if (!locationCheck.ok) {
          return yield* Effect.fail(
            new ProviderAccountError(locationCheck.message, 400, "invalid_input")
          )
        }
        let accessToken =
          resolved.accessToken !== undefined ? Redacted.value(resolved.accessToken) : undefined
        let expiresAtMs: number | undefined
        if (!accessToken && resolved.serviceAccountJson !== undefined) {
          // Exchange GCP service-account private key server-side into a short-lived Bearer token
          // so raw private keys never leave the control plane.
          const exchanged = yield* Effect.tryPromise({
            try: () =>
              exchangeGoogleServiceAccountJwt(
                Redacted.value(resolved.serviceAccountJson!),
                fetchImpl
              ),
            catch: (err) =>
              err instanceof ProviderAccountError
                ? err
                : new ProviderAccountError(
                    redactProviderSecrets(
                      err instanceof Error ? err.message : "Failed to exchange Vertex token."
                    ),
                    502,
                    "upstream_error"
                  )
          })
          accessToken = exchanged.accessToken
          expiresAtMs = exchanged.expiresAtMs
        }
        return {
          credential: {
            kind: "vertex_adc",
            gcpProject: projectCheck.value,
            gcpLocation: locationCheck.value,
            ...(accessToken !== undefined ? { accessToken } : {})
          },
          ...(accessToken !== undefined ? { token: accessToken } : {}),
          ...(expiresAtMs !== undefined ? { expiresAtMs } : {})
        }
      }
    }
  })

const mapError = (err: unknown): Effect.Effect<HttpServerResponse.HttpServerResponse> => {
  if (err instanceof AuthError) {
    return jsonResponse({ error: err.message, code: "unauthorized" }, err.status)
  }
  if (err instanceof ProviderAccountError) {
    return jsonResponse(
      { error: redactProviderSecrets(err.message), code: err.code },
      err.status
    )
  }
  const msg = redactProviderSecrets(err instanceof Error ? err.message : String(err))
  return jsonResponse({ error: msg, code: "internal_error" }, 500)
}

export const ProviderExecutionRoutes = HttpRouter.addAll(
  Effect.gen(function*() {
    const auth = yield* Auth
    const providerAccounts = yield* ProviderAccountService

    return [
      declareRoute(ROUTE_SANDBOX_PROVIDER_TOKEN, (req) =>
        Effect.gen(function*() {
          if (!verifySandboxBridgeToken(req)) {
            return yield* jsonResponse(
              { error: "Unauthorized sandbox provider token request", code: "unauthorized" },
              401
            )
          }
          const body = yield* readJsonObject(req)
          const accountId = typeof body["accountId"] === "string" ? body["accountId"].trim() : ""
          const sessionId = typeof body["sessionId"] === "string" ? body["sessionId"].trim() : ""
          const providerAccountId =
            typeof body["providerAccountId"] === "string" ? body["providerAccountId"].trim() : ""
          const forceRefresh = body["forceRefresh"] === true

          if (
            accountId.length === 0 ||
            providerAccountId.length === 0 ||
            providerAccountId.startsWith("oauth_pending:") ||
            (sessionId.length > 0 && !SESSION_ID_RE.test(sessionId))
          ) {
            return yield* jsonResponse(
              { error: "Invalid sandbox provider token request payload.", code: "invalid_input" },
              400
            )
          }

          const resolved = yield* providerAccounts.resolveCredentialsForExecution(
            accountId,
            providerAccountId,
            { target: "cloud", forceRefresh }
          )
          const serialized = yield* serializeResolvedCredentialsForExecution(resolved)

          return yield* jsonResponse({
            provider: resolved.provider,
            providerAccountId,
            authKind: resolved.account.authKind,
            credential: serialized.credential,
            ...(serialized.token !== undefined
              ? { token: serialized.token, tokenType: "Bearer" as const }
              : {}),
            ...(serialized.expiresAtMs !== undefined ? { expiresAtMs: serialized.expiresAtMs } : {})
          })
        }).pipe(Effect.catch(mapError))
      ),

      declareRoute(ROUTE_SANDBOX_PROVIDER_STATUS, (req) =>
        Effect.gen(function*() {
          if (!verifySandboxBridgeToken(req)) {
            return yield* jsonResponse(
              { error: "Unauthorized sandbox provider status callback", code: "unauthorized" },
              401
            )
          }
          const body = yield* readJsonObject(req)
          const accountId = typeof body["accountId"] === "string" ? body["accountId"].trim() : ""
          const providerAccountId =
            typeof body["providerAccountId"] === "string" ? body["providerAccountId"].trim() : ""
          const rawStatus = typeof body["status"] === "string" ? body["status"].trim() : ""

          if (
            accountId.length === 0 ||
            providerAccountId.length === 0 ||
            !ALLOWED_STATUSES.has(rawStatus)
          ) {
            return yield* jsonResponse(
              { error: "Invalid sandbox provider status payload.", code: "invalid_input" },
              400
            )
          }

          const status = rawStatus as "connected" | "rate_limited" | "needs_reauth" | "error"
          const statusDetail =
            typeof body["statusDetail"] === "string" && body["statusDetail"].trim().length > 0
              ? sanitizeProviderShortText(body["statusDetail"], 240)
              : undefined
          const resetAtMs =
            typeof body["resetAtMs"] === "number" && Number.isFinite(body["resetAtMs"]) && body["resetAtMs"] > 0
              ? Math.floor(body["resetAtMs"])
              : undefined
          const clearResetAt = body["clearResetAt"] === true
          const clearStatusDetail = body["clearStatusDetail"] === true

          const account = yield* providerAccounts.markAccountStatus(accountId, providerAccountId, {
            status,
            ...(statusDetail !== undefined ? { statusDetail } : {}),
            ...(resetAtMs !== undefined ? { resetAtMs } : {}),
            ...(clearResetAt ? { clearResetAt: true } : {}),
            ...(clearStatusDetail ? { clearStatusDetail: true } : {})
          })
          return yield* jsonResponse({ ok: true, account })
        }).pipe(Effect.catch(mapError))
      ),

      declareRoute(ROUTE_LOCAL_EXECUTION_LEASE, (req) =>
        Effect.gen(function*() {
          // Auth.ts resolves cookies before Authorization headers. When a desktop bridge sends
          // Authorization: Bearer <token>, strip any ambient cookie so Bearer takes precedence
          // (and an invalid Bearer cannot fall back to a browser cookie). When only a browser
          // session cookie is supplied, resolve normally and strictly reject session_cookie with 403.
          const hasAuthHeader =
            typeof req.headers["authorization"] === "string" &&
            req.headers["authorization"].trim().length > 0
          const headersForAuth = hasAuthHeader ? { ...req.headers, cookie: undefined } : req.headers
          const principal = yield* auth.resolveHeaders(headersForAuth, "POST")
          if (principal.authMethod === "session_cookie") {
            return yield* jsonResponse(
              {
                error:
                  "Execution leases cannot be requested using browser session cookies. Authenticate via desktop workstation Bearer token.",
                code: "browser_session_forbidden"
              },
              403
            )
          }
          if (principal.authMethod !== "bearer" && principal.authMethod !== "dev_local") {
            return yield* jsonResponse(
              {
                error: "Execution leases require Bearer token authentication.",
                code: "forbidden_auth_method"
              },
              403
            )
          }

          const params = yield* HttpRouter.params
          const providerAccountId = (params["id"] ?? "").trim()
          if (providerAccountId.length === 0 || providerAccountId.startsWith("oauth_pending:")) {
            return yield* jsonResponse(
              { error: "Invalid provider account ID.", code: "invalid_input" },
              400
            )
          }

          const body: Record<string, unknown> = yield* readJsonObject(req).pipe(
            Effect.orElseSucceed((): Record<string, unknown> => ({}))
          )
          if (body["target"] !== undefined && body["target"] !== "local") {
            return yield* jsonResponse(
              {
                error:
                  'Execution leases on this endpoint are restricted to target "local". Cloud sandboxes must use POST /api/internal/sandbox/provider-token.',
                code: "invalid_target"
              },
              400
            )
          }
          const target = "local" as const
          const forceRefresh = body["forceRefresh"] === true

          const existing = yield* providerAccounts.getAccount(principal.accountId, providerAccountId)
          if (!existing) {
            return yield* jsonResponse(
              { error: "Provider account not found.", code: "not_found" },
              404
            )
          }
          if (existing.executionScope === "cloud_only") {
            return yield* jsonResponse(
              {
                error: "This provider account is scoped to cloud execution only and cannot be leased for local workstation execution.",
                code: "cloud_only_account"
              },
              400
            )
          }

          const resolved = yield* providerAccounts.resolveCredentialsForExecution(
            principal.accountId,
            providerAccountId,
            { target, forceRefresh }
          )
          const serialized = yield* serializeResolvedCredentialsForExecution(resolved)

          return yield* jsonResponse({
            provider: resolved.provider,
            providerAccountId,
            authKind: resolved.account.authKind,
            executionScope: resolved.account.executionScope,
            credential: serialized.credential,
            ...(serialized.token !== undefined
              ? { token: serialized.token, tokenType: "Bearer" as const }
              : {}),
            ...(serialized.expiresAtMs !== undefined ? { expiresAtMs: serialized.expiresAtMs } : {})
          })
        }).pipe(Effect.catch(mapError))
      )
    ]
  })
)
